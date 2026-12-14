"""Ask's editing tools end to end: recorded answers that propose a summary edit, a card edit and a redundant card's
removal, plus the tools' validation and supersede rules on seeded rows (no model).

Anthropic is replayed from recorded real responses, round by round (`allow_playback_repeats=False`). Re-record a
cassette by deleting it and running `uv run pytest services/api/tests/e2e/test_ask_edit_e2e.py --record-mode=once -m
postgres` with TEST_DATABASE_URL set (a few cents of Sonnet 5.5; needs ANTHROPIC_API_KEY, and OPENAI_API_KEY for the
removal's card search).
"""

from __future__ import annotations

import datetime
import json
import os
import pathlib
import uuid
from typing import Any

import httpx
import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_api.ask import edit_tools
from archie_db import changes, models, pipeline, session, versions
from archie_shared import config
from archie_testing import recording
from archie_testing.harness import LiveStack

pytestmark = pytest.mark.postgres

CASSETTE_DIR = pathlib.Path(__file__).parent / "cassettes"
SUMMARY: dict[str, Any] = {
    "gist": "Index funds beat most stock pickers because they cost less and don't try to time the market.",
    "key_ideas": [
        {"timestamp": None, "idea": "An index fund buys every stock in an index instead of picking winners."},
        {"timestamp": None, "idea": "Low fees compound into large differences over decades."},
        {"timestamp": None, "idea": "Most active managers trail their index after fees."},
    ],
    "numbers": [{"timestamp": None, "fact": "~90% of US large-cap funds trailed the S&P 500 over 15 years."}],
}
PASSAGE = "Index funds buy every stock in the index. Their low fees compound into large differences over decades."
FEES_QUESTION = "What do low fees do over decades?"
FEES_ANSWER = "They compound into large differences."
FEES_DETAIL = "A fee comes off every year, so its cost grows like interest"
# Fixed ids: the recorded tool calls name them, so a replay must seed the same ones (every test empties the tables).
SOURCE_ID = uuid.UUID("5f0c2a4e-1d3b-4c6a-9e8f-0a1b2c3d4e5f")
CARD_ID = uuid.UUID("c4a1d2e3-f405-4617-8a9b-0c1d2e3f4a5b")
BASICS_ID = uuid.UUID("0b7d3c1e-2a4f-4e6b-8c9d-1e2f3a4b5c6d")
TWIN_ID = uuid.UUID("7e9f1a2b-3c4d-4e5f-9a6b-7c8d9e0f1a2b")
# The fees card's twin from another source, in other words, reviewed more often: the one to keep.
TWIN_QUESTION = "Why do small yearly costs matter so much to a long-term investor?"
TWIN_ANSWER = "Charges snowball, eating a big share of returns."
TWIN_REVIEWS = 5


