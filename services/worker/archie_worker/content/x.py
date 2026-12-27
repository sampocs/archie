"""X posts: fetch a post's thread from fxtwitter (vxtwitter as a fallback) and turn it into text, and read the
automatic captions of a post's video from X's own video host."""

from __future__ import annotations

import html
import re
import time
import urllib.parse
from typing import Any

import httpx
from archie_shared import logging

from archie_worker import content
from archie_worker.handlers import fetch_title as title_page

FXTWITTER_THREAD_URL = "https://api.fxtwitter.com/2/thread/{post_id}"
VXTWITTER_STATUS_URL = "https://api.vxtwitter.com/i/status/{post_id}"

FETCH_TRIES = 3
# Module constants so tests can zero the delay instead of waiting out each retry.
RETRY_DELAY_SECONDS = 2.0
REQUEST_TIMEOUT_SECONDS = 10.0
# fxtwitter's Cloudflare answers 403 to httpx's default User-Agent; any named client is let through.
USER_AGENT = "archie-worker/0.1"

TITLE_POST_LENGTH = 80
# fxtwitter answers 404 sporadically for valid posts (see spikes/x_fxtwitter/RESULTS.md); those succeed on retry.
_RETRYABLE_STATUSES = frozenset({404})

VIDEO_HOST = "video.twimg.com"
_CAPTIONS_TIMEOUT_SECONDS = 15
_CAPTIONS_MAX_BYTES = 5_000_000
_PLAYLIST_URI = re.compile(r'URI="([^"]+)"')
_VTT_CUE_START = re.compile(r"^(?:(\d+):)?(\d{2}):(\d{2}\.\d{3}) -->")
_VTT_TAG = re.compile(r"<[^>]+>")

_logger = logging.get_logger(logging.LoggerName.WORKER, "x")


def fetch_thread(*, post_id: str) -> content.ExtractedText:
    """Text of the shared post's thread: fxtwitter with retries, then vxtwitter's single post; raises if both fail.

    fxtwitter falls back on an HTTP failure, a body that is not JSON, or JSON without the expected fields.
    """
    try:
        return thread_text(data=_get_json_with_retries(url=FXTWITTER_THREAD_URL.format(post_id=post_id)))
    except (httpx.HTTPError, ValueError, KeyError) as error:
        _logger.warning("fxtwitter failed for post %s (%r); trying vxtwitter", post_id, error)

    return _single_post_text(data=_get_json(url=VXTWITTER_STATUS_URL.format(post_id=post_id)))


def fetch_captions(*, playlist_url: str) -> list[content.Segment]:
    """The video's captions as timed segments, English when it has them; empty when it has none.

    The video's playlist names a captions playlist, which names the WebVTT files. Raises `httpx.HTTPError`,
    `TimeoutError` or `ValueError` when one can't be read.
    """
    tracks = [line for line in _get_captions_file(playlist_url).splitlines() if "TYPE=SUBTITLES" in line]
    if not tracks:
        return []

    track = next((line for line in tracks if 'LANGUAGE="en' in line), tracks[0])
    uri = _PLAYLIST_URI.search(track)
    if uri is None:
        raise ValueError(f"Captions track without a URI in {playlist_url}")

    captions_url = urllib.parse.urljoin(playlist_url, uri.group(1))
    files = [line for line in _get_captions_file(captions_url).splitlines() if line and not line.startswith("#")]
    return [
        segment
        for file in files
        for segment in vtt_segments(_get_captions_file(urllib.parse.urljoin(captions_url, file)))
    ]


def vtt_segments(vtt: str) -> list[content.Segment]:
    """One segment per WebVTT cue with text, without X's per-word timing tags."""
    segments: list[content.Segment] = []
    for block in re.split(r"\n\s*\n", vtt.replace("\r\n", "\n")):
        lines = block.strip().splitlines()
        cues = [(index, match) for index, line in enumerate(lines) if (match := _VTT_CUE_START.match(line))]
        if not cues:
            continue

        index, cue = cues[0]
        hours, minutes, seconds = cue.groups()
        text = " ".join(html.unescape(_VTT_TAG.sub("", " ".join(lines[index + 1 :]))).split())
        if text:
            segments.append(
                content.Segment(start=int(hours or 0) * 3600 + int(minutes) * 60 + float(seconds), text=text)
            )
    return segments


