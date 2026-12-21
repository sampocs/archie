"""`analyze`: summarize a source's text and file it.

Each run writes the next summary version. It makes no cards: a source's cards are made in a chat with the owner once
they mark it done, and a re-analysis leaves the cards it already has alone.
"""

from __future__ import annotations

import json
from typing import Any

import sqlalchemy.orm
from archie_db import jobs, models, pipeline, user_topics
from archie_llm import llm

from archie_worker import prompts, timestamps
from archie_worker.handlers import _llm_step

MAX_OUTPUT_TOKENS = 8000


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Analyze the source's text with the model and store the summary and the source's progress."""
    run = _llm_step.prepare_run(db, job, step=models.JobKind.ANALYZE)
    if run is None:
        return

    completion = _llm_step.call_model(
        db,
        run,
        model_pair=llm.ANALYZE_MODELS,
        system=prompts.ANALYZE_SYSTEM,
        max_tokens=MAX_OUTPUT_TOKENS,
        json_schema=prompts.ANALYSIS_SCHEMA,
    )
    analysis = json.loads(completion.text)
    _clean_timestamps(analysis)

    source = _llm_step.lock_live_source(db, run)
    if source is None:
        return

    pipeline.write_artifact(
        db,
        source=source,
        kind=models.ArtifactKind.SUMMARY,
        content=analysis,
        model=completion.model,
        prompt_version=prompts.ANALYZE_PROMPT_VERSION,
    )
    jobs.enqueue_embed(db, user_id=source.user_id, item_kind=models.SearchItemKind.SOURCE, item_id=source.id)

    # File each source once, after its first summary; a re-analysis never overrides a topic the user chose. Queued
    # before `finish_step` so a newsletter's kind (news or essay) is known when the brief rewrite it queues runs.
    user = db.get_one(models.User, source.user_id)
    if source.domain is None and user.topics_chosen_at is not None:
        user_topics.enqueue_file_topic(db, source=source)
    pipeline.finish_step(db, source=source)


def _clean_timestamps(analysis: dict[str, Any]) -> None:
    """Strip brackets from the model's key-idea and number timestamps and null any that still are not a time."""
    summary = analysis["summary"]
    for item in [*summary["key_ideas"], *summary["numbers"]]:
        item["timestamp"] = timestamps.clean_model_timestamp(item["timestamp"])
