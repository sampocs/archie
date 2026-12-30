"""The turn rules, driven through Pipecat's real user aggregator with a stand-in Smart Turn score."""

import asyncio
import time

import pytest
from call_archie import events, turns
from pipecat.audio.turn.base_turn_analyzer import BaseTurnAnalyzer, BaseTurnParams, EndOfTurnState
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    Frame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    LLMContextFrame,
    TranscriptionFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.metrics.metrics import MetricsData, TurnMetricsData
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregator, LLMUserAggregatorParams
from pipecat.tests.utils import SleepFrame, run_test


class ScoredTurn(BaseTurnAnalyzer):
    """A Smart Turn that always gives the same score."""

    def __init__(self, score: float, state: EndOfTurnState) -> None:
        """Remember the score."""
        super().__init__(sample_rate=16_000)
        self._score = score
        self._state = state

    @property
    def speech_triggered(self) -> bool:
        """Unused."""
        return False

    @property
    def params(self) -> BaseTurnParams:
        """Unused."""
        return BaseTurnParams()

    def append_audio(self, buffer: bytes, is_speech: bool) -> EndOfTurnState:
        """Never end on a silence timeout."""
        return EndOfTurnState.INCOMPLETE

    async def analyze_end_of_turn(self) -> tuple[EndOfTurnState, MetricsData | None]:
        """The fixed verdict and score."""
        result = TurnMetricsData(processor="test", is_complete=True, probability=self._score, e2e_processing_time_ms=1)
        return self._state, result

    def clear(self) -> None:
        """Nothing buffered."""


def run_turn(
    frames: list[Frame], *, score: float = 0.95, state: EndOfTurnState = EndOfTurnState.COMPLETE
) -> tuple[list[Frame], float]:
    """Feed frames to the aggregator and return what reached the LLM side, and when the reply was asked for."""
    asked_at: list[float] = []

    async def go() -> list[Frame]:
        call_events = events.Events()
        strategies = turns.strategies(
            analyzer=ScoredTurn(score, state), rules=turns.TurnRules(), call_events=call_events
        )
        aggregator = LLMUserAggregator(LLMContext(), params=LLMUserAggregatorParams(user_turn_strategies=strategies))
        turns.only_words_interrupt(aggregator, strategies)

        push_frame = aggregator.push_frame

        async def timed_push(frame: Frame, *args: object) -> None:
            if isinstance(frame, LLMContextFrame):
                asked_at.append(time.monotonic() - started)
            await push_frame(frame, *args)

        aggregator.push_frame = timed_push
        started = time.monotonic()
        down, _ = await run_test(aggregator, frames_to_send=[*frames, SleepFrame(sleep=1.0)])
        return list(down)

    down = asyncio.run(go())
    return down, asked_at[0] if asked_at else -1.0


def said(text: str) -> list[Frame]:
    """The user says `text` and goes quiet."""
    return [
        VADUserStartedSpeakingFrame(start_secs=0.2),
        TranscriptionFrame(text, "user", "now", finalized=True),
        VADUserStoppedSpeakingFrame(stop_secs=0.2),
    ]


def test_a_sure_score_asks_right_away() -> None:
    """0.8 and up does not wait."""
    _, at = run_turn(said("why does that matter"), score=0.9)
    assert 0 <= at < 0.4


def test_a_fairly_sure_score_waits_half_a_second_more() -> None:
    """0.5 to 0.8 holds."""
    _, at = run_turn(said("why does that matter"), score=0.6)
    assert at >= 0.5


@pytest.mark.parametrize(
    ("words", "interrupts"),
    [
        ("Okay, got it.", False),
        ("M m h m.", False),
        ("I see.", False),
        ("I", False),
        ("Oh, that makes sense.", False),
        ("Okay, next.", True),
        ("I see, but why", True),
    ],
)
def test_only_real_words_interrupt(words: str, interrupts: bool) -> None:
    """An acknowledgement with more after it is a real interruption."""
    frames = [BotStartedSpeakingFrame(), SleepFrame(sleep=0.1), InterimTranscriptionFrame(words, "user", "now")]
    down, _ = run_turn(frames)
    assert any(isinstance(frame, InterruptionFrame) for frame in down) is interrupts


def test_a_noise_does_not_interrupt() -> None:
    """Sound with no words leaves Archie talking."""
    frames = [BotStartedSpeakingFrame(), SleepFrame(sleep=0.1), VADUserStartedSpeakingFrame(start_secs=0.2)]
    down, _ = run_turn(frames)
    assert not any(isinstance(frame, InterruptionFrame) for frame in down)


def interruptions(down: list[Frame]) -> int:
    """How many times the reply was cut off. Starting a turn counts once."""
    return sum(isinstance(frame, InterruptionFrame) for frame in down)


def test_a_noise_while_archie_thinks_keeps_the_reply() -> None:
    """A cough between question and answer."""
    frames = [*said("why does that matter"), SleepFrame(sleep=0.2), VADUserStartedSpeakingFrame(start_secs=0.2)]
    down, _ = run_turn(frames)
    assert interruptions(down) == 1


@pytest.mark.parametrize(("words", "cut_off"), [("yeah", 1), ("and what about rates", 2)])
def test_only_words_drop_a_reply_being_thought_about(words: str, cut_off: int) -> None:
    """Carrying on drops the reply; a listening sound does not."""
    frames = [*said("why does that matter"), SleepFrame(sleep=0.2), *said(words)]
    down, _ = run_turn(frames)
    assert interruptions(down) == cut_off


def test_an_answer_after_a_noise_is_heard() -> None:
    """A turn that was only a noise gets no reply, so "yeah" next is an answer, not a listening sound."""
    noise = [VADUserStartedSpeakingFrame(start_secs=0.2), VADUserStoppedSpeakingFrame(stop_secs=0.2)]
    # Pipecat closes a wordless turn after five quiet seconds.
    _, at = run_turn([*noise, SleepFrame(sleep=5.5), *said("yeah")])
    # Asked as soon as it was said, not flushed when the test shuts the pipeline down.
    assert 5.5 < at < 6.3


def test_words_arriving_after_sam_goes_quiet_still_wait_for_smart_turn() -> None:
    """Over Archie's voice the turn starts from the transcript. Half a sentence must not be sent at once."""
    frames = [
        BotStartedSpeakingFrame(),
        SleepFrame(sleep=0.1),
        VADUserStartedSpeakingFrame(start_secs=0.2),
        VADUserStoppedSpeakingFrame(stop_secs=0.2),
        SleepFrame(sleep=0.1),
        TranscriptionFrame("what about the", "user", "now", finalized=True),
    ]
    _, at = run_turn(frames, score=0.2, state=EndOfTurnState.INCOMPLETE)
    # Anything this late is the test shutting the pipeline down.
    assert at == -1 or at > 1.0
