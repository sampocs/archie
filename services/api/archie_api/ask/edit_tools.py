"""Ask's editing tools: read what can be edited, find cards, and propose edits the owner applies from the chat.

The model reads a target's exact current content with `read_item`, finds cards (by meaning, words, item or a card to
start from) with `find_cards` (see `card_search`), and proposes a change with one of the three `propose_*_edit` tools,
or a card's removal with `propose_card_removal`. A proposal changes nothing: it is validated here, shown to the owner
as an `edit` event, and stored with the answer by `save_proposals`; the owner's Apply goes through
`archie_api.edits.routes`. Each tool reads in its own short sessions between model rounds, so no transaction spans a
model call or `find_cards`' embeddings call. A bad input goes back to the model as an error result it can fix.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

import pydantic
import sqlalchemy
import sqlalchemy.orm
from archie_db import card_rows, changes, models, search, versions
from archie_llm import cards

from archie_api.ask import card_search
from archie_api.sync import take_actions

READ_ITEM = "read_item"
FIND_CARDS = "find_cards"
PROPOSE_SUMMARY_EDIT = "propose_summary_edit"
PROPOSE_TEXT_EDIT = "propose_text_edit"
PROPOSE_CARD_EDIT = "propose_card_edit"
PROPOSE_CARD_REMOVAL = "propose_card_removal"
TOOL_NAMES = frozenset(
    {READ_ITEM, FIND_CARDS, PROPOSE_SUMMARY_EDIT, PROPOSE_TEXT_EDIT, PROPOSE_CARD_EDIT, PROPOSE_CARD_REMOVAL}
)

MAX_FOUND_CARDS = 10
MAX_GIST_CHARACTERS = 2000
MAX_SUMMARY_ITEMS = 30
MAX_MARKDOWN_CHARACTERS = 60_000
MAX_DESCRIPTION_CHARACTERS = 300
MAX_REPLACEMENTS = 20
MAX_QUESTION_CHARACTERS = 500
MAX_ANSWER_CHARACTERS = 2000
PROPOSED = "shown to the owner with Apply and Discard; nothing has changed yet"
REMOVAL_PROPOSED = "shown to the owner with Remove and Discard; nothing has changed yet"
_CLIP_CHARACTERS = 80

# A tuple, not a set: the tool schema's enum lists them, and a stable order keeps the request stable.
_TEXT_KINDS = (models.EditTarget.PRIMER, models.EditTarget.TOPIC_PRIMER, models.EditTarget.TAKE)
_NULLABLE_STRING: dict[str, Any] = {"anyOf": [{"type": "string"}, {"type": "null"}]}
_DESCRIPTION: dict[str, Any] = {"type": "string", "description": "One short line telling the owner what changes."}


def strict_object(properties: dict[str, Any]) -> dict[str, Any]:
    """A strict-mode object schema: every property required, nothing else allowed."""
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


READ_ITEM_TOOL: dict[str, Any] = {
    "name": READ_ITEM,
    "description": (
        "Read the exact current content of something the owner can edit: a source's summary or primer (id: the "
        "source id), a topic primer (id: a topic primer id or the topic id), one of the owner's takes (id: the take "
        "id) or a review card (id: the card id). Call it before proposing an edit and copy text from it exactly. "
        "`pending` is an edit you already proposed in this chat, against this version, that the owner hasn't applied: "
        "build on it."
    ),
    "input_schema": strict_object(
        {"kind": {"type": "string", "enum": [kind.value for kind in models.EditTarget]}, "id": {"type": "string"}}
    ),
    "strict": True,
}
FIND_CARDS_TOOL: dict[str, Any] = {
    "name": FIND_CARDS,
    "description": (
        "Find the owner's review cards across every source, take and topic, by meaning and by words (query), by "
        "the item they came from (item), cards like one of theirs (like_card_id: a card id; the card itself is left "
        "out), or a mix; give at least one. Returns up to 10 cards, closest first, each with its id, where it came "
        "from (`from`, null if from nowhere in particular), how many times the owner reviewed it and when last."
    ),
    "input_schema": strict_object(
        {
            "query": {
                "type": "string",
                "description": "What to look for, in words or a short description; empty to list an item's cards.",
            },
            "item": {
                "anyOf": [
                    strict_object(
                        {
                            "kind": {"type": "string", "enum": [kind.value for kind in models.SearchItemKind]},
                            "id": {"type": "string"},
                        }
                    ),
                    {"type": "null"},
                ]
            },
            "like_card_id": _NULLABLE_STRING,
        }
    ),
    "strict": True,
}
PROPOSE_SUMMARY_EDIT_TOOL: dict[str, Any] = {
    "name": PROPOSE_SUMMARY_EDIT,
    "description": (
        "Propose a new version of a source's summary: the whole summary as it should read, with everything the owner "
        "didn't ask to change copied exactly, timestamps included. The owner sees a diff and taps Apply; nothing "
        "changes before that."
    ),
    "input_schema": strict_object(
        {
            "source_id": {"type": "string"},
            "description": _DESCRIPTION,
            "gist": {"type": "string"},
            "key_ideas": {
                "type": "array",
                "items": strict_object({"timestamp": _NULLABLE_STRING, "idea": {"type": "string"}}),
            },
            "numbers": {
                "type": "array",
                "items": strict_object({"timestamp": _NULLABLE_STRING, "fact": {"type": "string"}}),
            },
        }
    ),
    "strict": True,
}
PROPOSE_TEXT_EDIT_TOOL: dict[str, Any] = {
    "name": PROPOSE_TEXT_EDIT,
    "description": (
        "Propose an edit to a source's primer (id: the source id), a topic primer or one of the owner's takes, as "
        "find-and-replace pairs over its current markdown from read_item. Each find must be copied exactly and "
        "appear exactly once; an empty replace deletes it. The owner sees a diff and taps Apply; nothing changes "
        "before that."
    ),
    "input_schema": strict_object(
        {
            "kind": {"type": "string", "enum": [kind.value for kind in _TEXT_KINDS]},
            "id": {"type": "string"},
            "description": _DESCRIPTION,
            "replacements": {
                "type": "array",
                "items": strict_object({"find": {"type": "string"}, "replace": {"type": "string"}}),
            },
        }
    ),
    "strict": True,
}
PROPOSE_CARD_EDIT_TOOL: dict[str, Any] = {
    "name": PROPOSE_CARD_EDIT,
    "description": (
        "Propose a new question, short answer and detail for one of the owner's review cards (find it with "
        "find_cards). detail: the lines shown after the answer, one per item (read_item gives them joined by "
        "newlines); copy them when the owner didn't ask to change them, and an empty list for none. The card keeps "
        "its review schedule. The owner sees a diff and taps Apply; nothing changes before that."
    ),
    "input_schema": strict_object(
        {
            "card_id": {"type": "string"},
            "description": _DESCRIPTION,
            "question": {"type": "string"},
            "answer": {"type": "string"},
            "detail": cards.DETAIL_SCHEMA,
        }
    ),
    "strict": True,
}
PROPOSE_CARD_REMOVAL_TOOL: dict[str, Any] = {
    "name": PROPOSE_CARD_REMOVAL,
    "description": (
        "Propose removing one of the owner's review cards that repeats another of theirs. keep_card_id: the card it "
        "repeats, which stays (null if none). The owner sees the card and taps Remove, and can undo it; nothing "
        "changes before that."
    ),
    "input_schema": strict_object(
        {"card_id": {"type": "string"}, "description": _DESCRIPTION, "keep_card_id": _NULLABLE_STRING}
    ),
    "strict": True,
}
TOOLS: list[dict[str, Any]] = [
    READ_ITEM_TOOL,
    FIND_CARDS_TOOL,
    PROPOSE_SUMMARY_EDIT_TOOL,
    PROPOSE_TEXT_EDIT_TOOL,
    PROPOSE_CARD_EDIT_TOOL,
    PROPOSE_CARD_REMOVAL_TOOL,
]


class ToolInputError(Exception):
    """A tool input the model can fix; the message goes back to it as the tool's error result."""


