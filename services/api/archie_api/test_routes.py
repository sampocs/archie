"""Routes that exist only outside production, so e2e tests and local dev can sign in without Apple."""

from __future__ import annotations

import datetime
import uuid
from typing import Annotated, Any

import fastapi
import fastapi.responses
import pydantic
import sqlalchemy
from archie_db import changes, models, pipeline, takes, user_topics
from sqlalchemy import orm

from archie_api import deps
from archie_api.ask import card_change_tools, card_routes, card_set_tools, citations, context, edit_tools
from archie_api.auth import sessions
from archie_api.sync import conversation_actions, schemas

router = fastapi.APIRouter(prefix="/test", tags=["test"])

# The message the phone's Make cards button sends.
MAKE_CARDS_MESSAGE = "Make cards"
# The question a seeded card-changes chat asks: the text of the card chat's split chip.
SPLIT_CARD_MESSAGE = "Split into two cards"


class TestSessionRequest(pydantic.BaseModel):
    """Who to sign in as; the user is created on first use."""

    __test__ = False

    apple_sub: str = "test-user"
    email: str | None = None
    is_whitelisted: bool = False
    seed_topics: bool = False


class TestSessionView(pydantic.BaseModel):
    """The raw session key for the signed-in test user."""

    __test__ = False

    session_key: str


@router.post("/session")
def create_test_session(
    request: TestSessionRequest, db: Annotated[orm.Session, fastapi.Depends(deps.get_db)]
) -> TestSessionView:
    """Upsert the user by `apple_sub` (optionally whitelisted) and start a session for them."""
    user = db.scalars(sqlalchemy.select(models.User).where(models.User.apple_sub == request.apple_sub)).first()
    if user is None:
        user = models.User(apple_sub=request.apple_sub, email=request.email)
        db.add(user)
        db.flush()

    # Whitelisting normally follows OWNER_EMAILS at Apple sign-in; tests that need the owner's keys ask for it.
    if request.is_whitelisted:
        user.is_whitelisted = True

    if request.seed_topics:
        changes.lock_user_writes(db, user.id)
        user_topics.seed_owner_topics(db, user=user)

    session_key = sessions.create_session(db, user_id=user.id)
    db.commit()
    return TestSessionView(session_key=session_key)


_BLOCKED_PAGE_TITLE = "A page only browsers can open"
_BLOCKED_PAGE = f"""<!doctype html><html><head><title>{_BLOCKED_PAGE_TITLE}</title></head>
<body><article><h1>{_BLOCKED_PAGE_TITLE}</h1><p>{"Every sentence here was read on the phone. " * 20}</p>
</article></body></html>"""


@router.get("/blocked-page", response_class=fastapi.responses.HTMLResponse)
def get_blocked_page(user_agent: Annotated[str, fastapi.Header()] = "") -> fastapi.responses.HTMLResponse:
    """An article that answers 403 to anything but Safari, as some news sites do, so the phone has to read it."""
    if "Safari/" not in user_agent:
        return fastapi.responses.HTMLResponse("Forbidden", status_code=fastapi.status.HTTP_403_FORBIDDEN)
    return fastapi.responses.HTMLResponse(_BLOCKED_PAGE)


# What the failed job's error says: invented, so Maestro can look for it and it can't be mistaken for a real failure.
SEEDED_JOB_ERROR = "Seeded failure for the problems banner\nsecond line that is never shown"


