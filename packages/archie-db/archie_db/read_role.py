"""The Postgres accounts that can only read.

The one behind `POST /query` can read every table except `sessions`. Its password is derived from `QUERY_SECRET`, so one
variable turns the feature on, and changing it changes both.

Call Archie's (the voice service) can read only what a call needs: the brief, newsletters, the library's passages and
the owner's id. Its password is `CALL_ARCHIE_DB_PASSWORD`, which its connection URL holds too.
"""

from __future__ import annotations

import hashlib
import hmac

import psycopg
import sqlalchemy
from psycopg import sql

from archie_db import models, session

# A sort or join that spills to disk shares the live database's volume. Unlike a timeout, a query can't lift this limit.
_TEMP_FILE_LIMIT = "256MB"
_ROLE_SUFFIX = "_reader"
_CONNECTION_LIMIT = 5
# Who is signed in is never worth reading, even though only key hashes are stored.
_HIDDEN_TABLES = (models.Session.__tablename__,)

CALL_ARCHIE_ROLE_SUFFIX = "_call_archie"
_CALL_ARCHIE_TABLES = tuple(
    model.__tablename__
    for model in (
        models.Brief,
        models.Source,
        models.SourceArtifact,
        models.Chunk,
        models.Topic,
        models.TopicPrimer,
        models.Take,
    )
)
# All it needs of an account is finding the owner's.
_CALL_ARCHIE_USER_COLUMNS = (models.User.id.key, models.User.email.key)


def ensure_role(database_url: str, *, query_secret: str) -> None:
    """Create or refresh the read-only account; run after every migration so new tables are readable."""
    reader = _reader_url(database_url, query_secret=query_secret)
    assert reader.username is not None and isinstance(reader.password, str)  # set by `_reader_url`
    role = sql.Identifier(reader.username)

    with psycopg.connect(_conninfo(session.normalize_url(database_url))) as connection:
        _ensure_login(connection, name=reader.username, password=reader.password)
        limit = sql.SQL("ALTER ROLE {} SET temp_file_limit = {}").format(role, sql.Literal(_TEMP_FILE_LIMIT))
        connection.execute(limit)

        connection.execute(sql.SQL("GRANT SELECT ON ALL TABLES IN SCHEMA public TO {}").format(role))
        for table in _HIDDEN_TABLES:
            connection.execute(sql.SQL("REVOKE ALL ON {} FROM {}").format(sql.Identifier(table), role))


def ensure_call_archie_role(database_url: str, *, password: str) -> None:
    """Create or refresh Call Archie's read-only account; run after every migration."""
    name = f"{sqlalchemy.engine.make_url(session.normalize_url(database_url)).database}{CALL_ARCHIE_ROLE_SUFFIX}"
    role = sql.Identifier(name)

    with psycopg.connect(_conninfo(session.normalize_url(database_url))) as connection:
        _ensure_login(connection, name=name, password=password)

        tables = sql.SQL(", ").join(sql.Identifier(table) for table in _CALL_ARCHIE_TABLES)
        connection.execute(sql.SQL("GRANT SELECT ON {} TO {}").format(tables, role))
        columns = sql.SQL(", ").join(sql.Identifier(column) for column in _CALL_ARCHIE_USER_COLUMNS)
        users = sql.Identifier(models.User.__tablename__)
        connection.execute(sql.SQL("GRANT SELECT ({}) ON {} TO {}").format(columns, users, role))


def connect(database_url: str, *, query_secret: str) -> psycopg.Connection:
    """A fresh connection signed in as the read-only account; never pooled, so no query's settings outlive it."""
    return psycopg.connect(_conninfo(_reader_url(database_url, query_secret=query_secret)))


def _reader_url(database_url: str, *, query_secret: str) -> sqlalchemy.engine.URL:
    # Roles belong to the whole Postgres server, so the name carries the database's: worktrees and parallel test
    # workers share one server and must not change each other's account.
    url = sqlalchemy.engine.make_url(session.normalize_url(database_url))
    role_name = f"{url.database}{_ROLE_SUFFIX}"
    password = hmac.new(query_secret.encode(), role_name.encode(), hashlib.sha256).hexdigest()
    return url.set(username=role_name, password=password)


def _ensure_login(connection: psycopg.Connection, *, name: str, password: str) -> None:
    """A role that can sign in and read nothing yet, with whatever it could read before taken away."""
    role = sql.Identifier(name)
    exists = connection.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", [name]).fetchone()
    if exists is None:
        connection.execute(sql.SQL("CREATE ROLE {}").format(role))

    # Hashed here so the password itself never appears in a statement Postgres might log.
    password_hash = connection.pgconn.encrypt_password(password.encode(), name.encode(), b"scram-sha-256")
    # The grants are what make it read-only; the read-only default is a second guard a query can't rely on.
    connection.execute(
        sql.SQL(
            "ALTER ROLE {} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS "
            "CONNECTION LIMIT {} PASSWORD {}"
        ).format(role, sql.Literal(_CONNECTION_LIMIT), sql.Literal(password_hash.decode()))
    )
    connection.execute(sql.SQL("ALTER ROLE {} SET default_transaction_read_only = on").format(role))

    connection.execute(sql.SQL("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {}").format(role))
    connection.execute(sql.SQL("GRANT USAGE ON SCHEMA public TO {}").format(role))


def _conninfo(url: sqlalchemy.engine.URL | str) -> str:
    """The URL as libpq takes it, without SQLAlchemy's driver name."""
    return sqlalchemy.engine.make_url(url).set(drivername="postgresql").render_as_string(hide_password=False)
