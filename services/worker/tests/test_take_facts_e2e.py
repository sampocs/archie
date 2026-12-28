"""`take_facts` end to end: real jobs in a real Postgres, Anthropic (with its web searches) replayed from a recorded
real response.

Re-record `take_facts_student_loans` by deleting it and running
`uv run pytest services/worker/tests/test_take_facts_e2e.py --record-mode=once -m postgres` with `TEST_DATABASE_URL` set
(a few cents of Sonnet and web searches; needs ANTHROPIC_API_KEY in the repo root .env).
"""

from __future__ import annotations

import contextlib
import json
import pathlib
import uuid
from collections.abc import Callable, Iterator

import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_db import changes, models, session, takes
from archie_llm import llm
from archie_testing import recording
from archie_worker import handlers, loop, prompts

pytestmark = pytest.mark.postgres

Replay = Callable[[str], contextlib.AbstractContextManager[object]]

CASSETTE_DIR = pathlib.Path(__file__).parent / "cassettes"
CASSETTE = "take_facts_student_loans"
TITLE = "Federal student loans pushed up college tuition"
REASONS = ["Lenders took no risk, so colleges could raise prices without losing students"]
COUNTERPOINT = "States cut their funding over the same years, and that explains much of the rise at public colleges."
OLD_FACT = {"side": "for", "fact": "An older fact.", "source": "Somewhere", "url": "https://example.com/old"}


