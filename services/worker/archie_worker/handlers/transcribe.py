"""`transcribe`: turn a podcast episode's audio, or an X post's video, into timed text, then queue analyze and primer.

The audio is downloaded and cut into chunks; each chunk is transcribed (Groq, OpenAI as the fallback) and stored in
`transcript_chunks` as soon as it finishes, so a retried job re-downloads but skips the chunks already done. The
joined transcript gets a corrections pass for misheard names; if that pass fails, the transcript is used as is.
A post reads fine without its video, so a video that can't be transcribed never fails it: X's own automatic captions
stand in for the transcript, and with neither the post's text is stored alone.
Following the loop's handler contract, the source is read and the transaction committed before any outside call.
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import tempfile
import uuid
from dataclasses import dataclass
from typing import Any

import anthropic
import httpx
import sqlalchemy
import sqlalchemy.orm
from archie_db import models, pipeline
from archie_llm import llm
from archie_shared import logging
from sqlalchemy.dialects import postgresql

from archie_worker import content, corrections, errors, keys, transcription
from archie_worker.content import episode as episode_content
from archie_worker.content import post as post_content
from archie_worker.content import x
from archie_worker.handlers import _text

# Fewer words than this from a post's video are a stray lyric or a guess at noise, not something it says.
_MIN_SPEECH_WORDS = 20
# A post that is only a video has nothing else to read, so a short clip counts, but not a word guessed from silence.
_MIN_VIDEO_ONLY_WORDS = 5
# Groq refuses a longer prompt.
_MAX_PROMPT_LENGTH = 800
_HTTP_CLIENT_ERRORS = range(400, 500)
_HTTP_TOO_MANY_REQUESTS = 429

_logger = logging.get_logger(logging.LoggerName.WORKER, "transcribe")


@dataclass(frozen=True)
class _Recording:
    """What to transcribe: where its audio is, words Whisper is likely to hear, and what is known about it."""

    audio_url: str
    prompt: str
    about: str


@dataclass(frozen=True)
class _Run:
    """Plain values read in the first transaction, used by the steps after it commits."""

    source_id: uuid.UUID
    keys: transcription.TranscriptionKeys
    anthropic_api_key: str
    recording: _Recording
    finished_chunks: frozenset[int]
    context: llm.CallContext


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Transcribe the episode or post in the job's payload, correct names, and store it as the source's `text`."""
    source = db.get(models.Source, uuid.UUID(job.payload[pipeline.SOURCE_ID_KEY]))
    if source is None or source.deleted_at is not None:
        return

    if post_content.POST_KEY in job.payload:
        _transcribe_post(db, job=job, source=source)
    else:
        _transcribe_episode(db, job=job, source=source)


def _transcribe_episode(db: sqlalchemy.orm.Session, *, job: models.Job, source: models.Source) -> None:
    episode = episode_content.PodcastEpisode.from_payload(job.payload[episode_content.EPISODE_KEY])
    recording = _Recording(
        audio_url=episode.audio_url,
        prompt=f"{episode.show_name}. {episode.title}.",
        about=f"Show: {episode.show_name}\nEpisode title: {episode.title}\nEpisode description: {episode.description}",
    )
    segments = _transcript(db, job=job, source=source, recording=recording)

    _text.store_text(
        db,
        source=source,
        text_content=content.timed_text_content(
            segments=segments, extra={episode_content.EPISODE_KEY: episode.to_payload()}
        ),
        title=episode.title,
        published_at=content.noon_utc(episode.published),
    )


def _transcribe_post(db: sqlalchemy.orm.Session, *, job: models.Job, source: models.Source) -> None:
    post = post_content.VideoPost.from_payload(job.payload[post_content.POST_KEY])
    segments = _post_speech(db, job=job, source=source, post=post)
    has_text = bool(post.text.strip())
    if _word_count(segments) < (_MIN_SPEECH_WORDS if has_text else _MIN_VIDEO_ONLY_WORDS):
        segments = []
    if not segments and not has_text:
        raise errors.PermanentJobError(errors.FailureReason.VIDEO_WITHOUT_SPEECH)

    if segments and has_text:
        # First in the timeline, so the model reads the post before what its video says.
        introduction = f"{post.text}\n\nTranscript of the post's video:"
        segments = [content.Segment(start=0.0, text=introduction), *segments]
    _text.store_text(
        db,
        source=source,
        text_content=content.timed_text_content(segments=segments) if segments else {content.TEXT_KEY: post.text},
        title=post.title,
    )


