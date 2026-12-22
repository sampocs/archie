"""Ask's `propose_card_changes` tool: several changes to one item's cards (edit, add, remove), applied as one.

A split, a merge or "add a card on X" to a source, take or topic is one change for the owner, so it is one proposal
holding a row per card. Every row is on the same item: each edited or removed card must be the owner's live card on
it, named once, and an edited row must change something. A new card's kind is the model's on a source (a chat kind,
concept by default), always `take` on a take and `foundation` on a topic.

A proposal changes nothing: it is validated here, shown to the owner at once as a `card_changes` event carrying the
row as the phone will pull it, and stored with the answer by `save_proposals`, which marks the chat's earlier open
card-changes proposals `replaced`. The owner's Apply goes through `archie_api.ask.card_change_routes`. A bad input goes
back to the model as an error result it can fix.
"""

from __future__ import annotations

import datetime
import json
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import pydantic
import sqlalchemy
import sqlalchemy.orm
from archie_db import card_rows, changes, models, takes, topic_primers
from archie_llm import cards

from archie_api.ask import card_set_tools, edit_tools
from archie_api.sync import schemas

PROPOSE_CARD_CHANGES = "propose_card_changes"
TOOL_NAMES = frozenset({PROPOSE_CARD_CHANGES})

MAX_CHANGES = 10

# The keys of a stored row in `changes`, as the phone reads them.
CHANGE_KEY = "change"
CARD_ID_KEY = "card_id"
KIND_KEY = "kind"
QUESTION_KEY = "question"
ANSWER_KEY = "answer"
DETAIL_KEY = "detail"
BEFORE_KEY = "before"
BASE_VERSION_KEY = "base_version"
# The card's number in the item's card list (oldest first, as Edit cards shows it and the model reads it); a new card
# takes the next free number. Older rows have none.
NUMBER_KEY = "number"

PROPOSE_CARD_CHANGES_TOOL: dict[str, Any] = {
    "name": PROPOSE_CARD_CHANGES,
    "description": (
        "Propose several changes to the review cards of one item at once: split a card, merge cards, or add cards "
        "beside it. item: the source (id: source id), the take (id: take id) or the topic (kind topic_primer, id: a "
        "topic primer id or the topic id) every card belongs to. changes: 1 to "
        f"{MAX_CHANGES} rows, each one of: edited (card_id: the card; its new question, short answer and detail), new "
        "(card_id null; the card's question, answer and detail; kind: concept, mechanism, number or foundation on a "
        "source, else null) or removed (card_id: the card; question, answer and detail are ignored, send empty ones). "
        "kind is null except on a new card. detail: the lines shown after the answer, one per item, an empty list for "
        "none; copy an edited card's lines from read_item unless the owner asked to change them. An edited card keeps "
        "its review history. The owner sees every row with a Keep tick and taps Apply; nothing changes before that. "
        "To change an open proposal, call this again with the whole new set."
    ),
    "input_schema": edit_tools.strict_object(
        {
            "item": edit_tools.strict_object(
                {
                    "kind": {"type": "string", "enum": [kind.value for kind in models.SearchItemKind]},
                    "id": {"type": "string"},
                }
            ),
            "description": {"type": "string", "description": "One short line telling the owner what changes."},
            "changes": {
                "type": "array",
                "items": edit_tools.strict_object(
                    {
                        "change": {"type": "string", "enum": [change.value for change in models.CardChange]},
                        "card_id": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                        "kind": {
                            "anyOf": [
                                {"type": "string", "enum": [kind.value for kind in card_set_tools.CARD_KINDS]},
                                {"type": "null"},
                            ]
                        },
                        "question": {"type": "string"},
                        "answer": {"type": "string"},
                        "detail": cards.DETAIL_SCHEMA,
                    }
                ),
            },
        }
    ),
    # Not strict: with it, the request's strict tools compile to a grammar Anthropic refuses as too large. The input is
    # validated here (`CardChangesIn`) and a bad one goes back to the model as an error it can fix.
}
TOOLS: list[dict[str, Any]] = [PROPOSE_CARD_CHANGES_TOOL]


class ItemIn(pydantic.BaseModel):
    """The item whose cards change: a source, a take, or a topic (named by a primer version or the topic)."""

    kind: models.SearchItemKind
    id: uuid.UUID


class ChangeIn(pydantic.BaseModel):
    """One row as the model gives it; which fields count depends on `change` (see `_checked_row`), so every field but
    `change` may be left out (the tool isn't strict, and a removed row needs only the card's id)."""

    change: models.CardChange
    card_id: uuid.UUID | None = None
    kind: models.CardKind | None = None
    question: str = pydantic.Field(default="", max_length=edit_tools.MAX_QUESTION_CHARACTERS)
    answer: str = pydantic.Field(default="", max_length=edit_tools.MAX_ANSWER_CHARACTERS)
    detail: list[str] = pydantic.Field(default_factory=list)


