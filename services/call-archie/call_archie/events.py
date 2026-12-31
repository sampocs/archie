"""One stream of timed events per call. It knows nothing about who reads it."""

import asyncio
import dataclasses
import time
from collections.abc import Callable
from enum import StrEnum
from typing import Any


class Kind(StrEnum):
    """Every event a call reports."""

    CALL_STARTED = "call_started"
    CALL_ENDED = "call_ended"
    VAD_SCORE = "vad_score"
    VAD_STARTED = "vad_started"
    VAD_STOPPED = "vad_stopped"
    INTERIM = "interim"
    TRANSCRIPT = "transcript"
    TURN_SCORE = "turn_score"
    HOLD = "hold"
    TURN_MARK = "turn_mark"
    LLM_STARTED = "llm_started"
    LLM_DROPPED = "llm_dropped"
    WORD = "word"
    RECORDED = "recorded"
    USER_SAID = "user_said"
    ARCHIE_SAID = "archie_said"
    NEVER_SPOKEN = "never_spoken"
    IGNORED = "ignored"
    BOT_STARTED = "bot_started"
    BOT_STOPPED = "bot_stopped"
    INTERRUPTION = "interruption"
    LATENCY = "latency"
    STORY = "story"
    STORY_HEARD = "story_heard"
    PREPARED = "prepared"
    TOOL_CALL = "tool_call"
    TOOL_RESULT = "tool_result"
    TOOL_DROPPED = "tool_dropped"
    ERROR = "error"


@dataclasses.dataclass(frozen=True)
class Event:
    """Something that happened, `t` seconds into the call."""

    t: float
    kind: Kind
    data: dict[str, Any]

    def as_message(self) -> dict[str, Any]:
        """The JSON shape sent to the page."""
        return {"type": "event", "t": self.t, "kind": self.kind.value, "data": self.data}


class Events:
    """Stamps events and hands each to every listener."""

    def __init__(self) -> None:
        """Start the call's clock. Must be made on the event loop that listeners run on."""
        self._loop = asyncio.get_running_loop()
        self._started = time.monotonic()
        self._listeners: list[Callable[[Event], None]] = []

    def listen(self, listener: Callable[[Event], None]) -> None:
        """Call `listener` for every later event."""
        self._listeners.append(listener)

    def emit(self, kind: Kind, **data: Any) -> None:
        """Report that `kind` happened now. Safe to call from any thread."""
        event = Event(t=round(time.monotonic() - self._started, 3), kind=kind, data=data)
        # The VAD model runs on its own thread, and neither SQLite nor asyncio queues can be used from there.
        self._loop.call_soon_threadsafe(self._deliver, event)

    def _deliver(self, event: Event) -> None:
        for listener in self._listeners:
            listener(event)
