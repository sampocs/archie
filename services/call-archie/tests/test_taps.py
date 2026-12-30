"""Cutting a reply at the last word the user heard."""

from call_archie import taps


def test_the_unheard_part_starts_after_the_last_played_word() -> None:
    """Words already played are dropped from what was never spoken."""
    reply = "Rates held. Rates may fall  in spring."
    assert taps.unspoken(reply, "Rates held. Rates") == "may fall in spring."
    assert taps.unspoken(reply, "") == "Rates held. Rates may fall in spring."