class CardChangesIn(pydantic.BaseModel):
    """A whole card-changes proposal, as the tool (and the test seed route) takes it."""

    item: ItemIn
    description: str = pydantic.Field(min_length=1, max_length=edit_tools.MAX_DESCRIPTION_CHARACTERS)
    changes: list[ChangeIn] = pydantic.Field(min_length=1, max_length=MAX_CHANGES)

    @pydantic.field_validator("description")
    @classmethod
    def _not_blank(cls, text: str) -> str:
        if not text.strip():
            raise ValueError("must not be blank")
        return text.strip()


@dataclass(frozen=True)
class Item:
    """A live item whose cards can change; `id` is the source, the take, or the topic's current primer."""

    kind: models.SearchItemKind
    id: uuid.UUID
    title: str
    # A topic's cards sit on its primer versions, so they are matched by topic.
    topic_id: uuid.UUID | None = None


@dataclass(frozen=True)
class Proposal:
    """A validated card-changes proposal, kept until the answer is stored and shown to the owner at once as a
    `card_changes` event."""

    id: uuid.UUID
    item: Item
    description: str
    changes: list[dict[str, Any]]
    # When the model proposed it; stored as the row's `created_at`, so rows saved together keep their order.
    created_at: datetime.datetime

    def to_event(self, *, conversation_id: uuid.UUID, message_id: uuid.UUID) -> dict[str, Any]:
        """The `card_changes` event's data: the row as the phone will pull it, positioned 0 until the answer is
        stored."""
        row = schemas.CardChangeProposalOut(
            id=self.id,
            conversation_id=conversation_id,
            message_id=message_id,
            item_kind=self.item.kind.value,
            item_id=self.item.id,
            title=self.item.title,
            description=self.description,
            changes=self.changes,
            status=models.CardChangesStatus.PROPOSED.value,
            kept=None,
            applied=None,
            created_at=self.created_at,
            updated_at=self.created_at,
            change_seq=0,
        )
        return row.model_dump(mode="json")


@dataclass(frozen=True)
class ToolOutcome:
    """The tool's result block for the model, and the proposal it made, if any."""

    result: dict[str, Any]
    proposal: Proposal | None = None


def run(engine: sqlalchemy.Engine, *, user_id: int, tool_use_id: str, tool_input: object) -> ToolOutcome:
    """Validate a `propose_card_changes` call in a short session of its own; a bad input is an error result the model
    can act on."""
    try:
        with sqlalchemy.orm.Session(engine) as db:
            proposal = proposal_of(db, user_id=user_id, tool_input=tool_input)
    except (edit_tools.ToolInputError, pydantic.ValidationError) as error:
        return ToolOutcome(
            result={
                "type": "tool_result",
                "tool_use_id": tool_use_id,
                "is_error": True,
                "content": edit_tools.error_text(error),
            }
        )

    payload = {"proposal_id": str(proposal.id), "status": edit_tools.PROPOSED}
    return ToolOutcome(
        result={"type": "tool_result", "tool_use_id": tool_use_id, "content": json.dumps(payload)}, proposal=proposal
    )


def proposal_of(db: sqlalchemy.orm.Session, *, user_id: int, tool_input: object) -> Proposal:
    """The proposal a tool input describes, each row checked against the item's cards as they are now; raises
    `ToolInputError` or `pydantic.ValidationError` for an input the model can fix."""
    parsed = CardChangesIn.model_validate(tool_input)
    item = live_item(db, user_id=user_id, kind=parsed.item.kind, item_id=parsed.item.id)
    if item is None:
        raise edit_tools.ToolInputError(
            f"There is no {parsed.item.kind.value} with id {parsed.item.id} whose cards the owner can change."
        )

    named = [row.card_id for row in parsed.changes if row.card_id is not None]
    if len(set(named)) != len(named):
        raise edit_tools.ToolInputError("A card appears in more than one row; give each card one row.")

    rows = [
        _checked_row(db, user_id=user_id, item=item, row=row, number=number)
        for number, row in enumerate(parsed.changes, start=1)
    ]
    _number_rows(rows, card_ids=[card.id for card in item_cards(db, item=item)])
    return Proposal(
        id=uuid.uuid4(),
        item=item,
        description=parsed.description,
        changes=rows,
        created_at=datetime.datetime.now(tz=datetime.UTC),
    )