@dataclass(frozen=True)
class Proposal:
    """A validated edit or card removal, kept until the answer is stored and shown to the owner at once as an `edit`
    event."""

    id: uuid.UUID
    kind: models.ProposalKind
    target_id: uuid.UUID
    title: str
    description: str
    base_version: int
    before: dict[str, Any]
    after: dict[str, Any]

    def to_event(self) -> dict[str, Any]:
        """The `edit` event's data."""
        return {
            "id": str(self.id),
            "target_kind": self.kind.value,
            "target_id": str(self.target_id),
            "title": self.title,
            "description": self.description,
            "base_version": self.base_version,
            "before": self.before,
            "after": self.after,
            "status": models.EditStatus.PROPOSED.value,
        }


@dataclass(frozen=True)
class ToolContext:
    """Who is asking, in which chat, the proposals this answer already made (newest last), and the OpenAI key that
    pays for `find_cards`' embeddings (None: it searches by keyword only)."""

    user_id: int
    conversation_id: uuid.UUID
    pending: tuple[Proposal, ...] = field(default_factory=tuple)
    openai_key: str | None = None


@dataclass(frozen=True)
class ToolOutcome:
    """A tool's result block for the model, and the proposal it made, if any."""

    result: dict[str, Any]
    proposal: Proposal | None = None


