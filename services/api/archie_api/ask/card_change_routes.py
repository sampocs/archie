"""Apply, undo and discard a card-changes proposal: several edits, additions and removals on one item's cards, as one.

None of these calls a model, so each runs in one transaction under the user's write lock and does every kept row or
nothing. Apply goes stale, writing nothing, once the item is gone (source deleted, merged or with cards off, take
deleted, topic gone) or a kept edited or removed card is gone or has moved past the version it was proposed against.
Otherwise each kept row in order: an edited card gets its next version (keeping its review history), a new card is
added to the item (a topic's on its current primer), and a removed card is retired. Undo checks every step first and
refuses with 409 if any can't be undone: an edited card must still be at the version Apply wrote, a new card still
live, a removed card still retired with its origin standing. Repeating a finished action returns the proposal
unchanged.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Any

import fastapi
import sqlalchemy
from archie_db import card_rows, changes, models, versions
from sqlalchemy import orm

from archie_api import deps
from archie_api.ask import card_change_tools, card_routes
from archie_api.edits import routes as edit_routes
from archie_api.sync import schemas

NO_CARD_CHANGES = "card changes not found"
# The keys of one `applied` entry.
INDEX_KEY = "index"
CARD_ID_KEY = "card_id"
VERSION_KEY = "version"

router = fastapi.APIRouter(prefix="/ask", tags=["ask"])


class ApplyRequest(card_routes.SaveRequest):
    """The indices of the proposal's rows the owner kept: at least one, each once."""


