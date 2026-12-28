"""`take_facts`: look up the facts for and against a take on the web, and write its counterpoint when it has none.

It runs after a take is saved, for its current version and claim only: a take changed or deleted before or during the
call is left alone, since whatever changed it queued its own look-up. A fact is kept only when its link is a page the
call's searches returned, so the page never shows a made-up source. When the job gives up, the failure hook marks the
look-up failed and the take page offers Try again; the facts from an earlier look-up stay.

One call searches and answers in the schema, as `write_book` does. Follows the loop's handler contract: read and
commit, call the model holding no transaction, then lock and write.
"""

from __future__ import annotations

import datetime
import uuid
from dataclasses import dataclass

import pydantic
import sqlalchemy
import sqlalchemy.orm
from archie_db import changes, jobs, models, takes
from archie_llm import llm

from archie_worker import keys, prompts

# Searches, thinking and the short answer share the budget.
MAX_OUTPUT_TOKENS = 8000


class _Fact(pydantic.BaseModel):
    side: models.FactSide
    fact: str = pydantic.Field(min_length=1)
    source: str = pydantic.Field(min_length=1)
    url: str = pydantic.Field(min_length=1)


class _TakeFactsOutput(pydantic.BaseModel):
    # False for a take purely about values, which no fact settles.
    checkable: bool
    facts: list[_Fact]
    counterpoint: str


@dataclass(frozen=True)
class _FactsRun:
    """What the model call and the write need after the first transaction ends."""

    version_id: uuid.UUID
    user_id: int
    title: str
    context: llm.CallContext
    api_key: str
    user_message: str


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Store the take's facts and any missing counterpoint, if it still says what was checked."""
    run = _prepare(db, job)
    if run is None:
        return

    engine = db.get_bind()
    assert isinstance(engine, sqlalchemy.Engine)
    completion = llm.complete(
        engine,
        api_key=run.api_key,
        context=run.context,
        models=llm.TAKE_FACTS_MODELS,
        system=prompts.TAKE_FACTS_SYSTEM,
        user_message=run.user_message,
        max_tokens=MAX_OUTPUT_TOKENS,
        json_schema=prompts.TAKE_FACTS_SCHEMA,
        tools=[llm.DIRECT_WEB_SEARCH_TOOL],
    )
    found = _TakeFactsOutput.model_validate_json(completion.text)
    sourced = [fact for fact in found.facts if fact.url in completion.searched_urls]
    # The loop tries again, and the page offers Try again once it gives up: "no facts found" would be wrong here.
    if found.checkable and not sourced:
        raise ValueError(f"take_facts found no sourced facts for version {run.version_id}")

    changes.lock_user_writes(db, run.user_id)
    take = _checked_take(db, version_id=run.version_id, title=run.title)
    if take is None:
        return

    take.facts = [fact.model_dump(mode="json") for fact in sourced[: prompts.MAX_TAKE_FACTS]]
    take.facts_status = models.TakeFactsStatus.READY.value
    take.counterpoint = take.counterpoint or found.counterpoint.strip() or None
    changes.touch(take)


def mark_failed(db: sqlalchemy.orm.Session, job: models.Job, reason: str) -> None:
    """Failure hook: the take page says the look-up failed and offers Try again."""
    del reason
    version = db.get(models.TakeVersion, uuid.UUID(job.payload[jobs.TAKE_VERSION_ID_KEY]))
    if version is None:
        return

    changes.lock_user_writes(db, version.user_id)
    take = db.get_one(models.Take, version.take_id)
    db.refresh(take)
    if not takes.is_current(take, version):
        return

    take.facts_status = models.TakeFactsStatus.FAILED.value
    changes.touch(take)


def _prepare(db: sqlalchemy.orm.Session, job: models.Job) -> _FactsRun | None:
    """Read the take and build the call, then commit; None when the version is gone, replaced or still being cleaned."""
    version = db.get(models.TakeVersion, uuid.UUID(job.payload[jobs.TAKE_VERSION_ID_KEY]))
    take = db.get(models.Take, version.take_id) if version is not None else None
    if version is None or take is None or not takes.is_current(take, version) or version.body is None:
        db.commit()
        return None

    api_key = keys.anthropic_key_for(db.get_one(models.User, version.user_id))
    run = _FactsRun(
        version_id=version.id,
        user_id=version.user_id,
        title=take.title,
        context=llm.CallContext(user_id=version.user_id, source_id=None, job_id=job.id, step=models.JobKind.TAKE_FACTS),
        api_key=api_key,
        user_message=prompts.take_facts_message(
            today=datetime.datetime.now(datetime.UTC).date(), title=take.title, body=version.body
        ),
    )
    db.commit()
    return run


def _checked_take(db: sqlalchemy.orm.Session, *, version_id: uuid.UUID, title: str) -> models.Take | None:
    """The take, if it is live and still has the version and claim that were checked."""
    version = db.get_one(models.TakeVersion, version_id)
    take = db.get_one(models.Take, version.take_id)
    db.refresh(take)
    return take if takes.is_current(take, version) and take.title == title else None
