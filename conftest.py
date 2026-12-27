"""Test-wide isolation: no test may read real credentials or reach the network.

A developer `.env` at the repo root holds live API keys. Without this guard, a settings test could
read it (printing a real key in an assertion diff) and a handler test could make a real, billed call.
Tests that need a setting set a fake one explicitly with `monkeypatch.setenv`; outside calls are
replayed from recorded cassettes, never made live.

The one exception is tests marked `@pytest.mark.postgres`: they keep real sockets so they can reach
the local test Postgres started by `make db-up` (and the e2e stack's own local server), but
credentials are still stripped, so they can only connect to what `TEST_DATABASE_URL` (never the
possibly-live `DATABASE_URL`) names.
"""

from __future__ import annotations

import _socket  # The real, unpatchable primitives `socket` wraps; see the postgres-marker branch below.
import functools
import gc
import os
import socket
from collections.abc import Iterator
from typing import NoReturn

import alembic.migration
import alembic.script
import pytest
import sqlalchemy
from archie_db import migrate, models, session
from archie_shared import config
from archie_testing import harness

# Every env var carrying a credential, endpoint, or deployment switch. Cleared so a shell-exported
# value can't leak in.
_SECRET_ENV_VARS = (
    config.DATABASE_URL_ENV,
    config.OWNER_EMAILS_ENV,
    config.APPLE_AUDIENCE_ENV,
    config.ARCHIE_ENV_ENV,
    config.ANTHROPIC_API_KEY_ENV,
    config.OPENAI_API_KEY_ENV,
    config.GROQ_API_KEY_ENV,
    config.SUPADATA_API_KEY_ENV,
    config.INGEST_SECRET_ENV,
    config.INGEST_EMAIL_DOMAIN_ENV,
    config.QUERY_SECRET_ENV,
)

NETWORK_REFUSED_MESSAGE = "Tests must not open network connections; replay a recorded cassette instead."

# Tests that need Postgres read this (never DATABASE_URL, which may point at a real database).
TEST_DATABASE_URL_ENV = "TEST_DATABASE_URL"
POSTGRES_MARKER = "postgres"
WORKER_MARKER = "worker"
# Set by pytest-xdist in each worker process (`gw0`, `gw1`, ...).
XDIST_WORKER_ENV = "PYTEST_XDIST_WORKER"
# The database every Postgres server has, connected to only to create the per-worker test databases.
_MAINTENANCE_DATABASE = "postgres"


def pytest_configure(config: pytest.Config) -> None:
    """Register the marker for tests that talk to the local test Postgres."""
    config.addinivalue_line("markers", f"{POSTGRES_MARKER}: needs {TEST_DATABASE_URL_ENV} (make db-up)")
    config.addinivalue_line("markers", f"{WORKER_MARKER}: the live stack also runs the worker loop")


def pytest_collection_finish(session: pytest.Session) -> None:
    """Freeze everything imported while collecting, so each test's `gc.collect()` only walks what that test made."""
    gc.freeze()


