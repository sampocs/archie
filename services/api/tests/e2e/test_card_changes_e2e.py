"""Card changes through chat end to end: a recorded answer that splits a card into a card-changes proposal, applied and
undone as one; the tool's validation and replace rules on seeded rows; and the apply, undo and discard routes on
proposals made by the `/test/card-changes` seed route (no model).

Anthropic is replayed from recorded real responses, round by round (`allow_playback_repeats=False`). Re-record the
cassette by deleting it and running `uv run pytest services/api/tests/e2e/test_card_changes_e2e.py --record-mode=once
-m postgres` with TEST_DATABASE_URL set (a few cents of Sonnet 5.5; needs ANTHROPIC_API_KEY).
"""

from __future__ import annotations

import datetime
import json
import pathlib
import uuid
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_api.ask import card_change_tools, context
from archie_db import changes, models, pipeline, session, takes, topic_primers, versions
from archie_testing import recording
from archie_testing.harness import LiveStack

pytestmark = pytest.mark.postgres

CASSETTE_DIR = pathlib.Path(__file__).parent / "cassettes"
# Fixed ids: the recorded prompt names them, so a replay must seed the same ones (every test empties the tables).
SOURCE_ID = uuid.UUID("2b1e4c7d-8a9f-4b3c-9d2e-5f6a7b8c9d0e")
CARD_ID = uuid.UUID("9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d")
QUESTION = "What does an index fund buy, and why do its low fees matter?"
ANSWER = "Every stock in its index; its low fees compound into big differences over decades."
DETAIL = "Most active managers trail their index after fees"
REVIEWS = 3
OTHER_QUESTION = "Who trails the index after fees?"
OTHER_ANSWER = "Most active managers."
SPLIT_ASK = "Split this card into two cards: one on what an index fund buys, one on why its low fees matter."


@dataclass(frozen=True)
class Seeded:
    """The seeded source's ids: the card to split, another card on it, and a card on another source."""

    user_id: int
    card_id: uuid.UUID
    other_card_id: uuid.UUID
    foreign_card_id: uuid.UUID


