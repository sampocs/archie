"""`fetch_content`: get a source's readable text, store it as a `text` artifact, and queue the kind's next steps.

The text comes from the X thread (for X posts), else from the Safari capture when the phone sent one, else from the
fetched page (for articles, and for an article whose capture is too short to use). Too little text, or a page that
answers 401, 403, 404, 406, 410 or 451 (a paywall, block or missing page), fails the job at once as `TEXT_MISSING`,
since fetching the same page again will not help; the phone then reads the page itself (`app/src/reader/`) and retries
with what it read, and failing that the user is told to share it from Safari. A link to a PDF is read from the file
itself; one with too little text (scanned pages), locked or too large fails at once as `PDF_UNREADABLE`. The failed row
still gets a title so it never shows a bare URL, from the first of: the title it already has, the captured title, the
fetched page's own title, or a short one Haiku writes from the URL alone (a page that answered a blocked status has
none). The model sees only the URL, is skipped for a user without a key, and a failed model call changes nothing: the
title is a nicety.
An X post with a video of its own isn't stored here: `transcribe` is queued with the post's text and stores both.
A newsletter has no page to fetch (its URL is `newsletter:<message-id>`), so one without a capture, or with too little
text, fails as `NEWSLETTER_UNREADABLE`. Other failures are retried. Following the loop's handler contract, the source
is read and marked `processing` in a committed transaction before any outside call (the title's model call included),
and the result is written under the user's lock afterwards.
"""

from __future__ import annotations

import dataclasses
import json
import urllib.parse
import uuid
from dataclasses import dataclass

import anthropic
import httpx
import sqlalchemy
import sqlalchemy.orm
import youtube_transcript_api
from archie_db import changes, models, pipeline
from archie_llm import llm
from archie_shared import config, logging, urls

from archie_worker import content, errors, keys, prompts
from archie_worker.content import article, pdf, podcast, transcripts, x, youtube
from archie_worker.content import episode as episode_content
from archie_worker.content import post as post_content
from archie_worker.handlers import _text, fetch_title

_PAGE_TIMEOUT_SECONDS = 15
_PAGE_MAX_BYTES = 5_000_000
_PDF_MAX_BYTES = 30_000_000
_MIN_ARTICLE_WORDS = 50
_MIN_X_WORDS = 1
_URL_TITLE_MAX_WORDS = 15
_URL_TITLE_MAX_TOKENS = 100
# Page statuses that mean "paywalled, blocked or gone"; a retry cannot fix them, reading the page on the phone can.
# 406 is how some sites (CBS News) turn away a client that is not a browser.
_PERMANENT_PAGE_STATUSES = frozenset({401, 403, 404, 406, 410, 451})

# Failures that leave the row with only its URL to show, so it gets a title.
_UNREADABLE_PAGE_REASONS = frozenset({errors.FailureReason.TEXT_MISSING, errors.FailureReason.PDF_UNREADABLE})

_logger = logging.get_logger(logging.LoggerName.WORKER, "fetch_content")


