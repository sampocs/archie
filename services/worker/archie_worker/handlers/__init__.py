"""Job handlers, one module per `JobKind`, and the registry the worker loop dispatches through."""

import datetime
import uuid

import sqlalchemy.orm
from archie_db import changes, models, pipeline

from archie_worker.handlers import (
    _text,
    analyze,
    book_cards,
    clean_take,
    clean_text,
    embed,
    fetch_collection_item,
    fetch_content,
    fetch_title,
    file_topic,
    load_images,
    name_chat,
    note_cards,
    primer,
    take_facts,
    topic_primer,
    transcribe,
    update_brief,
    write_book,
    write_note,
)
from archie_worker.loop import HandlerSpec


def mark_source_failed(db: sqlalchemy.orm.Session, job: models.Job, reason: str) -> None:
    """Failure hook for pipeline steps: show `reason` on the job's source, unless the user deleted it."""
    source = db.get(models.Source, uuid.UUID(job.payload[pipeline.SOURCE_ID_KEY]))
    if source is None:
        return

    changes.lock_user_writes(db, source.user_id)
    db.refresh(source)
    if source.deleted_at is not None:
        return

    pipeline.set_processing(db, source=source, status=models.ProcessingStatus.FAILED, error=reason)


def mark_fetch_failed(db: sqlalchemy.orm.Session, job: models.Job, reason: str) -> None:
    """Failure hook for `fetch_content`: as `mark_source_failed`, and a failed share keeps its captured title.

    Without it the row would show the bare URL, though Safari told us the page's title.
    """
    mark_source_failed(db, job, reason)
    source = db.get(models.Source, uuid.UUID(job.payload[pipeline.SOURCE_ID_KEY]))
    capture = db.get(models.SourceCapture, source.id) if source is not None else None
    if source is None or source.deleted_at is not None or capture is None:
        return

    _text.set_title_if_empty(source, title=capture.title)


def mark_transcribe_failed(db: sqlalchemy.orm.Session, job: models.Job, reason: str) -> None:
    """Failure hook for `transcribe`: an X post falls back to its own text, however its video's job died.

    An episode, or a post that is only a video, has nothing else to read and is marked failed.
    """
    if not transcribe.store_post_text(db, job):
        mark_source_failed(db, job, reason)


HANDLERS: dict[models.JobKind, HandlerSpec] = {
    models.JobKind.FETCH_TITLE: HandlerSpec(run=fetch_title.handle),
    models.JobKind.FETCH_CONTENT: HandlerSpec(run=fetch_content.handle, on_final_failure=mark_fetch_failed),
    models.JobKind.ANALYZE: HandlerSpec(run=analyze.handle, on_final_failure=mark_source_failed),
    models.JobKind.PRIMER: HandlerSpec(run=primer.handle, on_final_failure=mark_source_failed),
    models.JobKind.TOPIC_PRIMER: HandlerSpec(run=topic_primer.handle),
    # A long episode is many minutes of downloads and provider calls, so it isn't swept as stale at 900 s.
    models.JobKind.TRANSCRIBE: HandlerSpec(
        run=transcribe.handle,
        on_final_failure=mark_transcribe_failed,
        stale_after=datetime.timedelta(seconds=3600),
    ),
    # No failure hook: filing never blocks a source from being ready.
    models.JobKind.FILE_TOPIC: HandlerSpec(run=file_topic.handle),
    # No failure hook: when cleaning fails, the newsletter is analyzed from its text as it was.
    models.JobKind.CLEAN_TEXT: HandlerSpec(run=clean_text.handle),
    # No failure hook: a failed rewrite leaves the brief's previous content in place.
    models.JobKind.UPDATE_BRIEF: HandlerSpec(run=update_brief.handle),
    # A saved post's preview; when it gives up the post keeps its URL and shows a neutral tile.
    models.JobKind.FETCH_COLLECTION_ITEM: HandlerSpec(
        run=fetch_collection_item.handle, on_final_failure=fetch_collection_item.mark_failed
    ),
    # When it gives up the take shows its raw text with Try again, and still gets its facts.
    models.JobKind.CLEAN_TAKE: HandlerSpec(run=clean_take.handle, on_final_failure=clean_take.mark_failed),
    # When it gives up the take keeps what it had and its page offers Try again.
    models.JobKind.TAKE_FACTS: HandlerSpec(run=take_facts.handle, on_final_failure=take_facts.mark_failed),
    # No failure hook: a note without cards still reads fine.
    models.JobKind.NOTE_CARDS: HandlerSpec(run=note_cards.handle),
    # No failure hook: an item without chunks is only missing from search until its next save or the backfill.
    models.JobKind.EMBED: HandlerSpec(run=embed.handle),
    # A note's write-up is its whole reading view, so a final failure shows on the note with Try again.
    models.JobKind.WRITE_NOTE: HandlerSpec(run=write_note.handle, on_final_failure=mark_source_failed),
    # A finished book's refresher is its reading view, so a final failure shows on the book with Try again.
    models.JobKind.WRITE_BOOK: HandlerSpec(run=write_book.handle, on_final_failure=mark_source_failed),
    # No failure hook: a book without cards still reads fine.
    models.JobKind.BOOK_CARDS: HandlerSpec(run=book_cards.handle),
    # When it gives up a chat about an item is named after the item; a general chat keeps its first question.
    models.JobKind.NAME_CHAT: HandlerSpec(run=name_chat.handle, on_final_failure=name_chat.name_from_fallback),
    # No failure hook: a missed open only matters if it keeps happening, and nothing shows on the newsletter.
    models.JobKind.LOAD_IMAGES: HandlerSpec(run=load_images.handle),
}
