"""`load_images`: load each image of an allowed sender's newsletter once, so the sender sees an open.

Senders count an image load (usually a per-recipient tracking pixel) as the newsletter being read, and stop mailing a
subscription that never opens anything. Which image is the pixel has no standard marker, so every image is loaded and
its bytes discarded, as Apple Mail's privacy protection does. This is best effort and invisible: a URL that fails is
logged by host only (the full URL carries the subscriber's id) and skipped, so the job always finishes done.

The worker runs jobs one at a time, so the time spent is bounded by wall clock, not just httpx's per-read timeout (a
slow-drip server never trips that): each URL gets `_URL_DEADLINE_SECONDS`, and once the job has used
`_JOB_BUDGET_SECONDS` the remaining URLs are skipped, keeping the job well inside the loop's stale-job window.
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
    with public_fetch.public_client(
        timeout_seconds=_TIMEOUT_SECONDS, max_redirects=_MAX_REDIRECTS, headers={"User-Agent": _USER_AGENT}
    ) as client:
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
    """Read up to `MAX_IMAGE_BYTES` of `url` and throw them away; False (logged by host) when it fails or runs late."""
    host = urllib.parse.urlsplit(url).hostname
    deadline = time.monotonic() + _URL_DEADLINE_SECONDS

    try:
        with client.stream("GET", url) as response:
            response.raise_for_status()

            read = 0
            for chunk in response.iter_bytes():
                read += len(chunk)
                if read >= MAX_IMAGE_BYTES:
                    break

                # httpx's timeout is per read, so a server dripping bytes would otherwise hold the worker.
                if time.monotonic() > deadline:
                    _logger.info("Gave up on an image from %s: it took over %ds", host, _URL_DEADLINE_SECONDS)
                    return False
    except (httpx.HTTPError, httpx.InvalidURL) as error:
        _logger.info("Could not load an image from %s: %s", host, type(error).__name__)
        return False
    return True