def _get_captions_file(url: str) -> str:
    # A playlist names the next URL to fetch, so every one must stay on X's video host.
    if not _is_video_host(url):
        raise ValueError(f"Captions URL is not on {VIDEO_HOST}: {url}")
    return title_page.fetch_bytes(
        url=url, timeout_seconds=_CAPTIONS_TIMEOUT_SECONDS, max_bytes=_CAPTIONS_MAX_BYTES
    ).decode("utf-8", errors="replace")


def _is_video_host(url: str) -> bool:
    parts = urllib.parse.urlsplit(url)
    return parts.scheme == "https" and parts.hostname == VIDEO_HOST


def fetch_post_preview(*, post_id: str) -> content.LinkPreview:
    """The shared post's caption, @handle, first video thumbnail or photo, and a video's length.

    fxtwitter with retries, then vxtwitter's single post; raises if both fail (the job retries). A post with no media
    of its own shows its quoted post's.
    """
    try:
        return _thread_preview(data=_get_json_with_retries(url=FXTWITTER_THREAD_URL.format(post_id=post_id)))
    except (httpx.HTTPError, ValueError, KeyError) as error:
        _logger.warning("fxtwitter preview failed for post %s (%r); trying vxtwitter", post_id, error)

    return _single_post_preview(data=_get_json(url=VXTWITTER_STATUS_URL.format(post_id=post_id)))


def _thread_preview(*, data: dict[str, Any]) -> content.LinkPreview:
    post = data["status"]
    quote = post.get("quote") or {}
    media = post.get("media") or quote.get("media") or {}
    videos = media.get("videos") or []
    photos = media.get("photos") or []

    video = videos[0] if videos else None
    image_url = video.get("thumbnail_url") if video else (photos[0]["url"] if photos else None)
    duration = video.get("duration") if video else None
    return content.LinkPreview(
        title=_caption(post["text"]),
        author=f"@{post['author']['screen_name']}",
        image_url=image_url,
        duration_seconds=round(duration) if duration else None,
    )


def _single_post_preview(*, data: dict[str, Any]) -> content.LinkPreview:
    media = data.get("media_extended") or (data.get("qrt") or {}).get("media_extended") or []
    first = media[0] if media else None
    duration_millis = first.get("duration_millis") if first else None
    return content.LinkPreview(
        title=_caption(data["text"]),
        author=f"@{data['user_screen_name']}",
        image_url=(first.get("thumbnail_url") or first.get("url")) if first else None,
        duration_seconds=round(duration_millis / 1000) if duration_millis else None,
    )


def _caption(text: str) -> str | None:
    caption = content.strip_nul(text).strip()
    return caption[: content.MAX_PREVIEW_TITLE_LENGTH] or None


def thread_text(*, data: dict[str, Any]) -> content.ExtractedText:
    """The text of an fxtwitter `/2/thread` response: the shared post's author's posts, in thread order.

    A reply's thread also holds other authors' ancestors, which are skipped. Each post contributes its
    text, then its quoted post as `Quoting @handle: ...`, then an X Article as its title and body blocks.
    The joined text is capped at `content.MAX_TEXT_LENGTH` characters.
    The title is the Article's, else `@handle: ` and the first 80 characters of the first post. The video is the
    shared post's own: one in a quoted post, or further down the thread, is left out.
    """
    shared_post = data["status"]
    handle = shared_post["author"]["screen_name"]
    thread = data.get("thread") or [shared_post]
    posts = [post for post in thread if post["author"]["screen_name"] == handle] or [shared_post]

    paragraphs = [paragraph for post in posts for paragraph in _post_paragraphs(post=post)]
    first_article = posts[0].get("article")
    title = first_article["title"] if first_article else _post_title(handle=handle, text=posts[0]["text"])
    return content.ExtractedText(
        title=title,
        text="\n\n".join(paragraphs)[: content.MAX_TEXT_LENGTH],
        image_url=shared_post["author"].get("avatar_url"),
        video=_post_video(videos=(shared_post.get("media") or {}).get("videos") or []),
    )


