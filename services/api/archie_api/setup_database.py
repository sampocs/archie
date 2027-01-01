"""`archie-setup-database`: the deploy step before the server starts. Migrates and sets up the read-only accounts.

Railway runs it once per deploy. A failed migration exits non-zero, so the deploy stops and the old version keeps
running; a failed account is only logged.
"""

from __future__ import annotations

import psycopg
from archie_db import migrate, read_role
from archie_shared import config, logging

_logger = logging.get_logger(logging.LoggerName.API, "setup_database")


def main() -> None:
    """Bring the schema up to date, then the accounts, which grant on its tables."""
    logging.configure()
    database_url = config.get_settings().require_database_url()
    migrate.upgrade(database_url)
    _ensure_read_role(database_url)
    _ensure_call_archie_role(database_url)


def _ensure_read_role(database_url: str) -> None:
    """Set up the account `POST /query` reads through when `QUERY_SECRET` is set; a failure is logged, never raised."""
    query_secret = config.get_settings().query_secret
    if not query_secret:
        return

    try:
        read_role.ensure_role(database_url, query_secret=query_secret)
    except psycopg.Error:
        # Only agents use it, so it must never block a deploy.
        _logger.exception("Could not set up the read-only database account; carrying on")
        return

    _logger.info("Read-only database account is ready")


def _ensure_call_archie_role(database_url: str) -> None:
    """Set up Call Archie's read-only account when its password is set; a failure is logged, never raised."""
    password = config.get_settings().call_archie_db_password
    if not password:
        return

    try:
        read_role.ensure_call_archie_role(database_url, password=password)
    except psycopg.Error:
        # Only the voice service uses it, so it must never block a deploy.
        _logger.exception("Could not set up Call Archie's database account; carrying on")
        return

    _logger.info("Call Archie's database account is ready")


if __name__ == "__main__":
    main()
