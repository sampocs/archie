"""`POST /ask/imports`: save a chat had in Claude as an Ask chat, so it reads, continues and makes cards like one.

The phone reads the shared chat (a `claude.ai/share/...` link) itself, because Claude's site turns the server away,
and sends its messages here as plain text. They are stored as the chat's questions and answers, in order: a question
as typed, an answer as one unlabelled (`background`) segment with no citations. Nothing calls a model, so the chat
keeps Claude's title and is never queued for `name_chat`; the owner can still rename it.
"""

from __future__ import annotations

import datetime
import uuid
from typing import Annotated

import fastapi
import pydantic
from archie_db import changes, models
from sqlalchemy import orm

from archie_api import deps
from archie_api.ask import citations
from archie_api.sync import conversation_actions

MAX_IMPORTED_MESSAGES = 400
MAX_IMPORTED_MESSAGE_LENGTH = 200_000
UNTITLED_CHAT = "Chat from Claude"
# Every message of an import is written in one transaction, so `now()` would give them all one time; the phone and
# the history order a chat by time, so each message is placed this far after the one before it.
_MESSAGE_SPACING = datetime.timedelta(milliseconds=1)

router = fastapi.APIRouter(prefix="/ask", tags=["ask"])


class ImportedMessage(pydantic.BaseModel):
    """One message of the imported chat: who wrote it and its text (markdown for an answer)."""

    role: models.MessageRole
    text: str = pydantic.Field(min_length=1, max_length=MAX_IMPORTED_MESSAGE_LENGTH)


class ImportRequest(pydantic.BaseModel):
    """The chat as the phone read it; the phone makes the chat's id so it can open the chat once it is pulled."""

    conversation_id: uuid.UUID
    title: str | None = pydantic.Field(default=None, max_length=1000)
    messages: list[ImportedMessage] = pydantic.Field(min_length=2, max_length=MAX_IMPORTED_MESSAGES)

    @pydantic.field_validator("messages")
    @classmethod
    def _alternates(cls, messages: list[ImportedMessage]) -> list[ImportedMessage]:
        """Questions and answers take turns from a question to an answer, as in any Ask chat; history relies on it."""
        for index, message in enumerate(messages):
            expected = models.MessageRole.USER if index % 2 == 0 else models.MessageRole.ASSISTANT
            if message.role != expected:
                raise ValueError(f"message {index} should be from the {expected.value}")
        if messages[-1].role != models.MessageRole.ASSISTANT:
            raise ValueError("the chat should end with an answer")
        return messages


class ImportOut(pydantic.BaseModel):
    """The new chat's id and title, and how many messages it holds."""

    conversation_id: uuid.UUID
    title: str
    message_count: int


@router.post("/imports", status_code=201)
def import_chat(
    body: ImportRequest,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> ImportOut:
    """Create the chat and its messages in one transaction; 409 when the id is already a chat."""
    texts = [message.text.strip() for message in body.messages]
    if not all(texts):
        raise fastapi.HTTPException(status_code=422, detail="a message is empty")

    changes.lock_user_writes(db, user.id)
    if db.get(models.Conversation, body.conversation_id) is not None:
        raise fastapi.HTTPException(status_code=409, detail="conversation id already used")

    conversation = models.Conversation(
        id=body.conversation_id,
        user_id=user.id,
        title=_title(body.title),
        change_seq=changes.next_change_seq(),
    )
    db.add(conversation)
    db.flush()

    started = datetime.datetime.now(tz=datetime.UTC)
    for index, (message, text) in enumerate(zip(body.messages, texts, strict=True)):
        db.add(
            models.Message(
                id=uuid.uuid4(),
                user_id=user.id,
                conversation_id=conversation.id,
                role=message.role.value,
                text=text,
                segments=_segments(role=message.role, text=text),
                web_search=False,
                status=models.MessageStatus.COMPLETE.value,
                created_at=started + index * _MESSAGE_SPACING,
                change_seq=changes.next_change_seq(),
            )
        )
    conversation_actions.touch_conversation(conversation)
    db.commit()
    return ImportOut(conversation_id=conversation.id, title=conversation.title, message_count=len(texts))


def _title(title: str | None) -> str:
    """Claude's title on one line, cut like a chat's first question; a chat Claude never named gets a stock one."""
    words = " ".join((title or "").split())
    return words[: models.CONVERSATION_TITLE_LENGTH] or UNTITLED_CHAT


def _segments(*, role: models.MessageRole, text: str) -> list[dict[str, object]] | None:
    """An answer's one segment, labelled as background since it cites nothing in the library; a question has none."""
    if role == models.MessageRole.USER:
        return None
    return [citations.Segment(label=citations.AnswerLabel.BACKGROUND, text=text, citations=[]).to_wire()]