@dataclass(frozen=True)
class _SourceInput:
    """What the fetch needs from the source, copied out so no ORM object is touched during the outside call."""

    source_id: uuid.UUID
    user_id: int
    url: str
    kind: str
    title: str | None
    capture_title: str | None
    capture_text: str | None
    episode_guid: str | None


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Fetch the source's text and store it as the current `text` artifact, then queue the kind's next steps."""
    source = db.get(models.Source, uuid.UUID(job.payload[pipeline.SOURCE_ID_KEY]))
    if source is None or source.deleted_at is not None:
        return

    source_input = _start_processing(db, source=source)
    if source_input is None:
        return

    if source_input.kind == models.SourceKind.YOUTUBE:
        _fetch_youtube(db, source=source, source_input=source_input)
        return

    if source_input.kind == models.SourceKind.PODCAST:
        _fetch_podcast(db, source=source, source_input=source_input)
        return

    is_newsletter = source_input.kind == models.SourceKind.NEWSLETTER
    if is_newsletter and source_input.capture_text is None:
        raise errors.PermanentJobError(errors.FailureReason.NEWSLETTER_UNREADABLE)

    try:
        extracted = _get_text(source_input)
    except errors.PermanentJobError as error:
        if error.reason in _UNREADABLE_PAGE_REASONS and _is_page_kind(source_input):
            _title_failed_source(db, job=job, source_input=source_input, page_title=None)
        raise

    if extracted.video is not None:
        post = post_content.VideoPost(title=extracted.title or "", text=extracted.text, video=extracted.video)
        _text.enqueue_transcribe_post(db, source=source, post=post, image_url=extracted.image_url)
        return

    word_count = len(extracted.text.split())
    minimum_words = _MIN_X_WORDS if source_input.kind == models.SourceKind.X else _MIN_ARTICLE_WORDS
    if word_count < minimum_words:
        _logger.info("Source %s has %d words, needs %d", source_input.source_id, word_count, minimum_words)
        if _is_page_kind(source_input):
            _title_failed_source(db, job=job, source_input=source_input, page_title=extracted.title)
        raise errors.PermanentJobError(
            errors.FailureReason.NEWSLETTER_UNREADABLE if is_newsletter else errors.FailureReason.TEXT_MISSING
        )

    _text.store_text(
        db,
        source=source,
        text_content={content.TEXT_KEY: content.strip_nul(extracted.text)},
        title=extracted.title,
        image_url=extracted.image_url,
        published_at=extracted.published_at,
    )


def _is_page_kind(source_input: _SourceInput) -> bool:
    """Whether the source is read from a page (an article or any other link), not an X thread or an email."""
    return source_input.kind not in {models.SourceKind.X, models.SourceKind.NEWSLETTER}


def _title_failed_source(
    db: sqlalchemy.orm.Session, *, job: models.Job, source_input: _SourceInput, page_title: str | None
) -> None:
    """Give a source whose text is missing a title before its job fails, so its row does not show the bare URL.

    The captured title, else the page's, when there is one; otherwise the model's guess from the URL. Written under the
    user's lock after the model call, and never replacing a title the source has. The title is a nicety: anything that
    goes wrong here is logged and rolled back, so the job still fails once, for its own reason.
    """
    if source_input.title:
        return

    try:
        _write_failed_title(db, job=job, source_input=source_input, page_title=page_title)
    except Exception:  # noqa: BLE001 (a database or model surprise must not replace the permanent failure)
        db.rollback()
        _logger.exception("Could not title failed source %s", source_input.source_id)


def _write_failed_title(
    db: sqlalchemy.orm.Session, *, job: models.Job, source_input: _SourceInput, page_title: str | None
) -> None:
    title = source_input.capture_title or page_title or _title_from_url(db, job=job, source_input=source_input)
    if not title:
        return

    changes.lock_user_writes(db, source_input.user_id)
    source = db.get_one(models.Source, source_input.source_id)
    db.refresh(source)
    if source.deleted_at is not None:
        return

    _text.set_title_if_empty(source, title=title)
    db.commit()


def _title_from_url(db: sqlalchemy.orm.Session, *, job: models.Job, source_input: _SourceInput) -> str | None:
    """A short title Haiku writes from the URL alone; None without a key, a useful URL or a usable answer."""
    user = db.get_one(models.User, source_input.user_id)
    try:
        api_key = keys.anthropic_key_for(user)
    except (errors.PermanentJobError, config.ConfigError) as error:
        # Without a key the job still fails for its own reason (the text is missing), not for this nicety.
        _logger.info("No key to title source %s from its URL: %r", source_input.source_id, error)
        return None

    # Read before the commit, which expires the job and would reload it inside the model call's wait.
    job_id = job.id
    # Committing ends the transaction so no connection is held during the model call.
    db.commit()
    engine = db.get_bind()
    assert isinstance(engine, sqlalchemy.Engine)
    try:
        completion = llm.complete(
            engine,
            api_key=api_key,
            context=llm.CallContext(
                user_id=source_input.user_id, source_id=source_input.source_id, job_id=job_id, step=llm.URL_TITLE_STEP
            ),
            models=llm.URL_TITLE_MODELS,
            system=prompts.URL_TITLE_SYSTEM,
            # Host and path only: a query string can carry tokens or an email address.
            user_message=_host_and_path(source_input.url),
            max_tokens=_URL_TITLE_MAX_TOKENS,
            json_schema=prompts.URL_TITLE_SCHEMA,
        )
        words = str(json.loads(completion.text)["title"]).split()
        return " ".join(words[:_URL_TITLE_MAX_WORDS]) or None
    except (llm.ModelOutputError, anthropic.APIError, json.JSONDecodeError) as error:
        _logger.warning("No title from the URL for source %s: %r", source_input.source_id, error)
        return None


def _host_and_path(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    return f"{parts.netloc}{parts.path}"


def _fetch_podcast(db: sqlalchemy.orm.Session, *, source: models.Source, source_input: _SourceInput) -> None:
    """Resolve the episode, then store its published transcript as the text, or queue `transcribe` when it has none."""
    link = urls.podcast_link(source_input.url)
    if link is None:
        raise errors.PermanentJobError(errors.FailureReason.EPISODE_NOT_FOUND)

    engine = db.get_bind()
    assert isinstance(engine, sqlalchemy.Engine)
    resolved = podcast.resolve(engine, link=link, episode_guid=source_input.episode_guid)
    published = transcripts.fetch_best(resolved.transcripts)
    if published is None:
        _text.enqueue_transcribe(db, source=source, episode=resolved.episode)
        return

    episode_extra = {episode_content.EPISODE_KEY: resolved.episode.to_payload()}
    text_content = (
        content.timed_text_content(segments=published.segments, extra=episode_extra)
        if published.segments
        else {content.TEXT_KEY: content.strip_nul(published.text), **episode_extra}
    )
    _text.store_text(
        db,
        source=source,
        text_content=text_content,
        title=resolved.episode.title,
        image_url=resolved.episode.image_url,
        published_at=content.noon_utc(resolved.episode.published),
    )


def _start_processing(db: sqlalchemy.orm.Session, *, source: models.Source) -> _SourceInput | None:
    """Mark the source `processing` and commit, returning what the fetch needs; None if it was just deleted.

    Committing ends the transaction so no connection is held while the page or thread is fetched.
    """
    capture = db.get(models.SourceCapture, source.id)
    source_input = _SourceInput(
        source_id=source.id,
        user_id=source.user_id,
        url=source.url,
        kind=source.kind,
        title=source.title,
        capture_title=capture.title if capture else None,
        capture_text=capture.text if capture else None,
        episode_guid=source.episode_guid,
    )

    changes.lock_user_writes(db, source_input.user_id)
    db.refresh(source)
    if source.deleted_at is not None:
        return None

    pipeline.set_processing(db, source=source, status=models.ProcessingStatus.PROCESSING)
    db.commit()
    return source_input


def _get_text(source_input: _SourceInput) -> content.ExtractedText:
    """The source's text: the X thread, else its capture if it has one, else the fetched page.

    An X post is always looked up, since a capture of its page has no video and none of the thread's structure; the
    capture stands in when the lookup fails or finds nothing to read.

    An article whose capture is too short to use falls back to its page: the share sheet sometimes reads the wrong part
    of a page (only the author box, say) while the page itself is readable. The capture's title stays the fallback.
    """
    if source_input.kind == models.SourceKind.X:
        try:
            post = _fetch_x(source_input)
            # A photo-only post has no text of its own, so its capture is the better read.
            if post.text.strip() or post.video is not None or source_input.capture_text is None:
                return post
        except (httpx.HTTPError, ValueError, KeyError, errors.PermanentJobError) as error:
            if source_input.capture_text is None:
                raise
            _logger.info("Source %s post lookup failed, using its capture: %r", source_input.source_id, error)

    if source_input.capture_text is not None:
        captured = content.ExtractedText(
            title=source_input.capture_title, text=article.clean_capture(source_input.capture_text)
        )
        if source_input.kind != models.SourceKind.ARTICLE or len(captured.text.split()) >= _MIN_ARTICLE_WORDS:
            return captured
        _logger.info("Source %s capture is too short; fetching its page", source_input.source_id)
        page = _fetch_article(source_input)
        # A paywall teaser can be no better than the capture; the page wins only when it has more text.
        return page if len(page.text.split()) > len(captured.text.split()) else captured

    return _fetch_article(source_input)


def _fetch_x(source_input: _SourceInput) -> content.ExtractedText:
    post_id = urls.x_post_id(source_input.url)
    if post_id is None:
        raise errors.PermanentJobError(errors.FailureReason.TEXT_MISSING)
    return x.fetch_thread(post_id=post_id)


def _fetch_article(source_input: _SourceInput) -> content.ExtractedText:
    """The fetched page's text, titled by the capture when the page has no title of its own."""
    try:
        page = fetch_title.fetch_page_or_pdf(
            url=source_input.url,
            timeout_seconds=_PAGE_TIMEOUT_SECONDS,
            max_bytes=_PAGE_MAX_BYTES,
            max_pdf_bytes=_PDF_MAX_BYTES,
        )
    except httpx.HTTPStatusError as error:
        if error.response.status_code not in _PERMANENT_PAGE_STATUSES:
            raise
        _logger.info("Source %s page answered %d", source_input.source_id, error.response.status_code)
        raise errors.PermanentJobError(errors.FailureReason.TEXT_MISSING) from error

    if isinstance(page, bytes):
        return _pdf_text(source_input, body=page)

    # A page with no main text still has a title worth keeping on the failed row.
    extracted = article.extract(html=page, url=source_input.url) or content.ExtractedText(
        title=fetch_title.extract_title(page=page), text=""
    )
    if not extracted.title and source_input.capture_title:
        return dataclasses.replace(extracted, title=source_input.capture_title)
    return extracted


