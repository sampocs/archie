"""An X post with a video, from `fetch_content` to `transcribe`: real jobs in Postgres, HTTP replayed from cassettes.

Re-record `x_video_post` (fxtwitter) and `x_video_captions` (X's video host), which need no key, by deleting them and
running `uv run pytest services/worker/tests/test_x_video_e2e.py --record-mode=once -m postgres -k "queued or captions"`
with `TEST_DATABASE_URL` set. The transcription itself replays `transcribe_short_episode` (see `test_transcribe_e2e`):
a post's MP4 and an episode's MP3 take the same path once downloaded.
"""

from __future__ import annotations

import contextlib
import datetime
import pathlib
import uuid
from collections.abc import Callable, Iterator

import pytest
import sqlalchemy
import sqlalchemy.orm
import vcr as vcr_module
from archie_db import changes, models, pipeline, session
from archie_shared import config, urls
from archie_testing import media, recording
from archie_worker import content, errors, handlers, loop, transcription
from archie_worker.content import post as post_content
from archie_worker.content import x
from archie_worker.handlers import _text

pytestmark = pytest.mark.postgres

Replay = Callable[[str], contextlib.AbstractContextManager[vcr_module.cassette.Cassette]]

CASSETTE_DIR = pathlib.Path(__file__).parent / "cassettes"
VIDEO_PATH = "https://video.twimg.com/amplify_video/"
SERVER_ERROR_URL = "https://httpbin.org/status/500"
POST_TITLE = "@someone: Worth a watch"
POST_TEXT = "Worth a watch"
MIN_TRANSCRIPT_WORDS = 50


@pytest.fixture(autouse=True)
def recording_api_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """Placeholder keys, never sent; 60 s chunks to match the episode's recording."""
    for name, value in recording.REPLAY_API_KEYS.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(transcription, "CHUNK_SECONDS", 60)


@pytest.fixture
def engine(migrated_database_url: str) -> Iterator[sqlalchemy.Engine]:
    """An engine on the migrated test database."""
    database_engine = session.engine_for(migrated_database_url)
    yield database_engine
    database_engine.dispose()


@pytest.fixture
def replay(request: pytest.FixtureRequest) -> Replay:
    """Returns `use_cassette(name)`: the recorded HTTP for one test, replayable any number of times."""
    recorder = recording.vcr_for(request, cassette_dir=CASSETTE_DIR)
    return lambda name: recorder.use_cassette(f"{name}.yaml", allow_playback_repeats=True)


@pytest.fixture
def no_transcription_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """A server that can't transcribe, so the captions are all there is."""
    monkeypatch.delenv(config.GROQ_API_KEY_ENV)
    monkeypatch.delenv(config.OPENAI_API_KEY_ENV)


