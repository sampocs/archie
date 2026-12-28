"""Ask's `propose_cards` tool: a cheat sheet, review cards and takes from the chat, which the owner saves from the chat.

Cards are facts to remember; takes are opinions the owner may hold. Both sit in one proposal the owner sees whole. A
take may name one the owner already holds (`adds_to_take_id`), whose reasons it then adds to.

In a chat about a library item (a note, article, episode, newsletter or book; not a chat item) the set is the item's
own cards: it is titled after the item and has no cheat sheet, since the item already has its summary.

A proposal changes nothing: it is validated here, shown to the owner at once as a `cards` event carrying the row as
the phone will pull it, and stored with the answer by `save_proposals`, which marks the chat's earlier open proposals
`replaced`. The owner's Save goes through `archie_api.ask.card_routes`. A bad input goes back to the model as an
error result it can fix.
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
from archie_db import card_rows, changes, models
from archie_llm import cards

from archie_api.ask import edit_tools
from archie_api.sync import schemas, take_actions

PROPOSE_CARDS = "propose_cards"
TOOL_NAMES = frozenset({PROPOSE_CARDS})

MAX_TITLE_CHARACTERS = 120
MAX_CHEAT_SHEET_CHARACTERS = 20_000
MAX_CARDS = 10
# The prompt asks for up to four suggestions; the rest is room for ones the owner asks for.
MAX_TAKES = 6
MAX_TAKE_REASONS = 5
MAX_REASON_CHARACTERS = 400
MAX_COUNTERPOINT_CHARACTERS = 600
MAX_FLAG_CHARACTERS = 40
PROPOSED = "shown to the owner with Save and Discard; nothing is saved yet"
# The validation context key that lets a set have no cheat sheet: it is for a library item, which has its summary.
FOR_A_SOURCE = "for_a_source"

# A chat's cards are about what it established; foundation cards are for background a primer covers.
CARD_KINDS = (
    models.CardKind.CONCEPT,
    models.CardKind.MECHANISM,
    models.CardKind.NUMBER,
    models.CardKind.FOUNDATION,
)

PROPOSE_CARDS_TOOL: dict[str, Any] = {
    "name": PROPOSE_CARDS,
    "description": (
        "Propose review cards, takes and a cheat sheet from this chat, when the owner asks for cards or a take. The "
        "owner sees them in one list with ticks and taps Save; nothing is saved before that. title: a short name for "
        "the cheat sheet "
        f"(at most {MAX_TITLE_CHARACTERS} characters). cheat_sheet: markdown, at most "
        f"{MAX_CHEAT_SHEET_CHARACTERS} characters, or empty in a chat about a library item or without cards. "
        f"cards: up to {MAX_CARDS}, each a question (at most "
        f"{edit_tools.MAX_QUESTION_CHARACTERS} characters), its short answer (at most "
        f"{edit_tools.MAX_ANSWER_CHARACTERS}), its detail lines (may be empty) and disputed (true when the "
        "question, answer or detail takes for granted something informed people dispute; such a card is refused). "
        f"takes: up to {MAX_TAKES}, may be empty; each a title (the claim, at most {take_actions.MAX_TAKE_TITLE_LENGTH} characters), up to "
        f"{MAX_TAKE_REASONS} reasons, a counterpoint, a flag (at most {MAX_FLAG_CHARACTERS} characters, or empty), "
        "ticked, and adds_to_take_id (the id of the owner's take it adds to, or empty). Give at least one card or "
        "take. To change a proposal, call this again with the whole new set."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "title": {"type": "string"},
            "cheat_sheet": {"type": "string"},
            # Takes come before cards, so the opinions are drafted first and the cards can leave them alone.
            "takes": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "reasons": {"type": "array", "items": {"type": "string"}},
                        "counterpoint": {"type": "string"},
                        "flag": {"type": "string"},
                        "ticked": {"type": "boolean"},
                        "adds_to_take_id": {"type": "string"},
                    },
                    "required": ["title", "reasons", "counterpoint", "flag", "ticked", "adds_to_take_id"],
                    "additionalProperties": False,
                },
            },
            "cards": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": [kind.value for kind in CARD_KINDS]},
                        "question": {"type": "string"},
                        "answer": {"type": "string"},
                        "detail": cards.DETAIL_SCHEMA,
                        "disputed": {"type": "boolean"},
                    },
                    "required": ["kind", "question", "answer", "detail", "disputed"],
                    "additionalProperties": False,
                },
            },
        },
        "required": ["title", "cheat_sheet", "takes", "cards"],
        "additionalProperties": False,
    },
    # Not strict: with takes in it, the request's strict tools compile to a grammar Anthropic refuses as too large. The
    # input is validated here (`CardSetIn`) and a bad one goes back to the model as an error it can fix.
}
TOOLS: list[dict[str, Any]] = [PROPOSE_CARDS_TOOL]


class CardIn(pydantic.BaseModel):
    """One proposed card; `detail` is missing from sets stored (or seeded) before cards had it, and reads as none."""

    kind: models.CardKind
    question: str = pydantic.Field(min_length=1, max_length=edit_tools.MAX_QUESTION_CHARACTERS)
    answer: str = pydantic.Field(min_length=1, max_length=edit_tools.MAX_ANSWER_CHARACTERS)
    detail: list[str] = []
    # The model's own verdict on the card it just wrote; `run` refuses a disputed one, and it is never stored.
    disputed: bool = False

    @pydantic.field_validator("kind")
    @classmethod
    def _chat_kind(cls, kind: models.CardKind) -> models.CardKind:
        if kind not in CARD_KINDS:
            raise ValueError(f"kind must be one of {', '.join(allowed.value for allowed in CARD_KINDS)}")
        return kind

    @pydantic.field_validator("question", "answer")
    @classmethod
    def _not_blank(cls, text: str) -> str:
        if not text.strip():
            raise ValueError("must not be blank")
        return text.strip()

    @pydantic.field_validator("detail")
    @classmethod
    def _clean_detail(cls, lines: list[str]) -> list[str]:
        return card_rows.detail_lines(lines)


class TakeIn(pydantic.BaseModel):
    """One proposed take: a claim the owner may hold, with the reasons for it."""

    title: str = pydantic.Field(max_length=take_actions.MAX_TAKE_TITLE_LENGTH)
    reasons: list[str] = pydantic.Field(default=[], max_length=MAX_TAKE_REASONS)
    counterpoint: str = pydantic.Field(default="", max_length=MAX_COUNTERPOINT_CHARACTERS)
    # A few words on how solid the claim is ("Evidence is mixed"); empty for most.
    flag: str = pydantic.Field(default="", max_length=MAX_FLAG_CHARACTERS)
    # Suggestions start unticked, so the owner never saves an opinion they didn't choose; one they asked for is ticked.
    ticked: bool = False
    adds_to_take_id: uuid.UUID | None = None

    @pydantic.field_validator("title", "counterpoint", "flag")
    @classmethod
    def _one_line(cls, text: str) -> str:
        return " ".join(text.split())

    @pydantic.field_validator("title")
    @classmethod
    def _not_blank(cls, text: str) -> str:
        if not text:
            raise ValueError("must not be blank")
        return text

    @pydantic.field_validator("reasons")
    @classmethod
    def _clean_reasons(cls, reasons: list[str]) -> list[str]:
        # A reason becomes one bullet of the take's body, so it is one line without a marker of its own.
        cleaned = [" ".join(reason.split()).removeprefix("- ").strip() for reason in reasons]
        if any(len(reason) > MAX_REASON_CHARACTERS for reason in cleaned):
            raise ValueError(f"each reason must be at most {MAX_REASON_CHARACTERS} characters")
        return [reason for reason in cleaned if reason]

    @pydantic.field_validator("adds_to_take_id", mode="before")
    @classmethod
    def _none_when_empty(cls, take_id: object) -> object:
        return None if take_id == "" else take_id


class CardSetIn(pydantic.BaseModel):
    """A whole card set, as the tool (and the test seed route) takes it."""

    title: str = pydantic.Field(min_length=1, max_length=MAX_TITLE_CHARACTERS)
    cheat_sheet: str = pydantic.Field(max_length=MAX_CHEAT_SHEET_CHARACTERS)
    cards: list[CardIn] = pydantic.Field(max_length=MAX_CARDS)
    takes: list[TakeIn] = pydantic.Field(default=[], max_length=MAX_TAKES)

    @pydantic.field_validator("title")
    @classmethod
    def _not_blank(cls, text: str) -> str:
        if not text.strip():
            raise ValueError("must not be blank")
        return text.strip()

    @pydantic.field_validator("cheat_sheet")
    @classmethod
    def _stripped(cls, text: str) -> str:
        return text.strip()

    @pydantic.model_validator(mode="after")
    def _not_empty(self) -> CardSetIn:
        if not self.cards and not self.takes:
            raise ValueError("give at least one card or take")
        return self

    @pydantic.model_validator(mode="after")
    def _has_cheat_sheet(self, info: pydantic.ValidationInfo) -> CardSetIn:
        """Cards need one, unless they are for a library item (the `FOR_A_SOURCE` context)."""
        if self.cards and not self.cheat_sheet and not (info.context or {}).get(FOR_A_SOURCE):
            raise ValueError("cheat_sheet must not be blank when there are cards")
        return self


@dataclass(frozen=True)
class Proposal:
    """A validated card set, kept until the answer is stored and shown to the owner at once as a `cards` event."""

    id: uuid.UUID
    card_set: CardSetIn
    # The titles of the owner's takes the proposed ones add to, by id.
    held_titles: dict[uuid.UUID, str]
    # When the model proposed it; stored as the row's `created_at`, so rows saved together keep their order.
    created_at: datetime.datetime

    def to_event(self, *, conversation_id: uuid.UUID, message_id: uuid.UUID) -> dict[str, Any]:
        """The `cards` event's data: the row as the phone will pull it, positioned 0 until the answer is stored."""
        row = schemas.CardSetProposalOut(
            id=self.id,
            conversation_id=conversation_id,
            message_id=message_id,
            title=self.card_set.title,
            cheat_sheet=self.card_set.cheat_sheet,
            cards=cards_of(self.card_set),
            takes=takes_of(self.card_set, held_titles=self.held_titles),
            status=models.CardSetStatus.PROPOSED.value,
            saved_source_id=None,
            kept=None,
            kept_takes=None,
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


def run(
    engine: sqlalchemy.Engine, *, user_id: int, tool_use_id: str, tool_input: object, source_title: str | None
) -> ToolOutcome:
    """Validate a `propose_cards` call; a bad input, or adding to a take the owner doesn't hold, is an error result the
    model can act on.

    In a chat about a library item (`source_title` given) the set is titled after the item and any cheat sheet is
    dropped: Save puts only the cards on the item.
    """
    for_source = (
        {**tool_input, "title": source_title[:MAX_TITLE_CHARACTERS], "cheat_sheet": ""}
        if source_title is not None and isinstance(tool_input, dict)
        else tool_input
    )
    if source_title is not None and _has_foundation_card(tool_input):
        return _error_outcome(
            tool_use_id=tool_use_id,
            text="cards: an item's cards must not be foundation; use concept, mechanism or number",
        )
    try:
        card_set = CardSetIn.model_validate(for_source, context={FOR_A_SOURCE: source_title is not None})
    except pydantic.ValidationError as error:
        return _error_outcome(tool_use_id=tool_use_id, text=edit_tools.error_text(error))

    disputed = [str(number) for number, card in enumerate(card_set.cards, start=1) if card.disputed]
    if disputed:
        return _error_outcome(
            tool_use_id=tool_use_id,
            text=f"cards: you marked card {', '.join(disputed)} disputed. Call this again with the whole set, each of "
            "those cut back to what nobody disputes, asking what a named theory says, or dropped",
        )

    with sqlalchemy.orm.Session(engine) as db:
        held_titles = held_take_titles(db, user_id=user_id, card_set=card_set)
    unknown = [take.adds_to_take_id for take in card_set.takes if take.adds_to_take_id not in {None, *held_titles}]
    if unknown:
        return _error_outcome(
            tool_use_id=tool_use_id,
            text=f"takes: the owner has no take with id {unknown[0]}; use an id from their list of takes, or leave "
            "adds_to_take_id empty for a new one",
        )

    proposal = Proposal(
        id=uuid.uuid4(),
        card_set=card_set,
        held_titles=held_titles,
        created_at=datetime.datetime.now(tz=datetime.UTC),
    )
    payload = {"proposal_id": str(proposal.id), "status": PROPOSED}
    return ToolOutcome(
        result={"type": "tool_result", "tool_use_id": tool_use_id, "content": json.dumps(payload)}, proposal=proposal
    )


def held_take_titles(db: sqlalchemy.orm.Session, *, user_id: int, card_set: CardSetIn) -> dict[uuid.UUID, str]:
    """The titles, by id, of the owner's live takes the set's takes add to; an id that isn't one is missing."""
    take_ids = [take.adds_to_take_id for take in card_set.takes if take.adds_to_take_id is not None]
    if not take_ids:
        return {}
    held = db.scalars(
        sqlalchemy.select(models.Take).where(
            models.Take.id.in_(take_ids), models.Take.user_id == user_id, models.Take.deleted_at.is_(None)
        )
    )
    return {take.id: take.title for take in held}


def _error_outcome(*, tool_use_id: str, text: str) -> ToolOutcome:
    return ToolOutcome(result={"type": "tool_result", "tool_use_id": tool_use_id, "is_error": True, "content": text})


def _has_foundation_card(tool_input: object) -> bool:
    proposed = tool_input.get("cards") if isinstance(tool_input, dict) else None
    if not isinstance(proposed, list):
        return False
    return any(isinstance(card, dict) and card.get("kind") == models.CardKind.FOUNDATION for card in proposed)


def save_proposals(
    db: sqlalchemy.orm.Session,
    *,
    user_id: int,
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    proposals: Sequence[Proposal],
) -> None:
    """Store the answer's card sets; each replaces every earlier still-open card set in the chat.

    The model re-proposes the whole set on every change, so only the newest is open. The caller holds the user's
    write lock and has added the answer row.
    """
    for proposal in proposals:
        add_proposal(
            db,
            user_id=user_id,
            conversation_id=conversation_id,
            message_id=message_id,
            proposal_id=proposal.id,
            card_set=proposal.card_set,
            held_titles=proposal.held_titles,
            created_at=proposal.created_at,
        )


def add_proposal(
    db: sqlalchemy.orm.Session,
    *,
    user_id: int,
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    proposal_id: uuid.UUID,
    card_set: CardSetIn,
    held_titles: dict[uuid.UUID, str],
    created_at: datetime.datetime,
) -> models.CardSetProposal:
    """Mark the chat's open card sets replaced and add this one, open; the caller holds the user's write lock."""
    db.execute(
        sqlalchemy.update(models.CardSetProposal)
        .where(
            models.CardSetProposal.conversation_id == conversation_id,
            models.CardSetProposal.status == models.CardSetStatus.PROPOSED.value,
        )
        .values(
            status=models.CardSetStatus.REPLACED.value,
            updated_at=sqlalchemy.func.now(),
            change_seq=changes.next_change_seq(),
        )
    )
    row = models.CardSetProposal(
        id=proposal_id,
        user_id=user_id,
        conversation_id=conversation_id,
        message_id=message_id,
        title=card_set.title,
        cheat_sheet=card_set.cheat_sheet,
        cards=cards_of(card_set),
        takes=takes_of(card_set, held_titles=held_titles),
        status=models.CardSetStatus.PROPOSED.value,
        created_at=created_at,
        updated_at=created_at,
        change_seq=changes.next_change_seq(),
    )
    db.add(row)
    db.flush()
    return row


def cards_of(card_set: CardSetIn) -> list[dict[str, Any]]:
    """The set's cards in their stored shape."""
    return [
        {"kind": card.kind.value, "question": card.question, "answer": card.answer, "detail": card.detail}
        for card in card_set.cards
    ]


def takes_of(card_set: CardSetIn, *, held_titles: dict[uuid.UUID, str]) -> list[dict[str, Any]]:
    """The set's takes in their stored shape; one adding to a take the owner holds carries that take's id and title."""
    return [
        {
            "title": take.title,
            "reasons": take.reasons,
            "counterpoint": take.counterpoint,
            "flag": take.flag,
            "ticked": take.ticked,
            "adds_to": (
                {"id": str(take.adds_to_take_id), "title": held_titles[take.adds_to_take_id]}
                if take.adds_to_take_id in held_titles
                else None
            ),
        }
        for take in card_set.takes
    ]


def stored_takes(card_set: models.CardSetProposal) -> list[TakeIn]:
    """A stored set's takes, read back as stored."""
    return [
        TakeIn.model_construct(
            title=take["title"],
            reasons=take["reasons"],
            counterpoint=take["counterpoint"],
            flag=take["flag"],
            ticked=take["ticked"],
            adds_to_take_id=uuid.UUID(take["adds_to"]["id"]) if take["adds_to"] is not None else None,
        )
        for take in card_set.takes
    ]


def stored_cards(card_set: models.CardSetProposal) -> list[CardIn]:
    """A stored set's cards, read back as stored: not re-validated, so an older row never raises, and a card stored
    before cards had detail has none."""
    return [
        CardIn.model_construct(
            kind=models.CardKind(card["kind"]),
            question=card["question"],
            answer=card["answer"],
            detail=card.get("detail", []),
        )
        for card in card_set.cards
    ]