class _ItemIn(pydantic.BaseModel):
    kind: models.EditTarget
    id: uuid.UUID


class _CardOriginIn(pydantic.BaseModel):
    kind: models.SearchItemKind
    id: uuid.UUID


class _FindCardsIn(pydantic.BaseModel):
    query: str
    item: _CardOriginIn | None
    like_card_id: uuid.UUID | None


class _KeyIdeaIn(pydantic.BaseModel):
    timestamp: str | None
    idea: str = pydantic.Field(min_length=1)


class _NumberIn(pydantic.BaseModel):
    timestamp: str | None
    fact: str = pydantic.Field(min_length=1)


class _SummaryEditIn(pydantic.BaseModel):
    source_id: uuid.UUID
    description: str = pydantic.Field(min_length=1, max_length=MAX_DESCRIPTION_CHARACTERS)
    gist: str = pydantic.Field(min_length=1, max_length=MAX_GIST_CHARACTERS)
    key_ideas: list[_KeyIdeaIn] = pydantic.Field(max_length=MAX_SUMMARY_ITEMS)
    numbers: list[_NumberIn] = pydantic.Field(max_length=MAX_SUMMARY_ITEMS)


class _ReplacementIn(pydantic.BaseModel):
    find: str = pydantic.Field(min_length=1)
    replace: str


class _TextEditIn(pydantic.BaseModel):
    kind: models.EditTarget
    id: uuid.UUID
    description: str = pydantic.Field(min_length=1, max_length=MAX_DESCRIPTION_CHARACTERS)
    replacements: list[_ReplacementIn] = pydantic.Field(min_length=1, max_length=MAX_REPLACEMENTS)


class _CardEditIn(pydantic.BaseModel):
    card_id: uuid.UUID
    description: str = pydantic.Field(min_length=1, max_length=MAX_DESCRIPTION_CHARACTERS)
    question: str = pydantic.Field(min_length=1, max_length=MAX_QUESTION_CHARACTERS)
    answer: str = pydantic.Field(min_length=1, max_length=MAX_ANSWER_CHARACTERS)
    detail: list[str]


class _CardRemovalIn(pydantic.BaseModel):
    card_id: uuid.UUID
    description: str = pydantic.Field(min_length=1, max_length=MAX_DESCRIPTION_CHARACTERS)
    keep_card_id: uuid.UUID | None


_Handled = tuple[dict[str, Any], Proposal | None]
_Handler = Callable[[sqlalchemy.orm.Session, ToolContext, object], _Handled]


def run(
    engine: sqlalchemy.Engine, *, context: ToolContext, tool_use_id: str, name: str, tool_input: object
) -> ToolOutcome:
    """Run one editing tool in short sessions of its own (find_cards may embed between them, holding none); a bad
    input is an error result the model can act on."""
    try:
        payload, proposal = _handled(engine, context=context, name=name, tool_input=tool_input)
    except (ToolInputError, pydantic.ValidationError) as error:
        return ToolOutcome(
            result={"type": "tool_result", "tool_use_id": tool_use_id, "is_error": True, "content": error_text(error)}
        )
    return ToolOutcome(
        result={"type": "tool_result", "tool_use_id": tool_use_id, "content": json.dumps(payload)}, proposal=proposal
    )