def test_a_post_with_a_video_is_queued_for_transcription(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """The post's text isn't stored or analyzed yet: its smallest MP4 and its captions go to `transcribe`."""
    source_id = _add_x_source(engine)
    with sqlalchemy.orm.Session(engine) as db:
        pipeline.enqueue_steps(db, source=db.get_one(models.Source, source_id), steps=[models.JobKind.FETCH_CONTENT])
        db.commit()

    with replay("x_video_post"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [_, transcribe_job] = _jobs(engine)
    assert (transcribe_job.kind, transcribe_job.max_attempts) == (models.JobKind.TRANSCRIBE, 6)
    post = post_content.VideoPost.from_payload(transcribe_job.payload[post_content.POST_KEY])
    assert post.text.startswith("Roman has opened her eyes")
    assert post.video.media_url.startswith(VIDEO_PATH)
    assert "/480x270/" in post.video.media_url
    assert post.video.playlist_url is not None
    assert ".m3u8" in post.video.playlist_url
    source = _source(engine, source_id)
    assert source.title is not None
    assert source.title.startswith("@NASAAdmin: Roman has opened")
    assert source.processing == models.ProcessingStatus.PROCESSING
    assert _text_content(engine, source_id) is None


def test_the_transcript_follows_the_posts_text(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """One timed text: the post, then what its video says; then it is analyzed like any other source."""
    source_id = _add_transcribe_job(engine, video=content.PostVideo(media_url=media.EPISODE_AUDIO_URL))

    with replay("transcribe_short_episode"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    text = _text_content(engine, source_id)
    assert text is not None
    introduction, *speech = content.segments_of(text)
    assert (introduction.start, introduction.text.startswith(POST_TEXT)) == (0.0, True)
    assert sum(len(segment.text.split()) for segment in speech) > MIN_TRANSCRIPT_WORDS
    assert speech[-1].start > 60
    assert _queued_kinds(engine) == [models.JobKind.EMBED, models.JobKind.ANALYZE, models.JobKind.PRIMER]


@pytest.mark.usefixtures("no_transcription_keys")
def test_captions_stand_in_when_the_video_cannot_be_transcribed(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """X's automatic captions become the timed transcript, without their per-word tags."""
    source_id = _add_transcribe_job(engine, video=_captioned_video(replay))

    with replay("x_video_captions"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    text = _text_content(engine, source_id)
    assert text is not None
    _, *speech = content.segments_of(text)
    starts = [segment.start for segment in speech]
    assert starts == sorted(starts)
    assert starts[-1] > 20
    assert sum(len(segment.text.split()) for segment in speech) > MIN_TRANSCRIPT_WORDS
    assert not any("<" in segment.text or "-->" in segment.text for segment in speech)


@pytest.mark.usefixtures("no_transcription_keys")
def test_a_post_whose_video_says_nothing_keeps_its_text(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """No transcript and no captions: the post is stored and analyzed as it was before videos were read."""
    source_id = _add_transcribe_job(engine, video=content.PostVideo(media_url=media.EPISODE_AUDIO_URL))

    with replay("no_requests"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    assert _text_content(engine, source_id) == {content.TEXT_KEY: POST_TEXT}
    assert models.JobKind.ANALYZE in _queued_kinds(engine)


@pytest.mark.usefixtures("no_transcription_keys")
def test_a_video_alone_without_speech_fails_with_its_own_reason(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """Nothing to read at all: one attempt, and the row says why."""
    source_id = _add_transcribe_job(engine, video=content.PostVideo(media_url=media.EPISODE_AUDIO_URL), text="")

    with replay("no_requests"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    [job] = _jobs(engine)
    assert (job.status, job.attempts) == (models.JobStatus.FAILED, 1)
    assert _source(engine, source_id).processing_error == errors.FailureReason.VIDEO_WITHOUT_SPEECH


@pytest.mark.parametrize(("max_attempts", "is_stored"), [(2, False), (1, True)])
def test_a_failing_download_is_retried_until_the_last_attempt(
    engine: sqlalchemy.Engine, replay: Replay, max_attempts: int, is_stored: bool
) -> None:
    """A 500 from the video host is retried; the last attempt stores the post without its video."""
    source_id = _add_transcribe_job(engine, video=content.PostVideo(media_url=SERVER_ERROR_URL))
    with sqlalchemy.orm.Session(engine) as db:
        db.execute(sqlalchemy.update(models.Job).values(max_attempts=max_attempts))
        db.commit()

    with replay("server_error"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    job = _jobs(engine)[0]
    assert job.status == (models.JobStatus.DONE if is_stored else models.JobStatus.QUEUED)
    assert (_text_content(engine, source_id) is not None) is is_stored


def test_a_job_whose_worker_died_still_stores_the_post(engine: sqlalchemy.Engine) -> None:
    """The stale sweep fails a job without running its handler, and the post's text must survive that too."""
    source_id = _add_transcribe_job(engine, video=content.PostVideo(media_url=SERVER_ERROR_URL))
    now = datetime.datetime.now(datetime.UTC)
    with sqlalchemy.orm.Session(engine) as db:
        db.execute(
            sqlalchemy.update(models.Job).values(
                status=models.JobStatus.RUNNING, attempts=6, started_at=now - datetime.timedelta(hours=2)
            )
        )
        loop.requeue_stale(db, now=now, handlers=handlers.HANDLERS)

    assert _text_content(engine, source_id) == {content.TEXT_KEY: POST_TEXT}
    assert _source(engine, source_id).processing == models.ProcessingStatus.PROCESSING
    assert models.JobKind.ANALYZE in _queued_kinds(engine)


@pytest.mark.usefixtures("no_transcription_keys")
def test_a_word_guessed_from_silence_is_not_a_source(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """Whisper can answer silence with a stray word; a video-only post with just that still fails as speechless."""
    source_id = _add_transcribe_job(engine, video=content.PostVideo(media_url=SERVER_ERROR_URL), text="")
    _add_chunk(engine, source_id=source_id, text="you")

    with replay("no_requests"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    assert _text_content(engine, source_id) is None
    assert _source(engine, source_id).processing_error == errors.FailureReason.VIDEO_WITHOUT_SPEECH


@pytest.mark.usefixtures("no_transcription_keys")
def test_chunks_transcribed_before_a_failure_are_kept(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """Without captions, the part that was already transcribed beats none of the video."""
    source_id = _add_transcribe_job(engine, video=content.PostVideo(media_url=SERVER_ERROR_URL))
    said = " ".join(["word"] * 40)
    _add_chunk(engine, source_id=source_id, text=said)

    with replay("no_requests"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    text = _text_content(engine, source_id)
    assert text is not None
    assert content.segments_of(text)[1:] == [content.Segment(start=3.0, text=said)]


def test_a_post_shared_from_safari_is_still_looked_up(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """Safari sends the page's text along; the post's video is found all the same."""
    source_id = _add_x_source(engine)
    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        db.add(models.SourceCapture(source_id=source_id, title="X", text="Log in Sign up"))
        pipeline.enqueue_steps(db, source=source, steps=[models.JobKind.FETCH_CONTENT])
        db.commit()

    with replay("x_video_post"):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    assert _queued_kinds(engine) == [models.JobKind.TRANSCRIBE]


def _captioned_video(replay: Replay) -> content.PostVideo:
    """The recorded post's video, read from its cassette."""

    post_id = urls.x_post_id(media.X_CAPTIONED_VIDEO_POST_URL)
    assert post_id is not None
    with replay("x_video_post"):
        video = x.fetch_thread(post_id=post_id).video
    assert video is not None
    return video


def _add_transcribe_job(engine: sqlalchemy.Engine, *, video: content.PostVideo, text: str = POST_TEXT) -> uuid.UUID:
    source_id = _add_x_source(engine)
    with sqlalchemy.orm.Session(engine) as db:
        source = db.get_one(models.Source, source_id)
        pipeline.set_processing(db, source=source, status=models.ProcessingStatus.PROCESSING)
        post = post_content.VideoPost(title=POST_TITLE, text=text, video=video)
        _text.enqueue_transcribe_post(db, source=source, post=post, image_url=None)
        db.commit()
    return source_id


def _add_chunk(engine: sqlalchemy.Engine, *, source_id: uuid.UUID, text: str) -> None:
    """A chunk an earlier attempt transcribed, starting 3 s in."""
    with sqlalchemy.orm.Session(engine) as db:
        db.add(
            models.TranscriptChunk(
                source_id=source_id,
                chunk_index=0,
                provider=models.TranscriptProvider.GROQ.value,
                model="whisper",
                segments=[{"start": 3.0, "text": text}],
            )
        )
        db.commit()


def _add_x_source(engine: sqlalchemy.Engine) -> uuid.UUID:
    source_id = uuid.uuid4()
    with sqlalchemy.orm.Session(engine) as db:
        user = models.User(apple_sub=f"sub-{uuid.uuid4()}", is_whitelisted=True)
        db.add(user)
        db.flush()

        changes.lock_user_writes(db, user.id)
        db.add(
            models.Source(
                id=source_id,
                user_id=user.id,
                url=media.X_CAPTIONED_VIDEO_POST_URL,
                normalized_url=media.X_CAPTIONED_VIDEO_POST_URL,
                kind=models.SourceKind.X.value,
                state=models.SourceState.INBOX.value,
                intent=models.SourceIntent.QUEUE.value,
                change_seq=changes.next_change_seq(),
            )
        )
        db.commit()
    return source_id


def _source(engine: sqlalchemy.Engine, source_id: uuid.UUID) -> models.Source:
    with sqlalchemy.orm.Session(engine) as db:
        return db.get_one(models.Source, source_id)


def _jobs(engine: sqlalchemy.Engine) -> list[models.Job]:
    with sqlalchemy.orm.Session(engine) as db:
        return list(db.scalars(sqlalchemy.select(models.Job).order_by(models.Job.id)))


def _queued_kinds(engine: sqlalchemy.Engine) -> list[str]:
    return [job.kind for job in _jobs(engine) if job.status == models.JobStatus.QUEUED]


def _text_content(engine: sqlalchemy.Engine, source_id: uuid.UUID) -> dict[str, object] | None:
    with sqlalchemy.orm.Session(engine) as db:
        artifact = pipeline.current_artifact(db, source_id=source_id, kind=models.ArtifactKind.TEXT)
        return artifact.content if artifact is not None else None