def _post_title(*, handle: str, text: str) -> str:
    return f"@{handle}: {text[:TITLE_POST_LENGTH]}" if text.strip() else f"@{handle}"


def _post_video(*, videos: list[dict[str, Any]]) -> content.PostVideo | None:
    """The longest of a post's videos, as its smallest MP4 (only the audio is used); None without a usable one.

    A GIF is an MP4 of type `gif`, which has no sound. vxtwitter lists only one MP4 per video, its length in
    milliseconds, and no captions.
    """
    playable = [video for video in videos if video.get("type") == "video"]
    if not playable:
        return None

    video = max(playable, key=lambda item: item.get("duration") or item.get("duration_millis") or 0)
    formats = [item for item in video.get("formats") or [] if _is_video_host(item.get("url") or "")]
    mp4s = [item for item in formats if item.get("container") == "mp4" and item.get("bitrate")]
    media_url = min(mp4s, key=lambda item: item["bitrate"])["url"] if mp4s else video.get("url") or ""
    if not _is_video_host(media_url):
        return None

    playlist_url = next((item["url"] for item in formats if item.get("container") == "m3u8"), None)
    return content.PostVideo(media_url=media_url, playlist_url=playlist_url)


def _post_paragraphs(*, post: dict[str, Any]) -> list[str]:
    paragraphs = [post["text"]]

    quote = post.get("quote")
    if quote:
        paragraphs.append(f"Quoting @{quote['author']['screen_name']}: {quote['text']}")

    article = post.get("article")
    if article:
        paragraphs.extend([article["title"], *(block["text"] for block in article["content"]["blocks"])])

    return [paragraph for paragraph in paragraphs if paragraph.strip()]


def _single_post_text(*, data: dict[str, Any]) -> content.ExtractedText:
    """Text of a vxtwitter post: its text and quoted post (vxtwitter has no unrolled thread)."""
    handle = data["user_screen_name"]
    paragraphs = [data["text"]]

    quoted = data.get("qrt")
    if quoted:
        paragraphs.append(f"Quoting @{quoted['user_screen_name']}: {quoted['text']}")

    return content.ExtractedText(
        title=_post_title(handle=handle, text=data["text"]),
        text="\n\n".join(paragraph for paragraph in paragraphs if paragraph.strip()),
        video=_post_video(videos=data.get("media_extended") or []),
    )


def _get_json_with_retries(*, url: str) -> dict[str, Any]:
    """GET `url` up to `FETCH_TRIES` times, `RETRY_DELAY_SECONDS` apart, retrying a 404, a 5xx or a timeout."""
    for _ in range(FETCH_TRIES - 1):
        try:
            return _get_json(url=url)
        except (httpx.TimeoutException, httpx.HTTPStatusError) as error:
            if not _is_retryable(error):
                raise
            _logger.info("Retrying %s after %r", url, error)
            time.sleep(RETRY_DELAY_SECONDS)

    return _get_json(url=url)


def _is_retryable(error: httpx.TimeoutException | httpx.HTTPStatusError) -> bool:
    if isinstance(error, httpx.TimeoutException):
        return True
    status = error.response.status_code
    return status in _RETRYABLE_STATUSES or status >= 500


def _get_json(*, url: str) -> dict[str, Any]:
    response = httpx.get(
        url, headers={"User-Agent": USER_AGENT}, timeout=REQUEST_TIMEOUT_SECONDS, follow_redirects=True
    )
    response.raise_for_status()
    return response.json()
