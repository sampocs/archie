"""Apply, undo and discard Ask's edit proposals, and restore versions, through the real API on seeded rows.

No model is called here: proposals are seeded as the Ask stream stores them (see test_ask_edit_e2e.py for that).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_db import changes, models, pipeline, session, takes, versions
from archie_testing.harness import LiveStack

pytestmark = pytest.mark.postgres

SUMMARY: dict[str, Any] = {
    "gist": "Index funds beat most stock pickers.",
    "key_ideas": [
        {"timestamp": None, "idea": "They track an index."},
        {"timestamp": None, "idea": "Low fees compound."},
    ],
    "numbers": [],
}
EDITED = {**SUMMARY, "key_ideas": SUMMARY["key_ideas"][:1]}
FEES_DETAIL = "A fee comes off every year"
NEW_DETAIL = "A fee comes off every year\nSo its cost grows like interest"


@dataclass(frozen=True)
class Seeded:
    """A whitelisted user's source with a summary, a card and a take, and a chat whose answer can hold proposals."""

    user_id: int
    source_id: uuid.UUID
    card_id: uuid.UUID
    take_id: uuid.UUID
    conversation_id: uuid.UUID
    message_id: uuid.UUID


def _user_id(authed: httpx.Client) -> int:
    return int(authed.get("/me").json()["user_id"])


def _rows(authed: httpx.Client) -> dict[str, list[dict[str, Any]]]:
    rows: dict[str, list[dict[str, Any]]] = authed.get("/sync/pull", params={"since": 0}).json()["rows"]
    return rows


def _db(live_stack: LiveStack) -> sqlalchemy.orm.Session:
    return sqlalchemy.orm.Session(session.engine_for(live_stack.database_url))


