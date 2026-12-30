"""The rules for when the user is done talking and what counts as an interruption."""

import asyncio
import dataclasses
import re
from collections.abc import Awaitable, Callable
from typing import Any

from pipecat.audio.turn.base_turn_analyzer import BaseTurnAnalyzer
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
from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregator
from pipecat.turns.user_start.base_user_turn_start_strategy import BaseUserTurnStartStrategy
from pipecat.turns.user_stop import LLMTurnCompletionUserTurnStopStrategy, TurnAnalyzerUserTurnStopStrategy
from pipecat.turns.user_turn_completion import UserTurnCompletionConfig
from pipecat.turns.user_turn_strategies import UserTurnStrategies

from call_archie import events, prompts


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


# Sounds that don't stop Archie mid-sentence, alone or strung together.
ACKNOWLEDGEMENTS = frozenset(
    {"yeah", "yep", "mm", "hmm", "mm-hm", "mhm", "mhmm", "mm-hmm", "uh-huh", "okay", "ok", "right"}
    | {"oh", "sure", "cool", "nice", "wow", "interesting", "gotcha"}
)
# Ones that are only listening noises as a whole: "see" or "sense" alone is a real word.
ACKNOWLEDGING_PHRASES = (("i", "see"), ("got", "it"), ("makes", "sense"), ("that", "makes", "sense"))
# Deepgram's final transcript can trail the end of a sound by this much.
_NO_WORDS_AFTER_SECS = 1.5


def is_only_acknowledgement(text: str, *, unfinished: bool = False) -> bool:
    """Whether `text` holds nothing but listening noises.

    An `unfinished` (interim) transcript may end partway through a phrase: "I" could still become "I see".
    """
    words = re.findall(r"[\w'-]+", text.lower())
    # A hum can come back spelled out letter by letter ("M m h m").
    if re.fullmatch(r"[mh-]+", "".join(words)):
        return True
    while words:
        length = _acknowledgement_length(words, unfinished=unfinished)
        if not length:
            return False
        words = words[length:]
    return True


def _acknowledgement_length(words: list[str], *, unfinished: bool) -> int:
    """How many of the leading words are one acknowledgement, or 0."""
    for phrase in ACKNOWLEDGING_PHRASES:
        head = tuple(words[: len(phrase)])
        if head == phrase or (unfinished and head == phrase[: len(words)]):
            return len(head)
    return 1 if words[0] in ACKNOWLEDGEMENTS else 0


async def _not_thinking(speaking: bool) -> bool:
    return False


class RealWordsStartStrategy(BaseUserTurnStartStrategy):
    """Starts the user's turn. While Archie is busy, only a real word does, so noise never cuts it off."""

    def __init__(self, call_events: events.Events, **kwargs: Any) -> None:
        """Start with Archie quiet."""
        super().__init__(**kwargs)
        self._events = call_events
        # Archie is busy from the end of the user's turn until it stops speaking.
        self._busy = False
        # Set by `only_words_interrupt`: drops the reply being worked on, if there is one.
        self.drop_pending_reply: Callable[[bool], Awaitable[bool]] = _not_thinking
        self.is_thinking: Callable[[], bool] = lambda: False
        # A reply or lookup nobody's turn asked for, like the radio's next story. Set by the call.
        self.is_working: Callable[[], bool] = lambda: False
        self._speaking = False
        self._turn_has_words = False
        self._heard_words = False
        self._no_words_task: asyncio.Task | None = None

    async def handle_user_turn_stopped(self) -> None:
        """Archie is now working on a reply, unless the turn was only a noise."""
        self._busy = self._turn_has_words
        self._turn_has_words = False

    async def process_frame(self, frame: Frame) -> None:
        """Decide whether this frame starts the user's turn."""
        if isinstance(frame, BotStartedSpeakingFrame):
            self._busy = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._busy = False
        elif isinstance(frame, VADUserStartedSpeakingFrame):
            self._speaking = True
            self._heard_words = False
            if not (self._busy or self.is_working()):
                await self.report_user_turn_started()
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            self._speaking = False
            if (self._busy or self.is_working()) and not self._heard_words:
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
        if not (self._busy or self.is_thinking() or self.is_working()) or not is_only_acknowledgement(
            frame.text, unfinished=isinstance(frame, InterimTranscriptionFrame)
        ):
            self._turn_has_words = True
            await self.drop_pending_reply(self._speaking)
            await self.report_user_turn_started()
            return

        if isinstance(frame, TranscriptionFrame):
            self._events.emit(events.Kind.IGNORED, text=frame.text)
        await self.trigger_reset_aggregation()

    async def _report_no_words(self) -> None:
        await asyncio.sleep(_NO_WORDS_AFTER_SECS)
        if not self._heard_words:
            self._events.emit(events.Kind.IGNORED, text="")