def live_item(
    db: sqlalchemy.orm.Session, *, user_id: int, kind: models.SearchItemKind, item_id: uuid.UUID
) -> Item | None:
    """The user's item whose cards can change now, or None: a live, unmerged source with cards on, a live take, or a
    live topic with a current primer (named by any of its primer versions or the topic itself)."""
    if kind == models.SearchItemKind.SOURCE:
        source = db.get(models.Source, item_id)
        if source is None or source.user_id != user_id or source.deleted_at is not None:
            return None
        if source.merged_into_id is not None or source.cards_off:
            return None
        return Item(kind=kind, id=item_id, title=source.title or source.url)
    if kind == models.SearchItemKind.TAKE:
        take = db.get(models.Take, item_id)
        if take is None or take.user_id != user_id or take.deleted_at is not None:
            return None
        return Item(kind=kind, id=item_id, title=take.title)

    primer = db.get(models.TopicPrimer, item_id)
    topic = db.get(models.Topic, primer.topic_id if primer is not None else item_id)
    if topic is None or topic.user_id != user_id or topic.removed_at is not None or topic.merged_into_id is not None:
        return None
    current = topic_primers.current(db, topic_id=topic.id)
    if current is None:
        return None
    return Item(kind=kind, id=current.id, title=topic.name, topic_id=topic.id)


def item_cards(db: sqlalchemy.orm.Session, *, item: Item) -> list[models.Card]:
    """The item's live cards in the order the owner sees them numbered (oldest first)."""
    statement = sqlalchemy.select(models.Card).where(models.Card.deleted_at.is_(None))
    if item.kind == models.SearchItemKind.SOURCE:
        statement = statement.where(models.Card.source_id == item.id)
    elif item.kind == models.SearchItemKind.TAKE:
        statement = statement.where(models.Card.take_id == item.id)
    else:
        primer_ids = sqlalchemy.select(models.TopicPrimer.id).where(models.TopicPrimer.topic_id == item.topic_id)
        statement = statement.where(models.Card.topic_primer_id.in_(primer_ids))
    return list(db.scalars(statement.order_by(models.Card.created_at, models.Card.id)))


def card_is_on_item(db: sqlalchemy.orm.Session, *, card: models.Card, item: Item) -> bool:
    """Whether the card came from the item (a topic's card from any of its primer versions)."""
    if item.kind == models.SearchItemKind.SOURCE:
        return card.source_id == item.id
    if item.kind == models.SearchItemKind.TAKE:
        return card.take_id == item.id
    if card.topic_primer_id is None:
        return False
    return db.get_one(models.TopicPrimer, card.topic_primer_id).topic_id == item.topic_id


def new_card(
    db: sqlalchemy.orm.Session, *, item: Item, user_id: int, message_id: uuid.UUID, row: dict[str, Any]
) -> models.Card:
    """A new row's card on the item (a take's on its current version), unreviewed; the caller adds it."""
    card = models.Card(
        id=uuid.uuid4(),
        user_id=user_id,
        message_id=message_id,
        kind=row[KIND_KEY],
        question=row[QUESTION_KEY],
        answer=row[ANSWER_KEY],
        detail=card_rows.joined_detail(row[DETAIL_KEY]),
        change_seq=changes.next_change_seq(),
    )
    if item.kind == models.SearchItemKind.SOURCE:
        card.source_id = item.id
    elif item.kind == models.SearchItemKind.TAKE:
        version = takes.current_version(db, take=db.get_one(models.Take, item.id))
        card.take_id = item.id
        card.take_version_id = version.id if version is not None else None
    else:
        card.topic_primer_id = item.id
    return card


def save_proposals(
    db: sqlalchemy.orm.Session,
    *,
    user_id: int,
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    proposals: Sequence[Proposal],
) -> None:
    """Store the answer's card-changes proposals; each replaces every earlier still-open one in the chat.

    The model re-proposes the whole set on every change, so only the newest is open. The caller holds the user's
    write lock and has added the answer row.
    """
    for proposal in proposals:
        add_proposal(db, user_id=user_id, conversation_id=conversation_id, message_id=message_id, proposal=proposal)


def add_proposal(
    db: sqlalchemy.orm.Session,
    *,
    user_id: int,
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    proposal: Proposal,
) -> models.CardChangeProposal:
    """Mark the chat's open card-changes proposals replaced and add this one, open; the caller holds the user's write
    lock."""
    db.execute(
        sqlalchemy.update(models.CardChangeProposal)
        .where(
            models.CardChangeProposal.conversation_id == conversation_id,
            models.CardChangeProposal.status == models.CardChangesStatus.PROPOSED.value,
        )
        .values(
            status=models.CardChangesStatus.REPLACED.value,
            updated_at=sqlalchemy.func.now(),
            change_seq=changes.next_change_seq(),
        )
    )
    row = models.CardChangeProposal(
        id=proposal.id,
        user_id=user_id,
        conversation_id=conversation_id,
        message_id=message_id,
        item_kind=proposal.item.kind.value,
        item_id=proposal.item.id,
        title=proposal.item.title,
        description=proposal.description,
        changes=proposal.changes,
        status=models.CardChangesStatus.PROPOSED.value,
        created_at=proposal.created_at,
        updated_at=proposal.created_at,
        change_seq=changes.next_change_seq(),
    )
    db.add(row)
    db.flush()
    return row


