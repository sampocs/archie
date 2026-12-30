"""The rules for when Sam is done talking and what counts as an interruption."""

import asyncio
import dataclasses
import re
from typing import Any

from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    Frame,
    InterimTranscriptionFrame,
    TranscriptionFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.metrics.metrics import MetricsData, TurnMetricsData
from pipecat.turns.user_start.base_user_turn_start_strategy import BaseUserTurnStartStrategy
from pipecat.turns.user_stop import TurnAnalyzerUserTurnStopStrategy

from call_archie import events


@dataclasses.dataclass(frozen=True)
class TurnRules:
    """The numbers to tune. VAD calls silence after `vad_stop_secs`."""

    vad_stop_secs: float = 0.2
    sure_score: float = 0.8
    hold_secs: float = 0.5
    # Below the model's 0.5 cut-off, Smart Turn waits for this much silence in total.
    unsure_silence_secs: float = 2.0
    # How long Archie stays quiet after "cut off" or "thinking" before saying it's listening.
    incomplete_wait_secs: float = 4.0


# Sounds that don't stop Archie mid-sentence. "got it" is covered by its two words.
ACKNOWLEDGEMENTS = frozenset(
    {"yeah", "yep", "mm", "hmm", "mm-hm", "mhm", "mhmm", "mm-hmm", "uh-huh", "okay", "ok", "right", "got", "it"}
)
# Deepgram's final transcript can trail the end of a sound by this much.
_NO_WORDS_AFTER_SECS = 1.5


def is_only_acknowledgement(text: str) -> bool:
    """Whether `text` holds nothing but listening noises."""
    words = re.findall(r"[\w'-]+", text.lower())
    return all(word in ACKNOWLEDGEMENTS for word in words)


class RealWordsStartStrategy(BaseUserTurnStartStrategy):
    """Starts Sam's turn. While Archie is busy, only a real word does, so noise never cuts it off."""

    def __init__(self, call_events: events.Events, **kwargs: Any) -> None:
        """Start with Archie quiet."""
        super().__init__(**kwargs)
        self._events = call_events
        # Archie is busy from the end of Sam's turn until it stops speaking.
        self._busy = False
        self._heard_words = False
        self._no_words_task: asyncio.Task | None = None

    async def handle_user_turn_stopped(self) -> None:
        """Archie is now working on a reply."""
        self._busy = True

    async def process_frame(self, frame: Frame) -> None:
        """Decide whether this frame starts Sam's turn."""
        if isinstance(frame, BotStartedSpeakingFrame):
            self._busy = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._busy = False
        elif isinstance(frame, VADUserStartedSpeakingFrame):
            self._heard_words = False
            if not self._busy:
                await self.report_user_turn_started()
        elif isinstance(frame, VADUserStoppedSpeakingFrame) and self._busy and not self._heard_words:
            self._no_words_task = self.task_manager.create_task(self._report_no_words(), f"{self}::no_words")
        elif isinstance(frame, (TranscriptionFrame, InterimTranscriptionFrame)):
            await self._handle_words(frame)

    async def cleanup(self) -> None:
        """Drop the pending no-words report."""
        await super().cleanup()
        if self._no_words_task and not self._no_words_task.done():
            await self.task_manager.cancel_task(self._no_words_task)

    async def _handle_words(self, frame: TranscriptionFrame | InterimTranscriptionFrame) -> None:
        if not frame.text.strip():
            return

        self._heard_words = True
        if not self._busy or not is_only_acknowledgement(frame.text):
            await self.report_user_turn_started()
            return

        if isinstance(frame, TranscriptionFrame):
            self._events.emit(events.Kind.IGNORED, text=frame.text)
        await self.trigger_reset_aggregation()

    async def _report_no_words(self) -> None:
        await asyncio.sleep(_NO_WORDS_AFTER_SECS)
        if not self._heard_words:
            self._events.emit(events.Kind.IGNORED, text="")


class HoldingTurnStopStrategy(TurnAnalyzerUserTurnStopStrategy):
    """Smart Turn, plus a short extra wait when it is only fairly sure Sam has finished.

    Pipecat fixes the model's cut-off at 0.5, so the 0.5 to 0.8 band is handled here.
    """

    def __init__(self, *, rules: TurnRules, call_events: events.Events, **kwargs: Any) -> None:
        """Wrap a turn analyzer with the hold rule."""
        super().__init__(**kwargs)
        self._rules = rules
        self._events = call_events
        self._hold_task: asyncio.Task | None = None

    async def report_user_turn_stopped(self, **kwargs: Any) -> None:
        """Say Sam is done, unless the hold is still running."""
        if self._hold_task:
            return
        await super().report_user_turn_stopped(**kwargs)

    async def cleanup(self) -> None:
        """Cancel the hold along with the rest."""
        await self._cancel_hold()
        await super().cleanup()

    async def _handle_prediction_result(self, result: MetricsData | None) -> None:
        await super()._handle_prediction_result(result)
        if not isinstance(result, TurnMetricsData):
            return

        self._events.emit(events.Kind.TURN_SCORE, score=round(result.probability, 3))
        if result.is_complete and result.probability < self._rules.sure_score:
            await self._cancel_hold()
            self._events.emit(events.Kind.HOLD, secs=self._rules.hold_secs)
            self._hold_task = self.task_manager.create_task(self._hold(), f"{self}::hold")

    async def _discard_pending_end_of_turn(self) -> None:
        # Runs when Sam speaks again and at turn boundaries: either way the hold is stale.
        await self._cancel_hold()
        await super()._discard_pending_end_of_turn()

    async def _hold(self) -> None:
        await asyncio.sleep(self._rules.hold_secs)
        self._hold_task = None
        await self._maybe_report_user_turn_stopped()

    async def _cancel_hold(self) -> None:
        if self._hold_task:
            task, self._hold_task = self._hold_task, None
            await self.task_manager.cancel_task(task)
