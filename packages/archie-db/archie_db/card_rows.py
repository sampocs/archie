"""Card rows shared by the API and the worker: ownership, where a card came from, a card's stored detail, retiring
and restoring cards, the user's card preferences.

Every function that writes expects the caller to hold `changes.lock_user_writes` for the user.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

import sqlalchemy
import sqlalchemy.orm

from archie_db import changes, models

MAX_PREFERENCE_NOTES = 20
# A card's detail lines are stored as one text, joined by this.
DETAIL_SEPARATOR = "\n"
# The most the card rules let a writer give a card, when the owner asks for more detail (0-3 lines is the default).
MAX_DETAIL_LINES = 5


@dataclass(frozen=True)
class PreferenceNote:
    """One thing the user told Archie about cards: what they care about, or the question of a card they dropped."""

    kind: models.CardPreferenceKind
    note: str


def owned_live_card(db: sqlalchemy.orm.Session, *, user_id: int, card_id: uuid.UUID) -> models.Card | None:
    """The user's card with this id; another user's or a deleted one is treated as missing."""
    card = db.get(models.Card, card_id)
    if card is None or card.user_id != user_id or card.deleted_at is not None:
        return None
    return card


def origin_title(db: sqlalchemy.orm.Session, *, card: models.Card) -> str | None:
    """The title of the source, take or topic a card came from; None when it has no such origin (a chat's)."""
    if card.source_id is not None:
        source = db.get_one(models.Source, card.source_id)
        return source.title or source.url
    if card.take_id is not None:
        return db.get_one(models.Take, card.take_id).title
    if card.topic_primer_id is not None:
        primer = db.get_one(models.TopicPrimer, card.topic_primer_id)
        return db.get_one(models.Topic, primer.topic_id).name
    return None


def origin_is_live(db: sqlalchemy.orm.Session, *, card: models.Card) -> bool:
    """Whether the card's origin still stands, so bringing it back would not resurrect an orphan or a duplicate.

    A source card needs a live source with cards on, and (when it names an artifact) to be from the source's current
    artifact: the summary for a concept card, the primer for a foundation card, as a re-analysis or a primer rewrite
    retires the older ones. A card with no artifact (saved from a chat, or an imported book's) stands with its source.
    A take card needs a live take and to be from its current version (or none); a topic-primer card, its topic's
    current primer. A card with no origin (a chat's) always stands.
    """
    if card.source_id is not None:
        return _source_card_is_live(db, card=card)
    if card.take_id is not None:
        take = db.get_one(models.Take, card.take_id)
        if take.deleted_at is not None:
            return False
        if card.take_version_id is None:
            return True
        version = db.get_one(models.TakeVersion, card.take_version_id)
        return version.version == take.current_version
    if card.topic_primer_id is not None:
        return db.get_one(models.TopicPrimer, card.topic_primer_id).is_current
    return True


def _source_card_is_live(db: sqlalchemy.orm.Session, *, card: models.Card) -> bool:
    source = db.get_one(models.Source, card.source_id)
    if source.deleted_at is not None or source.cards_off:
        return False
    if card.artifact_id is None:
        return True

    artifact_kind = (
        models.ArtifactKind.PRIMER if card.kind == models.CardKind.FOUNDATION.value else models.ArtifactKind.SUMMARY
    )
    current_artifact_id = db.scalar(
        sqlalchemy.select(models.SourceArtifact.id).where(
            models.SourceArtifact.source_id == card.source_id,
            models.SourceArtifact.kind == artifact_kind.value,
            models.SourceArtifact.is_current,
        )
    )
    return card.artifact_id == current_artifact_id


def detail_lines(lines: Sequence[str]) -> list[str]:
    """A card's detail lines cleaned as a writer gave them: a newline inside a line becomes a space, blank lines go,
    and only the first `MAX_DETAIL_LINES` are kept."""
    cleaned = (" ".join(line.split()) for line in lines)
    return [line for line in cleaned if line][:MAX_DETAIL_LINES]


def joined_detail(lines: Sequence[str]) -> str:
    """A card's detail lines as stored on the card: cleaned (`detail_lines`) and joined by newlines."""
    return DETAIL_SEPARATOR.join(detail_lines(lines))


def retire_cards(db: sqlalchemy.orm.Session, *criteria: sqlalchemy.ColumnElement[bool]) -> None:
    """Soft-delete the live cards matching `criteria`, each with a fresh change position so phones drop them."""
    db.execute(
        sqlalchemy.update(models.Card)
        .where(models.Card.deleted_at.is_(None), *criteria)
        .values(
            deleted_at=sqlalchemy.func.now(),
            updated_at=sqlalchemy.func.now(),
            change_seq=changes.next_change_seq(),
        )
    )


def restore_card(db: sqlalchemy.orm.Session, *, card_id: uuid.UUID) -> None:
    """Bring a retired card back as it was (FSRS state and reviews kept), with a fresh change position so phones see
    it again; a live card is left alone."""
    db.execute(
        sqlalchemy.update(models.Card)
        .where(models.Card.id == card_id, models.Card.deleted_at.is_not(None))
        .values(deleted_at=None, updated_at=sqlalchemy.func.now(), change_seq=changes.next_change_seq())
    )


def recent_preferences(
    db: sqlalchemy.orm.Session, *, user_id: int, limit: int = MAX_PREFERENCE_NOTES
) -> list[PreferenceNote]:
    """The user's latest card preferences, newest first."""
    rows = db.scalars(
        sqlalchemy.select(models.CardPreference)
        .where(models.CardPreference.user_id == user_id)
        .order_by(models.CardPreference.created_at.desc(), models.CardPreference.id.desc())
        .limit(limit)
    )
    return [PreferenceNote(kind=models.CardPreferenceKind(row.kind), note=row.note) for row in rows]