def save_proposals(
    db: sqlalchemy.orm.Session,
    *,
    user_id: int,
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    proposals: Sequence[Proposal],
) -> None:
    """Store the answer's proposals; each supersedes the chat's older still-proposed ones of the same kind and target
    (a card's removal and an edit of it don't supersede each other).

    The model was handed the pending edit to build on (`read_item`), so the newest proposal holds every change. The
    caller holds the user's write lock and has added the answer row.
    """
    for proposal in proposals:
        db.execute(
            sqlalchemy.update(models.EditProposal)
            .where(
                models.EditProposal.conversation_id == conversation_id,
                models.EditProposal.target_kind == proposal.kind.value,
                models.EditProposal.target_id == proposal.target_id,
                models.EditProposal.status == models.EditStatus.PROPOSED.value,
            )
            .values(
                status=models.EditStatus.SUPERSEDED.value,
                updated_at=sqlalchemy.func.now(),
                change_seq=changes.next_change_seq(),
            )
        )
        db.add(
            models.EditProposal(
                id=proposal.id,
                user_id=user_id,
                conversation_id=conversation_id,
                message_id=message_id,
                target_kind=proposal.kind.value,
                target_id=proposal.target_id,
                title=proposal.title,
                description=proposal.description,
                base_version=proposal.base_version,
                before=proposal.before,
                after=proposal.after,
                status=models.EditStatus.PROPOSED.value,
                # now() is the transaction's start, so rows saved together would tie; they must keep their order.
                created_at=sqlalchemy.func.clock_timestamp(),
                change_seq=changes.next_change_seq(),
            )
        )
        db.flush()


def apply_replacements(text: str, *, replacements: Sequence[tuple[str, str]]) -> str:
    """Apply each (find, replace) in order; each find must occur exactly once in the text as it stands by then."""
    edited = text
    for find, replace in replacements:
        count = edited.count(find)
        if count == 0:
            raise ToolInputError(f'"{_clip(find)}" isn\'t in the current text; call read_item and copy it exactly.')
        if count > 1:
            raise ToolInputError(f'"{_clip(find)}" appears {count} times; include more of the text around it.')
        edited = edited.replace(find, replace, 1)
    return edited


def _read_item(db: sqlalchemy.orm.Session, context: ToolContext, tool_input: object) -> _Handled:
    parsed = _ItemIn.model_validate(tool_input)
    target = _resolve(db, context=context, kind=parsed.kind, item_id=parsed.id)
    snapshot = versions.current(db, target=target)
    payload = {
        "kind": target.kind.value,
        "id": str(target.id),
        "title": versions.title(db, target=target),
        "version": snapshot.version,
        "content": snapshot.content,
        "pending": _pending_after(db, context=context, target=target),
    }
    return payload, None


def _find_cards(engine: sqlalchemy.Engine, *, context: ToolContext, tool_input: object) -> dict[str, Any]:
    parsed = _FindCardsIn.model_validate(tool_input)
    if not search.any_terms(parsed.query) and parsed.item is None and parsed.like_card_id is None:
        raise ToolInputError("Give some words to look for, an item, a card to start from, or a mix.")
    if parsed.like_card_id is not None:
        with sqlalchemy.orm.Session(engine) as db:
            like_card = card_rows.owned_live_card(db, user_id=context.user_id, card_id=parsed.like_card_id)
        if like_card is None:
            raise ToolInputError(f"There is no card with id {parsed.like_card_id} among the owner's cards.")

    card_query = card_search.CardQuery(
        user_id=context.user_id,
        query=parsed.query.strip(),
        like_card_id=parsed.like_card_id,
        within=_card_origin(parsed.item) if parsed.item is not None else None,
    )
    found = card_search.find(engine, card_query=card_query, openai_key=context.openai_key, limit=MAX_FOUND_CARDS)
    return {
        "cards": [
            {
                "id": str(card.id),
                "question": card.question,
                "answer": card.answer,
                "from": card.origin_title,
                "reviews": card.reviews,
                "last_reviewed": card.last_reviewed.isoformat() if card.last_reviewed is not None else None,
            }
            for card in found
        ]
    }


