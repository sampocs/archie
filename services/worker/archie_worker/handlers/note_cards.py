"""`note_cards`: 3-5 review cards from a refreshed note's write-up, written when the owner taps Done on it.

Only when the phone doesn't make them in a chat: with Ask available, Done opens a chat that proposes the cards instead.

It runs only for a live note that is refreshed, still has cards on, and has a current summary. A write-up replaced
during the model call is skipped (the edit that replaced it refreshes the note again). There is no failure hook: a
note without cards still reads fine.

`_card_step` makes the call and replaces the old cards.
"""

from __future__ import annotations

import pydantic
import sqlalchemy.orm
from archie_db import models
from archie_llm import llm

from archie_worker import prompts
from archie_worker.handlers import _card_step

MAX_NOTE_CARDS = 5
MAX_OUTPUT_TOKENS = 2000


class _NoteCardsOutput(pydantic.BaseModel):
    # Empty is allowed: a note of errands has nothing worth remembering.
    cards: list[_card_step.WrittenSourceCard]


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Replace the note's cards with new ones written from its current summary."""
    _card_step.write_source_cards(db, job, writer=_WRITER, is_ready=_is_ready, build_message=_build_message)


def _is_ready(source: models.Source) -> bool:
    return source.kind == models.SourceKind.NOTE.value and source.refreshed_at is not None


def _build_message(source: models.Source, summary: models.SourceArtifact) -> str:
    return prompts.note_cards_message(
        title=source.title or "", markdown=source.note_markdown or "", write_up=summary.content
    )


def _read_cards(text: str) -> list[_card_step.WrittenSourceCard]:
    return _NoteCardsOutput.model_validate_json(text).cards[:MAX_NOTE_CARDS]


_WRITER = _card_step.CardWriter(
    step=models.JobKind.NOTE_CARDS,
    model_pair=llm.NOTE_CARDS_MODELS,
    system=prompts.NOTE_CARDS_SYSTEM,
    json_schema=prompts.NOTE_CARDS_SCHEMA,
    max_tokens=MAX_OUTPUT_TOKENS,
    read_cards=_read_cards,
)
