"""The steps every card writer shares: call the model, re-check what the cards are about, and replace its old cards.

`note_cards`, `book_cards` and `take_cards` each say which items get cards, what the model is told and how its answer
is read (`CardWriter`). Notes and books are both sources, so `write_source_cards` also owns their common checks.

`write_cards` holds the loop's handler contract: commit what was read, call the model holding no transaction, then
lock and write. Writing the new cards retires the item's previous ones, so a retry never doubles them and their review
history stays on the old rows.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

import pydantic
import sqlalchemy
import sqlalchemy.orm
from archie_db import card_rows, changes, models, pipeline
from archie_llm import llm

from archie_worker import keys, prompts


class WrittenCard(pydantic.BaseModel):
    """A card as the model wrote it."""

    question: str = pydantic.Field(min_length=1)
    answer: str = pydantic.Field(min_length=1)
    detail: list[str]


class WrittenSourceCard(WrittenCard):
    """A card about a source, whose kind the model picks."""

    kind: models.CardKind


@dataclass(frozen=True)
class CardWriter[CardT: WrittenCard]:
    """One card step's model call, and how its answer becomes cards."""

    step: models.JobKind
    model_pair: llm.ModelPair
    system: str
    json_schema: dict[str, Any]
    max_tokens: int
    # The answer's cards, cut to the step's cap. Raising fails the job, which leaves the old cards live.
    read_cards: Callable[[str], Sequence[CardT]]


@dataclass(frozen=True)
class CardTarget[CardT: WrittenCard]:
    """Where the new cards go, looked up under the lock."""

    # Matches every card of the item, whichever version of it they came from.
    previous_cards: sqlalchemy.ColumnElement[bool]
    # The `models.Card` columns that differ by item: what the card belongs to, and its kind.
    card_columns: Callable[[CardT], dict[str, Any]]


def write_cards[CardT: WrittenCard](
    db: sqlalchemy.orm.Session,
    job: models.Job,
    *,
    writer: CardWriter[CardT],
    user_id: int,
    source_id: uuid.UUID | None,
    user_message: str,
    find_target: Callable[[], CardTarget[CardT] | None],
) -> None:
    """Write new cards with the model and replace the item's previous ones.

    `find_target` runs under the user's write lock, after the call. It must re-read the item, and return None when it
    changed during the call and no longer wants these cards.
    """
    api_key = keys.anthropic_key_for(db.get_one(models.User, user_id))
    context = llm.CallContext(user_id=user_id, source_id=source_id, job_id=job.id, step=writer.step)
    db.commit()

    engine = db.get_bind()
    assert isinstance(engine, sqlalchemy.Engine)
    completion = llm.complete(
        engine,
        api_key=api_key,
        context=context,
        models=writer.model_pair,
        system=writer.system,
        user_message=user_message,
        max_tokens=writer.max_tokens,
        json_schema=writer.json_schema,
    )
    cards = writer.read_cards(completion.text)

    changes.lock_user_writes(db, user_id)
    target = find_target()
    if target is None:
        return

    card_rows.retire_cards(db, target.previous_cards)
    for card in cards:
        db.add(
            models.Card(
                id=uuid.uuid4(),
                user_id=user_id,
                question=card.question.strip(),
                answer=card.answer.strip(),
                detail=card_rows.joined_detail(card.detail),
                change_seq=changes.next_change_seq(),
                **target.card_columns(card),
            )
        )


def write_source_cards(
    db: sqlalchemy.orm.Session,
    job: models.Job,
    *,
    writer: CardWriter[WrittenSourceCard],
    is_ready: Callable[[models.Source], bool],
    build_message: Callable[[models.Source, models.SourceArtifact], str],
) -> None:
    """Replace a source's cards with new ones written from its current summary.

    Only a live source with cards on, a current summary and `is_ready` gets any; otherwise no call is made. All but
    `is_ready` is checked again after the call. The model also hears what the user said about earlier cards.
    """
    source = db.get(models.Source, uuid.UUID(job.payload[pipeline.SOURCE_ID_KEY]))
    summary = _summary_for_cards(db, source) if source is not None else None
    if source is None or summary is None or not is_ready(source):
        db.commit()
        return

    source_id, summary_id = source.id, summary.id
    preferences = prompts.preferences_block(card_rows.recent_preferences(db, user_id=source.user_id))

    def find_target() -> CardTarget[WrittenSourceCard] | None:
        current = db.get_one(models.Source, source_id)
        db.refresh(current)
        current_summary = _summary_for_cards(db, current)
        # Deleted, switched to no cards, or re-written during the call: whichever did it queued its own work.
        if current_summary is None or current_summary.id != summary_id:
            return None
        return CardTarget(
            previous_cards=models.Card.source_id == source_id,
            card_columns=lambda card: {
                "source_id": source_id,
                "artifact_id": summary_id,
                "kind": card.kind.value,
            },
        )

    write_cards(
        db,
        job,
        writer=writer,
        user_id=source.user_id,
        source_id=source_id,
        user_message=build_message(source, summary) + preferences,
        find_target=find_target,
    )


def _summary_for_cards(db: sqlalchemy.orm.Session, source: models.Source) -> models.SourceArtifact | None:
    """The source's current summary; None when it has none, or the source is deleted or has cards off."""
    if source.deleted_at is not None or source.cards_off:
        return None
    return pipeline.current_artifact(db, source_id=source.id, kind=models.ArtifactKind.SUMMARY)