@pytest.fixture(autouse=True)
def recording_api_key(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """The real key while recording, a placeholder on replay."""
    recording.use_recording_api_key(request, monkeypatch)


@pytest.fixture
def engine(migrated_database_url: str) -> Iterator[sqlalchemy.Engine]:
    """An engine on the migrated test database."""
    database_engine = session.engine_for(migrated_database_url)
    yield database_engine
    database_engine.dispose()


@pytest.fixture
def replay(request: pytest.FixtureRequest) -> Replay:
    """Returns `use_cassette(name)`: the recorded Anthropic HTTP for one test, replayable any number of times."""
    recorder = recording.vcr_for(request, cassette_dir=CASSETTE_DIR)
    return lambda name: recorder.use_cassette(f"{name}.yaml", allow_playback_repeats=True)


def _add_take(engine: sqlalchemy.Engine, *, is_whitelisted: bool = True, counterpoint: str | None = None) -> uuid.UUID:
    """A take saved from a chat, with its `take_facts` job queued; the search job beside it is dropped."""
    with sqlalchemy.orm.Session(engine) as db:
        user = models.User(apple_sub=f"sub-{uuid.uuid4()}", is_whitelisted=is_whitelisted)
        db.add(user)
        db.flush()
        changes.lock_user_writes(db, user.id)
        take = takes.create(
            db, user_id=user.id, title=TITLE, reasons=REASONS, counterpoint=counterpoint, source_id=None
        )
        db.execute(sqlalchemy.delete(models.Job).where(models.Job.kind == models.JobKind.EMBED.value))
        db.commit()
        return take.id


def _change_take(engine: sqlalchemy.Engine, take_id: uuid.UUID, **values: object) -> None:
    with sqlalchemy.orm.Session(engine) as db:
        db.execute(sqlalchemy.update(models.Take).where(models.Take.id == take_id).values(**values))
        db.commit()


def _take(engine: sqlalchemy.Engine, take_id: uuid.UUID) -> models.Take:
    with sqlalchemy.orm.Session(engine) as db:
        return db.get_one(models.Take, take_id)


def _calls(engine: sqlalchemy.Engine) -> list[models.LlmCall]:
    with sqlalchemy.orm.Session(engine) as db:
        return list(db.scalars(sqlalchemy.select(models.LlmCall)))


def test_a_take_gets_sourced_facts_and_a_counterpoint(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """Every fact names a side, a source and a page the searches returned; a take without a counterpoint gets one."""
    take_id = _add_take(engine)
    seq_before = _take(engine, take_id).change_seq

    with replay(CASSETTE):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    take = _take(engine, take_id)
    assert take.facts_status == models.TakeFactsStatus.READY
    assert take.change_seq > seq_before
    assert 2 <= len(take.facts) <= prompts.MAX_TAKE_FACTS
    # The claim is contested, so an honest look finds both sides.
    assert {fact["side"] for fact in take.facts} == {side.value for side in models.FactSide}
    assert all(fact["fact"] and fact["source"] and fact["url"].startswith("https://") for fact in take.facts)
    assert take.counterpoint

    [call] = _calls(engine)
    assert (call.step, call.model, call.source_id) == (models.JobKind.TAKE_FACTS.value, llm.SONNET, None)


def test_the_counterpoint_the_chat_wrote_is_kept(engine: sqlalchemy.Engine, replay: Replay) -> None:
    """The chat wrote it with the take, so the look-up only fills in a missing one."""
    take_id = _add_take(engine, counterpoint=COUNTERPOINT)

    with replay(CASSETTE):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    take = _take(engine, take_id)
    assert (take.counterpoint, take.facts_status) == (COUNTERPOINT, models.TakeFactsStatus.READY)


def test_a_take_reworded_during_the_call_keeps_what_it_had(
    engine: sqlalchemy.Engine, replay: Replay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Facts about the old claim are dropped: the change queued its own look-up."""
    take_id = _add_take(engine)
    _change_take(engine, take_id, facts=[OLD_FACT])
    complete = llm.complete

    def complete_then_reword(*args: object, **kwargs: object) -> llm.Completion:
        completion = complete(*args, **kwargs)  # type: ignore[arg-type]
        _change_take(engine, take_id, title="Another claim")
        return completion

    monkeypatch.setattr(llm, "complete", complete_then_reword)
    with replay(CASSETTE):
        loop.run_one(engine, handlers=handlers.HANDLERS)

    take = _take(engine, take_id)
    assert (take.facts, take.facts_status) == ([OLD_FACT], models.TakeFactsStatus.CHECKING)


@pytest.mark.parametrize(
    ("checkable", "status"), [(True, models.TakeFactsStatus.CHECKING), (False, models.TakeFactsStatus.READY)]
)
def test_only_a_take_about_values_may_end_without_facts(
    engine: sqlalchemy.Engine, monkeypatch: pytest.MonkeyPatch, checkable: bool, status: models.TakeFactsStatus
) -> None:
    """For any other, facts from pages no search returned mean the look-up went wrong, so it runs again."""
    take_id = _add_take(engine)
    made_up = {**OLD_FACT, "url": "https://example.com/never-searched"}
    answer = json.dumps({"facts": [made_up] if checkable else [], "counterpoint": "But.", "checkable": checkable})
    monkeypatch.setattr(llm, "complete", lambda *_, **__: llm.Completion(model=llm.SONNET, text=answer))

    loop.run_one(engine, handlers=handlers.HANDLERS)

    take = _take(engine, take_id)
    assert (take.facts, take.facts_status) == ([], status)


def test_a_replaced_version_is_not_looked_up(engine: sqlalchemy.Engine) -> None:
    """A newer save queued its own job, so this one makes no call."""
    take_id = _add_take(engine)
    _change_take(engine, take_id, current_version=2)

    loop.run_one(engine, handlers=handlers.HANDLERS)

    assert _calls(engine) == []
    assert _take(engine, take_id).facts_status == models.TakeFactsStatus.CHECKING


def test_when_it_gives_up_the_page_can_say_so_and_the_old_facts_stay(engine: sqlalchemy.Engine) -> None:
    """A user without a key fails for good at once."""
    take_id = _add_take(engine, is_whitelisted=False)
    _change_take(engine, take_id, facts=[OLD_FACT])

    loop.run_one(engine, handlers=handlers.HANDLERS)

    take = _take(engine, take_id)
    assert (take.facts, take.facts_status) == ([OLD_FACT], models.TakeFactsStatus.FAILED)