def _seed(live_stack: LiveStack, *, user_id: int) -> Seeded:
    with _db(live_stack) as db:
        changes.lock_user_writes(db, user_id)
        url = f"https://example.com/{uuid.uuid4()}"
        source = models.Source(
            id=uuid.uuid4(), user_id=user_id, url=url, normalized_url=url, title="Index funds",
            kind=models.SourceKind.ARTICLE.value, state=models.SourceState.CONSUMED.value,
            intent=models.SourceIntent.FINISHED.value, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(source)
        db.flush()
        summary = pipeline.write_artifact(
            db, source=source, kind=models.ArtifactKind.SUMMARY, content={"summary": SUMMARY, "cards": []},
            model="m", prompt_version="p",
        )  # fmt: skip
        card = models.Card(
            id=uuid.uuid4(), user_id=user_id, source_id=source.id, artifact_id=summary.id,
            kind=models.CardKind.CONCEPT.value, question="What do fees do?", answer="They compound.",
            detail=FEES_DETAIL, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        take = models.Take(
            id=uuid.uuid4(), user_id=user_id, kind=models.TakeKind.OPINION.value, title="Rates", current_version=0,
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        conversation = models.Conversation(
            id=uuid.uuid4(), user_id=user_id, title="Edit", about_source_id=source.id, about_kind="source",
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add_all([card, take, conversation])
        db.flush()
        takes.add_version(
            db, take=take, version_id=uuid.uuid4(), body="Rates stay high.", raw_body="Rates stay high.",
            cleaned=False, origin=models.VersionOrigin.OWNER,
        )  # fmt: skip
        message = models.Message(
            id=uuid.uuid4(), user_id=user_id, conversation_id=conversation.id,
            role=models.MessageRole.ASSISTANT.value, text="Here's the edit.", segments=[], web_search=False,
            status=models.MessageStatus.COMPLETE.value, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(message)
        db.execute(sqlalchemy.delete(models.Job))
        db.commit()
        return Seeded(
            user_id=user_id, source_id=source.id, card_id=card.id, take_id=take.id,
            conversation_id=conversation.id, message_id=message.id,
        )  # fmt: skip


def _propose(
    live_stack: LiveStack,
    seeded: Seeded,
    *,
    kind: models.EditTarget | models.ProposalKind,
    target_id: uuid.UUID,
    before: dict[str, Any],
    after: dict[str, Any],
    base_version: int = 1,
) -> str:
    """A stored proposal, as `_save` writes it at the end of an answer."""
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        proposal = models.EditProposal(
            id=uuid.uuid4(), user_id=seeded.user_id, conversation_id=seeded.conversation_id,
            message_id=seeded.message_id, target_kind=kind.value, target_id=target_id, title="Index funds",
            description="Drop the fees idea", base_version=base_version, before=before, after=after,
            status=models.EditStatus.PROPOSED.value, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(proposal)
        db.commit()
        return str(proposal.id)


def _current(live_stack: LiveStack, seeded: Seeded, kind: models.EditTarget, target_id: uuid.UUID) -> versions.Snapshot:
    with _db(live_stack) as db:
        target = versions.resolve(db, user_id=seeded.user_id, kind=kind, item_id=target_id)
        assert target is not None
        return versions.current(db, target=target)


def _jobs(live_stack: LiveStack) -> list[str]:
    with _db(live_stack) as db:
        return list(db.scalars(sqlalchemy.select(models.Job.kind).order_by(models.Job.id)))


@pytest.fixture
def authed(live_stack: LiveStack) -> httpx.Client:
    """A whitelisted user's client."""
    return live_stack.authed(live_stack.sign_in(is_whitelisted=True))


def test_apply_writes_the_edit_as_the_next_version_and_repeats_harmlessly(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """Version 2 is the edit (origin chat_edit, the description as instruction); a second Apply changes nothing."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal_id = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY, after=EDITED
    )

    first = authed.post(f"/ask/edits/{proposal_id}/apply")
    again = authed.post(f"/ask/edits/{proposal_id}/apply")

    assert first.status_code == 200 and again.status_code == 200
    assert (first.json()["status"], first.json()["applied_version"]) == ("applied", 2)
    assert again.json()["change_seq"] == first.json()["change_seq"]
    assert _current(live_stack, seeded, models.EditTarget.SUMMARY, seeded.source_id) == versions.Snapshot(
        version=2, content=EDITED
    )
    current = next(row for row in _rows(authed)["artifacts"] if row["is_current"])
    assert (current["origin"], current["instruction"]) == ("chat_edit", "Drop the fees idea")
    assert _jobs(live_stack) == [models.JobKind.EMBED.value]


def test_apply_goes_stale_when_the_target_changed_or_is_gone(live_stack: LiveStack, authed: httpx.Client) -> None:
    """A proposal made against version 1 of a summary now at 2 is stale; so is one for a deleted source."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    behind = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY, after=EDITED
    )
    newer = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY,
        after={**SUMMARY, "gist": "Other."},
    )  # fmt: skip
    authed.post(f"/ask/edits/{newer}/apply")

    assert authed.post(f"/ask/edits/{behind}/apply").json()["status"] == "stale"
    assert _current(live_stack, seeded, models.EditTarget.SUMMARY, seeded.source_id).version == 2

    card_edit = _propose(
        live_stack, seeded, kind=models.EditTarget.CARD, target_id=seeded.card_id,
        before={"question": "What do fees do?", "answer": "They compound."},
        after={"question": "What do fees do?", "answer": "They compound over decades."},
    )  # fmt: skip
    with _db(live_stack) as db:
        db.get_one(models.Card, seeded.card_id).deleted_at = sqlalchemy.func.now()
        db.commit()
    assert authed.post(f"/ask/edits/{card_edit}/apply").json()["status"] == "stale"


def test_undo_restores_the_version_the_edit_was_made_against(live_stack: LiveStack, authed: httpx.Client) -> None:
    """Undo makes version 3 a copy of version 1 (origin archie) and marks the edit undone; again is harmless."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal_id = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY, after=EDITED
    )
    authed.post(f"/ask/edits/{proposal_id}/apply")

    undone = authed.post(f"/ask/edits/{proposal_id}/undo")

    assert undone.status_code == 200 and undone.json()["status"] == "undone"
    assert authed.post(f"/ask/edits/{proposal_id}/undo").status_code == 200
    assert _current(live_stack, seeded, models.EditTarget.SUMMARY, seeded.source_id) == versions.Snapshot(
        version=3, content=SUMMARY
    )
    assert next(row for row in _rows(authed)["artifacts"] if row["is_current"])["origin"] == "archie"


def test_undo_is_refused_once_something_else_changed_the_target(live_stack: LiveStack, authed: httpx.Client) -> None:
    """After a restore moved the summary past the edit, Undo answers 409 "changed since" and writes nothing."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal_id = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY, after=EDITED
    )
    authed.post(f"/ask/edits/{proposal_id}/apply")
    authed.post("/versions/restore", json={"target_kind": "summary", "target_id": str(seeded.source_id), "version": 1})

    refused = authed.post(f"/ask/edits/{proposal_id}/undo")

    assert (refused.status_code, refused.json()["detail"]) == (409, "changed since")
    assert _current(live_stack, seeded, models.EditTarget.SUMMARY, seeded.source_id).version == 3


def test_discard_is_final_and_apply_after_it_is_refused(live_stack: LiveStack, authed: httpx.Client) -> None:
    """Discard marks the edit discarded (twice is harmless); Apply and Undo then answer 409 naming the status."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal_id = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY, after=EDITED
    )

    assert authed.post(f"/ask/edits/{proposal_id}/discard").json()["status"] == "discarded"
    assert authed.post(f"/ask/edits/{proposal_id}/discard").status_code == 200
    applied = authed.post(f"/ask/edits/{proposal_id}/apply")
    assert (applied.status_code, applied.json()["detail"]) == (409, "edit is discarded")
    assert authed.post(f"/ask/edits/{proposal_id}/undo").status_code == 409
    assert _current(live_stack, seeded, models.EditTarget.SUMMARY, seeded.source_id).version == 1


def test_card_and_take_edits_apply_with_their_side_effects(live_stack: LiveStack, authed: httpx.Client) -> None:
    """A card edit pulls card versions 1 and 2, each with its detail; a take edit is take version 2 and queues its
    cards."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    card_edit = _propose(
        live_stack, seeded, kind=models.EditTarget.CARD, target_id=seeded.card_id,
        before={"question": "What do fees do?", "answer": "They compound.", "detail": FEES_DETAIL},
        after={"question": "What do fees do?", "answer": "They compound over decades.", "detail": NEW_DETAIL},
    )  # fmt: skip
    take_edit = _propose(
        live_stack, seeded, kind=models.EditTarget.TAKE, target_id=seeded.take_id,
        before={"markdown": "Rates stay high."}, after={"markdown": "Rates stay high into 2027."},
    )  # fmt: skip

    assert authed.post(f"/ask/edits/{card_edit}/apply").json()["applied_version"] == 2
    assert authed.post(f"/ask/edits/{take_edit}/apply").json()["applied_version"] == 2

    rows = _rows(authed)
    card_versions = sorted(rows["card_versions"], key=lambda row: row["version"])
    assert [(row["version"], row["origin"], row["detail"]) for row in card_versions] == [
        (1, "archie", FEES_DETAIL),
        (2, "chat_edit", NEW_DETAIL),
    ]
    [card] = rows["cards"]
    assert (card["version"], card["answer"], card["detail"]) == (2, "They compound over decades.", NEW_DETAIL)
    take_versions = sorted(rows["take_versions"], key=lambda row: row["version"])
    assert [(row["version"], row["origin"], row["body"]) for row in take_versions] == [
        (1, "owner", "Rates stay high."),
        (2, "chat_edit", "Rates stay high into 2027."),
    ]
    assert models.JobKind.TAKE_CARDS.value in _jobs(live_stack)


def test_restore_copies_a_version_and_refuses_the_current_one_or_a_missing_one(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """Restoring version 1 of an edited card makes version 3 with version 1's answer and detail; restoring the current
    one is 409, version 9 is 404."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    card_edit = _propose(
        live_stack, seeded, kind=models.EditTarget.CARD, target_id=seeded.card_id,
        before={"question": "What do fees do?", "answer": "They compound.", "detail": FEES_DETAIL},
        after={"question": "What do fees do?", "answer": "They compound over decades.", "detail": NEW_DETAIL},
    )  # fmt: skip
    authed.post(f"/ask/edits/{card_edit}/apply")
    body = {"target_kind": "card", "target_id": str(seeded.card_id)}

    restored = authed.post("/versions/restore", json={**body, "version": 1})
    current = authed.post("/versions/restore", json={**body, "version": 3})
    missing = authed.post("/versions/restore", json={**body, "version": 9})
    unknown = authed.post("/versions/restore", json={**body, "target_id": str(uuid.uuid4()), "version": 1})

    assert (restored.status_code, restored.json()) == (200, {"version": 3})
    assert (current.status_code, current.json()["detail"]) == (409, "already current")
    assert (missing.status_code, missing.json()["detail"]) == (404, "version not found")
    assert (unknown.status_code, unknown.json()["detail"]) == (404, "not found")
    [card] = _rows(authed)["cards"]
    assert (card["version"], card["answer"], card["detail"]) == (3, "They compound.", FEES_DETAIL)


def test_restore_copies_an_earlier_take_version(live_stack: LiveStack, authed: httpx.Client) -> None:
    """Restoring version 1 of an edited take makes version 3 (origin restore) with version 1's body."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    take_edit = _propose(
        live_stack, seeded, kind=models.EditTarget.TAKE, target_id=seeded.take_id,
        before={"markdown": "Rates stay high."}, after={"markdown": "Rates stay high into 2027."},
    )  # fmt: skip
    authed.post(f"/ask/edits/{take_edit}/apply")

    restored = authed.post(
        "/versions/restore", json={"target_kind": "take", "target_id": str(seeded.take_id), "version": 1}
    )

    assert (restored.status_code, restored.json()) == (200, {"version": 3})
    third = next(row for row in _rows(authed)["take_versions"] if row["version"] == 3)
    assert (third["origin"], third["body"]) == ("restore", "Rates stay high.")


def test_apply_on_a_superseded_proposal_is_refused(live_stack: LiveStack, authed: httpx.Client) -> None:
    """A superseded edit answers 409 "edit is superseded" and writes nothing."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal_id = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY, after=EDITED
    )
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.EditProposal, uuid.UUID(proposal_id)).status = models.EditStatus.SUPERSEDED.value
        db.commit()

    refused = authed.post(f"/ask/edits/{proposal_id}/apply")

    assert (refused.status_code, refused.json()["detail"]) == (409, "edit is superseded")
    assert _current(live_stack, seeded, models.EditTarget.SUMMARY, seeded.source_id).version == 1


def test_another_users_proposal_and_a_deleted_chats_are_not_found(live_stack: LiveStack, authed: httpx.Client) -> None:
    """Every edit route answers 404 for someone else's proposal, and for one whose chat was deleted."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    proposal_id = _propose(
        live_stack, seeded, kind=models.EditTarget.SUMMARY, target_id=seeded.source_id, before=SUMMARY, after=EDITED
    )
    stranger = live_stack.authed(live_stack.sign_in(apple_sub="stranger", is_whitelisted=True))

    for action in ("apply", "undo", "discard"):
        response = stranger.post(f"/ask/edits/{proposal_id}/{action}")
        assert (response.status_code, response.json()["detail"]) == (404, "edit not found")

    with _db(live_stack) as db:
        db.get_one(models.Conversation, seeded.conversation_id).deleted_at = sqlalchemy.func.now()
        db.commit()
    for action in ("apply", "undo", "discard"):
        assert authed.post(f"/ask/edits/{proposal_id}/{action}").status_code == 404


CARD_SHAPE = {"question": "What do fees do?", "answer": "They compound.", "detail": FEES_DETAIL}


def _propose_removal(live_stack: LiveStack, seeded: Seeded) -> str:
    return _propose(
        live_stack, seeded, kind=models.ProposalKind.CARD_REMOVAL, target_id=seeded.card_id, before=CARD_SHAPE,
        after={},
    )  # fmt: skip


def test_a_card_removal_retires_the_card_without_a_preference_and_undo_brings_it_back_as_it_was(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """Apply retires the card (pulled with deleted_at, applied_version its version, no Drop preference); Undo brings it
    back at a fresh position with its review state; repeating either changes nothing."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        card = db.get_one(models.Card, seeded.card_id)
        card.fsrs_state, card.reps, card.stability, card.version = models.FsrsState.REVIEW.value, 3, 12.5, 2
        db.commit()
    removal = _propose_removal(live_stack, seeded)

    applied = authed.post(f"/ask/edits/{removal}/apply")
    again = authed.post(f"/ask/edits/{removal}/apply")

    assert (applied.json()["status"], applied.json()["applied_version"]) == ("applied", 2)
    assert again.json()["change_seq"] == applied.json()["change_seq"]
    [retired] = _rows(authed)["cards"]
    assert retired["deleted_at"] is not None
    with _db(live_stack) as db:
        assert db.scalars(sqlalchemy.select(models.CardPreference)).all() == []

    undone = authed.post(f"/ask/edits/{removal}/undo")

    assert undone.status_code == 200 and undone.json()["status"] == "undone"
    assert authed.post(f"/ask/edits/{removal}/undo").status_code == 200
    [restored] = _rows(authed)["cards"]
    assert restored["deleted_at"] is None and restored["change_seq"] > retired["change_seq"]
    assert (restored["fsrs_state"], restored["reps"], restored["stability"], restored["version"]) == (
        "review",
        3,
        12.5,
        2,
    )


def test_a_card_removal_goes_stale_when_the_card_is_gone_and_undo_is_refused_once_it_is_back(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """Apply on an already removed card is stale and writes nothing; Undo after the card came back some other way is
    409 "changed since"; /versions/restore rejects card_removal as a target kind."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    removal = _propose_removal(live_stack, seeded)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.Card, seeded.card_id).deleted_at = sqlalchemy.func.now()
        db.commit()
    retired_seq = _rows(authed)["cards"][0]["change_seq"]

    assert authed.post(f"/ask/edits/{removal}/apply").json()["status"] == "stale"
    assert _rows(authed)["cards"][0]["change_seq"] == retired_seq

    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.Card, seeded.card_id).deleted_at = None
        db.commit()
    second = _propose_removal(live_stack, seeded)
    authed.post(f"/ask/edits/{second}/apply")
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.Card, seeded.card_id).deleted_at = None
        db.commit()

    refused = authed.post(f"/ask/edits/{second}/undo")

    assert (refused.status_code, refused.json()["detail"]) == (409, "changed since")
    restore = authed.post(
        "/versions/restore", json={"target_kind": "card_removal", "target_id": str(seeded.card_id), "version": 1}
    )
    assert restore.status_code == 422


def _apply_removal(live_stack: LiveStack, authed: httpx.Client, seeded: Seeded, *, card_id: uuid.UUID) -> str:
    """A proposed removal of `card_id`, applied."""
    removal = _propose(
        live_stack, seeded, kind=models.ProposalKind.CARD_REMOVAL, target_id=card_id, before=CARD_SHAPE, after={}
    )
    assert authed.post(f"/ask/edits/{removal}/apply").json()["status"] == "applied"
    return removal


def _assert_undo_refused_and_card_still_retired(authed: httpx.Client, removal: str, card_id: uuid.UUID) -> None:
    refused = authed.post(f"/ask/edits/{removal}/undo")

    assert (refused.status_code, refused.json()["detail"]) == (409, "changed since")
    [card] = [card for card in _rows(authed)["cards"] if card["id"] == str(card_id)]
    assert card["deleted_at"] is not None


def test_undo_of_a_removal_is_refused_once_the_cards_source_was_deleted(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """A source deleted after the removal leaves nothing to bring the card back to, so Undo is 409 and the card stays
    retired."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    removal = _apply_removal(live_stack, authed, seeded, card_id=seeded.card_id)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.Source, seeded.source_id).deleted_at = sqlalchemy.func.now()
        db.commit()

    _assert_undo_refused_and_card_still_retired(authed, removal, seeded.card_id)


def test_undo_of_a_removal_is_refused_once_the_source_was_analyzed_again(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """A re-analysis retires the cards of the older summary; Undo must not bring one back beside the new cards."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    removal = _apply_removal(live_stack, authed, seeded, card_id=seeded.card_id)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        pipeline.write_artifact(
            db, source=db.get_one(models.Source, seeded.source_id), kind=models.ArtifactKind.SUMMARY,
            content={"summary": SUMMARY, "cards": []}, model="m", prompt_version="p",
        )  # fmt: skip
        db.commit()

    _assert_undo_refused_and_card_still_retired(authed, removal, seeded.card_id)


def test_undo_of_a_removal_is_refused_once_the_cards_take_was_deleted(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """Same for a take's card: with the take deleted, Undo is 409 and the card stays retired."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        take_card = models.Card(
            id=uuid.uuid4(), user_id=seeded.user_id, take_id=seeded.take_id, kind=models.CardKind.CONCEPT.value,
            question="What do fees do?", answer="They compound.", detail=FEES_DETAIL,
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(take_card)
        db.commit()
        take_card_id = take_card.id
    removal = _apply_removal(live_stack, authed, seeded, card_id=take_card_id)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.Take, seeded.take_id).deleted_at = sqlalchemy.func.now()
        db.commit()

    _assert_undo_refused_and_card_still_retired(authed, removal, take_card_id)


def test_undo_of_a_removal_is_refused_once_the_topic_primer_was_rewritten_and_allowed_while_it_is_current(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """A topic-primer card comes back only while its primer is still the topic's current one."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        topic = models.Topic(
            id=uuid.uuid4(), user_id=seeded.user_id, domain="Macro", name="Reserves",
            origin=models.TopicOrigin.USER.value, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(topic)
        db.flush()
        primer = models.TopicPrimer(
            id=uuid.uuid4(), user_id=seeded.user_id, topic_id=topic.id, version=1, is_current=True,
            content={"markdown": "## Reserves"}, change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(primer)
        db.flush()
        card = models.Card(
            id=uuid.uuid4(), user_id=seeded.user_id, topic_primer_id=primer.id, kind=models.CardKind.CONCEPT.value,
            question="What do fees do?", answer="They compound.", detail=FEES_DETAIL,
            change_seq=changes.next_change_seq(),
        )  # fmt: skip
        db.add(card)
        db.commit()
        card_id, primer_id = card.id, primer.id
    live_removal = _apply_removal(live_stack, authed, seeded, card_id=card_id)
    assert authed.post(f"/ask/edits/{live_removal}/undo").json()["status"] == "undone"

    stale_removal = _apply_removal(live_stack, authed, seeded, card_id=card_id)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.TopicPrimer, primer_id).is_current = False
        db.commit()

    refused = authed.post(f"/ask/edits/{stale_removal}/undo")

    assert (refused.status_code, refused.json()["detail"]) == (409, "changed since")
    assert all(card["deleted_at"] is not None for card in _rows(authed)["cards"] if card["id"] == str(card_id))


def _add_card(live_stack: LiveStack, seeded: Seeded, **origin: Any) -> uuid.UUID:
    """A live card with the given origin columns (and kind, when `kind` is given)."""
    kind = origin.pop("kind", models.CardKind.CONCEPT.value)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        card = models.Card(
            id=uuid.uuid4(), user_id=seeded.user_id, kind=kind, question="What do fees do?", answer="They compound.",
            detail=FEES_DETAIL, change_seq=changes.next_change_seq(), **origin,
        )  # fmt: skip
        db.add(card)
        db.commit()
        return card.id


@pytest.mark.parametrize("with_message", [False, True])
def test_undo_of_a_removal_brings_back_a_source_card_that_has_no_artifact(
    live_stack: LiveStack, authed: httpx.Client, with_message: bool
) -> None:
    """A card saved from a chat or imported with a book has no artifact; it stands with its source, even though the
    source has a current summary."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    origin: dict[str, Any] = {"source_id": seeded.source_id}
    if with_message:
        origin["message_id"] = seeded.message_id
    card_id = _add_card(live_stack, seeded, **origin)
    removal = _apply_removal(live_stack, authed, seeded, card_id=card_id)

    undone = authed.post(f"/ask/edits/{removal}/undo")

    assert undone.status_code == 200 and undone.json()["status"] == "undone"


def test_undo_of_a_removal_is_refused_once_the_sources_cards_were_turned_off(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """Turning cards off retires every card of the source; Undo must not bring one back."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    removal = _apply_removal(live_stack, authed, seeded, card_id=seeded.card_id)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        db.get_one(models.Source, seeded.source_id).cards_off = True
        db.commit()

    _assert_undo_refused_and_card_still_retired(authed, removal, seeded.card_id)


def test_undo_of_a_removal_is_refused_once_the_primer_was_rewritten_and_allowed_while_it_is_current(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """A foundation card comes back only while its primer is the source's current one."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        primer = pipeline.write_artifact(
            db, source=db.get_one(models.Source, seeded.source_id), kind=models.ArtifactKind.PRIMER,
            content={"markdown": "## Primer"}, model="m", prompt_version="p",
        )  # fmt: skip
        db.commit()
        primer_id = primer.id
    card_id = _add_card(
        live_stack, seeded, source_id=seeded.source_id, artifact_id=primer_id, kind=models.CardKind.FOUNDATION.value
    )
    live_removal = _apply_removal(live_stack, authed, seeded, card_id=card_id)
    assert authed.post(f"/ask/edits/{live_removal}/undo").json()["status"] == "undone"

    stale_removal = _apply_removal(live_stack, authed, seeded, card_id=card_id)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        pipeline.write_artifact(
            db, source=db.get_one(models.Source, seeded.source_id), kind=models.ArtifactKind.PRIMER,
            content={"markdown": "## Primer 2"}, model="m", prompt_version="p",
        )  # fmt: skip
        db.commit()

    _assert_undo_refused_and_card_still_retired(authed, stale_removal, card_id)


def test_undo_of_a_removal_is_refused_once_the_take_was_saved_again_and_allowed_while_it_is_current(
    live_stack: LiveStack, authed: httpx.Client
) -> None:
    """Every save rewrites a take's cards, so a card from an older version stays retired; one from the current version
    comes back."""
    seeded = _seed(live_stack, user_id=_user_id(authed))
    with _db(live_stack) as db:
        take = db.get_one(models.Take, seeded.take_id)
        first_version_id = takes.current_version(db, take=take).id  # type: ignore[union-attr]
    card_id = _add_card(
        live_stack, seeded, take_id=seeded.take_id, take_version_id=first_version_id, kind=models.CardKind.TAKE.value
    )
    live_removal = _apply_removal(live_stack, authed, seeded, card_id=card_id)
    assert authed.post(f"/ask/edits/{live_removal}/undo").json()["status"] == "undone"

    stale_removal = _apply_removal(live_stack, authed, seeded, card_id=card_id)
    with _db(live_stack) as db:
        changes.lock_user_writes(db, seeded.user_id)
        takes.add_version(
            db, take=db.get_one(models.Take, seeded.take_id), version_id=uuid.uuid4(), body="Rates fall.",
            raw_body="Rates fall.", cleaned=False, origin=models.VersionOrigin.OWNER,
        )  # fmt: skip
        db.commit()

    _assert_undo_refused_and_card_still_retired(authed, stale_removal, card_id)
