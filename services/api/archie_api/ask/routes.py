"""`POST /ask/conversations/{id}/messages`: ask a question in a chat and stream the answer as server-sent events.

The first question creates the chat (titled after the question, cut to 60 characters, until `name_chat` names it;
`about` ties it to an item).
A question sent while a card set is open with its ticks changed carries those Keep ticks (`card_set_choice`): they
are stored on the question and the model reads them as a line before it. A question asked from review's card sheet
carries the cards it showed and the ones ticked to change (`card_pick`), stored and read the same way. The question
is stored before the stream starts. Only whitelisted users may ask: answers spend the owner's keys.
"""

from __future__ import annotations

import datetime
import uuid
from dataclasses import dataclass
from typing import Annotated, Any

import fastapi
import fastapi.responses
import pydantic
import sqlalchemy
from archie_db import changes, chat_names, models
from archie_shared import config
from sqlalchemy import orm

from archie_api import deps
from archie_api.ask import answer, context, prompts
from archie_api.sync import conversation_actions

MAX_QUESTION_LENGTH = 4000
MAX_TIMEZONE_LENGTH = 64
MAX_PICK_CARDS = 100

router = fastapi.APIRouter(prefix="/ask", tags=["ask"])


class AboutIn(pydantic.BaseModel):
    """The item a new chat is about."""

    kind: models.ConversationAboutKind
    id: uuid.UUID


class CardSetChoiceIn(pydantic.BaseModel):
    """The Keep ticks of the chat's open card set as the question was sent: the 0-based indices of the kept cards, and
    of the kept takes (null from a phone that shows none)."""

    proposal_id: uuid.UUID
    kept: list[pydantic.StrictInt] = pydantic.Field(max_length=100)
    kept_takes: list[pydantic.StrictInt] | None = pydantic.Field(default=None, max_length=100)


class CardPickIn(pydantic.BaseModel):
    """The cards review's card sheet showed (in its order) and the ones the owner ticked to change."""

    shown: list[uuid.UUID] = pydantic.Field(max_length=MAX_PICK_CARDS)
    picked: list[uuid.UUID] = pydantic.Field(max_length=MAX_PICK_CARDS)


class AskRequest(pydantic.BaseModel):
    """A question; the phone makes its id so the question it shows is the one the server stores."""

    user_message_id: uuid.UUID
    text: str = pydantic.Field(min_length=1, max_length=MAX_QUESTION_LENGTH)
    web_search: bool = False
    about: AboutIn | None = None
    # The phone's IANA zone (e.g. "America/New_York"); unknown or missing means UTC.
    timezone: str | None = pydantic.Field(default=None, max_length=MAX_TIMEZONE_LENGTH)
    card_set_choice: CardSetChoiceIn | None = None
    card_pick: CardPickIn | None = None


