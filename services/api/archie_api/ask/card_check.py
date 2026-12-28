"""A second look at a chat's first card set, for cards that state a disputed claim as fact.

Ask knows a claim is disputed (it offers the same one as a take, "Evidence is mixed") and still writes the card, and
judging its own cards it called every one undisputed. A separate call that sees only the cards and takes catches them.
It runs only when the set has takes, so cards on plain facts cost nothing extra, and only on the chat's first open
set: later ones carry cards the owner has seen, which they alone may change.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import anthropic
import pydantic
import sqlalchemy
import sqlalchemy.orm
from archie_db import models
from archie_llm import llm
from archie_shared import logging

from archie_api.ask import card_set_tools

MAX_TOKENS = 4000
TIMEOUT_SECONDS = 30

CHECK_SYSTEM = """You check review cards before their owner sees them. A card is a fact to remember, so it may only \
state what informed people agree on. The takes beside the cards are opinions the owner may hold.

Judge each card on its own, in order:
- claim: what the reader has to accept as true for the question, answer and detail to make sense, in one plain \
sentence. A question can carry a claim: "Why can rent caps let landlords neglect repairs?" claims that they do.
- disputed: true when experts disagree about that claim or how much it matters, or when it says the same as one of the \
takes. A definition, a date, a figure, how a rule or tool works, what a named theory says, and a textbook mechanism \
most experts accept are not disputed, even when people argue about whether the thing is good.
- fix: when disputed, one short sentence on how to keep what nobody disputes: a narrower question, or asking what the \
theory says, by its name if it has one, with a detail line that it is disputed. Say "Drop it" when nothing is left. \
Otherwise empty."""

CHECK_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "cards": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "number": {"type": "integer"},
                    "claim": {"type": "string"},
                    "disputed": {"type": "boolean"},
                    "fix": {"type": "string"},
                },
                "required": ["number", "claim", "disputed", "fix"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["cards"],
    "additionalProperties": False,
}

_logger = logging.get_logger(logging.LoggerName.API, "ask")


class _Verdict(pydantic.BaseModel):
    number: int
    claim: str
    disputed: bool
    fix: str


class _Verdicts(pydantic.BaseModel):
    cards: list[_Verdict]


def problem_with(
    engine: sqlalchemy.Engine,
    *,
    user_id: int,
    conversation_id: uuid.UUID,
    api_key: str,
    card_set: card_set_tools.CardSetIn,
) -> str | None:
    """What the model should change about the set's disputed cards, or None when it can be shown as it is.

    A check that fails lets the set through: the owner still reviews every card before saving.
    """
    if not card_set.cards or not card_set.takes or _has_open_set(engine, conversation_id=conversation_id):
        return None

    try:
        completion = llm.complete(
            engine,
            api_key=api_key,
            context=llm.CallContext(user_id=user_id, source_id=None, job_id=None, step=llm.CARD_CHECK_STEP),
            models=llm.CARD_CHECK_MODELS,
            system=CHECK_SYSTEM,
            user_message=_message(card_set),
            max_tokens=MAX_TOKENS,
            json_schema=CHECK_SCHEMA,
            timeout_seconds=TIMEOUT_SECONDS,
        )
        verdicts = _Verdicts.model_validate_json(completion.text)
    except (anthropic.APIError, llm.ModelOutputError, pydantic.ValidationError) as error:
        _logger.warning("Card check failed for conversation %s: %r", conversation_id, error)
        return None

    disputed = [verdict for verdict in verdicts.cards if verdict.disputed]
    if not disputed:
        return None
    lines = [
        f"- card {verdict.number} states a disputed claim as fact: {verdict.claim} {verdict.fix}"
        for verdict in disputed
    ]
    return "\n".join(
        [
            "Not shown to the owner yet. Call propose_cards again with the whole set, takes included, and only these "
            "cards changed or dropped:",
            *lines,
        ]
    )


def _has_open_set(engine: sqlalchemy.Engine, *, conversation_id: uuid.UUID) -> bool:
    with sqlalchemy.orm.Session(engine) as db:
        open_set = db.scalar(
            sqlalchemy.select(models.CardSetProposal.id)
            .where(
                models.CardSetProposal.conversation_id == conversation_id,
                models.CardSetProposal.status == models.CardSetStatus.PROPOSED,
            )
            .limit(1)
        )
    return open_set is not None


def _message(card_set: card_set_tools.CardSetIn) -> str:
    """The cards by number and the takes' titles, as JSON."""
    cards = [
        {"number": number, "question": card.question, "answer": card.answer, "detail": card.detail}
        for number, card in enumerate(card_set.cards, start=1)
    ]
    return json.dumps({"cards": cards, "takes": [take.title for take in card_set.takes]}, ensure_ascii=False)
