"""`book_cards`: review cards for a finished book, from its refresher and the owner's notes or thoughts on it.

The model first names the book's kind, which sets how many cards it gets however long the book is (the workshop
rule); the list is cut to that kind's cap here as well. It runs only for a live, finished book that still has cards on
and has a current refresher. A refresher replaced during the model call is skipped (whatever replaced it queues its own
work). There is no failure hook: a book without cards still reads fine.

`_card_step` makes the call and replaces the old cards.
"""

from __future__ import annotations

import pydantic
import sqlalchemy.orm
from archie_db import models
from archie_llm import llm

from archie_worker import prompts
from archie_worker.handlers import _card_step

MAX_OUTPUT_TOKENS = 6000

# The most cards each kind of book gets: the top of the prompt's range for it.
BOOK_CARD_CAPS: dict[prompts.BookKind, int] = {
    prompts.BookKind.HOW_TO: 6,
    prompts.BookKind.IDEA: 10,
    prompts.BookKind.TEXTBOOK: 15,
}


class _BookCardsOutput(pydantic.BaseModel):
    book_kind: prompts.BookKind
    cards: list[_card_step.WrittenSourceCard]


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Replace the book's cards with new ones written from its current refresher, capped by the book's kind."""
    _card_step.write_source_cards(db, job, writer=_WRITER, is_ready=_is_ready, build_message=_build_message)


def _is_ready(source: models.Source) -> bool:
    return source.kind == models.SourceKind.BOOK.value and source.state == models.SourceState.CONSUMED.value


def _build_message(source: models.Source, summary: models.SourceArtifact) -> str:
    return prompts.book_cards_message(
        title=source.title or "",
        author=source.author,
        notes=source.note_markdown,
        thoughts=source.note,
        write_up=summary.content,
    )


def _read_cards(text: str) -> list[_card_step.WrittenSourceCard]:
    output = _BookCardsOutput.model_validate_json(text)
    return output.cards[: BOOK_CARD_CAPS[output.book_kind]]


_WRITER = _card_step.CardWriter(
    step=models.JobKind.BOOK_CARDS,
    model_pair=llm.BOOK_CARDS_MODELS,
    system=prompts.BOOK_CARDS_SYSTEM,
    json_schema=prompts.BOOK_CARDS_SCHEMA,
    max_tokens=MAX_OUTPUT_TOKENS,
    read_cards=_read_cards,
)