@pytest.fixture(autouse=True)
def recording_api_key(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """The real Anthropic key while recording, a placeholder on replay."""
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


def _db(live_stack: LiveStack) -> sqlalchemy.orm.Session:
    return sqlalchemy.orm.Session(session.engine_for(live_stack.database_url))


def _card(live_stack: LiveStack, card_id: uuid.UUID | str) -> models.Card:
    with _db(live_stack) as db:
        card = db.get_one(models.Card, uuid.UUID(str(card_id)))
        db.expunge(card)
    return card


def _live_cards_on_source(live_stack: LiveStack) -> list[models.Card]:
    with _db(live_stack) as db:
        cards = list(
            db.scalars(
                sqlalchemy.select(models.Card)
                .where(models.Card.source_id == SOURCE_ID, models.Card.deleted_at.is_(None))
                .order_by(models.Card.created_at, models.Card.id)
            )
        )
        db.expunge_all()
    return cards


def _ask(authed: httpx.Client, *, conversation_id: str, text: str) -> list[tuple[str, dict[str, Any]]]:
    payload = {
        "user_message_id": str(uuid.uuid4()),
        "text": text,
        "web_search": False,
        "about": {"kind": "card", "id": str(CARD_ID)},
    }
    with authed.stream("POST", f"/ask/conversations/{conversation_id}/messages", json=payload, timeout=180) as response:
        assert response.status_code == 200, response.read()
        raw = "".join(response.iter_text())
    events = []
    for chunk in raw.split("\n\n"):
        lines = dict(line.split(": ", 1) for line in chunk.splitlines() if ": " in line)
        if "event" in lines:
            events.append((lines["event"], json.loads(lines["data"])))
    return events


def _card_numbers(seeded: Seeded) -> tuple[int, int]:
    """The seeded card's and the other card's numbers on the source: seeded together, they share a created_at, so
    their ids order them, as on the phone."""
    ordered = sorted([seeded.card_id, seeded.other_card_id])
    return ordered.index(seeded.card_id) + 1, ordered.index(seeded.other_card_id) + 1


def _seed(live_stack: LiveStack, *, user_id: int) -> Seeded:
    """An index-funds article with its summary and two cards (the first reviewed `REVIEWS` times), and another article
    with one card."""
    with _db(live_stack) as db:
        changes.lock_user_writes(db, user_id)
        sources = [
            models.Source(
                id=source_id, user_id=user_id, url=url, normalized_url=url, title=title,
                kind=models.SourceKind.ARTICLE.value, state=models.SourceState.CONSUMED.value,
                intent=models.SourceIntent.FINISHED.value, change_seq=changes.next_change_seq(),
            )
            for source_id, url, title in [
                (SOURCE_ID, "https://example.com/index-funds", "How index funds work"),
                (uuid.uuid4(), "https://example.com/bonds", "Bonds"),
            ]
        ]  # fmt: skip
        db.add_all(sources)
        db.flush()
        pipeline.write_artifact(
            db, source=sources[0], kind=models.ArtifactKind.SUMMARY,
            content={"summary": {"gist": "Index funds win.", "key_ideas": [], "numbers": []}, "cards": []},
            model="m", prompt_version="p",
        )  # fmt: skip
        card = models.Card(
            id=CARD_ID, user_id=user_id, source_id=SOURCE_ID, kind=models.CardKind.CONCEPT.value, question=QUESTION,
            answer=ANSWER, detail=DETAIL, fsrs_state=models.FsrsState.REVIEW.value, reps=REVIEWS,
            last_review_at=datetime.datetime(2026, 12, 1, tzinfo=datetime.UTC), change_seq=changes.next_change_seq(),
        )  # fmt: skip
        other = models.Card(
            id=uuid.uuid4(), user_id=user_id, source_id=SOURCE_ID, kind=models.CardKind.NUMBER.value,
            question=OTHER_QUESTION, answer=OTHER_ANSWER, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        foreign = models.Card(
            id=uuid.uuid4(), user_id=user_id, source_id=sources[1].id, kind=models.CardKind.CONCEPT.value,
            question="What is a bond?", answer="A loan you can sell.", change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add_all([card, other, foreign])
        db.commit()
        return Seeded(user_id=user_id, card_id=card.id, other_card_id=other.id, foreign_card_id=foreign.id)


def _row(
    change: models.CardChange,
    *,
    card_id: uuid.UUID | None = None,
    kind: str | None = None,
    question: str = "",
    answer: str = "",
    detail: list[str] | None = None,
) -> dict[str, Any]:
    """One row as the tool takes it."""
    return {
        "change": change.value,
        "card_id": str(card_id) if card_id is not None else None,
        "kind": kind,
        "question": question,
        "answer": answer,
        "detail": detail or [],
    }


def _split_rows(seeded: Seeded) -> list[dict[str, Any]]:
    """Edit the card to its first half, add the second half, remove the other card."""
    return [
        _row(models.CardChange.EDITED, card_id=seeded.card_id, question="What does an index fund buy?",
             answer="Every stock in its index.", detail=[DETAIL]),
        _row(models.CardChange.NEW, kind="mechanism", question="Why do an index fund's low fees matter?",
             answer="They compound into big differences over decades."),
        _row(models.CardChange.REMOVED, card_id=seeded.other_card_id),
    ]  # fmt: skip


def _seed_proposal(authed: httpx.Client, seeded: Seeded, rows: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    response = authed.post(
        "/test/card-changes",
        json={"card_id": str(seeded.card_id), "description": "Split the card", "changes": rows or _split_rows(seeded)},
    )
    assert response.status_code == 200, response.text
    proposal: dict[str, Any] = response.json()
    return proposal


def test_asking_to_split_a_card_proposes_card_changes_that_apply_and_undo_as_one(
    live_stack: LiveStack, request: pytest.FixtureRequest
) -> None:
    """A card chat's split is one `card_changes` event (an edit of the card and a new card on its source), stored as
    pulled; Apply rewrites the card keeping its reviews and adds the new card, a repeat changes nothing, and Undo
    restores the card's words and retires the new card."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    _seed(live_stack, user_id=_user_id(authed))
    conversation_id = str(uuid.uuid4())

    with _replay(request, "ask_card_changes_split"):
        events = _ask(authed, conversation_id=conversation_id, text=SPLIT_ASK)

    names = [name for name, _ in events]
    assert "editing" in names and names[-1] == "done"
    [proposal] = [data for name, data in events if name == "card_changes"]
    assert (proposal["item_kind"], proposal["item_id"], proposal["title"], proposal["status"]) == (
        "source", str(SOURCE_ID), "How index funds work", "proposed",
    )  # fmt: skip
    edited = [row for row in proposal["changes"] if row["change"] == "edited"]
    added = [row for row in proposal["changes"] if row["change"] == "new"]
    assert [row["card_id"] for row in edited] == [str(CARD_ID)] and added
    assert edited[0]["before"] == {"question": QUESTION, "answer": ANSWER, "detail": [DETAIL]}
    assert edited[0]["base_version"] == 1 and edited[0]["question"] != QUESTION
    assert all(row["card_id"] is None and row["before"] is None for row in added)
    [pulled] = _rows(authed)["card_change_proposals"]
    assert pulled | {"change_seq": 0, "created_at": None, "updated_at": None} == proposal | {
        "change_seq": 0, "created_at": None, "updated_at": None,
    }  # fmt: skip
    assert pulled["message_id"] == events[-1][1]["message_id"]

    every_row = list(range(len(proposal["changes"])))
    applied = authed.post(f"/ask/card-changes/{proposal['id']}/apply", json={"kept": every_row})
    assert applied.status_code == 200 and applied.json()["status"] == "applied"
    card = _card(live_stack, CARD_ID)
    assert (card.version, card.question, card.reps, card.fsrs_state) == (2, edited[0]["question"], REVIEWS, "review")
    new_cards = [card for card in _live_cards_on_source(live_stack) if card.message_id is not None]
    assert sorted(card.question for card in new_cards) == sorted(row["question"] for row in added)
    assert all(card.reps == 0 and card.message_id == uuid.UUID(pulled["message_id"]) for card in new_cards)
    assert {entry["card_id"] for entry in applied.json()["applied"]} == {str(CARD_ID)} | {
        str(card.id) for card in new_cards
    }

    repeat = authed.post(f"/ask/card-changes/{proposal['id']}/apply", json={"kept": every_row})
    assert repeat.json() == applied.json()
    assert len(_live_cards_on_source(live_stack)) == 2 + len(added)

    undone = authed.post(f"/ask/card-changes/{proposal['id']}/undo")
    assert undone.json()["status"] == "undone"
    card = _card(live_stack, CARD_ID)
    assert (card.version, card.question, card.answer, card.detail, card.reps) == (3, QUESTION, ANSWER, DETAIL, REVIEWS)
    assert all(_card(live_stack, new_card.id).deleted_at is not None for new_card in new_cards)
    assert authed.post(f"/ask/card-changes/{proposal['id']}/undo").json() == undone.json()
    assert authed.post(f"/ask/card-changes/{proposal['id']}/apply", json={"kept": [0]}).status_code == 409


def test_the_tool_refuses_rows_that_dont_fit_the_item_and_its_cards(live_stack: LiveStack) -> None:
    """Every input the model can fix comes back as an error result naming the problem, and makes no proposal."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    engine = session.engine_for(live_stack.database_url)
    source_item = {"kind": "source", "id": str(SOURCE_ID)}
    unchanged = _row(models.CardChange.EDITED, card_id=seeded.card_id, question=f" {QUESTION} ", answer=ANSWER,
                     detail=[DETAIL, " "])  # fmt: skip
    new_row = _row(models.CardChange.NEW, question="Q?", answer="A.")
    refusals: dict[str, tuple[dict[str, Any], list[dict[str, Any]]]] = {
        "whose cards the owner can change": ({"kind": "source", "id": str(uuid.uuid4())}, [new_row]),
        "among the owner's cards on How index funds work": (
            source_item, [_row(models.CardChange.REMOVED, card_id=seeded.foreign_card_id)]
        ),
        "more than one row": (
            source_item,
            [_row(models.CardChange.REMOVED, card_id=seeded.card_id),
             _row(models.CardChange.EDITED, card_id=seeded.card_id, question="Q?", answer="A.")],
        ),
        "Row 1 is exactly what the card says now": (source_item, [unchanged]),
        "Row 2 is new, so its card_id must be null": (
            source_item, [new_row, _row(models.CardChange.NEW, card_id=seeded.card_id, question="Q?", answer="A.")]
        ),
        "Row 1: there is no card with id None": (
            source_item, [_row(models.CardChange.EDITED, question="Q", answer="A")]
        ),
        "Row 1 needs a question and an answer": (source_item, [_row(models.CardChange.NEW, question=" ", answer="A")]),
        "Row 1: kind must be one of": (
            source_item, [_row(models.CardChange.NEW, kind="take", question="Q", answer="A")]
        ),
        "Invalid input: changes:": (source_item, []),
    }  # fmt: skip
    for message, (item, rows) in refusals.items():
        outcome = card_change_tools.run(
            engine, user_id=seeded.user_id, tool_use_id="t",
            tool_input={"item": item, "description": "Split", "changes": rows},
        )  # fmt: skip
        assert outcome.result["is_error"] and message in outcome.result["content"], (message, outcome.result)
        assert outcome.proposal is None

    # Another owner can't reach these cards at all.
    stranger = card_change_tools.run(
        engine, user_id=seeded.user_id + 1000, tool_use_id="t",
        tool_input={"item": source_item, "description": "Split", "changes": [new_row]},
    )  # fmt: skip
    assert stranger.result["is_error"] and "whose cards the owner can change" in stranger.result["content"]
    engine.dispose()


def test_the_tool_takes_rows_that_leave_out_the_fields_their_change_doesnt_use(live_stack: LiveStack) -> None:
    """The tool isn't strict, so a removed row may be only its change and card id, and a new row needs no card id or
    kind (the item picks it)."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    engine = session.engine_for(live_stack.database_url)
    rows = [
        {"change": "removed", "card_id": str(seeded.other_card_id)},
        {"change": "new", "question": "Q?", "answer": "A."},
    ]

    outcome = card_change_tools.run(
        engine, user_id=seeded.user_id, tool_use_id="t",
        tool_input={"item": {"kind": "source", "id": str(SOURCE_ID)}, "description": "Tidy", "changes": rows},
    )  # fmt: skip

    assert outcome.proposal is not None, outcome.result
    assert [(row["change"], row["card_id"], row["kind"]) for row in outcome.proposal.changes] == [
        ("removed", str(seeded.other_card_id), "number"),
        ("new", None, "concept"),
    ]
    engine.dispose()


def test_an_edit_matching_the_cards_detail_once_cleaned_is_refused_as_unchanged(live_stack: LiveStack) -> None:
    """The card's stored detail is cleaned the way the model's lines are, so a doubled space in it doesn't make an
    edit that copies the card look changed."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    with _db(live_stack) as db:
        db.get_one(models.Card, seeded.card_id).detail = "Most  active managers\n\ntrail their index"
        db.commit()
    engine = session.engine_for(live_stack.database_url)
    copied = _row(models.CardChange.EDITED, card_id=seeded.card_id, question=QUESTION, answer=ANSWER,
                  detail=["Most active managers", "trail their index"])  # fmt: skip

    outcome = card_change_tools.run(
        engine, user_id=seeded.user_id, tool_use_id="t",
        tool_input={"item": {"kind": "source", "id": str(SOURCE_ID)}, "description": "Edit", "changes": [copied]},
    )  # fmt: skip

    assert outcome.result["is_error"] and "Row 1 is exactly what the card says now" in outcome.result["content"]
    engine.dispose()


def test_a_valid_proposal_reads_each_card_as_it_is_and_picks_new_card_kinds_by_item(live_stack: LiveStack) -> None:
    """Edited and removed rows carry the card as it is now and its version; a new card is concept by default on a
    source, always take on a take and foundation on a topic, whose item is its current primer even when named by an
    older version or the topic."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        take = models.Take(
            id=uuid.uuid4(), user_id=seeded.user_id, kind=models.TakeKind.OPINION.value, title="Rates",
            current_version=0, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        topic = models.Topic(
            id=uuid.uuid4(), user_id=seeded.user_id, domain="Macro", name="Reserves",
            origin=models.TopicOrigin.USER.value, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add_all([take, topic])
        db.flush()
        first_primer = topic_primers.write(db, topic=topic, markdown="## Reserves", model=None, prompt_version=None)
        current_primer = topic_primers.write(db, topic=topic, markdown="## Reserves 2", model=None, prompt_version=None)
        topic_card = models.Card(
            id=uuid.uuid4(), user_id=seeded.user_id, topic_primer_id=first_primer.id,
            kind=models.CardKind.FOUNDATION.value, question="What are reserves?", answer="Bank money at the Fed.",
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(topic_card)
        db.commit()
        take_id, topic_id, first_id, current_id, topic_card_id = (
            take.id, topic.id, first_primer.id, current_primer.id, topic_card.id
        )  # fmt: skip
    engine = session.engine_for(live_stack.database_url)

    def propose(item: dict[str, str], rows: list[dict[str, Any]]) -> card_change_tools.Proposal:
        outcome = card_change_tools.run(
            engine, user_id=seeded.user_id, tool_use_id="t",
            tool_input={"item": item, "description": " Split ", "changes": rows},
        )  # fmt: skip
        assert outcome.proposal is not None, outcome.result
        assert json.loads(outcome.result["content"])["status"].startswith("shown to the owner with Apply")
        return outcome.proposal

    on_source = propose(
        {"kind": "source", "id": str(SOURCE_ID)},
        [
            _row(models.CardChange.REMOVED, card_id=seeded.other_card_id, kind="concept", question="ignored"),
            _row(models.CardChange.NEW, question=" Q? ", answer="A.", detail=[" one\nline ", ""]),
        ],
    )
    _, other_number = _card_numbers(seeded)
    assert on_source.description == "Split"
    assert on_source.changes == [
        {"change": "removed", "card_id": str(seeded.other_card_id), "kind": "number", "question": OTHER_QUESTION,
         "answer": OTHER_ANSWER, "detail": [], "before": None, "base_version": 1, "number": other_number},
        {"change": "new", "card_id": None, "kind": "concept", "question": "Q?", "answer": "A.",
         "detail": ["one line"], "before": None, "base_version": None, "number": 3},
    ]  # fmt: skip

    new_row = _row(models.CardChange.NEW, kind="mechanism", question="Q?", answer="A.")
    on_take = propose({"kind": "take", "id": str(take_id)}, [new_row])
    assert on_take.changes[0]["kind"] == "take" and on_take.item.title == "Rates"
    for named in (topic_id, first_id):
        on_topic = propose(
            {"kind": "topic_primer", "id": str(named)},
            [new_row, _row(models.CardChange.EDITED, card_id=topic_card_id, question="What are bank reserves?",
                           answer="Bank money at the Fed.")],
        )  # fmt: skip
        assert (on_topic.item.id, on_topic.item.title, on_topic.changes[0]["kind"]) == (
            current_id,
            "Reserves",
            "foundation",
        )
        # The topic's card sits on an older primer version and is still its card 1; the new card comes after it.
        assert [row["number"] for row in on_topic.changes] == [2, 1]
    engine.dispose()


def test_a_new_proposal_replaces_the_chats_open_one_and_history_lists_its_rows(
    live_stack: LiveStack,
) -> None:
    """Stored twice in one chat, only the newer proposal stays open; history's app record names the item, the status
    and each row under its card's number, so "change card 2" can re-propose it."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    first = _seed_proposal(authed, seeded)
    engine = session.engine_for(live_stack.database_url)
    outcome = card_change_tools.run(
        engine, user_id=seeded.user_id, tool_use_id="t",
        tool_input={"item": {"kind": "source", "id": str(SOURCE_ID)}, "description": "Split it again",
                    "changes": _split_rows(seeded)[:2]},
    )  # fmt: skip
    assert outcome.proposal is not None
    with sqlalchemy.orm.Session(engine) as db:
        changes.lock_user_writes(db, seeded.user_id)
        card_change_tools.save_proposals(
            db, user_id=seeded.user_id, conversation_id=uuid.UUID(first["conversation_id"]),
            message_id=uuid.UUID(first["message_id"]), proposals=[outcome.proposal],
        )  # fmt: skip
        db.commit()

    statuses = {row["id"]: row["status"] for row in _rows(authed)["card_change_proposals"]}
    assert statuses == {first["id"]: "replaced", str(outcome.proposal.id): "proposed"}
    with sqlalchemy.orm.Session(engine) as db:
        notes = context.history(db, conversation_id=uuid.UUID(first["conversation_id"])).trailing_notes
    engine.dispose()
    card_number, other_number = _card_numbers(seeded)
    assert notes[0].splitlines() == [
        f"[card changes proposed: Split the card — source {SOURCE_ID} — replaced by a later proposal]",
        f"{card_number}. EDITED card {seeded.card_id} Q: What does an index fund buy?",
        "   A: Every stock in its index.",
        f"   - {DETAIL}",
        "3. NEW (mechanism) Q: Why do an index fund's low fees matter?",
        "   A: They compound into big differences over decades.",
        f"{other_number}. REMOVED card {seeded.other_card_id} Q: {OTHER_QUESTION}",
    ]
    assert notes[1].startswith("[card changes proposed: Split it again — source")
    assert notes[1].splitlines()[0].endswith("waiting for the owner to apply it]")


def test_the_seed_route_makes_a_card_chat_and_checks_rows_as_the_tool_does(live_stack: LiveStack) -> None:
    """The seed route ties a new chat to the card with one exchange; it refuses an unknown card and rows the tool
    would refuse."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))

    proposal = _seed_proposal(authed, seeded)
    [conversation] = _rows(authed)["conversations"]
    assert (conversation["id"], conversation["about_kind"], conversation["about_card_id"]) == (
        proposal["conversation_id"], "card", str(seeded.card_id),
    )  # fmt: skip
    assert [message["role"] for message in _rows(authed)["messages"]] == ["user", "assistant"]
    assert (proposal["status"], proposal["item_id"], len(proposal["changes"])) == ("proposed", str(SOURCE_ID), 3)

    unknown = authed.post(
        "/test/card-changes", json={"card_id": str(uuid.uuid4()), "description": "x", "changes": _split_rows(seeded)}
    )
    unchanged = authed.post(
        "/test/card-changes",
        json={"card_id": str(seeded.card_id), "description": "x",
              "changes": [_row(models.CardChange.EDITED, card_id=seeded.card_id, question=QUESTION, answer=ANSWER,
                               detail=[DETAIL])]},
    )  # fmt: skip
    assert unknown.status_code == 404
    assert unchanged.status_code == 422 and "exactly what the card says now" in unchanged.json()["detail"]


def test_apply_does_only_the_kept_rows_and_undo_brings_back_a_removed_card(live_stack: LiveStack) -> None:
    """Kept rows 1 and 3: the card is edited and the other card retired, no card is added, and history says which
    cards changed (by their numbers, the source's two); Undo restores both."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal = _seed_proposal(authed, seeded)

    applied = authed.post(f"/ask/card-changes/{proposal['id']}/apply", json={"kept": [2, 0]}).json()
    assert (applied["status"], applied["kept"]) == ("applied", [0, 2])
    assert applied["applied"] == [
        {"index": 0, "card_id": str(seeded.card_id), "version": 2},
        {"index": 2, "card_id": str(seeded.other_card_id), "version": 1},
    ]
    assert [card.id for card in _live_cards_on_source(live_stack)] == [seeded.card_id]
    assert _card(live_stack, seeded.card_id).question == "What does an index fund buy?"
    with _db(live_stack) as db:
        notes = context.history(db, conversation_id=uuid.UUID(proposal["conversation_id"])).trailing_notes
    assert notes[0].splitlines()[0].endswith("— the owner applied it (cards 1 and 2 only)]")

    assert authed.post(f"/ask/card-changes/{proposal['id']}/undo").json()["status"] == "undone"
    assert {card.id for card in _live_cards_on_source(live_stack)} == {seeded.card_id, seeded.other_card_id}
    assert _card(live_stack, seeded.card_id).question == QUESTION


def test_apply_needs_kept_rows_in_range_and_discard_sets_it_aside(live_stack: LiveStack) -> None:
    """Kept rows must be given, once each, in range (422); another user's proposal is a 404; Undo needs an applied
    proposal; Discard is final and repeatable, and Apply after it is a 409 that writes nothing."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal = _seed_proposal(authed, seeded)
    apply_url = f"/ask/card-changes/{proposal['id']}/apply"

    assert [authed.post(apply_url, json={"kept": kept}).status_code for kept in ([], [0, 0], [3], [-1])] == [422] * 4
    stranger = live_stack.authed(live_stack.sign_in(apple_sub="someone-else"))
    assert stranger.post(apply_url, json={"kept": [0]}).status_code == 404
    assert authed.post(f"/ask/card-changes/{proposal['id']}/undo").status_code == 409

    discarded = authed.post(f"/ask/card-changes/{proposal['id']}/discard")
    assert discarded.json()["status"] == "discarded"
    assert authed.post(f"/ask/card-changes/{proposal['id']}/discard").json() == discarded.json()
    refused = authed.post(apply_url, json={"kept": [0, 1, 2]})
    assert (refused.status_code, refused.json()["detail"]) == (409, "card changes are discarded")
    assert len(_live_cards_on_source(live_stack)) == 2 and _card(live_stack, seeded.card_id).version == 1


def test_apply_goes_stale_and_writes_nothing_when_a_card_or_the_item_moved_on(live_stack: LiveStack) -> None:
    """A kept card edited since the proposal, or the source deleted, makes Apply mark it stale without writing any
    row; an unkept card's edit doesn't matter."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    edited_since = _seed_proposal(authed, seeded)
    source_gone = _seed_proposal(authed, seeded)
    unkept_edited = _seed_proposal(authed, seeded)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        versions.write(
            db, target=versions.Target(kind=models.EditTarget.CARD, id=seeded.other_card_id),
            content={"question": OTHER_QUESTION, "answer": "Nearly all active managers."},
            origin=models.VersionOrigin.OWNER, instruction=None, derived_from=None,
        )  # fmt: skip
        db.commit()

    stale = authed.post(f"/ask/card-changes/{edited_since['id']}/apply", json={"kept": [0, 1, 2]}).json()
    assert (stale["status"], stale["applied"], stale["kept"]) == ("stale", None, None)
    assert len(_live_cards_on_source(live_stack)) == 2 and _card(live_stack, seeded.card_id).version == 1
    assert authed.post(f"/ask/card-changes/{edited_since['id']}/apply", json={"kept": [0]}).status_code == 409

    # The unkept removed row's card moved on; the kept new row still applies.
    unkept = authed.post(f"/ask/card-changes/{unkept_edited['id']}/apply", json={"kept": [1]}).json()
    assert unkept["status"] == "applied" and len(_live_cards_on_source(live_stack)) == 3

    with _db(live_stack) as db:
        db.get_one(models.Source, SOURCE_ID).deleted_at = sqlalchemy.func.now()
        db.commit()
    cards_before = len(_live_cards_on_source(live_stack))
    gone = authed.post(f"/ask/card-changes/{source_gone['id']}/apply", json={"kept": [1]}).json()
    assert gone["status"] == "stale" and len(_live_cards_on_source(live_stack)) == cards_before


def test_undo_is_refused_and_undoes_nothing_once_any_row_changed_since(live_stack: LiveStack) -> None:
    """After Apply, an edited card rewritten again, or a new card the owner removed, makes Undo a 409 `changed since`
    that leaves every row as applied."""
    authed = live_stack.authed(live_stack.sign_in())
    seeded = _seed(live_stack, user_id=_user_id(authed))
    rewritten = _seed_proposal(authed, seeded, _split_rows(seeded)[:2])
    applied = authed.post(f"/ask/card-changes/{rewritten['id']}/apply", json={"kept": [0, 1]}).json()
    new_card_id = uuid.UUID(applied["applied"][1]["card_id"])
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        versions.write(
            db, target=versions.Target(kind=models.EditTarget.CARD, id=seeded.card_id),
            content={"question": "What does an index fund hold?", "answer": "Every stock in its index."},
            origin=models.VersionOrigin.OWNER, instruction=None, derived_from=None,
        )  # fmt: skip
        db.commit()

    refused = authed.post(f"/ask/card-changes/{rewritten['id']}/undo")
    assert (refused.status_code, refused.json()["detail"]) == (409, "changed since")
    assert _card(live_stack, new_card_id).deleted_at is None
    assert _card(live_stack, seeded.card_id).question == "What does an index fund hold?"

    # A new card the owner removed can't be un-added, so the edit stays too.
    removed_new = _seed_proposal(authed, seeded, [_split_rows(seeded)[1], _split_rows(seeded)[2]])
    applied = authed.post(f"/ask/card-changes/{removed_new['id']}/apply", json={"kept": [0, 1]}).json()
    with _db(live_stack) as db:
        db.get_one(models.Card, uuid.UUID(applied["applied"][0]["card_id"])).deleted_at = sqlalchemy.func.now()
        db.commit()
    assert authed.post(f"/ask/card-changes/{removed_new['id']}/undo").status_code == 409
    assert _card(live_stack, seeded.other_card_id).deleted_at is not None


def test_new_cards_go_on_the_current_take_version_and_topic_primer(live_stack: LiveStack) -> None:
    """A take's new card names the take's current version; a topic's new card lands on the primer current at Apply,
    not the one current when proposed."""
    authed = live_stack.authed(live_stack.sign_in())
    user_id = _user_id(authed)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, user_id)
        take = models.Take(
            id=uuid.uuid4(), user_id=user_id, kind=models.TakeKind.OPINION.value, title="Rates", current_version=0,
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        topic = models.Topic(
            id=uuid.uuid4(), user_id=user_id, domain="Macro", name="Reserves", origin=models.TopicOrigin.USER.value,
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add_all([take, topic])
        db.flush()
        take_version = takes.add_version(
            db, take=take, version_id=uuid.uuid4(), body="Rates stay high.", raw_body="Rates stay high.",
            cleaned=False, origin=models.VersionOrigin.OWNER,
        )  # fmt: skip
        primer = topic_primers.write(db, topic=topic, markdown="## Reserves", model=None, prompt_version=None)
        cards = [
            models.Card(
                id=uuid.uuid4(), user_id=user_id, kind=kind.value, question="Q?", answer="A.",
                change_seq=changes.next_change_seq(), **origin,
            )
            for kind, origin in [
                (models.CardKind.TAKE, {"take_id": take.id, "take_version_id": take_version.id}),
                (models.CardKind.FOUNDATION, {"topic_primer_id": primer.id}),
            ]
        ]  # fmt: skip
        db.add_all(cards)
        db.commit()
        take_card_id, topic_card_id, take_version_id, topic_id = cards[0].id, cards[1].id, take_version.id, topic.id
    new_row = _row(models.CardChange.NEW, question="Why?", answer="Because.")
    on_take = authed.post("/test/card-changes", json={"card_id": str(take_card_id), "description": "Add",
                                                      "changes": [new_row]}).json()  # fmt: skip
    on_topic = authed.post("/test/card-changes", json={"card_id": str(topic_card_id), "description": "Add",
                                                       "changes": [new_row]}).json()  # fmt: skip
    with _db(live_stack) as db:
        changes.lock_user_writes(db, user_id)
        versions.write(
            db, target=versions.Target(kind=models.EditTarget.TOPIC_PRIMER, id=topic_id),
            content={"markdown": "## Reserves, rewritten"}, origin=models.VersionOrigin.OWNER, instruction=None,
            derived_from=None,
        )  # fmt: skip
        db.commit()
        current_primer_id = db.scalars(
            sqlalchemy.select(models.TopicPrimer.id).where(models.TopicPrimer.topic_id == topic_id,
                                                           models.TopicPrimer.is_current)
        ).one()  # fmt: skip

    take_applied = authed.post(f"/ask/card-changes/{on_take['id']}/apply", json={"kept": [0]}).json()
    topic_applied = authed.post(f"/ask/card-changes/{on_topic['id']}/apply", json={"kept": [0]}).json()
    take_card = _card(live_stack, take_applied["applied"][0]["card_id"])
    topic_card = _card(live_stack, topic_applied["applied"][0]["card_id"])
    assert (take_card.take_id, take_card.take_version_id, take_card.kind) == (
        uuid.UUID(on_take["item_id"]), take_version_id, "take",
    )  # fmt: skip
    assert uuid.UUID(on_topic["item_id"]) != current_primer_id
    assert (topic_card.topic_primer_id, topic_card.kind) == (current_primer_id, "foundation")
