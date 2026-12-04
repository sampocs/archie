"""`load_images` end to end: a real job in a real Postgres, the image replayed from a recorded cassette.

Re-record with `uv run pytest services/worker/tests/test_load_images_e2e.py --record-mode=once -m postgres` after
deleting the cassette (it needs no API keys).
"""

from __future__ import annotations

import contextlib
import pathlib
import uuid
from collections.abc import Iterator

import pytest
import sqlalchemy
import sqlalchemy.orm
import vcr as vcr_module
from archie_db import jobs, models, session
from archie_testing import recording
from archie_worker import handlers, loop

pytestmark = pytest.mark.postgres

CASSETTE_DIR = pathlib.Path(__file__).parent / "cassettes"

IMAGE_URL = "https://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png"
REFUSED_URL = "https://127.0.0.1/x.gif"


@pytest.fixture
def engine(migrated_database_url: str) -> Iterator[sqlalchemy.Engine]:
    """An engine on the migrated test database."""
    database_engine = session.engine_for(migrated_database_url)
    yield database_engine
    database_engine.dispose()


def test_a_real_image_is_loaded_once_and_the_job_is_done(
    engine: sqlalchemy.Engine, request: pytest.FixtureRequest
) -> None:
    """The recorded image is requested exactly once (the cassette counts the replay) and the job ends done."""
    _enqueue_load_images(engine, urls=[IMAGE_URL])

    with _replay(request) as cassette:
        assert loop.run_one(engine, handlers=handlers.HANDLERS) is True

    requests_made = cassette.play_count if cassette.rewound else len(cassette.requests)
    assert requests_made == 1
    job = _only_job(engine)
    assert (job.status, job.attempts, job.max_attempts) == (models.JobStatus.DONE.value, 1, 1)


def test_a_refused_address_in_the_list_does_not_fail_the_job_or_stop_the_rest(
    engine: sqlalchemy.Engine, request: pytest.FixtureRequest
) -> None:
    """The loopback URL is refused without a request; the image after it is still loaded; the job still ends done."""
    _enqueue_load_images(engine, urls=[REFUSED_URL, IMAGE_URL])

    with _replay(request) as cassette:
        loop.run_one(engine, handlers=handlers.HANDLERS)

    requests_made = cassette.play_count if cassette.rewound else len(cassette.requests)
    assert requests_made == 1
    job = _only_job(engine)
    assert (job.status, job.last_error) == (models.JobStatus.DONE.value, None)


def _replay(
    request: pytest.FixtureRequest,
) -> contextlib.AbstractContextManager[vcr_module.cassette.Cassette]:
    recorder = recording.vcr_for(request, cassette_dir=CASSETTE_DIR)
    return recorder.use_cassette("load_images_logo.yaml", allow_playback_repeats=True)


def _enqueue_load_images(engine: sqlalchemy.Engine, *, urls: list[str]) -> None:
    with sqlalchemy.orm.Session(engine) as db:
        user = models.User(apple_sub=f"sub-{uuid.uuid4()}")
        db.add(user)
        db.flush()
        jobs.enqueue(
            db, kind=models.JobKind.LOAD_IMAGES, user_id=user.id, payload={jobs.IMAGE_URLS_KEY: urls}, max_attempts=1
        )
        db.commit()


def _only_job(engine: sqlalchemy.Engine) -> models.Job:
    with sqlalchemy.orm.Session(engine) as db:
        return db.execute(sqlalchemy.select(models.Job)).scalar_one()
