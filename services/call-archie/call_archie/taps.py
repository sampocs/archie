"""Turns what happens inside the pipeline into events."""

from collections import deque
from typing import Any

from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    ErrorFrame,
    Frame,
    FunctionCallCancelFrame,
    FunctionCallInProgressFrame,
    FunctionCallResultFrame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    TranscriptionFrame,
    TTSSpeakFrame,
    TTSTextFrame,
    UserTurnCompletionFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.observers.base_observer import BaseObserver, FramePushed
from pipecat.services.llm_service import LLMService
from pipecat.transports.base_output import BaseOutputTransport

from call_archie import events

# VAD runs about 30 times a second; the page needs about 10.
_SCORE_EVERY = 3
_PLAIN = {
    VADUserStartedSpeakingFrame: events.Kind.VAD_STARTED,
    VADUserStoppedSpeakingFrame: events.Kind.VAD_STOPPED,
    BotStartedSpeakingFrame: events.Kind.BOT_STARTED,
    BotStoppedSpeakingFrame: events.Kind.BOT_STOPPED,
    InterruptionFrame: events.Kind.INTERRUPTION,
}


class ScoredVADAnalyzer(SileroVADAnalyzer):
    """Silero, reporting its score as it goes."""

    def __init__(self, *, call_events: events.Events, **kwargs: Any) -> None:
        """Report scores into `call_events`."""
        super().__init__(**kwargs)
        self._events = call_events
        self._scores: list[float] = []

    def voice_confidence(self, buffer: bytes) -> float:
        """Score one chunk, and report the highest of every few."""
        score = super().voice_confidence(buffer)
        self._scores.append(float(score if isinstance(score, float) else score.item()))
        if len(self._scores) == _SCORE_EVERY:
            self._events.emit(events.Kind.VAD_SCORE, score=round(max(self._scores), 2))
            self._scores.clear()
        return score


class CallObserver(BaseObserver):
    """Watches frames go by. Each one passes several processors, so it is counted once."""

    def __init__(self, call_events: events.Events) -> None:
        """Report into `call_events`."""
        super().__init__()
        self._events = call_events
        self._seen: deque[int] = deque(maxlen=2000)
        self._generated: list[str] = []
        self._bot_speaking = False
        self._user_speaking = False
        self._replying = False
        self._running_tools: set[str] = set()

    def working(self) -> bool:
        """Whether a reply is being written or a lookup is running."""
        return self._replying or bool(self._running_tools)

    def busy(self) -> bool:
        """Whether anyone is making sound, or a reply or a lookup is under way."""
        return self._bot_speaking or self._user_speaking or self.working()

    async def on_push_frame(self, data: FramePushed) -> None:
        """Report the frames that matter."""
        frame = data.frame
        # The text as the LLM service lets it through, so turn marks are already stripped.
        if isinstance(frame, LLMTextFrame) and not isinstance(data.source, LLMService):
            return
        # A word counts when the transport plays it, not when the voice service makes it.
        if isinstance(frame, TTSTextFrame) and not isinstance(data.source, BaseOutputTransport):
            return
        # A broadcast frame goes both ways as two frames with two ids.
        if frame.id in self._seen or frame.broadcast_sibling_id in self._seen:
            return
        self._seen.append(frame.id)
        self._report(frame)

    def _follow(self, frame: Frame) -> None:
        if isinstance(frame, (VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)):
            self._user_speaking = isinstance(frame, VADUserStartedSpeakingFrame)
        elif isinstance(frame, (LLMFullResponseStartFrame, LLMFullResponseEndFrame)):
            self._replying = isinstance(frame, LLMFullResponseStartFrame)
        elif isinstance(frame, FunctionCallInProgressFrame):
            self._running_tools.add(frame.tool_call_id)
        elif isinstance(frame, (FunctionCallResultFrame, FunctionCallCancelFrame)):
            self._running_tools.discard(frame.tool_call_id)
        elif isinstance(frame, InterruptionFrame):
            # What was being worked on is dropped, and may never say it ended.
            self._replying = False
            self._running_tools.clear()

    def take_generated(self) -> str:
        """The text written for the reply in progress, spoken or not."""
        return "".join(self._generated)

    def _report(self, frame: Frame) -> None:
        if isinstance(frame, (BotStartedSpeakingFrame, BotStoppedSpeakingFrame)):
            self._bot_speaking = isinstance(frame, BotStartedSpeakingFrame)
        if isinstance(frame, InterruptionFrame) and self._replying:
            self._events.emit(events.Kind.LLM_DROPPED)
        self._follow(frame)
        # Pipecat also "interrupts" at the start of every turn; only one that cuts Archie off is worth reporting.
        if isinstance(frame, InterruptionFrame) and not self._bot_speaking:
            return
        if kind := _PLAIN.get(type(frame)):
            self._events.emit(kind)
        elif isinstance(frame, InterimTranscriptionFrame):
            self._events.emit(events.Kind.INTERIM, text=frame.text)
        elif isinstance(frame, TranscriptionFrame):
            self._events.emit(events.Kind.TRANSCRIPT, text=frame.text)
        elif isinstance(frame, UserTurnCompletionFrame) and frame.kind:
            self._events.emit(events.Kind.TURN_MARK, mark=frame.kind)
        elif isinstance(frame, LLMFullResponseStartFrame):
            self._generated = []
            self._events.emit(events.Kind.LLM_STARTED)
        elif isinstance(frame, TTSTextFrame):
            self._events.emit(events.Kind.WORD, text=frame.text)
        elif isinstance(frame, LLMTextFrame):
            self._generated.append(frame.text)
        elif isinstance(frame, TTSSpeakFrame):
            self._generated = [frame.text]
        elif isinstance(frame, ErrorFrame):
            self._events.emit(events.Kind.ERROR, message=frame.error)


def unspoken(generated: str, spoken: str) -> str:
    """The part of a reply the user never heard: everything after as many words as were played."""
    words = generated.split()
    return " ".join(words[len(spoken.split()) :])