@router.post("/failed-job", status_code=fastapi.status.HTTP_204_NO_CONTENT)
def seed_failed_job(
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> None:
    """Give the signed-in user a failed `analyze` job, so the problems banner has something to show."""
    db.add(
        models.Job(
            kind=models.JobKind.ANALYZE.value,
            payload={},
            user_id=user.id,
            status=models.JobStatus.FAILED.value,
            last_error=SEEDED_JOB_ERROR,
        )
    )
    db.commit()


class SeedWriteUpRequest(pydantic.BaseModel):
    """A ready-made write-up for a note, so Maestro needs no model."""

    __test__ = False

    domain: str
    summary: dict[str, Any]
    sources: list[dict[str, str]] = pydantic.Field(default_factory=list)


@router.post("/notes/{source_id}/write-up", status_code=fastapi.status.HTTP_204_NO_CONTENT)
def seed_note_write_up(
    source_id: uuid.UUID, request: SeedWriteUpRequest, db: Annotated[orm.Session, fastapi.Depends(deps.get_db)]
) -> None:
    """Store `summary` as the note's current write-up, file it under `domain`, and mark it ready."""
    source = db.get(models.Source, source_id)
    if source is None:
        raise fastapi.HTTPException(status_code=fastapi.status.HTTP_404_NOT_FOUND)
    changes.lock_user_writes(db, source.user_id)

    pipeline.write_artifact(
        db,
        source=source,
        kind=models.ArtifactKind.SUMMARY,
        content={
            "summary": request.summary,
            "domain": request.domain,
            "topic": "",
            "tags": [],
            "concepts": [],
            "is_educational": True,
            "cards": [],
            "sources": request.sources,
        },
        model=None,
        prompt_version="test-seed",
    )
    source.domain = request.domain
    pipeline.set_processing(db, source=source, status=models.ProcessingStatus.READY)
    db.commit()


class SeedCardSetRequest(card_set_tools.CardSetIn):
    """A ready-made card set for a chat, so Maestro needs no model; without `conversation_id` (or with an unknown one)
    a chat with one exchange about `title` is made first, about the library item `about_source_id` when given. With
    `follow_up`, one more exchange (that question and a short answer) comes after the set, which leaves it open above
    the last answer."""

    __test__ = False

    conversation_id: uuid.UUID | None = None
    about_source_id: uuid.UUID | None = None
    follow_up: str | None = None

    @pydantic.model_validator(mode="after")
    def _has_cheat_sheet(self) -> SeedCardSetRequest:
        # Replaces the tool's check: whether it may be empty depends on the chat, which the route checks.
        return self


@router.post("/card-sets")
def seed_card_set(
    request: SeedCardSetRequest,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> schemas.CardSetProposalOut:
    """Add a `Make cards` question and an answer carrying the card set to the chat, as a real answer would."""
    changes.lock_user_writes(db, user.id)
    conversation = _seed_conversation(db, user=user, request=request)
    if request.cards and not request.cheat_sheet and context.card_source_title(db, conversation=conversation) is None:
        raise fastapi.HTTPException(status_code=422, detail="cheat_sheet: must not be blank outside an item's chat")

    _seed_message(db, user=user, conversation=conversation, role=models.MessageRole.USER, text=MAKE_CARDS_MESSAGE)
    answer = _seed_message(
        db, user=user, conversation=conversation, role=models.MessageRole.ASSISTANT,
        text=f"Here are cards on {request.title}.",
    )  # fmt: skip
    held_titles = card_set_tools.held_take_titles(db, user_id=user.id, card_set=request)
    proposal = card_set_tools.add_proposal(
        db,
        user_id=user.id,
        conversation_id=conversation.id,
        message_id=answer.id,
        proposal_id=uuid.uuid4(),
        card_set=request,
        held_titles=held_titles,
        created_at=datetime.datetime.now(tz=datetime.UTC),
    )
    if request.follow_up:
        _seed_message(db, user=user, conversation=conversation, role=models.MessageRole.USER, text=request.follow_up)
        _seed_message(
            db, user=user, conversation=conversation, role=models.MessageRole.ASSISTANT,
            text=f"A short answer about {request.title}.",
        )  # fmt: skip
    conversation_actions.touch_conversation(conversation)

    db.commit()
    db.refresh(proposal)
    return schemas.CardSetProposalOut.model_validate(proposal)


class SeedTakeFactsRequest(pydantic.BaseModel):
    """Facts for one of the user's takes, as the worker's look-up writes them, so Maestro needs no model or search."""

    __test__ = False

    title: str
    facts: list[dict[str, str]]


@router.post("/take-facts", status_code=204)
def seed_take_facts(
    request: SeedTakeFactsRequest,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> None:
    """Finish the look-up of the live take with this title; 404 when there is none."""
    changes.lock_user_writes(db, user.id)
    take = next((held for held in takes.live_takes(db, user_id=user.id) if held.title == request.title), None)
    if take is None:
        raise fastapi.HTTPException(status_code=404, detail="take not found")

    take.facts = [dict(fact) for fact in request.facts]
    take.facts_status = models.TakeFactsStatus.READY.value
    changes.touch(take)
    db.commit()


class SeedCardChangesRequest(pydantic.BaseModel):
    """A ready-made card-changes proposal on a card's item, so Maestro needs no model: rows as the tool takes them."""

    __test__ = False

    card_id: uuid.UUID
    description: str
    changes: list[dict[str, Any]]
    # The answer's text above the proposal (the description when omitted); a long one lets a flow scroll past it.
    answer: str | None = None


@router.post("/card-changes")
def seed_card_changes(
    request: SeedCardChangesRequest,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> schemas.CardChangeProposalOut:
    """Make a chat about the card with one exchange whose answer carries the proposal on the card's item, as a real
    answer would; the rows are checked as the tool checks them (422 when they don't pass)."""
    changes.lock_user_writes(db, user.id)
    card = db.get(models.Card, request.card_id)
    item = _seed_card_item(card) if card is not None and card.user_id == user.id and card.deleted_at is None else None
    if card is None or item is None:
        raise fastapi.HTTPException(status_code=404, detail="card not found")
    tool_input = {"item": item, "description": request.description, "changes": request.changes}
    try:
        proposal = card_change_tools.proposal_of(db, user_id=user.id, tool_input=tool_input)
    except (edit_tools.ToolInputError, pydantic.ValidationError) as error:
        raise fastapi.HTTPException(status_code=422, detail=edit_tools.error_text(error)) from error

    conversation = models.Conversation(
        id=uuid.uuid4(),
        user_id=user.id,
        title=card.question[: models.CONVERSATION_TITLE_LENGTH],
        about_kind=models.ConversationAboutKind.CARD.value,
        about_card_id=card.id,
        change_seq=changes.next_change_seq(),
    )
    db.add(conversation)
    db.flush()
    _seed_message(db, user=user, conversation=conversation, role=models.MessageRole.USER, text=SPLIT_CARD_MESSAGE)
    answer_text = request.answer if request.answer is not None else proposal.description
    answer = _seed_message(
        db, user=user, conversation=conversation, role=models.MessageRole.ASSISTANT, text=answer_text
    )
    row = card_change_tools.add_proposal(
        db, user_id=user.id, conversation_id=conversation.id, message_id=answer.id, proposal=proposal
    )

    db.commit()
    db.refresh(row)
    return schemas.CardChangeProposalOut.model_validate(row)


def _seed_card_item(card: models.Card) -> dict[str, str] | None:
    """The tool's `item` for the source, take or topic primer a card came from; None for a chat's card."""
    if card.source_id is not None:
        return {"kind": models.SearchItemKind.SOURCE.value, "id": str(card.source_id)}
    if card.take_id is not None:
        return {"kind": models.SearchItemKind.TAKE.value, "id": str(card.take_id)}
    if card.topic_primer_id is not None:
        return {"kind": models.SearchItemKind.TOPIC_PRIMER.value, "id": str(card.topic_primer_id)}
    return None


def _seed_conversation(db: orm.Session, *, user: models.User, request: SeedCardSetRequest) -> models.Conversation:
    """The user's live chat `conversation_id`, or a new one (with that id when given) holding one exchange."""
    if request.conversation_id is not None and db.get(models.Conversation, request.conversation_id) is not None:
        existing = conversation_actions.owned_conversation(db, user=user, conversation_id=request.conversation_id)
        if existing is None:
            raise fastapi.HTTPException(status_code=404, detail=conversation_actions.NO_CONVERSATION)
        return existing

    question = f"What should I know about {request.title}?"
    conversation = models.Conversation(
        id=request.conversation_id or uuid.uuid4(),
        user_id=user.id,
        title=question[: models.CONVERSATION_TITLE_LENGTH],
        about_source_id=_seed_about_source_id(db, user=user, source_id=request.about_source_id),
        change_seq=changes.next_change_seq(),
    )
    db.add(conversation)
    db.flush()
    _seed_message(db, user=user, conversation=conversation, role=models.MessageRole.USER, text=question)
    _seed_message(
        db, user=user, conversation=conversation, role=models.MessageRole.ASSISTANT,
        text=card_routes.gist_of(request.cheat_sheet, title=request.title),
    )  # fmt: skip
    return conversation


def _seed_about_source_id(db: orm.Session, *, user: models.User, source_id: uuid.UUID | None) -> uuid.UUID | None:
    """`note_id` when it is the user's live library item (any kind but a chat item); another item is a 404."""
    if source_id is None:
        return None
    source = db.get(models.Source, source_id)
    if source is None or source.user_id != user.id or source.deleted_at is not None:
        raise fastapi.HTTPException(status_code=404, detail="item not found")
    if source.kind == models.SourceKind.CHAT:
        raise fastapi.HTTPException(status_code=404, detail="item not found")
    return source_id


def _seed_message(
    db: orm.Session, *, user: models.User, conversation: models.Conversation, role: models.MessageRole, text: str
) -> models.Message:
    message = models.Message(
        id=uuid.uuid4(),
        user_id=user.id,
        conversation_id=conversation.id,
        role=role.value,
        text=text,
        segments=None if role == models.MessageRole.USER else [_background_segment(text)],
        web_search=False,
        status=models.MessageStatus.COMPLETE.value,
        # now() is the transaction's start, so messages added together would tie; they must keep their order.
        created_at=sqlalchemy.func.clock_timestamp(),
        change_seq=changes.next_change_seq(),
    )
    db.add(message)
    db.flush()
    return message


def _background_segment(text: str) -> dict[str, Any]:
    return citations.Segment(label=citations.AnswerLabel.BACKGROUND, text=text, citations=[]).to_wire()
