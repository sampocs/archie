"""`load_images`: load each image of an allowed sender's newsletter once, so the sender sees an open.

Senders count an image load (usually a per-recipient tracking pixel) as the newsletter being read, and stop mailing a
subscription that never opens anything. Which image is the pixel has no standard marker, so every image is loaded and
its bytes discarded, as Apple Mail's privacy protection does. This is best effort and invisible: a URL that fails is
logged by host only (the full URL carries the subscriber's id) and skipped, so the job always finishes done.

The worker runs jobs one at a time, so the time spent is bounded by wall clock, not just httpx's per-read timeout (a
slow-drip server never trips that): each URL gets `_URL_DEADLINE_SECONDS`, and once the job has used
`_JOB_BUDGET_SECONDS` the remaining URLs are skipped, keeping the job well inside the loop's stale-job window. The
deadline is checked per redirect hop and per body chunk.

Redirects are followed by hand (up to `_MAX_REDIRECTS`) because httpx reads the whole body of every redirect it follows,
decompressed, uncapped and outside the deadline; here a redirect's body is never read. The residual risk is a server
that drips its response headers or a DNS lookup that stalls: those are bounded only by per-read timeouts. That is
accepted, like DNS rebinding, because only allowed senders trigger fetches.
"""

from __future__ import annotations

import time
import urllib.parse

import httpx
import sqlalchemy.orm
from archie_db import jobs, models
from archie_shared import logging

from archie_worker import public_fetch

MAX_IMAGE_BYTES = 256_000
_TIMEOUT_SECONDS = 10
_URL_DEADLINE_SECONDS = 15
_JOB_BUDGET_SECONDS = 120
_MAX_REDIRECTS = 5
# What Apple Mail sends, so a sender's open count sees an ordinary mail client.
_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"

_logger = logging.get_logger(logging.LoggerName.WORKER, "load_images")


def handle(db: sqlalchemy.orm.Session, job: models.Job) -> None:
    """Load every URL in the job's payload once; a URL that can't be loaded is skipped, never fails the job."""
    image_urls: list[str] = job.payload[jobs.IMAGE_URLS_KEY]

    # Committing first releases the connection's transaction, so slow senders never hold it open.
    db.commit()
    with public_fetch.public_client(timeout_seconds=_TIMEOUT_SECONDS, headers={"User-Agent": _USER_AGENT}) as client:
        loaded = _load_all(client, urls=image_urls)

    _logger.info("Loaded %d of %d newsletter images", loaded, len(image_urls))


def _load_all(client: httpx.Client, *, urls: list[str]) -> int:
    """Load `urls` in order until the job budget is spent; returns how many loaded."""
    started = time.monotonic()
    loaded = 0

    for position, url in enumerate(urls):
        if time.monotonic() - started >= _JOB_BUDGET_SECONDS:
            _logger.info("Skipped %d newsletter images: the job's time budget is spent", len(urls) - position)
            break
        loaded += _load(client, url=url)

    return loaded


def _load(client: httpx.Client, *, url: str) -> bool:
    """Read `url`'s first `MAX_IMAGE_BYTES` wire bytes (never inflated), discard them; False if it fails or is slow."""
    host = _host_for_log(url)
    deadline = time.monotonic() + _URL_DEADLINE_SECONDS

    try:
        request = client.build_request("GET", url)
        for _ in range(_MAX_REDIRECTS + 1):
            if time.monotonic() > deadline:
                _logger.info("Gave up on an image from %s: it took over %ds", host, _URL_DEADLINE_SECONDS)
                return False

            response = client.send(request, stream=True)
            try:
                # Closing without reading drops the connection, so a redirect's body never downloads.
                if response.next_request is None:
                    return _drain(response, host=host, deadline=deadline)
                request = response.next_request
            finally:
                response.close()
    # ValueError covers what httpx raises outside its own hierarchy, like an IDNAError for a bad `xn--` host label
    # in a src or a redirect's Location: one odd image must not fail the job and skip the rest.
    except (httpx.HTTPError, httpx.InvalidURL, ValueError) as error:
        _logger.info("Could not load an image from %s: %s", host, type(error).__name__)
        return False

    _logger.info("Gave up on an image from %s: more than %d redirects", host, _MAX_REDIRECTS)
    return False


def _drain(response: httpx.Response, *, host: str, deadline: float) -> bool:
    """Discard the final response's first `MAX_IMAGE_BYTES` wire bytes; False if it errors or outlasts `deadline`."""
    response.raise_for_status()

    read = 0
    for chunk in response.iter_raw():
        read += len(chunk)
        if read >= MAX_IMAGE_BYTES:
            break

        # httpx's timeout is per read, so a server dripping bytes would otherwise hold the worker.
        if time.monotonic() > deadline:
            _logger.info("Gave up on an image from %s: it took over %ds", host, _URL_DEADLINE_SECONDS)
            return False
    return True


def _host_for_log(url: str) -> str:
    """The URL's host, which is all that is safe to log; a malformed URL (urlsplit raises) gets a placeholder."""
    try:
        return urllib.parse.urlsplit(url).hostname or "an unknown host"
    except ValueError:
        return "an invalid URL"