@pytest.fixture(autouse=True)
def isolate_from_credentials_and_network(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """Strip credentials, ignore `.env` files, and refuse every real network connection."""
    for name in _SECRET_ENV_VARS:
        monkeypatch.delenv(name, raising=False)

    # pydantic-settings reads `env_file` on every construction.
    monkeypatch.setitem(config.Settings.model_config, "env_file", None)

    # Postgres tests connect to the local test database, so they keep real sockets. Restored from
    # the `_socket` C extension (never itself patched) rather than merely left alone, so this still
    # works when a marked test runs nested inside another test's patched state.
    if request.node.get_closest_marker(POSTGRES_MARKER) is not None:
        monkeypatch.setattr(socket, "getaddrinfo", _socket.getaddrinfo)
        monkeypatch.setattr(socket.socket, "connect", _socket.socket.connect)
        monkeypatch.setattr(socket.socket, "connect_ex", _socket.socket.connect_ex)
        return

    monkeypatch.setattr(socket, "getaddrinfo", _refuse_network)
    monkeypatch.setattr(socket.socket, "connect", _refuse_network)
    monkeypatch.setattr(socket.socket, "connect_ex", _refuse_network)


@pytest.fixture
def test_database_url(request: pytest.FixtureRequest) -> str:
    """This process's own test database; skips when unset and insists the test carries the marker.

    Under pytest-xdist each worker gets its own database (`<name>_gw0`, ...), created on first use, so parallel
    workers never empty each other's tables.
    """
    if request.node.get_closest_marker(POSTGRES_MARKER) is None:
        pytest.fail(f"tests using Postgres must be marked @pytest.mark.{POSTGRES_MARKER}")
    base_url = os.environ.get(TEST_DATABASE_URL_ENV)
    if not base_url:
        pytest.skip(f"{TEST_DATABASE_URL_ENV} is unset; run `make db-up` and `make test-db`")

    worker = os.environ.get(XDIST_WORKER_ENV)
    database_url = _url_with_database_suffix(base_url, suffix=worker) if worker else base_url
    _ensure_database_exists(database_url)
    return database_url


@pytest.fixture
def migrated_database_url(test_database_url: str) -> Iterator[str]:
    """The test database migrated to the latest schema; every table is emptied after the test."""
    _upgrade_unless_at_head(test_database_url)
    yield test_database_url

    # Test helpers open throwaway engines and drop them without `dispose()`. An engine sits in a reference cycle, so
    # its pooled connections only close when the cycle collector runs; collect now so they can't pile up across the
    # suite past Postgres's connection limit (as they did in CI) or hold locks the cleanup below waits on.
    gc.collect()
    _empty_every_table(test_database_url)


@pytest.fixture
def live_stack(
    request: pytest.FixtureRequest, migrated_database_url: str, monkeypatch: pytest.MonkeyPatch
) -> Iterator[harness.LiveStack]:
    """The real API (plus the worker when marked `@pytest.mark.worker`) serving the migrated test database."""
    # Set before the app builds its lazy engine so it connects to the test database.
    monkeypatch.setenv(config.DATABASE_URL_ENV, migrated_database_url)
    monkeypatch.setenv(config.ARCHIE_ENV_ENV, "test")

    start_worker = request.node.get_closest_marker(WORKER_MARKER) is not None
    with harness.running_stack(database_url=migrated_database_url, start_worker=start_worker) as stack:
        yield stack


def _refuse_network(*args: object, **kwargs: object) -> NoReturn:
    # Raise even where the real call would return an errno (`connect_ex`) or an OSError: a loud,
    # non-OSError failure can't be mistaken for a flaky connection and quietly retried.
    raise RuntimeError(NETWORK_REFUSED_MESSAGE)


# Databases this process has already checked or created.
_existing_databases: set[str] = set()


def _url_with_database_suffix(database_url: str, *, suffix: str) -> str:
    url = sqlalchemy.engine.make_url(database_url)
    return url.set(database=f"{url.database}_{suffix}").render_as_string(hide_password=False)


def _ensure_database_exists(database_url: str) -> None:
    if database_url in _existing_databases:
        return

    url = sqlalchemy.engine.make_url(database_url)
    engine = sqlalchemy.create_engine(url.set(database=_MAINTENANCE_DATABASE), isolation_level="AUTOCOMMIT")
    with engine.connect() as connection:
        exists = connection.execute(
            sqlalchemy.text("SELECT 1 FROM pg_database WHERE datname = :name"), {"name": url.database}
        ).scalar()
        if not exists:
            connection.execute(sqlalchemy.text(f'CREATE DATABASE "{url.database}"'))
    engine.dispose()
    _existing_databases.add(database_url)


def _upgrade_unless_at_head(database_url: str) -> None:
    # Alembic's upgrade loads every migration script (~100 ms) even with nothing to do; reading the stamped revision is
    # one query. Migration tests move the database up and down, so the stamp is read every time, never cached.
    engine = session.engine_for(database_url)
    with engine.connect() as connection:
        current = alembic.migration.MigrationContext.configure(connection).get_current_revision()
    engine.dispose()
    if current != _head_revision(database_url):
        migrate.upgrade(database_url)


@functools.cache
def _head_revision(database_url: str) -> str | None:
    return alembic.script.ScriptDirectory.from_config(migrate.alembic_config(database_url)).get_current_head()


def _empty_every_table(database_url: str) -> None:
    # DELETE is several times faster than TRUNCATE on tables this small (TRUNCATE swaps every table's files).
    # `replica` skips the foreign-key triggers, so tables empty in any order despite the cards/chats cycle; identity
    # columns restart so ids stay as predictable as after a fresh migration.
    engine = session.engine_for(database_url)
    with engine.begin() as connection:
        connection.execute(sqlalchemy.text("SET LOCAL session_replication_role = replica"))
        for table in models.Base.metadata.tables:
            connection.execute(sqlalchemy.text(f"DELETE FROM {table}"))
        for table, column in _identity_columns(connection):
            connection.execute(
                sqlalchemy.text("SELECT setval(pg_get_serial_sequence(:table, :column), 1, false)"),
                {"table": table, "column": column},
            )
    engine.dispose()


def _identity_columns(connection: sqlalchemy.Connection) -> list[tuple[str, str]]:
    rows = connection.execute(
        sqlalchemy.text(
            "SELECT table_name, column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND is_identity = 'YES'"
        )
    )
    return [(row.table_name, row.column_name) for row in rows]