@pytest.fixture(autouse=True)
def recording_api_key(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """The real Anthropic key while recording, a placeholder on replay (no OpenAI key: keyword search in the tool)."""
    recording.use_recording_api_key(request, monkeypatch)


def _replay(request: pytest.FixtureRequest, cassette: str) -> Any:
    recorder = recording.vcr_for(request, cassette_dir=CASSETTE_DIR)
    recorder.ignore_localhost = True
    return recorder.use_cassette(f"{cassette}.yaml", allow_playback_repeats=False)


def _user_id(authed: httpx.Client) -> int:
    return int(authed.get("/me").json()["user_id"])


def _rows(authed: httpx.Client) -> dict[str, list[dict[str, Any]]]:
    rows: dict[str, list[dict[str, Any]]] = authed.get("/sync/pull", params={"since": 0}).json()["rows"]
    return rows


def _ask(
    authed: httpx.Client, conversation_id: str, text: str, about: dict[str, str]
) -> list[tuple[str, dict[str, Any]]]:
    payload = {"user_message_id": str(uuid.uuid4()), "text": text, "web_search": False, "about": about}
    with authed.stream("POST", f"/ask/conversations/{conversation_id}/messages", json=payload, timeout=180) as response:
        assert response.status_code == 200, response.read()
        raw = "".join(response.iter_text())
    events = []
    for chunk in raw.split("\n\n"):
        lines = dict(line.split(": ", 1) for line in chunk.splitlines() if ": " in line)
        if "event" in lines:
            events.append((lines["event"], json.loads(lines["data"])))
    return events


def _seed_source(live_stack: LiveStack, *, user_id: int) -> tuple[uuid.UUID, uuid.UUID]:
    """An index-funds article with its summary, one indexed passage and one card; returns the source and card ids."""
    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        url = "https://example.com/index-funds"
        source = models.Source(
            id=SOURCE_ID, user_id=user_id, url=url, normalized_url=url, title="How index funds work",
            kind=models.SourceKind.ARTICLE.value, state=models.SourceState.CONSUMED.value,
            intent=models.SourceIntent.FINISHED.value, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(source)
        db.flush()
        pipeline.write_artifact(
            db, source=source, kind=models.ArtifactKind.SUMMARY,
            content={"summary": SUMMARY, "domain": "Finance", "cards": []}, model="m", prompt_version="p",
        )  # fmt: skip
        db.add(
            models.Chunk(
                user_id=user_id, source_id=source.id, owner_kind=models.ChunkOwner.SOURCE_TEXT.value, chunk_index=0,
                text=PASSAGE,
            )
        )  # fmt: skip
        card = models.Card(
            id=CARD_ID, user_id=user_id, source_id=source.id, kind=models.CardKind.MECHANISM.value,
            question=FEES_QUESTION, answer=FEES_ANSWER, detail=FEES_DETAIL, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(card)
        db.commit()
        ids = (source.id, card.id)
    engine.dispose()
    return ids


def _seed_twin(live_stack: LiveStack, *, user_id: int) -> None:
    """The fees card's reworded twin, from an "Investing basics" article, reviewed `TWIN_REVIEWS` times."""
    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        url = "https://example.com/investing-basics"
        db.add(
            models.Source(
                id=BASICS_ID, user_id=user_id, url=url, normalized_url=url, title="Investing basics",
                kind=models.SourceKind.ARTICLE.value, state=models.SourceState.CONSUMED.value,
                intent=models.SourceIntent.FINISHED.value, change_seq=changes.next_change_seq(),
            )
        )  # fmt: skip
        db.flush()
        db.add(
            models.Card(
                id=TWIN_ID, user_id=user_id, source_id=BASICS_ID, kind=models.CardKind.MECHANISM.value,
                question=TWIN_QUESTION, answer=TWIN_ANSWER, fsrs_state=models.FsrsState.REVIEW.value,
                reps=TWIN_REVIEWS, last_review_at=datetime.datetime(2026, 12, 1, tzinfo=datetime.UTC),
                change_seq=changes.next_change_seq(),
            )
        )  # fmt: skip
        db.commit()
    engine.dispose()


def _seed_chat(live_stack: LiveStack, *, user_id: int) -> tuple[uuid.UUID, uuid.UUID]:
    """A chat with one stored answer; returns the chat and answer ids."""
    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        conversation = models.Conversation(
            id=uuid.uuid4(), user_id=user_id, title="Edit", change_seq=changes.next_change_seq()
        )
        db.add(conversation)
        db.flush()
        message = models.Message(
            id=uuid.uuid4(), user_id=user_id, conversation_id=conversation.id,
            role=models.MessageRole.ASSISTANT.value, text="Done.", segments=[], web_search=False,
            status=models.MessageStatus.COMPLETE.value, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(message)
        db.commit()
        ids = (conversation.id, message.id)
    engine.dispose()
    return ids


def test_text_edits_must_match_and_a_new_proposal_supersedes_the_pending_one(
    live_stack: LiveStack,
) -> None:
    """A missing find is an error result; a card proposal stored twice leaves only the newer one proposed; read_item
    then shows the pending edit."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    user_id = _user_id(authed)
    _, card_id = _seed_source(live_stack, user_id=user_id)
    conversation_id, message_id = _seed_chat(live_stack, user_id=user_id)
    engine = session.engine_for(live_stack.database_url)
    context = edit_tools.ToolContext(user_id=user_id, conversation_id=conversation_id)

    unknown = edit_tools.run(
        engine, context=context, tool_use_id="t1", name=edit_tools.PROPOSE_TEXT_EDIT,
        tool_input={
            "kind": "take", "id": str(uuid.uuid4()), "description": "x", "replacements": [{"find": "a", "replace": "b"}]
        },
    )  # fmt: skip
    same = edit_tools.run(
        engine, context=context, tool_use_id="t2", name=edit_tools.PROPOSE_CARD_EDIT,
        tool_input={
            "card_id": str(card_id), "description": "x", "question": FEES_QUESTION, "answer": FEES_ANSWER,
            "detail": [FEES_DETAIL],
        },
    )  # fmt: skip
    assert unknown.result["is_error"] and "that the owner can edit" in unknown.result["content"]
    assert same.result["is_error"] and "exactly what it says now" in same.result["content"]

    # A change to the detail alone is a change; its lines are stored joined.
    detail_only = edit_tools.run(
        engine, context=context, tool_use_id="t3", name=edit_tools.PROPOSE_CARD_EDIT,
        tool_input={
            "card_id": str(card_id), "description": "x", "question": FEES_QUESTION, "answer": FEES_ANSWER,
            "detail": [FEES_DETAIL, " 1% a year\ncosts ~25% over 40 years ", ""],
        },
    )  # fmt: skip
    assert detail_only.proposal is not None
    assert detail_only.proposal.after["detail"] == f"{FEES_DETAIL}\n1% a year costs ~25% over 40 years"

    proposals = [
        edit_tools.run(
            engine, context=context, tool_use_id=f"p{index}", name=edit_tools.PROPOSE_CARD_EDIT,
            tool_input={
                "card_id": str(card_id), "description": "Longer", "question": FEES_QUESTION, "answer": answer,
                "detail": [FEES_DETAIL],
            },
        ).proposal
        for index, answer in enumerate(["They compound.", "They compound over decades."])
    ]  # fmt: skip
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        edit_tools.save_proposals(
            db, user_id=user_id, conversation_id=conversation_id, message_id=message_id,
            proposals=[proposal for proposal in proposals if proposal is not None],
        )  # fmt: skip
        db.commit()

    rows = sorted(_rows(authed)["edit_proposals"], key=lambda row: row["created_at"])
    assert [row["status"] for row in rows] == ["superseded", "proposed"]
    assert rows[0]["created_at"] < rows[1]["created_at"]
    read = edit_tools.run(
        engine, context=context, tool_use_id="r1", name=edit_tools.READ_ITEM,
        tool_input={"kind": "card", "id": str(card_id)},
    )  # fmt: skip
    assert json.loads(read.result["content"])["pending"] == {
        "question": FEES_QUESTION,
        "answer": "They compound over decades.",
        "detail": FEES_DETAIL,
    }
    engine.dispose()


def test_a_pending_edit_made_against_an_older_version_is_not_built_on(live_stack: LiveStack) -> None:
    """Once the card moves on past a stored proposal's base version, read_item shows no pending edit and a new
    proposal starts from the newer version, so Apply can't drop it."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    user_id = _user_id(authed)
    _, card_id = _seed_source(live_stack, user_id=user_id)
    conversation_id, message_id = _seed_chat(live_stack, user_id=user_id)
    engine = session.engine_for(live_stack.database_url)
    context = edit_tools.ToolContext(user_id=user_id, conversation_id=conversation_id)
    target = versions.Target(kind=models.EditTarget.CARD, id=card_id)

    # A proposal stored against version 1, then Review's care rewrites the card to version 2.
    stale = edit_tools.run(
        engine, context=context, tool_use_id="p1", name=edit_tools.PROPOSE_CARD_EDIT,
        tool_input={
            "card_id": str(card_id), "description": "Shorter", "question": FEES_QUESTION, "answer": "Grow.",
            "detail": [],
        },
    ).proposal  # fmt: skip
    assert stale is not None
    newer = {"question": "What do low fees add up to over decades?", "answer": FEES_ANSWER, "detail": FEES_DETAIL}
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        edit_tools.save_proposals(
            db, user_id=user_id, conversation_id=conversation_id, message_id=message_id, proposals=[stale]
        )
        newer_version = versions.write(
            db, target=target, content=newer, origin=models.VersionOrigin.CARE, instruction=None, derived_from=None
        )
        db.commit()

    read = edit_tools.run(
        engine, context=context, tool_use_id="r1", name=edit_tools.READ_ITEM,
        tool_input={"kind": "card", "id": str(card_id)},
    )  # fmt: skip
    assert json.loads(read.result["content"])["pending"] is None

    # The same holds for a proposal made earlier in this answer.
    in_answer = edit_tools.ToolContext(user_id=user_id, conversation_id=conversation_id, pending=(stale,))
    read_in_answer = edit_tools.run(
        engine, context=in_answer, tool_use_id="r2", name=edit_tools.READ_ITEM,
        tool_input={"kind": "card", "id": str(card_id)},
    )  # fmt: skip
    assert json.loads(read_in_answer.result["content"])["pending"] is None

    fresh = edit_tools.run(
        engine, context=context, tool_use_id="p2", name=edit_tools.PROPOSE_CARD_EDIT,
        tool_input={
            "card_id": str(card_id), "description": "Short", "question": newer["question"], "answer": "Grow.",
            "detail": [],
        },
    ).proposal  # fmt: skip
    assert fresh is not None
    assert (fresh.before, fresh.base_version) == (newer, newer_version)
    engine.dispose()


def test_a_text_edit_replaces_text_that_is_there_and_another_users_items_are_out_of_reach(
    live_stack: LiveStack,
) -> None:
    """A primer find that isn't in the text is an error; one that is lands in the proposal's markdown; another user
    can neither read nor propose an edit of the owner's card."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    user_id = _user_id(authed)
    source_id, card_id = _seed_source(live_stack, user_id=user_id)
    conversation_id, _ = _seed_chat(live_stack, user_id=user_id)
    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        pipeline.write_artifact(
            db, source=db.get_one(models.Source, source_id), kind=models.ArtifactKind.PRIMER,
            content={"markdown": PASSAGE}, model="m", prompt_version="p",
        )  # fmt: skip
        db.commit()
    context = edit_tools.ToolContext(user_id=user_id, conversation_id=conversation_id)

    def propose_primer_edit(find: str) -> edit_tools.ToolOutcome:
        return edit_tools.run(
            engine, context=context, tool_use_id="t", name=edit_tools.PROPOSE_TEXT_EDIT,
            tool_input={
                "kind": "primer", "id": str(source_id), "description": "Fees",
                "replacements": [{"find": find, "replace": "Their tiny fees"}],
            },
        )  # fmt: skip

    missing = propose_primer_edit("Their high fees")
    assert missing.result["is_error"] and "isn't in the current text" in missing.result["content"]
    valid = propose_primer_edit("Their low fees")
    assert valid.proposal is not None
    assert valid.proposal.after["markdown"] == PASSAGE.replace("Their low fees", "Their tiny fees")

    stranger = edit_tools.ToolContext(user_id=user_id + 1000, conversation_id=uuid.uuid4())
    card_edit = edit_tools.run(
        engine, context=stranger, tool_use_id="s1", name=edit_tools.PROPOSE_CARD_EDIT,
        tool_input={
            "card_id": str(card_id), "description": "x", "question": FEES_QUESTION, "answer": "Mine now.", "detail": [],
        },
    )  # fmt: skip
    card_read = edit_tools.run(
        engine, context=stranger, tool_use_id="s2", name=edit_tools.READ_ITEM,
        tool_input={"kind": "card", "id": str(card_id)},
    )  # fmt: skip
    for outcome in (card_edit, card_read):
        assert outcome.result["is_error"] and "that the owner can edit" in outcome.result["content"]
    engine.dispose()


def test_asking_to_drop_a_key_idea_proposes_a_summary_edit_and_changes_nothing(
    live_stack: LiveStack, request: pytest.FixtureRequest
) -> None:
    """read_item then propose_summary_edit: an `edit` event and a stored proposal with one key idea fewer."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    source_id, _ = _seed_source(live_stack, user_id=_user_id(authed))

    with _replay(request, "ask_edit_summary"):
        events = _ask(
            authed,
            str(uuid.uuid4()),
            "Please remove the key idea about fees compounding from the summary.",
            about={"kind": "source", "id": str(source_id)},
        )

    names = [name for name, _ in events]
    assert "editing" in names and names[-1] == "done"
    [edit] = [data for name, data in events if name == "edit"]
    assert (edit["target_kind"], edit["target_id"], edit["base_version"], edit["status"]) == (
        "summary",
        str(source_id),
        1,
        "proposed",
    )
    assert edit["before"] == SUMMARY
    ideas = [item["idea"] for item in edit["after"]["key_ideas"]]
    assert len(ideas) == 2 and not any("fees compound" in idea.lower() for idea in ideas)
    assert edit["after"]["gist"] == SUMMARY["gist"] and edit["after"]["numbers"] == SUMMARY["numbers"]

    rows = _rows(authed)
    [proposal] = rows["edit_proposals"]
    assert (proposal["id"], proposal["status"], proposal["message_id"]) == (
        edit["id"],
        "proposed",
        events[-1][1]["message_id"],
    )
    [current] = [row for row in rows["artifacts"] if row["is_current"]]
    assert current["version"] == 1


def test_asking_to_fix_a_card_finds_it_and_proposes_a_card_edit(
    live_stack: LiveStack, request: pytest.FixtureRequest
) -> None:
    """find_cards then propose_card_edit: the edit targets the seeded card and carries the owner's new answer."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    source_id, card_id = _seed_source(live_stack, user_id=_user_id(authed))

    with _replay(request, "ask_edit_card"):
        events = _ask(
            authed,
            str(uuid.uuid4()),
            "Change my card about low fees so its answer says a 1% fee can eat about a quarter of your savings "
            "over 40 years.",
            about={"kind": "source", "id": str(source_id)},
        )

    [edit] = [data for name, data in events if name == "edit"]
    assert (edit["target_kind"], edit["target_id"]) == ("card", str(card_id))
    assert edit["before"] == {"question": FEES_QUESTION, "answer": FEES_ANSWER, "detail": FEES_DETAIL}
    assert "quarter" in f"{edit['after']['answer']} {edit['after']['detail']}".lower()
    assert isinstance(edit["after"]["detail"], str)
    assert events[-1][0] == "done"


def test_a_chat_about_a_card_proposes_an_edit_to_that_card_and_applying_it_rewrites_the_card(
    live_stack: LiveStack, request: pytest.FixtureRequest
) -> None:
    """A first question on a card's page makes a card chat; its propose_card_edit targets that card and Apply
    writes the next version."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    user_id = _user_id(authed)
    _, card_id = _seed_source(live_stack, user_id=user_id)
    conversation_id = str(uuid.uuid4())

    with _replay(request, "ask_edit_card_page"):
        events = _ask(
            authed,
            conversation_id,
            "Reword this card's answer so it says a 1% fee can eat about a quarter of your savings over 40 years.",
            about={"kind": "card", "id": str(card_id)},
        )

    [edit] = [data for name, data in events if name == "edit"]
    assert (edit["target_kind"], edit["target_id"]) == ("card", str(card_id))
    assert edit["after"]["answer"] != FEES_ANSWER

    applied = authed.post(f"/ask/edits/{edit['id']}/apply")
    assert (applied.json()["status"], applied.json()["applied_version"]) == ("applied", 2)
    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        target = versions.resolve(db, user_id=user_id, kind=models.EditTarget.CARD, item_id=card_id)
        assert target is not None
        current = versions.current(db, target=target)
    engine.dispose()
    assert current.version == 2 and current.content["answer"] == edit["after"]["answer"] != FEES_ANSWER

    [conversation] = _rows(authed)["conversations"]
    assert (conversation["id"], conversation["about_kind"], conversation["about_card_id"]) == (
        conversation_id,
        "card",
        str(card_id),
    )


def test_a_card_removal_names_a_live_owned_card_and_another_to_keep_and_supersedes_only_removals(
    live_stack: LiveStack,
) -> None:
    """propose_card_removal refuses an unknown or someone else's card, the card itself as the one to keep, and an
    unknown card to keep; a valid one carries the card as `before` and `{}` as `after`. Stored with an edit of the same
    card, neither supersedes the other; a second removal supersedes the first. read_item can't read a removal."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    user_id = _user_id(authed)
    _, card_id = _seed_source(live_stack, user_id=user_id)
    _seed_twin(live_stack, user_id=user_id)
    conversation_id, message_id = _seed_chat(live_stack, user_id=user_id)
    engine = session.engine_for(live_stack.database_url)
    context = edit_tools.ToolContext(user_id=user_id, conversation_id=conversation_id)

    def remove(card: uuid.UUID, keep: uuid.UUID | None, *, as_user: edit_tools.ToolContext = context) -> Any:
        return edit_tools.run(
            engine, context=as_user, tool_use_id="t", name=edit_tools.PROPOSE_CARD_REMOVAL,
            tool_input={
                "card_id": str(card), "description": "Repeats the costs card", "keep_card_id": keep and str(keep)
            },
        )  # fmt: skip

    stranger = edit_tools.ToolContext(user_id=user_id + 1000, conversation_id=uuid.uuid4())
    refusals = {
        "that the owner can remove": [remove(uuid.uuid4(), None), remove(card_id, TWIN_ID, as_user=stranger)],
        "keep_card_id is the card being removed": [remove(card_id, card_id)],
        "among the owner's cards to keep": [remove(card_id, uuid.uuid4())],
    }
    for message, outcomes in refusals.items():
        assert all(outcome.result["is_error"] and message in outcome.result["content"] for outcome in outcomes)

    valid = remove(card_id, TWIN_ID)
    assert json.loads(valid.result["content"])["status"] == edit_tools.REMOVAL_PROPOSED
    assert "Remove and Discard" in edit_tools.REMOVAL_PROPOSED
    first = valid.proposal
    assert first is not None
    assert first.to_event() | {"id": None} == {
        "id": None, "target_kind": "card_removal", "target_id": str(card_id), "title": FEES_QUESTION,
        "description": "Repeats the costs card", "base_version": 1,
        "before": {"question": FEES_QUESTION, "answer": FEES_ANSWER, "detail": FEES_DETAIL}, "after": {},
        "status": "proposed",
    }  # fmt: skip
    edit = edit_tools.run(
        engine, context=context, tool_use_id="e", name=edit_tools.PROPOSE_CARD_EDIT,
        tool_input={
            "card_id": str(card_id), "description": "Longer", "question": FEES_QUESTION, "answer": "They compound.",
            "detail": [],
        },
    ).proposal  # fmt: skip
    second = remove(card_id, None).proposal
    assert edit is not None and second is not None
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, user_id)
        edit_tools.save_proposals(
            db, user_id=user_id, conversation_id=conversation_id, message_id=message_id, proposals=[first, edit]
        )
        edit_tools.save_proposals(
            db, user_id=user_id, conversation_id=conversation_id, message_id=message_id, proposals=[second]
        )
        db.commit()

    statuses = {row["id"]: row["status"] for row in _rows(authed)["edit_proposals"]}
    assert statuses == {str(first.id): "superseded", str(edit.id): "proposed", str(second.id): "proposed"}
    read = edit_tools.run(
        engine, context=context, tool_use_id="r", name=edit_tools.READ_ITEM,
        tool_input={"kind": "card_removal", "id": str(card_id)},
    )  # fmt: skip
    assert read.result["is_error"] and read.result["content"].startswith("Invalid input: kind:")
    engine.dispose()


def test_asking_whether_a_card_is_redundant_finds_its_twin_and_proposes_removing_the_less_reviewed_one(
    live_stack: LiveStack, request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """In a chat about the fees card: find_cards (its embeddings made on the way) then propose_card_removal of the fees
    card, keeping its more-reviewed twin; Apply retires it."""
    recording.use_recording_api_key(
        request, monkeypatch, env_names=(config.ANTHROPIC_API_KEY_ENV, config.OPENAI_API_KEY_ENV)
    )
    assert os.environ[config.OPENAI_API_KEY_ENV]
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    user_id = _user_id(authed)
    _, card_id = _seed_source(live_stack, user_id=user_id)
    _seed_twin(live_stack, user_id=user_id)

    with _replay(request, "ask_redundant_card"):
        events = _ask(
            authed,
            str(uuid.uuid4()),
            "This card seems redundant with one I already have.",
            about={"kind": "card", "id": str(card_id)},
        )

    assert events[-1][0] == "done"
    [removal] = [data for name, data in events if name == "edit"]
    assert (removal["target_kind"], removal["target_id"], removal["after"]) == ("card_removal", str(card_id), {})
    assert removal["before"] == {"question": FEES_QUESTION, "answer": FEES_ANSWER, "detail": FEES_DETAIL}
    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        embedded = set(db.scalars(sqlalchemy.select(models.CardEmbedding.card_id)))
    engine.dispose()
    assert embedded == {card_id, TWIN_ID}

    assert authed.post(f"/ask/edits/{removal['id']}/apply").json()["status"] == "applied"
    cards = {row["id"]: row["deleted_at"] for row in _rows(authed)["cards"]}
    assert cards[str(card_id)] is not None and cards[str(TWIN_ID)] is None
