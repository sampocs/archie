"""Saved calls: events in SQLite and one stereo MP3 per call (caller left, Archie right)."""

import datetime
import logging
import subprocess
import uuid
from pathlib import Path
from typing import Any

import sqlalchemy
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from call_archie import config, events

SAMPLE_RATE = 16_000
CHANNELS = 2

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

    def add_audio(self, pcm: bytes) -> None:
        """Append interleaved 16-bit stereo audio."""
        try:
            with self._raw.open("ab") as file:
                file.write(pcm)
        except OSError:
            logger.exception("could not save audio")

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
    engine = sqlalchemy.create_engine(f"sqlite:///{data_dir / 'calls.db'}")

    @sqlalchemy.event.listens_for(engine, "connect")
    def set_pragmas(connection: Any, record: object) -> None:
        # Events arrive ten times a second on the loop that carries the audio, so writes must not wait for the disk.
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")

    return engine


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