def _number_rows(rows: list[dict[str, Any]], *, card_ids: Sequence[uuid.UUID]) -> None:
    """Give each row its card's number in the item's list, and new cards the numbers after the last card, so the
    proposal names a card the way the owner does ("remove card 3")."""
    numbers = {str(card_id): number for number, card_id in enumerate(card_ids, start=1)}
    next_number = len(card_ids) + 1
    for row in rows:
        if row[CARD_ID_KEY] is not None:
            row[NUMBER_KEY] = numbers[row[CARD_ID_KEY]]
            continue
        row[NUMBER_KEY] = next_number
        next_number += 1


def _checked_row(db: sqlalchemy.orm.Session, *, user_id: int, item: Item, row: ChangeIn, number: int) -> dict[str, Any]:
    """The row in its stored shape, or a `ToolInputError` naming the row (1-based `number`)."""
    if row.change == models.CardChange.NEW:
        if row.card_id is not None:
            raise edit_tools.ToolInputError(f"Row {number} is new, so its card_id must be null.")
        question, answer = _texts(row, number=number)
        return {
            CHANGE_KEY: row.change.value,
            CARD_ID_KEY: None,
            KIND_KEY: _new_card_kind(item, kind=row.kind, number=number).value,
            QUESTION_KEY: question,
            ANSWER_KEY: answer,
            DETAIL_KEY: card_rows.detail_lines(row.detail),
            BEFORE_KEY: None,
            BASE_VERSION_KEY: None,
        }

    # An edited or removed row names one of the item's live cards, read as it is now.
    card = card_rows.owned_live_card(db, user_id=user_id, card_id=row.card_id) if row.card_id is not None else None
    if card is None or not card_is_on_item(db, card=card, item=item):
        raise edit_tools.ToolInputError(
            f"Row {number}: there is no card with id {row.card_id} among the owner's cards on {item.title}."
        )
    current_detail = card_rows.detail_lines(card.detail.split(card_rows.DETAIL_SEPARATOR))
    now = {QUESTION_KEY: card.question, ANSWER_KEY: card.answer, DETAIL_KEY: current_detail}
    if row.change == models.CardChange.REMOVED:
        return _stored_row(row.change, card=card, text=now, before=None)

    question, answer = _texts(row, number=number)
    after = {QUESTION_KEY: question, ANSWER_KEY: answer, DETAIL_KEY: card_rows.detail_lines(row.detail)}
    if after == now:
        raise edit_tools.ToolInputError(
            f"Row {number} is exactly what the card says now; change only what the owner asked for, or leave it out."
        )
    return _stored_row(row.change, card=card, text=after, before=now)


def _stored_row(
    change: models.CardChange, *, card: models.Card, text: dict[str, Any], before: dict[str, Any] | None
) -> dict[str, Any]:
    """An edited or removed row: the card, its text after the change (a removed card's as it is), and its version."""
    return {
        CHANGE_KEY: change.value,
        CARD_ID_KEY: str(card.id),
        KIND_KEY: card.kind,
        **text,
        BEFORE_KEY: before,
        BASE_VERSION_KEY: card.version,
    }


def _texts(row: ChangeIn, *, number: int) -> tuple[str, str]:
    """An edited or new row's question and answer, stripped; both required."""
    question, answer = row.question.strip(), row.answer.strip()
    if not question or not answer:
        raise edit_tools.ToolInputError(f"Row {number} needs a question and an answer.")
    return question, answer


def _new_card_kind(item: Item, *, kind: models.CardKind | None, number: int) -> models.CardKind:
    """A take's cards are take cards and a topic's foundation cards; a source's take the model's chat kind."""
    if item.kind == models.SearchItemKind.TAKE:
        return models.CardKind.TAKE
    if item.kind == models.SearchItemKind.TOPIC_PRIMER:
        return models.CardKind.FOUNDATION
    if kind is None:
        return models.CardKind.CONCEPT
    if kind not in card_set_tools.CARD_KINDS:
        allowed = ", ".join(allowed.value for allowed in card_set_tools.CARD_KINDS)
        raise edit_tools.ToolInputError(f"Row {number}: kind must be one of {allowed}.")
    return kind
