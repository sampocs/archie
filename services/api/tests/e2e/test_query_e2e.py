"""`POST /query` through the real API and a real read-only Postgres account."""

from __future__ import annotations

import httpx
import psycopg
import pytest
from archie_api.query import routes
from archie_db import read_role
from archie_shared import config
from archie_testing.harness import LiveStack

pytestmark = pytest.mark.postgres

QUERY_SECRET = "test-query-secret"
OWNER_EMAIL = "owner@example.com"


@pytest.fixture
def stack(live_stack: LiveStack, monkeypatch: pytest.MonkeyPatch) -> LiveStack:
    """A live stack with the read-only account set up and one user to read."""
    monkeypatch.setenv(config.QUERY_SECRET_ENV, QUERY_SECRET)
    read_role.ensure_role(live_stack.database_url, query_secret=QUERY_SECRET)
    live_stack.sign_in(email=OWNER_EMAIL)
    return live_stack


def test_a_query_returns_its_columns_and_rows(stack: LiveStack) -> None:
    """Dates, decimals, nulls and non-finite numbers all survive the trip as JSON."""
    response = _query(
        stack,
        "SELECT email, topics_chosen_at, date '2026-01-02' AS day, 1.50 AS price, 'NaN'::float8 AS odd FROM users;",
    )

    assert response.status_code == httpx.codes.OK, response.text
    assert response.json() == {
        "columns": ["email", "topics_chosen_at", "day", "price", "odd"],
        "rows": [[OWNER_EMAIL, None, "2026-01-02", "1.50", "NaN"]],
        "truncated": False,
    }


@pytest.mark.parametrize("secret", [None, "wrong", ""])
def test_a_wrong_or_missing_secret_is_refused(stack: LiveStack, secret: str | None) -> None:
    """Without the secret nothing runs."""
    headers = {} if secret is None else {"X-Query-Secret": secret}
    assert stack.client.post("/query", content="SELECT 1", headers=headers).status_code == httpx.codes.UNAUTHORIZED


def test_an_unset_secret_turns_the_endpoint_off(stack: LiveStack, monkeypatch: pytest.MonkeyPatch) -> None:
    """A deployment that never set `QUERY_SECRET` has no way in, not even an empty secret."""
    monkeypatch.delenv(config.QUERY_SECRET_ENV)
    assert _query(stack, "SELECT 1").status_code == httpx.codes.UNAUTHORIZED
    assert _query(stack, "SELECT 1", secret="").status_code == httpx.codes.UNAUTHORIZED


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE users SET email = 'changed'",
        "WITH gone AS (DELETE FROM users RETURNING id) SELECT * FROM gone",
        "SELECT 1; UPDATE users SET email = 'changed'",
        "SELECT 1; COMMIT; DELETE FROM users",
        "SELECT nextval('change_seq')",
        "SELECT key_hash FROM sessions",
        "SELECT rolpassword FROM pg_authid",
        "SELECT pg_read_file('/etc/passwd')",
        "SELECT * FROM no_such_table",
    ],
)
def test_writes_and_hidden_data_are_refused(stack: LiveStack, sql: str) -> None:
    """Each gets a 400 carrying Postgres's reason, and the data is untouched."""
    response = _query(stack, sql)

    assert response.status_code == httpx.codes.BAD_REQUEST, response.text
    assert response.json()["detail"]
    assert _query(stack, "SELECT email FROM users").json()["rows"] == [[OWNER_EMAIL]]


def test_the_account_itself_cannot_write(stack: LiveStack) -> None:
    """The grants hold on their own, with the endpoint's cursor and the read-only default out of the way."""
    with read_role.connect(stack.database_url, query_secret=QUERY_SECRET) as connection:
        connection.read_only = False
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute("UPDATE users SET email = 'changed'")
        connection.rollback()
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute("CREATE TABLE public.mine (id int)")


def test_long_answers_are_cut_and_say_so(stack: LiveStack) -> None:
    """Exactly the limit is a whole answer; one more row, or too many bytes, is a truncated one."""
    whole = _query(stack, f"SELECT generate_series(1, {routes.MAX_ROWS})").json()
    assert (len(whole["rows"]), whole["truncated"]) == (routes.MAX_ROWS, False)

    cut = _query(stack, f"SELECT generate_series(1, {routes.MAX_ROWS + 1})").json()
    assert (len(cut["rows"]), cut["truncated"]) == (routes.MAX_ROWS, True)

    heavy = _query(stack, "SELECT repeat('x', 1024 * 1024) FROM generate_series(1, 5)").json()
    assert (len(heavy["rows"]), heavy["truncated"]) == (1, True)


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT pg_sleep(30)",
        # Turns its own limit off in the first rows, then sleeps in later ones.
        "SELECT CASE WHEN n = 1 THEN set_config('statement_timeout', '0', false) END, "
        "CASE WHEN n > 50 THEN pg_sleep(30) END FROM generate_series(1, 100) AS n",
    ],
)
def test_a_slow_query_is_stopped(stack: LiveStack, monkeypatch: pytest.MonkeyPatch, sql: str) -> None:
    """The time limit covers the whole read, whatever the query does to its settings, and the agent is told why."""
    monkeypatch.setattr(routes, "MAX_SECONDS", 1.0)

    response = _query(stack, sql)

    assert response.status_code == httpx.codes.BAD_REQUEST
    assert "statement timeout" in response.json()["detail"]


def test_a_query_cannot_fill_the_disk(stack: LiveStack) -> None:
    """A sort too big for memory stops at the account's temporary-file limit."""
    response = _query(stack, "SELECT n FROM generate_series(1, 30000000) AS n ORDER BY n DESC")

    assert response.status_code == httpx.codes.BAD_REQUEST
    assert "temp_file_limit" in response.json()["detail"]


def test_a_new_secret_replaces_the_old_account_password(stack: LiveStack) -> None:
    """Running setup again is safe, and rotating the secret locks out the old one."""
    read_role.ensure_role(stack.database_url, query_secret="rotated-secret")

    with pytest.raises(psycopg.OperationalError):
        read_role.connect(stack.database_url, query_secret=QUERY_SECRET)
    read_role.connect(stack.database_url, query_secret="rotated-secret").close()


def _query(stack: LiveStack, sql: str, *, secret: str = QUERY_SECRET) -> httpx.Response:
    return stack.client.post("/query", content=sql, headers={"X-Query-Secret": secret}, timeout=20)
