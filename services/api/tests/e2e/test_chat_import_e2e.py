"""Importing a chat had in Claude through the real API: it becomes an Ask chat the phone pulls, in order, and a later
question in it carries the imported turns as its history.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
import sqlalchemy.orm
from archie_api.ask import context
from archie_db import session
from archie_testing.harness import LiveStack

pytestmark = pytest.mark.postgres

CLAUDE_CHAT = [
    {"role": "user", "text": "Why do JWTs need a short expiry?"},
    {"role": "assistant", "text": "## Revocation\n\nA JWT can't be revoked once issued: a short expiry caps the harm."},
    {"role": "user", "text": "And refresh tokens?"},
    {"role": "assistant", "text": "They live on the server, so they can be revoked."},
]


def _import(authed: httpx.Client, **overrides: Any) -> httpx.Response:
    body = {"conversation_id": str(uuid.uuid4()), "title": "JWT expiry and refresh tokens", "messages": CLAUDE_CHAT}
    return authed.post("/ask/imports", json={**body, **overrides})


def test_an_imported_chat_is_pulled_as_an_ask_chat_in_order(live_stack: LiveStack) -> None:
    """Questions as typed, answers as one background segment, oldest first, under Claude's title."""
    owner = live_stack.authed(live_stack.sign_in(apple_sub="owner"))
    stranger = live_stack.authed(live_stack.sign_in(apple_sub="stranger"))
    conversation_id = str(uuid.uuid4())

    response = _import(owner, conversation_id=conversation_id)

    assert response.status_code == 201
    assert response.json() == {
        "conversation_id": conversation_id,
        "title": "JWT expiry and refresh tokens",
        "message_count": 4,
    }
    rows = owner.get("/sync/pull", params={"since": 0}).json()["rows"]
    [conversation] = rows["conversations"]
    assert (conversation["id"], conversation["title"], conversation["about_kind"]) == (
        conversation_id,
        "JWT expiry and refresh tokens",
        None,
    )
    messages = sorted(rows["messages"], key=lambda message: message["created_at"])
    assert [(message["role"], message["text"]) for message in messages] == [
        (message["role"], message["text"]) for message in CLAUDE_CHAT
    ]
    assert messages[0]["segments"] is None
    assert messages[1]["segments"] == [{"label": "background", "text": CLAUDE_CHAT[1]["text"], "citations": []}]
    assert {message["status"] for message in messages} == {"complete"}
    assert stranger.get("/sync/pull", params={"since": 0}).json()["rows"].get("conversations", []) == []


def test_the_next_question_reads_the_imported_turns_as_history(live_stack: LiveStack) -> None:
    """What Make cards sees: the Claude chat as earlier exchanges, in order, and nothing left to note."""
    owner = live_stack.authed(live_stack.sign_in(apple_sub="owner"))
    conversation_id = uuid.uuid4()
    _import(owner, conversation_id=str(conversation_id)).raise_for_status()

    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        earlier = context.history(db, conversation_id=conversation_id)
    engine.dispose()

    assert earlier.turns == [{"role": message["role"], "content": message["text"]} for message in CLAUDE_CHAT]
    assert earlier.trailing_notes == ()


def test_a_long_or_missing_title_is_tidied(live_stack: LiveStack) -> None:
    """Cut like a chat's first question; a chat Claude never named gets a stock title."""
    owner = live_stack.authed(live_stack.sign_in(apple_sub="owner"))

    long_title = _import(owner, title="A  very\nlong " + "title " * 30).json()["title"]
    no_title = _import(owner, title=None).json()["title"]

    assert long_title.startswith("A very long title")
    assert len(long_title) == 60
    assert no_title == "Chat from Claude"


@pytest.mark.parametrize(
    "messages",
    [
        pytest.param(CLAUDE_CHAT[1:], id="starts-with-an-answer"),
        pytest.param(CLAUDE_CHAT[:3], id="ends-with-a-question"),
        pytest.param([CLAUDE_CHAT[0], CLAUDE_CHAT[2], *CLAUDE_CHAT[1:2]], id="two-questions-in-a-row"),
        pytest.param([CLAUDE_CHAT[0], {"role": "assistant", "text": "  \n "}], id="blank-answer"),
    ],
)
def test_a_chat_that_doesnt_take_turns_is_refused(live_stack: LiveStack, messages: list[dict[str, str]]) -> None:
    """The phone tidies the chat into question-answer pairs first; anything else would break the history."""
    owner = live_stack.authed(live_stack.sign_in(apple_sub="owner"))

    assert _import(owner, messages=messages).status_code == 422
    assert owner.get("/sync/pull", params={"since": 0}).json()["rows"].get("conversations", []) == []


def test_reusing_a_chat_id_is_a_conflict(live_stack: LiveStack) -> None:
    """A retried import (the answer lost on the way back) can't make a second copy under the same id."""
    owner = live_stack.authed(live_stack.sign_in(apple_sub="owner"))
    conversation_id = str(uuid.uuid4())
    _import(owner, conversation_id=conversation_id).raise_for_status()

    assert _import(owner, conversation_id=conversation_id).status_code == 409