def store_post_text(db: sqlalchemy.orm.Session, job: models.Job) -> bool:
    """Store the text of a post whose `transcribe` job failed for good; False when the job has no post text."""
    raw_post = job.payload.get(post_content.POST_KEY)
    source = db.get(models.Source, uuid.UUID(job.payload[pipeline.SOURCE_ID_KEY]))
    if raw_post is None or source is None:
        return False

    post = post_content.VideoPost.from_payload(raw_post)
    if not post.text.strip():
        return False

    _text.store_text(db, source=source, text_content={content.TEXT_KEY: post.text}, title=post.title)
    return True


def _post_speech(
    db: sqlalchemy.orm.Session, *, job: models.Job, source: models.Source, post: post_content.VideoPost
) -> list[content.Segment]:
    """What the post's video says: transcribed, else X's captions, else the part transcribed before a failure.

    A failure a retry could fix is raised until the job's last attempt, which settles for what there is. Captions are
    also tried when the transcript has next to no words.
    """
    # Read before the commits that expire the job.
    source_id, is_last_attempt = source.id, job.attempts >= job.max_attempts
    recording = _Recording(
        audio_url=post.video.media_url,
        prompt=post.title[:_MAX_PROMPT_LENGTH],
        about=f"Post on X: {post.title}\nPost text: {post.text}",
    )
    try:
        segments = _transcript(db, job=job, source=source, recording=recording)
    except (
        errors.PermanentJobError,
        errors.RetryLaterError,
        transcription.GroqRejectedError,
        httpx.HTTPError,
        TimeoutError,
        subprocess.TimeoutExpired,
        # A provider's answer that isn't the JSON it should be.
        ValueError,
        KeyError,
    ) as error:
        if _is_worth_retrying(error) and not is_last_attempt:
            raise
        _logger.warning("No transcript of source %s's video, trying X's captions: %r", source_id, error)
        # Ends the transaction a failed key check leaves open, so no connection is held while they are fetched.
        db.commit()
        engine = db.get_bind()
        assert isinstance(engine, sqlalchemy.Engine)
        return _captions(post) or _stored_segments(engine, source_id=source_id)

    return segments if _word_count(segments) >= _MIN_SPEECH_WORDS else _captions(post) or segments


def _word_count(segments: list[content.Segment]) -> int:
    return sum(len(segment.text.split()) for segment in segments)


def _is_worth_retrying(error: Exception) -> bool:
    if isinstance(error, errors.PermanentJobError | transcription.GroqRejectedError):
        return False
    if isinstance(error, httpx.HTTPStatusError):
        status = error.response.status_code
        return status not in _HTTP_CLIENT_ERRORS or status == _HTTP_TOO_MANY_REQUESTS
    return True


def _captions(post: post_content.VideoPost) -> list[content.Segment]:
    if post.video.playlist_url is None:
        return []

    try:
        return x.fetch_captions(playlist_url=post.video.playlist_url)
    except (httpx.HTTPError, TimeoutError, ValueError) as error:
        _logger.warning("Couldn't read the captions at %s: %r", post.video.playlist_url, error)
        return []


def _transcript(
    db: sqlalchemy.orm.Session, *, job: models.Job, source: models.Source, recording: _Recording
) -> list[content.Segment]:
    """The recording's timed segments with misheard names corrected."""
    run = _prepare(db, job=job, source=source, recording=recording)
    engine = db.get_bind()
    assert isinstance(engine, sqlalchemy.Engine)

    _transcribe_missing_chunks(engine, run=run)
    segments = _stored_segments(engine, source_id=run.source_id)
    return corrections.apply(segments, _corrections(engine, run=run, segments=segments)) if segments else []