@router.post("/conversations/{conversation_id}/messages")
def ask(
    conversation_id: uuid.UUID,
    body: AskRequest,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> fastapi.responses.StreamingResponse:
    """Store the question, then stream the answer (`delta`, `block`, `searching`, then `done` or `error`)."""
    question = " ".join(body.text.split())
    if not question:
        raise fastapi.HTTPException(status_code=422, detail="question is empty")
    if not user.is_whitelisted:
        raise fastapi.HTTPException(status_code=403, detail=deps.NEEDS_OWN_KEY)
    settings = config.Settings()
    if not settings.anthropic_api_key:
        raise fastapi.HTTPException(status_code=503, detail="Ask isn't set up")

    changes.lock_user_writes(db, user.id)
    if db.get(models.Message, body.user_message_id) is not None:
        raise fastapi.HTTPException(status_code=409, detail="message id already used")
    conversation = _conversation(db, user=user, conversation_id=conversation_id, question=question, about=body.about)
    choice = _card_set_choice(db, conversation=conversation, choice=body.card_set_choice)
    pick = _card_pick(db, user=user, pick=body.card_pick)
    earlier = context.history(db, conversation_id=conversation.id)
    turn_text = context.question_content(
        question,
        choice_line=choice.line if choice else None,
        pick_lines=pick.lines if pick else None,
        notes=earlier.trailing_notes,
    )
    day_zone = context.owner_zone(body.timezone)
    request = answer.AnswerRequest(
        user_id=user.id,
        conversation_id=conversation.id,
        user_message_id=body.user_message_id,
        web_search=body.web_search,
        system=prompts.system_prompt(
            about=context.about_text(db, conversation=conversation),
            takes=context.takes_text(db, user_id=user.id),
            web_required=body.web_search,
            now=datetime.datetime.now(tz=day_zone),
        ),
        # Read before the question is added, so the history holds only earlier exchanges.
        messages=[*earlier.turns, {"role": "user", "content": turn_text}],
        boost=context.boost(db, conversation=conversation),
        card_source_title=context.card_source_title(db, conversation=conversation),
        day_zone=day_zone,
        anthropic_key=settings.anthropic_api_key,
        openai_key=settings.openai_api_key or None,
    )

    db.add(
        models.Message(
            id=body.user_message_id,
            user_id=user.id,
            conversation_id=conversation.id,
            role=models.MessageRole.USER.value,
            text=question,
            segments=_segments(choice=choice, pick=pick),
            web_search=body.web_search,
            status=models.MessageStatus.COMPLETE.value,
            change_seq=changes.next_change_seq(),
        )
    )
    conversation_actions.touch_conversation(conversation)
    engine = db.get_bind()
    assert isinstance(engine, sqlalchemy.Engine)

    # Committed before streaming: the stream holds no transaction and saves the answer in its own session.
    db.commit()
    return fastapi.responses.StreamingResponse(
        answer.stream_async(engine, request),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@dataclass(frozen=True)
class _Choice:
    """Keep ticks that apply: what the question stores, and the line the model reads before it."""

    stored: context.CardSetChoice
    line: str


def _card_set_choice(
    db: orm.Session, *, conversation: models.Conversation, choice: CardSetChoiceIn | None
) -> _Choice | None:
    """The ticks, if they are for this chat's open set, name each card and take at most once and differ from how the set
    was proposed.

    Anything else (a decided, replaced or another chat's set; a bad index; ticks as proposed) is ignored, not refused:
    the ticks are a hint, and a stale one must not cost the owner their question.
    """
    if choice is None:
        return None
    card_set = db.get(models.CardSetProposal, choice.proposal_id)
    if (
        card_set is None
        or card_set.conversation_id != conversation.id
        or card_set.user_id != conversation.user_id
        or card_set.status != models.CardSetStatus.PROPOSED.value
    ):
        return None
    card_count = len(card_set.cards)
    take_count = len(card_set.takes)
    kept_takes = sorted(choice.kept_takes) if choice.kept_takes is not None and card_set.takes else None
    if not _are_indices(choice.kept, count=card_count) or not _are_indices(kept_takes or [], count=take_count):
        return None
    as_proposed = [index for index, take in enumerate(card_set.takes) if take["ticked"]]
    if len(choice.kept) == card_count and kept_takes in (None, as_proposed):
        return None

    stored = context.CardSetChoice(
        proposal_id=card_set.id,
        kept=tuple(sorted(choice.kept)),
        card_count=card_count,
        kept_takes=tuple(kept_takes) if kept_takes is not None else None,
        take_count=take_count,
    )
    line = context.choice_line(kept=stored.kept, card_set=card_set, kept_takes=stored.kept_takes)
    return _Choice(stored=stored, line=line)


def _are_indices(indices: list[int], *, count: int) -> bool:
    """Whether these are distinct 0-based indices into a list of `count`."""
    return len(set(indices)) == len(indices) and all(0 <= index < count for index in indices)


@dataclass(frozen=True)
class _Pick:
    """Picked cards that apply: what the question stores, and the lines the model reads before it."""

    stored: context.CardPick
    lines: str


def _card_pick(db: orm.Session, *, user: models.User, pick: CardPickIn | None) -> _Pick | None:
    """The picked cards, if every shown card is named once and is the owner's, and at least one shown card is ticked.

    As with Keep ticks, anything else is ignored rather than refused, so the question still goes.
    """
    if pick is None or not pick.picked:
        return None
    shown = tuple(dict.fromkeys(pick.shown))
    picked = set(pick.picked)
    if len(shown) != len(pick.shown) or len(picked) != len(pick.picked) or not picked <= set(shown):
        return None
    cards = db.scalars(sqlalchemy.select(models.Card).where(models.Card.id.in_(shown))).all()
    cards_by_id = {card.id: card for card in cards if card.user_id == user.id}
    if len(cards_by_id) != len(shown):
        return None

    stored = context.CardPick(shown=shown, picked=tuple(card_id for card_id in shown if card_id in picked))
    return _Pick(stored=stored, lines=context.pick_lines(pick=stored, cards_by_id=cards_by_id))


def _segments(*, choice: _Choice | None, pick: _Pick | None) -> list[dict[str, Any]] | None:
    """A question's stored segments: its Keep ticks and its picked cards, each one segment; None with neither."""
    segments = [*(choice.stored.to_segments() if choice else []), *(pick.stored.to_segments() if pick else [])]
    return segments or None


def _conversation(
    db: orm.Session, *, user: models.User, conversation_id: uuid.UUID, question: str, about: AboutIn | None
) -> models.Conversation:
    """The user's live chat, or a new one with this id; another user's or a deleted chat is a 404."""
    existing = db.get(models.Conversation, conversation_id)
    if existing is not None:
        if conversation_actions.owned_conversation(db, user=user, conversation_id=conversation_id) is None:
            raise fastapi.HTTPException(status_code=404, detail=conversation_actions.NO_CONVERSATION)
        return existing

    conversation = models.Conversation(
        id=conversation_id,
        user_id=user.id,
        title=chat_names.creation_title(question),
        change_seq=changes.next_change_seq(),
    )
    if about is not None:
        _set_about(db, user=user, conversation=conversation, about=about)
    db.add(conversation)
    db.flush()
    return conversation


def _set_about(db: orm.Session, *, user: models.User, conversation: models.Conversation, about: AboutIn) -> None:
    """Tie the new chat to the user's live item, or 404."""
    if about.kind == models.ConversationAboutKind.SOURCE:
        source = db.get(models.Source, about.id)
        live = source is not None and source.user_id == user.id and source.deleted_at is None
        conversation.about_source_id = about.id
    elif about.kind == models.ConversationAboutKind.TOPIC_PRIMER:
        primer = db.get(models.TopicPrimer, about.id)
        topic = db.get(models.Topic, primer.topic_id) if primer is not None else None
        live = (
            primer is not None
            and primer.user_id == user.id
            and topic is not None
            and topic.removed_at is None
            and topic.merged_into_id is None
        )
        conversation.about_topic_primer_id = about.id
    elif about.kind == models.ConversationAboutKind.TAKE:
        take = db.get(models.Take, about.id)
        live = take is not None and take.user_id == user.id and take.deleted_at is None
        conversation.about_take_id = about.id
    else:
        card = db.get(models.Card, about.id)
        live = card is not None and card.user_id == user.id and card.deleted_at is None
        conversation.about_card_id = about.id
    if not live:
        raise fastapi.HTTPException(status_code=404, detail="about item not found")
    conversation.about_kind = about.kind.value
