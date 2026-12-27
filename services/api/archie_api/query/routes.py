"""`POST /query`: an agent sends one SQL query and gets its rows back, read through a Postgres account that can't write.

Cloud agents can only make HTTPS requests, so they can't open a database connection themselves.
"""

from __future__ import annotations

import hmac
import logging
import time
from typing import Annotated, Any

import fastapi
import psycopg
import pydantic_core
from archie_db import read_role
from archie_shared import config

MAX_SECONDS = 10.0
MAX_ROWS = 1000
# Past this the answer is cut short: a thousand rows of article text would otherwise be held in memory at once.
MAX_RESPONSE_BYTES = 2 * 1024 * 1024

_CURSOR_NAME = "agent_query"
# Few, because a whole fetch is in memory before its size is known.
_ROWS_PER_FETCH = 10
_LOGGED_SQL_LENGTH = 500

logger = logging.getLogger(__name__)
router = fastapi.APIRouter(tags=["query"])


def require_query_secret(x_query_secret: Annotated[str | None, fastapi.Header()] = None) -> str:
    """The shared secret, or 401 unless it matches; an unset `QUERY_SECRET` rejects everything."""
    expected = config.get_settings().query_secret
    if not expected or not x_query_secret or not hmac.compare_digest(x_query_secret.encode(), expected.encode()):
        raise fastapi.HTTPException(fastapi.status.HTTP_401_UNAUTHORIZED, detail="invalid or missing query secret")
    return expected


async def sql_body(request: fastapi.Request, _: Annotated[str, fastapi.Depends(require_query_secret)]) -> bytes:
    """The raw request body, read only once the secret has matched."""
    return await request.body()


@router.post("/query")
def run_query(
    query_secret: Annotated[str, fastapi.Depends(require_query_secret)],
    body: Annotated[bytes, fastapi.Depends(sql_body)],
) -> fastapi.Response:
    """Run the one SELECT in the body; `truncated` says whether rows were left out."""
    query = body.decode(errors="replace").strip()
    if not query:
        raise fastapi.HTTPException(fastapi.status.HTTP_400_BAD_REQUEST, detail="send one SQL query as the body")
    logger.info("Agent query: %s", query[:_LOGGED_SQL_LENGTH])

    database_url = config.get_settings().require_database_url()
    try:
        connection = read_role.connect(database_url, query_secret=query_secret)
    except psycopg.OperationalError as error:
        logger.exception("Could not connect as the read-only account")
        raise fastapi.HTTPException(
            fastapi.status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="could not connect as the read-only account: too many queries at once, or it isn't set up",
        ) from error

    with connection:
        try:
            result = _read(connection, query=query)
        except psycopg.Error as error:
            # The agent wrote the SQL, so Postgres's own message is what it needs to fix it.
            raise fastapi.HTTPException(fastapi.status.HTTP_400_BAD_REQUEST, detail=str(error)) from error
    return fastapi.Response(content=result, media_type="application/json")


def _read(connection: psycopg.Connection, *, query: str) -> bytes:
    """The query's columns and rows as JSON, stopping at the row, size and time limits."""
    deadline = time.monotonic() + MAX_SECONDS
    rows: list[bytes] = []
    size = 0
    truncated = False

    # A named cursor makes this `DECLARE ... CURSOR FOR <query>`, which Postgres accepts only for one plain read.
    with connection.cursor(name=_CURSOR_NAME) as cursor:
        _limit_next_statement(connection, deadline=deadline)
        cursor.execute(query.encode())
        columns = [column.name for column in cursor.description or []]

        while not truncated:
            _limit_next_statement(connection, deadline=deadline)
            batch = cursor.fetchmany(_ROWS_PER_FETCH)
            if not batch:
                break
            for row in batch:
                encoded = _to_json(row)
                size += len(encoded)
                if len(rows) == MAX_ROWS or size > MAX_RESPONSE_BYTES:
                    truncated = True
                    break
                rows.append(encoded)

    return b'{"columns":%b,"rows":[%b],"truncated":%b}' % (_to_json(columns), b",".join(rows), _to_json(truncated))


def _limit_next_statement(connection: psycopg.Connection, *, deadline: float) -> None:
    """Give the next statement only the time left; set before each one because a query can change the setting itself."""
    # At least 1 ms: Postgres reads 0 as no limit.
    milliseconds = max(1, int((deadline - time.monotonic()) * 1000))
    connection.execute("SELECT set_config('statement_timeout', %s, true)", [str(milliseconds)])


def _to_json(value: Any) -> bytes:
    return pydantic_core.to_json(value, inf_nan_mode="strings", bytes_mode="base64", fallback=str)
