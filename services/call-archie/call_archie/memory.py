"""Saved calls: events in SQLite and one stereo MP3 per call (caller left, Archie right)."""

import datetime
import io
import logging
import re
import subprocess
import uuid
import wave
from pathlib import Path
from typing import Any

import numpy
import sqlalchemy
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from call_archie import config, events

SAMPLE_RATE = 16_000
CHANNELS = 2
# One 16-bit sample for each channel.
FRAME_BYTES = 2 * CHANNELS
# A turn is far shorter; this stops one request from reading a whole call into memory.
MAX_CLIP_SECS = 180
_KEEP_HEARD_DAYS = 14

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    """Call Archie's own tables, in its own SQLite file."""


class SavedCall(Base):
    """One call."""

    __tablename__ = "calls"

    id: Mapped[str] = mapped_column(primary_key=True)
    started_at: Mapped[str]
    ended_at: Mapped[str | None]


class SavedEvent(Base):
    """One thing that happened on a call."""

    __tablename__ = "events"

    # SQLite's own row number, which keeps events in the order they were written.
    row_id: Mapped[int] = mapped_column("rowid", primary_key=True)
    call_id: Mapped[str]
    t: Mapped[float]
    kind: Mapped[str]
    data: Mapped[dict[str, Any]] = mapped_column(sqlalchemy.JSON)


class HeardStory(Base):
    """A story that was heard, so the next call skips it."""

    __tablename__ = "heard_stories"

    row_id: Mapped[int] = mapped_column("rowid", primary_key=True)
    call_id: Mapped[str]
    heard_at: Mapped[str]
    headline: Mapped[str]
    source_ids: Mapped[list[str]] = mapped_column(sqlalchemy.JSON)


class CallRecord:
    """One call being saved. A failed write is logged and the call carries on."""

    def __init__(self, data_dir: Path) -> None:
        """Open the database and add the call."""
        self.id = uuid.uuid4().hex
        self._recordings = data_dir / "recordings"
        self._recordings.mkdir(parents=True, exist_ok=True)
        self._raw = self._recordings / f"{self.id}.pcm"

        self._engine = _engine(data_dir)
        Base.metadata.create_all(self._engine)
        with Session(self._engine) as session, session.begin():
            session.add(SavedCall(id=self.id, started_at=_now()))

    def add_event(self, event: events.Event) -> None:
        """Save one event as it happens, so a dropped call keeps what was said."""
        try:
            with Session(self._engine) as session, session.begin():
                session.add(
                    SavedEvent(call_id=self.id, t=event.t, kind=event.kind.value, data=event.data),
                )
        except sqlalchemy.exc.SQLAlchemyError:
            logger.exception("could not save an event")

    def add_heard(self, *, headline: str, source_ids: tuple[str, ...]) -> None:
        """Remember a story that was heard."""
        try:
            with Session(self._engine) as session, session.begin():
                story = HeardStory(call_id=self.id, heard_at=_now(), headline=headline, source_ids=list(source_ids))
                session.add(story)
        except sqlalchemy.exc.SQLAlchemyError:
            logger.exception("could not save a heard story")

    def add_audio(self, pcm: bytes) -> None:
        """Append interleaved 16-bit stereo audio."""
        try:
            with self._raw.open("ab") as file:
                file.write(pcm)
        except OSError:
            logger.exception("could not save audio")

    def recorded_secs(self) -> float:
        """How much audio is on disk so far."""
        if not self._raw.exists():
            return 0.0
        return self._raw.stat().st_size / (FRAME_BYTES * SAMPLE_RATE)

    def close(self) -> None:
        """Mark the call ended and encode its audio."""
        try:
            with Session(self._engine) as session, session.begin():
                session.execute(sqlalchemy.update(SavedCall).where(SavedCall.id == self.id).values(ended_at=_now()))
            self._engine.dispose()
            _encode(self._raw)
        except (sqlalchemy.exc.SQLAlchemyError, OSError, subprocess.CalledProcessError):
            logger.exception("could not finish saving the call")


def saved_calls(data_dir: Path) -> list[SavedCall]:
    """The latest calls, newest first."""
    query = sqlalchemy.select(SavedCall).order_by(sqlalchemy.text("rowid DESC")).limit(20)
    return _read(data_dir, query)


