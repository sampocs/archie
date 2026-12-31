"""Cutting a turn's audio out of a call's recording."""

import array
import io
import wave
from pathlib import Path

from call_archie import memory

CALL_ID = "0" * 32


def test_a_clip_is_the_asked_stretch_with_both_speakers(tmp_path: Path) -> None:
    """A replayed turn starts where it should and has the caller and Archie in it."""
    (tmp_path / "recordings").mkdir()
    # Second 1 is the caller alone, second 2 is Archie alone.
    samples = array.array("h", [0, 0] * memory.SAMPLE_RATE)
    samples += array.array("h", [100, 0] * memory.SAMPLE_RATE)
    samples += array.array("h", [0, 200] * memory.SAMPLE_RATE)
    (tmp_path / "recordings" / f"{CALL_ID}.pcm").write_bytes(samples.tobytes())

    wav = memory.clip(tmp_path, call_id=CALL_ID, start=1.5, end=2.5)

    assert wav
    with wave.open(io.BytesIO(wav)) as file:
        mono = array.array("h", file.readframes(file.getnframes()))
    half = memory.SAMPLE_RATE // 2
    assert mono == array.array("h", [100] * half + [200] * half)


def test_only_a_call_id_names_a_recording(tmp_path: Path) -> None:
    """A path in place of the id reads nothing."""
    (tmp_path / "recordings").mkdir()
    (tmp_path / "secret.pcm").write_bytes(b"\x01\x00" * memory.SAMPLE_RATE)

    assert memory.clip(tmp_path, call_id="../secret", start=0, end=1) is None