def _pdf_text(source_input: _SourceInput, *, body: bytes) -> content.ExtractedText:
    """The PDF's text; fails for good when it has too little, since neither a retry nor the phone could read more."""
    extracted = pdf.extract(body=body, url=source_input.url)
    word_count = len(extracted.text.split()) if extracted is not None else 0
    if extracted is None or word_count < _MIN_ARTICLE_WORDS:
        _logger.info("Source %s is a PDF with %d readable words", source_input.source_id, word_count)
        raise errors.PermanentJobError(errors.FailureReason.PDF_UNREADABLE)
    return extracted


def _fetch_youtube(db: sqlalchemy.orm.Session, *, source: models.Source, source_input: _SourceInput) -> None:
    """Store the video's captions as timed text, titling the source from its watch page if it has no title."""
    video_id = urls.youtube_video_id(source_input.url)
    if video_id is None:
        raise errors.PermanentJobError(errors.FailureReason.VIDEO_UNAVAILABLE)

    # Read before the commit that ends the transaction, so no connection is held during the outside calls.
    has_title = bool(source.title)
    db.commit()

    supadata_api_key = config.Settings().supadata_api_key
    try:
        segments = youtube.fetch_segments(video_id=video_id, supadata_api_key=supadata_api_key)
    except youtube_transcript_api.CouldNotRetrieveTranscript as error:
        permanent_error = youtube.permanent_error_for(error)
        if permanent_error is None:
            raise
        raise permanent_error from error

    word_count = sum(len(segment.text.split()) for segment in segments)
    if word_count < _MIN_ARTICLE_WORDS:
        _logger.info("Video %s has %d caption words, needs %d", video_id, word_count, _MIN_ARTICLE_WORDS)
        raise errors.PermanentJobError(errors.FailureReason.NO_CAPTIONS)

    title = None if has_title else youtube.fetch_title(video_id=video_id)
    _text.store_text(
        db,
        source=source,
        text_content=content.timed_text_content(segments=segments),
        title=title,
        image_url=youtube.thumbnail_url(video_id),
    )