def _prepare(db: sqlalchemy.orm.Session, *, job: models.Job, source: models.Source, recording: _Recording) -> _Run:
    """Check the keys, read the finished chunks, and commit so no transaction stays open."""
    user = db.get_one(models.User, source.user_id)
    transcription_keys = transcription.keys_for(user)
    anthropic_api_key = keys.anthropic_key_for(user)

    finished_chunks = frozenset(
        db.scalars(
            sqlalchemy.select(models.TranscriptChunk.chunk_index).where(models.TranscriptChunk.source_id == source.id)
        )
    )
    run = _Run(
        source_id=source.id,
        keys=transcription_keys,
        anthropic_api_key=anthropic_api_key,
        recording=recording,
        finished_chunks=finished_chunks,
        context=llm.CallContext(
            user_id=source.user_id, source_id=source.id, job_id=job.id, step=models.JobKind.TRANSCRIBE
        ),
    )
    db.commit()
    return run


def _transcribe_missing_chunks(engine: sqlalchemy.Engine, *, run: _Run) -> None:
    """Download the audio, refuse one that is too long or unreadable, chunk it, then transcribe and store every chunk
    not finished by an earlier attempt."""
    with tempfile.TemporaryDirectory() as directory_name:
        directory = pathlib.Path(directory_name)
        audio = transcription.download(url=run.recording.audio_url, directory=directory)
        audio_seconds = transcription.episode_seconds(audio)
        chunks = transcription.split(
            audio=audio, audio_seconds=audio_seconds, directory=directory, chunk_seconds=transcription.CHUNK_SECONDS
        )

        for chunk in chunks:
            if chunk.index in run.finished_chunks:
                continue

            _logger.info("Transcribing chunk %d/%d of source %s", chunk.index + 1, len(chunks), run.source_id)
            transcript = transcription.transcribe_chunk(
                engine,
                chunk=chunk,
                keys=run.keys,
                prompt=run.recording.prompt,
                context=run.context,
                directory=directory,
            )
            _store_chunk(engine, source_id=run.source_id, chunk=chunk, transcript=transcript)


def _store_chunk(
    engine: sqlalchemy.Engine,
    *,
    source_id: uuid.UUID,
    chunk: transcription.AudioChunk,
    transcript: transcription.ChunkTranscript,
) -> None:
    # Committed on its own at once, so a later chunk's failure keeps this one for the retry. A duplicate (another
    # worker that picked up a stale job) is ignored: whichever transcript landed first stays.
    statement = (
        postgresql.insert(models.TranscriptChunk)
        .values(
            source_id=source_id,
            chunk_index=chunk.index,
            provider=transcript.provider.value,
            model=transcript.model,
            segments=[
                {"start": segment.start, "text": content.strip_nul(segment.text)} for segment in transcript.segments
            ],
        )
        .on_conflict_do_nothing(index_elements=["source_id", "chunk_index"])
    )
    with sqlalchemy.orm.Session(engine) as db:
        db.execute(statement)
        db.commit()


def _stored_segments(engine: sqlalchemy.Engine, *, source_id: uuid.UUID) -> list[content.Segment]:
    """Every stored chunk's segments, in chunk order, as one list."""
    with sqlalchemy.orm.Session(engine) as db:
        stored: list[list[dict[str, Any]]] = list(
            db.scalars(
                sqlalchemy.select(models.TranscriptChunk.segments)
                .where(models.TranscriptChunk.source_id == source_id)
                .order_by(models.TranscriptChunk.chunk_index)
            )
        )
    return [content.Segment(start=float(raw["start"]), text=raw["text"]) for segments in stored for raw in segments]


def _corrections(
    engine: sqlalchemy.Engine, *, run: _Run, segments: list[content.Segment]
) -> list[corrections.Correction]:
    """The model's name corrections; none when the pass fails, since an uncorrected transcript is still useful."""
    text = " ".join(segment.text for segment in segments)
    try:
        return corrections.request(
            engine, api_key=run.anthropic_api_key, context=run.context, about=run.recording.about, text=text
        )
    except (llm.ModelOutputError, anthropic.APIError, json.JSONDecodeError) as error:
        _logger.warning("Corrections failed for source %s, keeping the transcript as is: %r", run.source_id, error)
        return []