def _propose_summary_edit(db: sqlalchemy.orm.Session, context: ToolContext, tool_input: object) -> _Handled:
    parsed = _SummaryEditIn.model_validate(tool_input)
    target = _resolve(db, context=context, kind=models.EditTarget.SUMMARY, item_id=parsed.source_id)
    after = {
        "gist": parsed.gist.strip(),
        "key_ideas": [{"timestamp": item.timestamp, "idea": item.idea.strip()} for item in parsed.key_ideas],
        "numbers": [{"timestamp": item.timestamp, "fact": item.fact.strip()} for item in parsed.numbers],
    }
    return _proposal(db, target=target, description=parsed.description, after=after)


def _propose_text_edit(db: sqlalchemy.orm.Session, context: ToolContext, tool_input: object) -> _Handled:
    parsed = _TextEditIn.model_validate(tool_input)
    if parsed.kind not in _TEXT_KINDS:
        raise ToolInputError("propose_text_edit edits a primer, a topic primer or a take.")
    target = _resolve(db, context=context, kind=parsed.kind, item_id=parsed.id)

    # A follow-up edit builds on the chat's pending proposal for the same target, which it then supersedes.
    base = _pending_after(db, context=context, target=target) or versions.current(db, target=target).content
    pairs = [(replacement.find, replacement.replace) for replacement in parsed.replacements]
    markdown = apply_replacements(base[versions.MARKDOWN_KEY], replacements=pairs).strip()
    limit = take_actions.MAX_TAKE_BODY_LENGTH if target.kind == models.EditTarget.TAKE else MAX_MARKDOWN_CHARACTERS
    if not markdown:
        raise ToolInputError("The edit would leave it empty.")
    if len(markdown) > limit:
        raise ToolInputError(f"The edited text is longer than {limit} characters.")
    return _proposal(db, target=target, description=parsed.description, after={versions.MARKDOWN_KEY: markdown})


def _propose_card_edit(db: sqlalchemy.orm.Session, context: ToolContext, tool_input: object) -> _Handled:
    parsed = _CardEditIn.model_validate(tool_input)
    target = _resolve(db, context=context, kind=models.EditTarget.CARD, item_id=parsed.card_id)
    after = {
        versions.QUESTION_KEY: parsed.question.strip(),
        versions.ANSWER_KEY: parsed.answer.strip(),
        versions.DETAIL_KEY: card_rows.joined_detail(parsed.detail),
    }
    return _proposal(db, target=target, description=parsed.description, after=after)


def _propose_card_removal(db: sqlalchemy.orm.Session, context: ToolContext, tool_input: object) -> _Handled:
    parsed = _CardRemovalIn.model_validate(tool_input)
    card = card_rows.owned_live_card(db, user_id=context.user_id, card_id=parsed.card_id)
    if card is None:
        raise ToolInputError(f"There is no card with id {parsed.card_id} that the owner can remove.")
    if parsed.keep_card_id == parsed.card_id:
        raise ToolInputError("keep_card_id is the card being removed; name the other card, or null.")
    if parsed.keep_card_id is not None and (
        card_rows.owned_live_card(db, user_id=context.user_id, card_id=parsed.keep_card_id) is None
    ):
        raise ToolInputError(f"There is no card with id {parsed.keep_card_id} among the owner's cards to keep.")

    # The owner sees the card as it is now; removing it doesn't depend on its text, so Apply needs no version match.
    snapshot = versions.current(db, target=versions.Target(kind=models.EditTarget.CARD, id=card.id))
    proposal = Proposal(
        id=uuid.uuid4(),
        kind=models.ProposalKind.CARD_REMOVAL,
        target_id=card.id,
        title=card.question,
        description=parsed.description.strip(),
        base_version=snapshot.version,
        before=snapshot.content,
        after={},
    )
    return {"proposal_id": str(proposal.id), "status": REMOVAL_PROPOSED}, proposal


# find_cards isn't here: it opens its own sessions around its embeddings call (see `_handled`).
_HANDLERS: dict[str, _Handler] = {
    READ_ITEM: _read_item,
    PROPOSE_SUMMARY_EDIT: _propose_summary_edit,
    PROPOSE_TEXT_EDIT: _propose_text_edit,
    PROPOSE_CARD_EDIT: _propose_card_edit,
    PROPOSE_CARD_REMOVAL: _propose_card_removal,
}