class WordsOnlyGate(LLMTurnCompletionUserTurnStopStrategy):
    """Pipecat's ●/◐/○ gate, except that a sound with no words doesn't cancel what it is waiting for."""

    async def _handle_user_started_speaking(self) -> None:
        """Leave the pending reply and re-prompt alone: it may be a cough."""

    async def words_heard(self) -> None:
        """The user really is speaking again."""
        await super()._handle_user_started_speaking()


def only_words_interrupt(aggregator: LLMUserAggregator, strategies: UserTurnStrategies) -> None:
    """Make a reply that is being thought about wait for real words before it is dropped.

    Pipecat drops it on any voice activity, and offers no setting for that, so this wraps the turn
    controller's private handler. The version is pinned and tests/test_turns.py covers it.
    """
    [start], gate = strategies.start, strategies.stop[-1]
    controller = aggregator._user_turn_controller
    speech_started = controller._handle_speech_started

    def is_thinking() -> bool:
        return controller._user_turn and controller._user_turn_inference_triggered

    async def from_sound() -> None:
        if not is_thinking():
            await speech_started()

    async def from_words(speaking: bool) -> bool:
        if not is_thinking():
            return False

        await gate.words_heard()
        await speech_started()
        # The words can arrive after VAD has gone quiet again, and a turn can't end while "speaking".
        controller._user_speaking = speaking
        return True

    # By default Pipecat asks the user to repeat after any turn with no words, which makes a cough get an answer.
    aggregator._params.empty_user_turn = None
    controller._handle_speech_started = from_sound
    start.is_thinking = is_thinking
    start.drop_pending_reply = from_words


class HoldingTurnStopStrategy(TurnAnalyzerUserTurnStopStrategy):
    """Smart Turn, plus a short extra wait when it is only fairly sure the user has finished.

    Pipecat fixes the model's cut-off at 0.5, so the 0.5 to 0.8 band is handled here.
    """

    def __init__(self, *, rules: TurnRules, call_events: events.Events, **kwargs: Any) -> None:
        """Wrap a turn analyzer with the hold rule."""
        super().__init__(**kwargs)
        self._rules = rules
        self._events = call_events
        self._hold_task: asyncio.Task | None = None

    async def report_user_turn_stopped(self, **kwargs: Any) -> None:
        """Say the user is done, unless the hold is still running."""
        if self._hold_task:
            return
        await super().report_user_turn_stopped(**kwargs)

    async def handle_user_turn_started(self) -> None:
        """Keep what Smart Turn concluded when the turn starts late.

        While Archie is busy a turn starts from a transcript, which can arrive after the user has gone
        quiet. Resetting then would lose the score and end the turn with no wait at all.
        """
        if self._vad_stopped and not self._vad_user_speaking:
            return
        await super().handle_user_turn_started()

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
        # Runs when the user speaks again and at turn boundaries: either way the hold is stale.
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


def strategies(*, analyzer: BaseTurnAnalyzer, rules: TurnRules, call_events: events.Events) -> UserTurnStrategies:
    """When the user's turn starts and ends. Pass the result to `only_words_interrupt` too."""
    completion = UserTurnCompletionConfig(
        incomplete_short_timeout=rules.incomplete_wait_secs,
        incomplete_long_timeout=rules.incomplete_wait_secs,
        incomplete_short_prompt=prompts.SHORT_PROMPT,
        incomplete_long_prompt=prompts.SHORT_PROMPT,
    )
    return UserTurnStrategies(
        start=[RealWordsStartStrategy(call_events)],
        stop=[
            HoldingTurnStopStrategy(turn_analyzer=analyzer, rules=rules, call_events=call_events),
            WordsOnlyGate(config=completion),
        ],
    )
