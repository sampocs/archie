"""Environment-sourced configuration via pydantic settings.

Everything deployment-specific — the database URL, which emails belong to the owner, the Apple
audience — is read from the environment only, never hardcoded. A local `.env` file (see
`.env.example`) is loaded if present, purely as a developer convenience.
"""

from __future__ import annotations

import datetime
import zoneinfo
from enum import StrEnum

from pydantic_settings import BaseSettings, SettingsConfigDict

# Env var holding the Postgres connection URL (local Docker in development, Railway's in prod).
DATABASE_URL_ENV = "DATABASE_URL"
OWNER_EMAILS_ENV = "OWNER_EMAILS"
APPLE_AUDIENCE_ENV = "APPLE_AUDIENCE"
ARCHIE_ENV_ENV = "ARCHIE_ENV"
ANTHROPIC_API_KEY_ENV = "ANTHROPIC_API_KEY"
GROQ_API_KEY_ENV = "GROQ_API_KEY"
OPENAI_API_KEY_ENV = "OPENAI_API_KEY"
SUPADATA_API_KEY_ENV = "SUPADATA_API_KEY"
INGEST_SECRET_ENV = "INGEST_SECRET"
INGEST_EMAIL_DOMAIN_ENV = "INGEST_EMAIL_DOMAIN"
QUERY_SECRET_ENV = "QUERY_SECRET"
CALL_ARCHIE_DB_PASSWORD_ENV = "CALL_ARCHIE_DB_PASSWORD"

# Newsletters arrive in an early-morning burst plus a few stragglers by mid-afternoon, so the brief is rewritten at
# set local times rather than after every arrival; each rewrite re-reads the whole inbox, so fewer runs cost less.
BRIEF_REWRITE_TIMEZONE = zoneinfo.ZoneInfo("America/Chicago")
BRIEF_REWRITE_TIMES = (datetime.time(hour=9), datetime.time(hour=15))


class ConfigError(RuntimeError):
    """Raised when required environment configuration is missing or invalid."""


class ArchieEnv(StrEnum):
    """Which deployment this process runs as; test-only routes need `DEV` or `TEST` set explicitly."""

    PROD = "prod"
    DEV = "dev"
    TEST = "test"


class Settings(BaseSettings):
    """Environment-sourced settings; field names map to their upper-cased env vars.

    All fields are optional here so importing/constructing never fails; each caller validates
    only the subset it needs through a `require_*` accessor with a clear error.
    """

    model_config = SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)

    database_url: str | None = None
    owner_emails: str | None = None
    apple_audience: str | None = None
    archie_env: str | None = None
    anthropic_api_key: str | None = None
    groq_api_key: str | None = None
    openai_api_key: str | None = None
    supadata_api_key: str | None = None
    ingest_secret: str | None = None
    ingest_email_domain: str | None = None
    query_secret: str | None = None
    call_archie_db_password: str | None = None

    def require_database_url(self) -> str:
        """Return the Postgres URL, raising a clear error if it is missing."""
        database_url = self.database_url
        if not database_url:
            raise ConfigError(f"Missing Postgres configuration: {DATABASE_URL_ENV} (see .env.example).")
        return database_url

    def require_apple_audience(self) -> str:
        """Return the audience Apple identity tokens must carry, raising a clear error if it is missing."""
        apple_audience = self.apple_audience
        if not apple_audience:
            raise ConfigError(f"Missing Apple configuration: {APPLE_AUDIENCE_ENV} (see .env.example).")
        return apple_audience

    def require_anthropic_api_key(self) -> str:
        """Return the Anthropic API key, raising a clear error if it is missing."""
        anthropic_api_key = self.anthropic_api_key
        if not anthropic_api_key:
            raise ConfigError(f"Missing Anthropic configuration: {ANTHROPIC_API_KEY_ENV} (see .env.example).")
        return anthropic_api_key

    def owner_email_set(self) -> frozenset[str]:
        """The owner's emails, trimmed and lower-cased; empty when `OWNER_EMAILS` is unset.

        An empty set is a valid configuration, not an error: nobody gets the owner's API keys.
        """
        if not self.owner_emails:
            return frozenset()
        return frozenset(email.strip().lower() for email in self.owner_emails.split(",") if email.strip())

    def env(self) -> ArchieEnv:
        """The deployment this process runs as, defaulting to `DEV` when `ARCHIE_ENV` is unset."""
        if not self.archie_env:
            return ArchieEnv.DEV

        normalized = self.archie_env.strip().lower()
        if normalized not in ArchieEnv:
            raise ConfigError(f"{ARCHIE_ENV_ENV} must be one of {', '.join(ArchieEnv)}, not {self.archie_env!r}.")
        return ArchieEnv(normalized)

    def brief_rewrite_delay(self, *, now: datetime.datetime | None = None) -> datetime.timedelta:
        """How long a newsletter's arrival waits before the brief is rewritten; none outside `PROD`.

        In `PROD` it waits for the next of `BRIEF_REWRITE_TIMES` in `BRIEF_REWRITE_TIMEZONE`. `now` must be aware of
        its timezone.
        """
        if self.env() != ArchieEnv.PROD:
            return datetime.timedelta(0)

        # UTC, so the subtraction counts real elapsed time across a daylight-saving change.
        current = (now or datetime.datetime.now(tz=datetime.UTC)).astimezone(datetime.UTC)
        return _next_brief_rewrite(after=current) - current


def _next_brief_rewrite(*, after: datetime.datetime) -> datetime.datetime:
    """The first of `BRIEF_REWRITE_TIMES` strictly after `after`, today or tomorrow in local time."""
    local_day = after.astimezone(BRIEF_REWRITE_TIMEZONE).date()
    candidates = [
        datetime.datetime.combine(day, slot, tzinfo=BRIEF_REWRITE_TIMEZONE)
        for day in (local_day, local_day + datetime.timedelta(days=1))
        for slot in BRIEF_REWRITE_TIMES
    ]
    return next(candidate for candidate in candidates if candidate > after)


def get_settings() -> Settings:
    """Build a `Settings` instance from the current environment (and `.env` if present)."""
    return Settings()
