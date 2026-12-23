"""`take_cards`: 2-4 review cards from a take's current version, answered in the owner's own words.

It runs only for the take's current version once it has a body: a version replaced before the call is skipped, and so
is one replaced during it (the save that replaced it queued its own job). There is no failure hook: a take without
cards still reads fine, and the next save tries again.

`_card_step` makes the call and replaces the old cards. Unlike for a note or a book, the message leaves out what the
owner said about earlier cards.
"""

from __future__ import annotations

import uuid

import pydantic
import sqlalchemy.orm
from archie_db import jobs, models, takes
from archie_llm import llm

from archie_worker import prompts
from archie_worker.handlers import _card_step

MAX_TAKE_CARDS = 4
MAX_OUTPUT_TOKENS = 2000


class _TakeCardsOutput(pydantic.BaseModel):
    # An empty list would retire the old cards and write none, so it fails the call and the old cards stay live.
    cards: list[_card_step.WrittenCard] = pydantic.Field(min_length=1)


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Replace the take's cards with new ones written from its current version."""
    version = db.get(models.TakeVersion, uuid.UUID(job.payload[jobs.TAKE_VERSION_ID_KEY]))
    take = db.get(models.Take, version.take_id) if version is not None else None
    # A version still being cleaned has no body yet; `clean_take` queues this job again when it lands.
    if version is None or take is None or not takes.is_current(take, version) or version.body is None:
        db.commit()
        return

    take_id, version_id, version_number = take.id, version.id, version.version

    def find_target() -> _card_step.CardTarget[_card_step.WrittenCard] | None:
        current = db.get_one(models.Take, take_id)
        db.refresh(current)
        # Saved again or deleted during the call: a newer save queued its own job, and a deleted take wants none.
        if current.deleted_at is not None or current.current_version != version_number:
            return None
        return _card_step.CardTarget(
            previous_cards=models.Card.take_id == take_id,
            card_columns=lambda _card: {
                "take_id": take_id,
                "take_version_id": version_id,
                "kind": models.CardKind.TAKE.value,
            },
        )

    _card_step.write_cards(
        db,
        job,
        writer=_WRITER,
        user_id=take.user_id,
        source_id=None,
        user_message=prompts.take_cards_message(kind=models.TakeKind(take.kind), title=take.title, body=version.body),
        find_target=find_target,
    )


def _read_cards(text: str) -> list[_card_step.WrittenCard]:
    return _TakeCardsOutput.model_validate_json(text).cards[:MAX_TAKE_CARDS]


_WRITER = _card_step.CardWriter(
    step=models.JobKind.TAKE_CARDS,
    model_pair=llm.TAKE_CARDS_MODELS,
    system=prompts.TAKE_CARDS_SYSTEM,
    json_schema=prompts.TAKE_CARDS_SCHEMA,
    max_tokens=MAX_OUTPUT_TOKENS,
    read_cards=_read_cards,
)
