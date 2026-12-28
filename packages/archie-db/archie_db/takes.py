"""Take rows shared by the API and the worker: the current version, marking a version changed, queueing its next step,
and writing the takes the owner saved from a chat's card set.

Every function that writes expects the caller to hold `changes.lock_user_writes` for the take's user.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy
import sqlalchemy.orm

from archie_db import changes, jobs, models

# How the cleanup prompt names each kind.
KIND_NAMES: dict[models.TakeKind, str] = {
    models.TakeKind.OPINION: "opinion",
    models.TakeKind.TALKING_POINT: "talking point",
}


def current_version(db: sqlalchemy.orm.Session, *, take: models.Take) -> models.TakeVersion | None:
    """The version the take page shows; every take the server stores has one."""
    return db.scalar(
        sqlalchemy.select(models.TakeVersion).where(
            models.TakeVersion.take_id == take.id, models.TakeVersion.version == take.current_version
        )
    )


def is_current(take: models.Take, version: models.TakeVersion) -> bool:
    """Whether `version` is what the live take shows now (a later save or a delete makes it stale)."""
    return take.deleted_at is None and take.current_version == version.version


def mark_changed(version: models.TakeVersion) -> None:
    """Give the version a fresh change position so phones pull it again (versions have no `updated_at`)."""
    version.change_seq = changes.next_change_seq()


def enqueue_step(db: sqlalchemy.orm.Session, *, version: models.TakeVersion, kind: models.JobKind) -> None:
    """Queue `clean_take` or `take_facts` for this version and, once it has its body, the take's search passages."""
    jobs.enqueue(db, kind=kind, user_id=version.user_id, payload={jobs.TAKE_VERSION_ID_KEY: str(version.id)})
    if kind != models.JobKind.TAKE_FACTS:
        return

    # The old facts stay on the page, marked as being checked, until the new ones land.
    take = db.get_one(models.Take, version.take_id)
    take.facts_status = models.TakeFactsStatus.CHECKING.value
    changes.touch(take)
    # Every path that gives a version its body queues `take_facts`, so this is the one place to index it.
    jobs.enqueue_embed(db, user_id=version.user_id, item_kind=models.SearchItemKind.TAKE, item_id=version.take_id)


def version_at(db: sqlalchemy.orm.Session, *, take_id: uuid.UUID, version: int) -> models.TakeVersion | None:
    """The take's version numbered `version`, or None."""
    return db.scalar(
        sqlalchemy.select(models.TakeVersion).where(
            models.TakeVersion.take_id == take_id, models.TakeVersion.version == version
        )
    )


def shown_body(version: models.TakeVersion) -> str:
    """What the take page shows for a version: its body, or its raw text while Clean it up hasn't written one."""
    return version.body if version.body is not None else version.raw_body


def add_version(
    db: sqlalchemy.orm.Session,
    *,
    take: models.Take,
    version_id: uuid.UUID,
    body: str | None,
    raw_body: str,
    cleaned: bool,
    origin: models.VersionOrigin,
    counterpoint: str | None = None,
) -> models.TakeVersion:
    """Make the take's next version and queue its next step: the cleanup when it has no body yet, else its facts.

    A counterpoint answers the text it was written for, so without a new one `take_facts` writes it afresh.
    """
    take.counterpoint = counterpoint or None
    take.current_version += 1
    version = models.TakeVersion(
        id=version_id,
        user_id=take.user_id,
        take_id=take.id,
        version=take.current_version,
        body=body,
        raw_body=raw_body,
        cleaned=cleaned,
        origin=origin.value,
        change_seq=changes.next_change_seq(),
    )
    db.add(version)
    db.flush()
    enqueue_step(db, version=version, kind=models.JobKind.CLEAN_TAKE if body is None else models.JobKind.TAKE_FACTS)
    return version


def recheck(db: sqlalchemy.orm.Session, *, take: models.Take) -> None:
    """The take's claim changed but not its body: its counterpoint and facts are looked up again. A version still being
    cleaned is left alone, as its own look-up follows the cleanup."""
    version = current_version(db, take=take)
    if version is None or version.body is None:
        return
    take.counterpoint = None
    enqueue_step(db, version=version, kind=models.JobKind.TAKE_FACTS)


def live_takes(db: sqlalchemy.orm.Session, *, user_id: int, limit: int | None = None) -> Sequence[models.Take]:
    """The user's takes, last changed first."""
    return db.scalars(
        sqlalchemy.select(models.Take)
        .where(models.Take.user_id == user_id, models.Take.deleted_at.is_(None))
        .order_by(models.Take.updated_at.desc(), models.Take.id)
        .limit(limit)
    ).all()


def current_bodies(db: sqlalchemy.orm.Session, *, held: Sequence[models.Take]) -> dict[uuid.UUID, str]:
    """What each take's page shows, by take id."""
    versions = db.scalars(
        sqlalchemy.select(models.TakeVersion)
        .join(models.Take, models.Take.id == models.TakeVersion.take_id)
        .where(
            models.Take.id.in_([take.id for take in held]), models.TakeVersion.version == models.Take.current_version
        )
    )
    return {version.take_id: shown_body(version) for version in versions}


def bullets(reasons: Sequence[str]) -> str:
    """Reasons as the markdown list a take's body holds."""
    return "\n".join(f"- {reason}" for reason in reasons)


def create(
    db: sqlalchemy.orm.Session,
    *,
    user_id: int,
    title: str,
    reasons: Sequence[str],
    counterpoint: str | None,
    source_id: uuid.UUID | None,
) -> models.Take:
    """Write a take the owner kept in a chat, with its first version."""
    take = models.Take(
        id=uuid.uuid4(),
        user_id=user_id,
        kind=models.TakeKind.OPINION.value,
        title=title,
        current_version=0,
        facts=[],
        source_ids=[str(source_id)] if source_id is not None else [],
        change_seq=changes.next_change_seq(),
    )
    db.add(take)
    db.flush()

    # A claim with no reasons given still needs a body, and says the same thing.
    body = bullets(reasons) or title
    add_version(
        db,
        take=take,
        version_id=uuid.uuid4(),
        body=body,
        raw_body=body,
        cleaned=False,
        origin=models.VersionOrigin.CHAT_EDIT,
        counterpoint=counterpoint,
    )
    return take


def add_to(
    db: sqlalchemy.orm.Session,
    *,
    take: models.Take,
    reasons: Sequence[str],
    counterpoint: str | None,
    source_id: uuid.UUID | None,
) -> None:
    """Add what a chat brought to a take the owner already holds: its new reasons as the next version, and its source.

    A reason the take already has is dropped; when none is new only the source is recorded."""
    if source_id is not None and str(source_id) not in take.source_ids:
        take.source_ids = [*take.source_ids, str(source_id)]
        changes.touch(take)

    version = current_version(db, take=take)
    body = shown_body(version) if version is not None else ""
    known = body.casefold()
    added = [reason for reason in reasons if reason.casefold() not in known]
    if not added:
        return

    # A list continues the body's last bullet; after prose it needs its own paragraph.
    last_line = body.rstrip().rsplit("\n", 1)[-1]
    joint = "\n" if last_line.lstrip().startswith(("- ", "* ")) else "\n\n"
    longer = f"{body.rstrip()}{joint}{bullets(added)}".strip()
    add_version(
        db,
        take=take,
        version_id=uuid.uuid4(),
        body=longer,
        raw_body=longer,
        cleaned=False,
        origin=models.VersionOrigin.CHAT_EDIT,
        counterpoint=counterpoint or take.counterpoint,
    )
    changes.touch(take)
