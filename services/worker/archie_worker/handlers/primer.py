"""`primer`: write the background a source assumes its reader already has, as markdown.

It makes no cards: a source's cards are made in a chat with the owner once they mark it done, and a rewritten primer
leaves the cards an earlier one made alone. A trailing foundation-cards block (older recordings, or a model that
writes one anyway) is split off and dropped.

A book has no text: its primer is a spoiler-free one written from the title and author, searching the web when the
model doesn't know the book (the book's cards come when it is finished).
"""

from __future__ import annotations

import datetime
import uuid

import sqlalchemy.orm
from archie_db import jobs, models, pipeline
from archie_llm import llm

from archie_worker import keys, prompts
from archie_worker.handlers import _llm_step

MAX_OUTPUT_TOKENS = 6000


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Write the source's primer with the model and store it as the next primer version."""
    source = db.get(models.Source, uuid.UUID(job.payload[pipeline.SOURCE_ID_KEY]))
    if source is not None and source.kind == models.SourceKind.BOOK:
        _handle_book(db, job, source=source)
        return

    run = _llm_step.prepare_run(db, job, step=models.JobKind.PRIMER)
    if run is None:
        return

    completion = _llm_step.call_model(
        db,
        run,
        model_pair=llm.PRIMER_MODELS,
        system=prompts.PRIMER_SYSTEM,
        max_tokens=MAX_OUTPUT_TOKENS,
    )
    output = prompts.split_primer_output(completion.text)

    source = _llm_step.lock_live_source(db, run)
    if source is None:
        return

    pipeline.write_artifact(
        db,
        source=source,
        kind=models.ArtifactKind.PRIMER,
        content={"markdown": output.markdown},
        model=completion.model,
        prompt_version=prompts.PRIMER_PROMPT_VERSION,
    )
    jobs.enqueue_embed(db, user_id=source.user_id, item_kind=models.SearchItemKind.SOURCE, item_id=source.id)

    pipeline.finish_step(db, source=source)


def _handle_book(db: sqlalchemy.orm.Session, job: models.Job, *, source: models.Source) -> None:
    """Write a book's spoiler-free primer from its title and author."""
    run = _prepare_book_run(db, job, source=source)
    if run is None:
        return

    completion = _llm_step.call_model(
        db,
        run,
        model_pair=llm.PRIMER_MODELS,
        system=prompts.BOOK_PRIMER_SYSTEM,
        max_tokens=MAX_OUTPUT_TOKENS,
        tools=[llm.WEB_SEARCH_TOOL],
    )

    locked = _llm_step.lock_live_source(db, run)
    if locked is None:
        return
    pipeline.write_artifact(
        db,
        source=locked,
        kind=models.ArtifactKind.PRIMER,
        content={"markdown": completion.text.strip()},
        model=completion.model,
        prompt_version=prompts.BOOK_PRIMER_PROMPT_VERSION,
    )
    jobs.enqueue_embed(db, user_id=locked.user_id, item_kind=models.SearchItemKind.SOURCE, item_id=locked.id)
    pipeline.finish_step(db, source=locked)


def _prepare_book_run(
    db: sqlalchemy.orm.Session, job: models.Job, *, source: models.Source
) -> _llm_step.StepRun | None:
    """Build the book primer's call and commit; None when the book was deleted. A user without a key fails at once."""
    if source.deleted_at is not None:
        return None

    api_key = keys.anthropic_key_for(db.get_one(models.User, source.user_id))
    run = _llm_step.StepRun(
        source_id=source.id,
        user_id=source.user_id,
        kind=models.SourceKind.BOOK,
        context=llm.CallContext(user_id=source.user_id, source_id=source.id, job_id=job.id, step=models.JobKind.PRIMER),
        api_key=api_key,
        user_message=prompts.book_primer_message(
            title=source.title or "", author=source.author, today=datetime.datetime.now(datetime.UTC).date()
        ),
    )
    db.commit()
    return run