def _handled(engine: sqlalchemy.Engine, *, context: ToolContext, name: str, tool_input: object) -> _Handled:
    if name == FIND_CARDS:
        return _find_cards(engine, context=context, tool_input=tool_input), None
    with sqlalchemy.orm.Session(engine) as db:
        return _HANDLERS[name](db, context, tool_input)


def _resolve(
    db: sqlalchemy.orm.Session, *, context: ToolContext, kind: models.EditTarget, item_id: uuid.UUID
) -> versions.Target:
    target = versions.resolve(db, user_id=context.user_id, kind=kind, item_id=item_id)
    if target is None:
        raise ToolInputError(f"There is no {kind.value} with id {item_id} that the owner can edit.")
    return target


def _proposal(
    db: sqlalchemy.orm.Session, *, target: versions.Target, description: str, after: dict[str, Any]
) -> _Handled:
    snapshot = versions.current(db, target=target)
    if after == snapshot.content:
        raise ToolInputError("That is exactly what it says now; change only what the owner asked for.")

    proposal = Proposal(
        id=uuid.uuid4(),
        kind=models.ProposalKind(target.kind.value),
        target_id=target.id,
        title=versions.title(db, target=target),
        description=description.strip(),
        base_version=snapshot.version,
        before=snapshot.content,
        after=after,
    )
    return {"proposal_id": str(proposal.id), "status": PROPOSED}, proposal


def _pending_after(
    db: sqlalchemy.orm.Session, *, context: ToolContext, target: versions.Target
) -> dict[str, Any] | None:
    """The newest still-proposed edit of `target` in this chat, from this answer first, else from earlier ones.

    It counts only while it was made against the target's current version: once the target moved on (the owner edited
    it, Review rewrote the card, Archie regenerated it), building on it would drop the newer version's content.
    """
    current_version = versions.current(db, target=target).version
    for proposal in reversed(context.pending):
        if proposal.kind == models.ProposalKind(target.kind.value) and proposal.target_id == target.id:
            return proposal.after if proposal.base_version == current_version else None
    stored = db.scalars(
        sqlalchemy.select(models.EditProposal)
        .where(
            models.EditProposal.conversation_id == context.conversation_id,
            models.EditProposal.target_kind == target.kind.value,
            models.EditProposal.target_id == target.id,
            models.EditProposal.status == models.EditStatus.PROPOSED.value,
        )
        .order_by(models.EditProposal.created_at.desc())
        .limit(1)
    ).first()
    if stored is None or stored.base_version != current_version:
        return None
    return stored.after


def _card_origin(item: _CardOriginIn) -> sqlalchemy.ColumnElement[bool]:
    if item.kind == models.SearchItemKind.SOURCE:
        return models.Card.source_id == item.id
    if item.kind == models.SearchItemKind.TAKE:
        return models.Card.take_id == item.id

    # Foundation cards belong to one primer version; any version (or the topic itself) names them all.
    topic_of_primer = sqlalchemy.select(models.TopicPrimer.topic_id).where(models.TopicPrimer.id == item.id)
    topic_id = sqlalchemy.func.coalesce(topic_of_primer.scalar_subquery(), item.id)
    versions_of_topic = sqlalchemy.select(models.TopicPrimer.id).where(models.TopicPrimer.topic_id == topic_id)
    return models.Card.topic_primer_id.in_(versions_of_topic)


def error_text(error: ToolInputError | pydantic.ValidationError) -> str:
    """A tool error the model can act on: the message, or the first three validation problems."""
    if isinstance(error, ToolInputError):
        return str(error)
    # A problem with the input as a whole has no field to name.
    problems = [
        ": ".join(part for part in (".".join(str(step) for step in problem["loc"]), problem["msg"]) if part)
        for problem in error.errors()
    ]
    return "Invalid input: " + "; ".join(problems[:3])


def _clip(text: str) -> str:
    return text if len(text) <= _CLIP_CHARACTERS else f"{text[:_CLIP_CHARACTERS]}…"