def heard_stories(data_dir: Path) -> list[HeardStory]:
    """Stories heard lately; a brief doesn't hold anything older."""
    age = datetime.timedelta(days=_KEEP_HEARD_DAYS)
    since = (datetime.datetime.now(datetime.UTC) - age).isoformat(timespec="seconds")
    return _read(data_dir, sqlalchemy.select(HeardStory).where(HeardStory.heard_at >= since))


def saved_events(data_dir: Path, *, call_id: str) -> list[SavedEvent]:
    """One call's events in order, without the voice scores, which arrive ten times a second."""
    query = (
        sqlalchemy.select(SavedEvent)
        .where(SavedEvent.call_id == call_id, SavedEvent.kind != events.Kind.VAD_SCORE.value)
        .order_by(SavedEvent.row_id)
    )
    return _read(data_dir, query)


def _read[Row](data_dir: Path, query: sqlalchemy.Select[tuple[Row]]) -> list[Row]:
    if not (data_dir / "calls.db").exists():
        return []
    engine = _engine(data_dir)
    with Session(engine) as session:
        rows = list(session.scalars(query))
    engine.dispose()
    return rows


def _engine(data_dir: Path) -> sqlalchemy.Engine:
    # A logged error would otherwise quote what was said.
    engine = sqlalchemy.create_engine(f"sqlite:///{data_dir / 'calls.db'}", hide_parameters=True)

    @sqlalchemy.event.listens_for(engine, "connect")
    def set_pragmas(connection: Any, record: object) -> None:
        # Events arrive ten times a second on the loop that carries the audio, so writes must not wait for the disk.
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")

    return engine


def clip(data_dir: Path, *, call_id: str, start: float, end: float) -> bytes | None:
    """Both sides of `start` to `end` seconds of a call's recording, mixed into one WAV.

    Works during the call, from the raw audio, and afterwards, from the MP3. None if there is no such audio.
    """
    start = max(0.0, start)
    length = min(end - start, MAX_CLIP_SECS)
    # The id names a file, so nothing but an id may get through.
    if not re.fullmatch(r"[0-9a-f]{32}", call_id) or length <= 0:
        return None

    stereo = _read_audio(data_dir / "recordings" / call_id, start=start, length=length)
    if not stereo:
        return None
    both = numpy.frombuffer(stereo, dtype=numpy.int16).reshape(-1, CHANNELS).astype(numpy.int32)
    mono = numpy.clip(both.sum(axis=1), -32768, 32767).astype(numpy.int16)

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(SAMPLE_RATE)
        out.writeframes(mono.tobytes())
    return buffer.getvalue()


def _read_audio(path: Path, *, start: float, length: float) -> bytes:
    """Interleaved stereo samples from `path`.pcm or `path`.mp3, whichever is there."""
    try:
        with path.with_suffix(".pcm").open("rb") as file:
            file.seek(int(start * SAMPLE_RATE) * FRAME_BYTES)
            data = file.read(int(length * SAMPLE_RATE) * FRAME_BYTES)
        return data[: len(data) - len(data) % FRAME_BYTES]
    except FileNotFoundError:
        pass

    mp3 = path.with_suffix(".mp3")
    if not mp3.exists():
        return b""
    command = ["ffmpeg", "-loglevel", "error", "-ss", str(start), "-t", str(length), "-i", str(mp3)]
    command += ["-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", str(CHANNELS), "-"]
    return subprocess.run(command, check=True, capture_output=True).stdout


def delete_old_recordings(data_dir: Path) -> None:
    """Remove recordings past their keep period. The saved text stays."""
    age = datetime.timedelta(days=config.KEEP_RECORDING_DAYS)
    cutoff = (datetime.datetime.now(datetime.UTC) - age).timestamp()
    for path in (data_dir / "recordings").glob("*"):
        if path.stat().st_mtime < cutoff:
            path.unlink(missing_ok=True)


def _encode(raw: Path) -> None:
    if not raw.exists():
        return
    command = ["ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", str(CHANNELS)]
    subprocess.run([*command, "-i", str(raw), "-b:a", "64k", str(raw.with_suffix(".mp3"))], check=True)
    raw.unlink()


def _now() -> str:
    return datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds")
