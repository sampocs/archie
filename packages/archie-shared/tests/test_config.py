"""The brief rewrite waits for the next 9am or 3pm Central slot in prod, and runs at once for local and test runs."""

from __future__ import annotations

import datetime

import pytest
from archie_shared import config

CENTRAL = config.BRIEF_REWRITE_TIMEZONE


@pytest.mark.parametrize("archie_env", ["dev", "test", None])
def test_the_brief_rewrite_runs_at_once_outside_prod(archie_env: str | None) -> None:
    """An unset `ARCHIE_ENV` counts as dev."""
    settings = config.Settings(archie_env=archie_env)

    assert settings.brief_rewrite_delay() == datetime.timedelta(0)


@pytest.mark.parametrize(
    ("arrived", "rewrites"),
    [
        # The early-morning burst waits for 9am.
        (datetime.datetime(2026, 11, 24, 4, 30, tzinfo=CENTRAL), datetime.datetime(2026, 11, 24, 9, tzinfo=CENTRAL)),
        # Exactly on a slot waits for the next one, since that slot's rewrite may already be running.
        (datetime.datetime(2026, 11, 24, 9, tzinfo=CENTRAL), datetime.datetime(2026, 11, 24, 15, tzinfo=CENTRAL)),
        (datetime.datetime(2026, 11, 24, 14, 10, tzinfo=CENTRAL), datetime.datetime(2026, 11, 24, 15, tzinfo=CENTRAL)),
        # After 3pm it rolls over to tomorrow morning.
        (datetime.datetime(2026, 11, 24, 18, 0, tzinfo=CENTRAL), datetime.datetime(2026, 11, 25, 9, tzinfo=CENTRAL)),
    ],
)
def test_the_brief_rewrite_waits_for_the_next_slot_in_prod(
    arrived: datetime.datetime, rewrites: datetime.datetime
) -> None:
    """An arrival waits for the first slot strictly after it, whatever timezone the clock reports in."""
    settings = config.Settings(archie_env="prod")
    arrived_utc = arrived.astimezone(datetime.UTC)

    delay = settings.brief_rewrite_delay(now=arrived_utc)

    assert arrived_utc + delay == rewrites


def test_the_brief_rewrite_stays_at_9am_across_a_daylight_saving_change() -> None:
    """The night before spring-forward, 7pm CST to 9am CDT is 13 real hours, not 14."""
    settings = config.Settings(archie_env="prod")

    delay = settings.brief_rewrite_delay(now=datetime.datetime(2027, 3, 13, 19, 0, tzinfo=CENTRAL))

    assert delay == datetime.timedelta(hours=13)