@router.post("/card-changes/{proposal_id}/apply")
def apply(
    proposal_id: uuid.UUID,
    body: ApplyRequest,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> schemas.CardChangeProposalOut:
    """Do every kept row, or mark the proposal stale when the item or a kept card moved on; 409 unless proposed."""
    changes.lock_user_writes(db, user.id)
    proposal = _owned_proposal(db, user=user, proposal_id=proposal_id)
    if proposal.status == models.CardChangesStatus.APPLIED:
        return schemas.CardChangeProposalOut.model_validate(proposal)
    _require_status(proposal, models.CardChangesStatus.PROPOSED)
    if any(index < 0 or index >= len(proposal.changes) for index in body.kept):
        raise fastapi.HTTPException(status_code=422, detail="a kept index is out of range")

    kept = sorted(body.kept)
    item = card_change_tools.live_item(
        db, user_id=user.id, kind=models.SearchItemKind(proposal.item_kind), item_id=proposal.item_id
    )
    if item is None or not all(_still_as_proposed(db, user=user, row=proposal.changes[index]) for index in kept):
        _set_status(proposal, models.CardChangesStatus.STALE)
        return _committed(db, proposal)

    proposal.applied = [_applied_row(db, user=user, proposal=proposal, item=item, index=index) for index in kept]
    proposal.kept = kept
    _set_status(proposal, models.CardChangesStatus.APPLIED)
    return _committed(db, proposal)


@router.post("/card-changes/{proposal_id}/undo")
def undo(
    proposal_id: uuid.UUID,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> schemas.CardChangeProposalOut:
    """Undo every applied row, or none with 409 `changed since` when any can't be; 409 unless applied."""
    changes.lock_user_writes(db, user.id)
    proposal = _owned_proposal(db, user=user, proposal_id=proposal_id)
    if proposal.status == models.CardChangesStatus.UNDONE:
        return schemas.CardChangeProposalOut.model_validate(proposal)
    _require_status(proposal, models.CardChangesStatus.APPLIED)

    applied = proposal.applied or []
    if not all(_can_undo(db, user=user, proposal=proposal, entry=entry) for entry in applied):
        raise fastapi.HTTPException(status_code=409, detail=edit_routes.CHANGED_SINCE)
    for entry in applied:
        _undo_row(db, proposal=proposal, entry=entry)

    _set_status(proposal, models.CardChangesStatus.UNDONE)
    return _committed(db, proposal)


@router.post("/card-changes/{proposal_id}/discard")
def discard(
    proposal_id: uuid.UUID,
    db: Annotated[orm.Session, fastapi.Depends(deps.get_db)],
    user: Annotated[models.User, fastapi.Depends(deps.current_user)],
) -> schemas.CardChangeProposalOut:
    """Set a proposed card-changes proposal aside for good; 409 unless proposed."""
    changes.lock_user_writes(db, user.id)
    proposal = _owned_proposal(db, user=user, proposal_id=proposal_id)
    if proposal.status == models.CardChangesStatus.DISCARDED:
        return schemas.CardChangeProposalOut.model_validate(proposal)
    _require_status(proposal, models.CardChangesStatus.PROPOSED)

    _set_status(proposal, models.CardChangesStatus.DISCARDED)
    return _committed(db, proposal)


def _still_as_proposed(db: orm.Session, *, user: models.User, row: dict[str, Any]) -> bool:
    """A new row always applies; an edited or removed card must be live and at the version it was proposed against."""
    if row[card_change_tools.CHANGE_KEY] == models.CardChange.NEW:
        return True
    card = card_rows.owned_live_card(db, user_id=user.id, card_id=uuid.UUID(row[card_change_tools.CARD_ID_KEY]))
    return card is not None and card.version == row[card_change_tools.BASE_VERSION_KEY]


def _applied_row(
    db: orm.Session,
    *,
    user: models.User,
    proposal: models.CardChangeProposal,
    item: card_change_tools.Item,
    index: int,
) -> dict[str, Any]:
    """Do one kept row; its `applied` entry names the card and its version then."""
    row = proposal.changes[index]
    change = models.CardChange(row[card_change_tools.CHANGE_KEY])
    if change == models.CardChange.NEW:
        card = card_change_tools.new_card(db, item=item, user_id=user.id, message_id=proposal.message_id, row=row)
        db.add(card)
        db.flush()
        return {INDEX_KEY: index, CARD_ID_KEY: str(card.id), VERSION_KEY: card.version}

    card_id = uuid.UUID(row[card_change_tools.CARD_ID_KEY])
    if change == models.CardChange.REMOVED:
        card_rows.retire_cards(db, models.Card.id == card_id)
        return {INDEX_KEY: index, CARD_ID_KEY: str(card_id), VERSION_KEY: row[card_change_tools.BASE_VERSION_KEY]}

    # Only the words change: the card keeps its schedule and its review history.
    version = versions.write(
        db,
        target=versions.Target(kind=models.EditTarget.CARD, id=card_id),
        content={
            versions.QUESTION_KEY: row[card_change_tools.QUESTION_KEY],
            versions.ANSWER_KEY: row[card_change_tools.ANSWER_KEY],
            versions.DETAIL_KEY: card_rows.joined_detail(row[card_change_tools.DETAIL_KEY]),
        },
        origin=models.VersionOrigin.CHAT_EDIT,
        instruction=proposal.description,
        derived_from=row[card_change_tools.BASE_VERSION_KEY],
    )
    return {INDEX_KEY: index, CARD_ID_KEY: str(card_id), VERSION_KEY: version}


def _can_undo(
    db: orm.Session, *, user: models.User, proposal: models.CardChangeProposal, entry: dict[str, Any]
) -> bool:
    """Whether one applied row can still be undone without overwriting a later change or resurrecting an orphan."""
    change = models.CardChange(proposal.changes[entry[INDEX_KEY]][card_change_tools.CHANGE_KEY])
    card_id = uuid.UUID(entry[CARD_ID_KEY])
    if change == models.CardChange.REMOVED:
        card = db.get(models.Card, card_id)
        is_retired = card is not None and card.user_id == user.id and card.deleted_at is not None
        return is_retired and card is not None and card_rows.origin_is_live(db, card=card)

    live = card_rows.owned_live_card(db, user_id=user.id, card_id=card_id)
    if change == models.CardChange.NEW:
        return live is not None
    return live is not None and live.version == entry[VERSION_KEY]


def _undo_row(db: orm.Session, *, proposal: models.CardChangeProposal, entry: dict[str, Any]) -> None:
    """Undo one applied row, already checked by `_can_undo`."""
    row = proposal.changes[entry[INDEX_KEY]]
    change = models.CardChange(row[card_change_tools.CHANGE_KEY])
    card_id = uuid.UUID(entry[CARD_ID_KEY])
    if change == models.CardChange.NEW:
        card_rows.retire_cards(db, models.Card.id == card_id)
    elif change == models.CardChange.REMOVED:
        card_rows.restore_card(db, card_id=card_id)
    else:
        target = versions.Target(kind=models.EditTarget.CARD, id=card_id)
        restored = versions.restore(db, target=target, version=row[card_change_tools.BASE_VERSION_KEY], is_undo=True)
        # The base version existed when the edit was applied, so the restore cannot miss it.
        assert restored is not None


def _owned_proposal(db: orm.Session, *, user: models.User, proposal_id: uuid.UUID) -> models.CardChangeProposal:
    """The user's proposal in a live chat, or 404."""
    proposal = db.get(models.CardChangeProposal, proposal_id)
    conversation = db.get(models.Conversation, proposal.conversation_id) if proposal is not None else None
    if proposal is None or proposal.user_id != user.id or conversation is None or conversation.deleted_at is not None:
        raise fastapi.HTTPException(status_code=404, detail=NO_CARD_CHANGES)
    return proposal


def _require_status(proposal: models.CardChangeProposal, status: models.CardChangesStatus) -> None:
    if proposal.status != status:
        raise fastapi.HTTPException(status_code=409, detail=f"card changes are {proposal.status}")


def _set_status(proposal: models.CardChangeProposal, status: models.CardChangesStatus) -> None:
    """Change the status with a fresh position, so phones pull the new state."""
    proposal.status = status.value
    proposal.updated_at = sqlalchemy.func.now()
    proposal.change_seq = changes.next_change_seq()


def _committed(db: orm.Session, proposal: models.CardChangeProposal) -> schemas.CardChangeProposalOut:
    db.commit()
    db.refresh(proposal)
    return schemas.CardChangeProposalOut.model_validate(proposal)
