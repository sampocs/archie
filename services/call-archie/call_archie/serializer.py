"""The browser's wire format: raw 16-bit mono audio both ways, and JSON for everything else."""

import json

from pipecat.frames.frames import (
    Frame,
    InputAudioRawFrame,
    InterruptionFrame,
    OutputAudioRawFrame,
    OutputTransportMessageFrame,
    OutputTransportMessageUrgentFrame,
)
from pipecat.serializers.base_serializer import FrameSerializer

INPUT_SAMPLE_RATE = 16_000
OUTPUT_SAMPLE_RATE = 24_000
# Tells the page to drop audio it has queued.
CLEAR = json.dumps({"type": "clear"})


class BrowserSerializer(FrameSerializer):
    """Turns frames into websocket messages and back."""

    async def serialize(self, frame: Frame) -> list[str | bytes]:
        """Audio goes as bytes; interruptions and events as JSON text."""
        if isinstance(frame, OutputAudioRawFrame):
            return [frame.audio]
        if isinstance(frame, InterruptionFrame):
            return [CLEAR]
        if isinstance(frame, (OutputTransportMessageFrame, OutputTransportMessageUrgentFrame)):
            return [json.dumps(frame.message)]
        return []

    async def deserialize(self, data: str | bytes) -> list[Frame]:
        """Only microphone audio comes in."""
        if not isinstance(data, bytes) or not data:
            return []
        return [InputAudioRawFrame(audio=data, sample_rate=INPUT_SAMPLE_RATE, num_channels=1)]
