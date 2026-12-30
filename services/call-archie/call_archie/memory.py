"""Saved calls: events in SQLite and one stereo MP3 per call (Sam left, Archie right)."""

import datetime
import json
import logging
import sqlite3
import subprocess
import uuid
from pathlib import Path

from call_archie import config, events

SAMPLE_RATE = 16_000
CHANNELS = 2

logger = logging.getLogger(__name__)


class CallRecord:
    """One call being saved. A failed write is logged and the call carries on."""

    def __init__(self, data_dir: Path) -> None:
        """Open the database and add the call."""
        self.id = uuid.uuid4().hex
        self._recordings = data_dir / "recordings"
        self._recordings.mkdir(parents=True, exist_ok=True)
        self._raw = self._recordings / f"{self.id}.pcm"

        self._db = sqlite3.connect(data_dir / "calls.db")
        # Events arrive ten times a second on the loop that carries the audio, so writes must not wait for the disk.
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA synchronous=NORMAL")
        self._db.executescript(
            "CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, started_at TEXT NOT NULL, ended_at TEXT);"
            "CREATE TABLE IF NOT EXISTS events (call_id TEXT NOT NULL, t REAL NOT NULL, kind TEXT NOT NULL,"
            " data TEXT NOT NULL);"
        )
        with self._db:
            self._db.execute("INSERT INTO calls (id, started_at) VALUES (?, ?)", (self.id, _now()))

    def add_event(self, event: events.Event) -> None:
        """Save one event as it happens, so a dropped call keeps what was said."""
        try:
            with self._db:
                self._db.execute(
                    "INSERT INTO events VALUES (?, ?, ?, ?)",
                    (self.id, event.t, event.kind.value, json.dumps(event.data)),
                )
        except sqlite3.Error:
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
            with self._db:
                self._db.execute("UPDATE calls SET ended_at = ? WHERE id = ?", (_now(), self.id))
            self._db.close()
            _encode(self._raw)
        except (sqlite3.Error, OSError, subprocess.CalledProcessError):
            logger.exception("could not finish saving the call")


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
