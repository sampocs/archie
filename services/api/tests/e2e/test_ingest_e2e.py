"""Newsletter ingest through the real stack: a raw email posted to `/ingest/email` becomes a cleaned, analyzed Inbox
source.

The API, the worker loop and Postgres are real; the emails are real newsletters (scrubbed fixtures) and Anthropic is
replayed from recorded real responses. Re-record with `uv run pytest services/api/tests/e2e/test_ingest_e2e.py
--record-mode=once -m postgres` after deleting the cassettes; it spends a few cents and reads ANTHROPIC_API_KEY from
the repo root `.env`.
"""

from __future__ import annotations

import email.message
import pathlib
import time
from collections.abc import Callable
from typing import Any, TypeVar

import httpx
import pytest
import sqlalchemy
import sqlalchemy.orm
from archie_api.ingest import email_message
from archie_db import briefs, changes, ingest_address, models, pipeline, senders, session
from archie_testing import recording
from archie_testing.harness import LiveStack

pytestmark = pytest.mark.postgres

T = TypeVar("T")

CASSETTE_DIR = pathlib.Path(__file__).parent / "cassettes"
FIXTURE_DIR = pathlib.Path(__file__).parents[1] / "fixtures" / "newsletters"

INGEST_SECRET = "test-ingest-secret"
INGEST_DOMAIN = "example.com"
SUBSTACK_SUBJECT = "How Netflix Uses AI Agents for Performance Engineering"
SUBSTACK_URL = "https://blog.bytebytego.com/p/how-netflix-uses-ai-agents-for-performance"
MORNING_BREW_URL = "https://example.invalid/tracked"  # the fixture's scrubbed "View Online" link
OVER_LIMIT_BYTES = 11 * 1024 * 1024

READY_TIMEOUT_SECONDS = 30.0
RECORDING_TIMEOUT_SECONDS = 240.0
POLL_INTERVAL_SECONDS = 0.2


@pytest.fixture(autouse=True)
def ingest_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    """The secret and domain the endpoint reads per request."""
    monkeypatch.setenv("INGEST_SECRET", INGEST_SECRET)
    monkeypatch.setenv("INGEST_EMAIL_DOMAIN", INGEST_DOMAIN)


@pytest.fixture(autouse=True)
def recording_api_key(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """The real Anthropic key while recording, a placeholder on replay."""
    recording.use_recording_api_key(request, monkeypatch)


@pytest.fixture(autouse=True)
def no_brief_rewrites(monkeypatch: pytest.MonkeyPatch) -> None:
    """A ready newsletter queues `update_brief`, which has its own cassette-backed tests; here it just completes.

    Without this the live worker would run it with no cassette, so the replay would refuse the call and the job would
    fail and retry in the background.
    """
    from archie_worker import handlers, loop

    monkeypatch.setitem(handlers.HANDLERS, models.JobKind.UPDATE_BRIEF, loop.HandlerSpec(run=lambda db, job: None))


@pytest.fixture
def poll_timeout(request: pytest.FixtureRequest) -> float:
    """How long to wait for the worker: short on replay, long while recording live model calls."""
    replaying = request.config.getoption("--record-mode") in (None, "none")
    return READY_TIMEOUT_SECONDS if replaying else RECORDING_TIMEOUT_SECONDS


def test_a_wrong_or_missing_secret_is_refused_and_nothing_is_stored(live_stack: LiveStack) -> None:
    """The shared secret gates the endpoint; a bad one stores nothing."""
    address = _ingest_address(live_stack)
    raw = _fixture("substack_bytebytego")

    missing = live_stack.client.post("/ingest/email", content=raw, headers={"x-ingest-to": address})
    wrong = _deliver(live_stack, raw=raw, to=address, secret="not-the-secret")

    assert (missing.status_code, wrong.status_code) == (401, 401)
    assert _source_rows(live_stack) == []


def test_every_delivery_is_refused_when_no_secret_is_configured(
    live_stack: LiveStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An unset INGEST_SECRET must not mean "open to everyone"."""
    address = _ingest_address(live_stack)
    monkeypatch.delenv("INGEST_SECRET")

    response = _deliver(live_stack, raw=_fixture("substack_bytebytego"), to=address, secret="")

    assert response.status_code == 401
    assert _source_rows(live_stack) == []


def test_an_email_over_ten_megabytes_is_refused_whether_or_not_its_length_is_declared(live_stack: LiveStack) -> None:
    """The cap holds by declared content-length and by counting the streamed bytes."""
    address = _ingest_address(live_stack)
    oversized = b"x" * OVER_LIMIT_BYTES

    declared = _deliver(live_stack, raw=oversized, to=address)
    # A generator body has no content-length, so only the counting while reading can stop it.
    undeclared = live_stack.client.post(
        "/ingest/email",
        content=(oversized[start : start + 65536] for start in range(0, len(oversized), 65536)),
        headers={"x-ingest-secret": INGEST_SECRET, "x-ingest-to": address},
    )

    assert (declared.status_code, undeclared.status_code) == (413, 413)
    assert _source_rows(live_stack) == []


def test_an_email_for_an_unknown_recipient_is_accepted_and_dropped(live_stack: LiveStack) -> None:
    """Unknown recipients get 202 so Cloudflare does not retry, and nothing is stored."""
    _ingest_address(live_stack)

    response = _deliver(live_stack, raw=_fixture("substack_bytebytego"), to=f"nobody0000@{INGEST_DOMAIN}")

    assert (response.status_code, response.json()) == (202, {"status": "accepted"})
    assert _source_rows(live_stack) == []


def test_an_email_with_no_readable_text_is_stored_as_a_failed_source_without_a_capture_or_job(
    live_stack: LiveStack,
) -> None:
    """A message with only an image has nothing to analyze: the source fails with a reason and queues nothing."""
    message = email.message.EmailMessage()
    message["From"] = "writer@example.com"
    message["Subject"] = "Just a picture"
    message["Message-ID"] = "<picture-only@example.com>"
    message.set_content(b"\x89PNG\r\n", maintype="image", subtype="png", filename="photo.png")
    address = _ingest_address(live_stack)
    _allow(live_stack, address="writer@example.com")

    response = _deliver(live_stack, raw=message.as_bytes(), to=address)

    assert response.status_code == 202
    [source] = _source_rows(live_stack)
    assert (source.processing, source.processing_error) == ("failed", models.UNREADABLE_EMAIL_ERROR)
    assert _query(live_stack, sqlalchemy.select(models.SourceCapture)) == []
    assert _query(live_stack, sqlalchemy.select(models.Job)) == []


@pytest.mark.worker
def test_a_substack_post_becomes_a_ready_inbox_source_with_only_a_summary(
    live_stack: LiveStack, request: pytest.FixtureRequest, poll_timeout: float
) -> None:
    """Delivered mail is cleaned, then analyzed from its captured text: a summary, no primer, no cards, two calls."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    address = authed.get("/me").json()["ingest_address"]
    assert address.endswith(f"@{INGEST_DOMAIN}")
    _allow_fixture(live_stack, "substack_bytebytego")

    with _replay(request, "ingest_substack"):
        response = _deliver(live_stack, raw=_fixture("substack_bytebytego"), to=address)
        assert response.status_code == 202
        pulled = _poll_until_ready(authed, timeout=poll_timeout)

    source = pulled["rows"]["sources"][0]
    assert (source["kind"], source["state"], source["intent"]) == ("newsletter", "inbox", "queue")
    assert (source["sender"], source["title"], source["url"]) == ("ByteByteGo", SUBSTACK_SUBJECT, SUBSTACK_URL)
    assert source["processing_error"] is None

    current = {row["kind"]: row for row in pulled["rows"]["artifacts"] if row["is_current"]}
    assert current["summary"]["content"]["summary"]["gist"].strip()
    assert "primer" not in current
    assert [card for card in pulled["rows"]["cards"] if card["deleted_at"] is None] == []
    assert [call.step for call in _llm_calls(live_stack)] == ["clean_text", "analyze"]

    # Cloudflare retries deliveries: the same message again must not add a second source.
    assert _deliver(live_stack, raw=_fixture("substack_bytebytego"), to=address).status_code == 202
    assert len(_source_rows(live_stack)) == 1


@pytest.mark.worker
def test_a_morning_brew_issue_links_to_its_web_version_and_is_analyzed_from_cleaned_text(
    live_stack: LiveStack, request: pytest.FixtureRequest, poll_timeout: float
) -> None:
    """The "View Online" link is the url; the referral block is cleaned out of the text the summary came from."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    address = authed.get("/me").json()["ingest_address"]
    _allow_fixture(live_stack, "morning_brew")

    with _replay(request, "ingest_morning_brew"):
        assert _deliver(live_stack, raw=_fixture("morning_brew"), to=address).status_code == 202
        pulled = _poll_until_ready(authed, timeout=poll_timeout)

    source = pulled["rows"]["sources"][0]
    assert (source["sender"], source["title"]) == ("Morning Brew", "☕ Putting it to a vote")
    assert source["url"] == MORNING_BREW_URL
    assert [call.step for call in _llm_calls(live_stack)] == ["clean_text", "analyze"]

    # `/sources/{id}/text` serves the current, cleaned text.
    text = authed.get(f"/sources/{source['id']}/text").json()["text"]
    assert "**Mission control:**" in text
    assert "Your referral count" not in text


def test_a_chosen_address_delivers_to_its_user(live_stack: LiveStack) -> None:
    """After `archie-set-ingest-address`, mail to `News+tag@` (case- and +tag-insensitive) lands on that user only."""
    authed = live_stack.authed(live_stack.sign_in(apple_sub="owner", email="Owner@Example.com"))
    other = live_stack.authed(live_stack.sign_in(apple_sub="other", email="other@example.com"))
    engine = session.engine_for(live_stack.database_url)
    with sqlalchemy.orm.Session(engine) as db:
        ingest_address.set_ingest_address(db, email="owner@example.com", address="news")
    engine.dispose()

    response = _deliver(live_stack, raw=_fixture("substack_bytebytego"), to=f"News+tag@{INGEST_DOMAIN}")

    assert response.status_code == 202
    assert authed.get("/me").json()["ingest_address"] == f"news@{INGEST_DOMAIN}"
    assert len(authed.get("/sync/pull", params={"since": 0}).json()["rows"]["sources"]) == 1
    assert other.get("/sync/pull", params={"since": 0}).json()["rows"]["sources"] == []


def test_a_tldr_signup_email_is_a_ready_confirmation_with_no_jobs_and_is_never_briefed(
    live_stack: LiveStack,
) -> None:
    """A confirmation keeps its capture and its link, is ready at once, queues nothing and stays out of the brief."""
    authed = live_stack.authed(live_stack.sign_in(is_whitelisted=True))
    address = authed.get("/me").json()["ingest_address"]
    ordinary = _ordinary_newsletter(message_id="ordinary@example.com")
    _allow(live_stack, address="writer@example.com")

    assert _deliver(live_stack, raw=_fixture("tldr_confirm"), to=address).status_code == 202
    assert _deliver(live_stack, raw=ordinary, to=address).status_code == 202
    ordinary_row = next(row for row in _source_rows(live_stack) if row.newsletter_message_id == "ordinary@example.com")
    _mark_ready(live_stack, source_id=ordinary_row.id)

    confirmation = next(row for row in _source_rows(live_stack) if row.confirm_url is not None)
    assert confirmation.confirm_url == "https://example.com/confirm-signup"
    assert (confirmation.processing, confirmation.processing_error) == ("ready", None)
    assert (confirmation.kind, confirmation.state, confirmation.title) == (
        "newsletter",
        "inbox",
        "TLDR - Confirm your signup",
    )
    [capture] = _query(
        live_stack, sqlalchemy.select(models.SourceCapture).where(models.SourceCapture.source_id == confirmation.id)
    )
    assert capture.text.strip()
    # Nobody decided on TLDR, yet the confirmation shows at once: it is not pending and writes no sender.
    assert confirmation.sender_pending is False
    assert (confirmation.sender_address, confirmation.sender) == ("dan@tldrnewsletter.com", "TLDR")
    recorded = _query(live_stack, sqlalchemy.select(models.NewsletterSenderIdentifier))
    assert {(row.kind, row.value) for row in recorded} == {("domain", "example.com")}
    # "Open the full email" reads the capture, since a confirmation has no text artifact.
    full_text = authed.get(f"/sources/{confirmation.id}/text")
    assert full_text.status_code == 200
    assert full_text.json()["text"].strip()
    # Only the ordinary newsletter queued fetch_content.
    jobs = _query(live_stack, sqlalchemy.select(models.Job))
    assert {job.payload[pipeline.SOURCE_ID_KEY] for job in jobs} == {str(ordinary_row.id)}

    covered = _query_with(live_stack, lambda db: briefs.covered_newsletters(db, user_id=confirmation.user_id))
    assert [source.id for source in covered] == [ordinary_row.id]

    pulled = authed.get("/sync/pull", params={"since": 0}).json()["rows"]["sources"]
    assert {row["id"]: row["confirm_url"] for row in pulled} == {
        str(confirmation.id): "https://example.com/confirm-signup",
        str(ordinary_row.id): None,
    }


def test_a_gmail_forwarding_confirmation_is_stored_with_its_vf_link_and_no_jobs(live_stack: LiveStack) -> None:
    """Gmail's mail is a plain-text confirmation; the `vf-` link is kept, the `uf-` cancel link is not."""
    address = _ingest_address(live_stack)

    assert _deliver(live_stack, raw=_fixture("gmail_forwarding"), to=address).status_code == 202

    [source] = _source_rows(live_stack)
    assert source.confirm_url == "https://mail-settings.google.com/mail/vf-example"
    assert (source.processing, source.processing_error) == ("ready", None)
    assert _query(live_stack, sqlalchemy.select(models.Job)) == []


def test_an_email_from_an_unknown_sender_waits_pending_with_its_capture_and_costs_nothing(
    live_stack: LiveStack,
) -> None:
    """Stored and readable, ready (so nothing shows Processing), no jobs, out of the brief, pulled as pending."""
    authed = live_stack.authed(live_stack.sign_in())
    address = authed.get("/me").json()["ingest_address"]
    unreadable = email.message.EmailMessage()
    unreadable["From"] = "Pic Writer <pics@example.com>"
    unreadable["Subject"] = "Just a picture"
    unreadable["Message-ID"] = "<pic@example.com>"
    unreadable.set_content(b"\x89PNG\r\n", maintype="image", subtype="png", filename="photo.png")

    assert _deliver(live_stack, raw=_ordinary_newsletter(message_id="a@example.com"), to=address).status_code == 202
    assert _deliver(live_stack, raw=unreadable.as_bytes(), to=address).status_code == 202

    readable, picture = sorted(_source_rows(live_stack), key=lambda row: row.newsletter_message_id or "")
    assert (readable.sender_pending, readable.processing, readable.processing_error) == (True, "ready", None)
    assert (readable.sender, readable.sender_address) == ("Writer Name", "writer@example.com")
    assert _query(
        live_stack, sqlalchemy.select(models.SourceCapture).where(models.SourceCapture.source_id == readable.id)
    )
    # An unreadable email from an unknown sender is not an error yet either.
    assert (picture.sender_pending, picture.processing, picture.processing_error) == (True, "ready", None)
    assert _query(live_stack, sqlalchemy.select(models.Job)) == []
    assert _query_with(live_stack, lambda db: briefs.covered_newsletters(db, user_id=readable.user_id)) == []
    # "Open the full email" works for a pending source, which has no text artifact.
    assert authed.get(f"/sources/{readable.id}/text").json()["text"].strip() == "Just a short plain note."

    pulled = {row["id"]: row for row in authed.get("/sync/pull", params={"since": 0}).json()["rows"]["sources"]}
    assert pulled[str(readable.id)]["sender_pending"] is True
    assert pulled[str(readable.id)]["sender_address"] == "writer@example.com"
    assert "list_id" not in pulled[str(readable.id)]


def test_an_email_from_an_allowed_sender_is_processed_as_before_and_keeps_its_address_and_list_id(
    live_stack: LiveStack,
) -> None:
    """Allowed mail queues fetch_content, is not pending, and stores the identifiers for later decisions."""
    address = _ingest_address(live_stack)
    _allow(live_stack, address="writer@example.com")
    raw = _built_email(
        from_header="Writer Name <Writer@Example.com>", message_id="a@example.com", list_id="<Issues.Example.Invalid>"
    )

    assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    [source] = _source_rows(live_stack)
    assert (source.sender_pending, source.processing) == (False, "pending")
    assert (source.sender_address, source.list_id) == ("writer@example.com", "issues.example.invalid")
    [job] = _query(live_stack, sqlalchemy.select(models.Job))
    assert (job.kind, job.payload[pipeline.SOURCE_ID_KEY]) == ("fetch_content", str(source.id))


def test_an_allowed_sender_with_images_queues_one_single_attempt_load_images_job(live_stack: LiveStack) -> None:
    """The https images, unique and in order, go to the user's one load_images job, beside fetch_content."""
    address = _ingest_address(live_stack)
    _allow(live_stack, address="writer@example.com")

    raw = _newsletter_with_images(message_id="img@example.com")

    assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    [source] = _source_rows(live_stack)
    [job] = _load_images_jobs(live_stack)
    assert job.payload == {
        "urls": [
            "https://pixel.example/open/abc123.gif",
            "https://cdn.example/hero.png",
            "https://insecure.example/x.gif",
        ]
    }
    assert (job.max_attempts, job.user_id) == (1, source.user_id)
    kinds = sorted(row.kind for row in _query(live_stack, sqlalchemy.select(models.Job)))
    assert kinds == ["fetch_content", "load_images"]


def test_an_allowed_email_with_images_but_no_readable_text_still_queues_load_images_alone(
    live_stack: LiveStack,
) -> None:
    """Unreadable allowed mail fails its source and queues no fetch_content, yet the sender still sees an open."""
    address = _ingest_address(live_stack)
    _allow(live_stack, address="writer@example.com")
    raw = _newsletter_with_images(message_id="unreadable@example.com", readable=False)

    assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    [source] = _source_rows(live_stack)
    assert (source.processing, source.processing_error) == ("failed", models.UNREADABLE_EMAIL_ERROR)
    [job] = _query(live_stack, sqlalchemy.select(models.Job))
    assert (job.kind, job.payload["urls"][0]) == ("load_images", "https://pixel.example/open/abc123.gif")


def test_an_allowed_email_without_images_queues_no_load_images_job(live_stack: LiveStack) -> None:
    """Nothing to load, nothing queued: only fetch_content."""
    address = _ingest_address(live_stack)
    _allow(live_stack, address="writer@example.com")

    assert _deliver(live_stack, raw=_ordinary_newsletter(message_id="plain@example.com"), to=address).status_code == 202

    assert _load_images_jobs(live_stack) == []
    [job] = _query(live_stack, sqlalchemy.select(models.Job))
    assert job.kind == "fetch_content"


def test_pending_and_blocked_senders_never_get_their_images_loaded(live_stack: LiveStack) -> None:
    """A sender nobody decided on, and a blocked one, must not learn the address is live."""
    address = _ingest_address(live_stack)
    _decide(live_stack, address="spammer@blocked.example.net", status=models.SenderStatus.BLOCKED)
    blocked = _newsletter_with_images(message_id="blocked@example.com", sender="spammer@blocked.example.net")

    pending = _newsletter_with_images(message_id="pending@example.com")

    assert _deliver(live_stack, raw=pending, to=address).status_code == 202
    assert _deliver(live_stack, raw=blocked, to=address).status_code == 202

    [pending_source] = _source_rows(live_stack)
    assert pending_source.sender_pending is True
    assert _query(live_stack, sqlalchemy.select(models.Job)) == []


def test_a_signup_confirmation_with_images_never_gets_them_loaded(live_stack: LiveStack) -> None:
    """A confirmation from an allowed sender is shown at once and queues nothing, images included."""
    address = _ingest_address(live_stack)
    _allow(live_stack, address="writer@example.com")
    raw = _newsletter_with_images(
        message_id="confirm@example.com",
        subject="Please confirm your subscription",
        extra_html='<a href="https://example.com/c">Confirm email</a>',
    )

    assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    [source] = _source_rows(live_stack)
    assert source.confirm_url == "https://example.com/c"
    assert _query(live_stack, sqlalchemy.select(models.Job)) == []


def test_an_email_from_a_blocked_sender_is_accepted_and_dropped(live_stack: LiveStack) -> None:
    """A blocked sender costs nothing and shows nothing; its mail is acknowledged so Cloudflare doesn't retry."""
    address = _ingest_address(live_stack)
    _decide(live_stack, address="writer@example.com", status=models.SenderStatus.BLOCKED)

    response = _deliver(live_stack, raw=_ordinary_newsletter(message_id="a@example.com"), to=address)

    assert response.status_code == 202
    assert _source_rows(live_stack) == []
    assert _query(live_stack, sqlalchemy.select(models.Job)) == []


def test_an_email_with_no_sender_identifiers_is_accepted_and_dropped(live_stack: LiveStack) -> None:
    """With no From there is nothing to decide on, so it can't be shown for approval either."""
    address = _ingest_address(live_stack)
    message = email.message.EmailMessage()
    message["Subject"] = "Who sent this"
    message["Message-ID"] = "<anonymous@example.com>"
    message.set_content("Just a short plain note.")

    response = _deliver(live_stack, raw=message.as_bytes(), to=address)

    assert response.status_code == 202
    assert _source_rows(live_stack) == []


def test_a_sibling_domain_passes_by_display_name_and_by_list_id(live_stack: LiveStack) -> None:
    """Matching is lenient: any one identifier is enough, and an email sharing none of them is still unknown."""
    address = _ingest_address(live_stack)
    mb = email_message_for(FIXTURE_DIR / "morning_brew.eml")
    _allow(live_stack, address=mb.sender_address, name=mb.sender, list_id="<newsletter.example.invalid>")

    by_name = _built_email(from_header="Morning Brew <crew@brew-mail.example>", message_id="name@example.com")
    by_list_id = _built_email(
        from_header="Someone Else <x@other.example>",
        message_id="list@example.com",
        list_id="<newsletter.example.invalid>",
    )
    stranger = _built_email(from_header="Someone Else <x@other.example>", message_id="stranger@example.com")
    for raw in (by_name, by_list_id, stranger):
        assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    pending_by_message_id = {row.newsletter_message_id: row.sender_pending for row in _source_rows(live_stack)}
    assert pending_by_message_id == {"name@example.com": False, "list@example.com": False, "stranger@example.com": True}


def test_allowing_a_substack_sender_allows_only_its_own_address(live_stack: LiveStack) -> None:
    """ByteByteGo's address, List-Id and name pass; another Substack publication stays unknown."""
    address = _ingest_address(live_stack)
    bytebytego = email_message_for(FIXTURE_DIR / "substack_bytebytego.eml")
    _allow(live_stack, address=bytebytego.sender_address, name=bytebytego.sender, list_id=bytebytego.list_id)

    same_address = _built_email(from_header="BBG <bytebytego@substack.com>", message_id="same@example.com")
    other = _built_email(
        from_header="Other Writer <other@substack.com>", message_id="other@example.com", list_id="<other.substack.com>"
    )
    for raw in (same_address, other):
        assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    pending_by_message_id = {row.newsletter_message_id: row.sender_pending for row in _source_rows(live_stack)}
    assert pending_by_message_id == {"same@example.com": False, "other@example.com": True}
    # The bare platform domain was never recorded.
    recorded = _query(live_stack, sqlalchemy.select(models.NewsletterSenderIdentifier))
    assert {(row.kind, row.value) for row in recorded} == {
        ("address", "bytebytego@substack.com"),
        ("list_id", "bytebytego.substack.com"),
        ("name", "bytebytego"),
    }


def test_allowed_beats_blocked_when_identifiers_disagree(live_stack: LiveStack) -> None:
    """One blocked and one allowed identifier on the same email: when in doubt, process it."""
    address = _ingest_address(live_stack)
    _decide(live_stack, address="a@blocked-sender-example.com", status=models.SenderStatus.BLOCKED)
    _decide(live_stack, address=None, name="Friendly Name", status=models.SenderStatus.ALLOWED)

    raw = _built_email(from_header="Friendly Name <a@blocked-sender-example.com>", message_id="mixed@example.com")
    assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    [source] = _source_rows(live_stack)
    assert (source.sender_pending, source.processing) == (False, "pending")


def test_an_address_too_long_for_its_column_is_not_truncated_into_a_trusted_domain(live_stack: LiveStack) -> None:
    """A prefix of the From address that ends in an allowed domain must not pass: the whole address is what counts."""
    address = _ingest_address(live_stack)
    _allow(live_stack, address="crew@morningbrew.com")
    padding = "a" * (senders.MAX_ADDRESS_LENGTH - len("@morningbrew.com"))
    from_header = f'"Someone" <{padding}@morningbrew.com.attacker.example>'

    raw = _built_email(from_header=from_header, message_id="long@example.com")
    assert _deliver(live_stack, raw=raw, to=address).status_code == 202

    [source] = _source_rows(live_stack)
    assert (source.sender_pending, source.sender_address) == (True, None)
    assert _query(live_stack, sqlalchemy.select(models.Job)) == []


def email_message_for(path: pathlib.Path) -> email_message.ParsedEmail:
    """The fixture parsed as ingest does, for the identifiers a test allows."""
    return email_message.parse(path.read_bytes())


def _built_email(*, from_header: str, message_id: str, list_id: str | None = None) -> bytes:
    message = email.message.EmailMessage()
    message["From"] = from_header
    message["Subject"] = "An issue"
    message["Message-ID"] = f"<{message_id}>"
    if list_id:
        message["List-Id"] = list_id
    message.set_content("Just a short plain note.")
    return message.as_bytes()


def _allow_fixture(live_stack: LiveStack, name: str) -> None:
    parsed = email_message_for(FIXTURE_DIR / f"{name}.eml")
    _allow(live_stack, address=parsed.sender_address, name=parsed.sender, list_id=parsed.list_id)


def _allow(live_stack: LiveStack, *, address: str | None, name: str | None = None, list_id: str | None = None) -> None:
    _decide(live_stack, address=address, name=name, list_id=list_id, status=models.SenderStatus.ALLOWED)


def _decide(
    live_stack: LiveStack,
    *,
    address: str | None,
    status: models.SenderStatus,
    name: str | None = None,
    list_id: str | None = None,
) -> None:
    """Record a decision for the test user (the only one), as the phone's Allow or Block would."""
    identifiers = senders.identifiers_for(address=address, list_id=list_id, name=name)

    def run(db: sqlalchemy.orm.Session) -> None:
        user_id = db.scalars(sqlalchemy.select(models.User.id)).one()
        changes.lock_user_writes(db, user_id)
        senders.record(db, user_id=user_id, identifiers=identifiers, status=status, label=name or address or "")
        db.commit()

    _query_with(live_stack, run)


def _newsletter_with_images(
    *,
    message_id: str,
    subject: str = "An issue with pictures",
    readable: bool = True,
    sender: str = "writer@example.com",
    extra_html: str = "",
) -> bytes:
    """An HTML newsletter holding two https images, a repeat and an http one (kept as https), plus `extra_html`."""
    message = email.message.EmailMessage()
    message["From"] = f"Writer Name <{sender}>"
    message["Subject"] = subject
    message["Message-ID"] = f"<{message_id}>"
    message.set_content("Just a short plain note." if readable else "")
    message.add_alternative(
        '<html><body><p>Hello</p><img src="https://pixel.example/open/abc123.gif">'
        '<img src="https://cdn.example/hero.png"><img src="https://pixel.example/open/abc123.gif">'
        '<img src="http://insecure.example/x.gif">' + extra_html + "</body></html>",
        subtype="html",
    )
    return message.as_bytes()


def _load_images_jobs(live_stack: LiveStack) -> list[models.Job]:
    return [job for job in _query(live_stack, sqlalchemy.select(models.Job)) if job.kind == "load_images"]


def _ordinary_newsletter(*, message_id: str) -> bytes:
    message = email.message.EmailMessage()
    message["From"] = "Writer Name <writer@example.com>"
    message["Subject"] = "An ordinary issue"
    message["Message-ID"] = f"<{message_id}>"
    message.set_content("Just a short plain note.")
    return message.as_bytes()


def _mark_ready(live_stack: LiveStack, *, source_id: Any) -> None:
    """Stand in for the worker finishing a source, so the test needs no model call."""
    engine = session.engine_for(live_stack.database_url)
    try:
        with sqlalchemy.orm.Session(engine) as db:
            db.execute(
                sqlalchemy.update(models.Source)
                .where(models.Source.id == source_id)
                .values(processing=models.ProcessingStatus.READY.value)
            )
            db.commit()
    finally:
        engine.dispose()


def _query_with(live_stack: LiveStack, run: Callable[[sqlalchemy.orm.Session], T]) -> T:
    engine = session.engine_for(live_stack.database_url)
    try:
        with sqlalchemy.orm.Session(engine) as db:
            return run(db)
    finally:
        engine.dispose()


def _fixture(name: str) -> bytes:
    return (FIXTURE_DIR / f"{name}.eml").read_bytes()


def _ingest_address(live_stack: LiveStack) -> str:
    authed = live_stack.authed(live_stack.sign_in())
    return authed.get("/me").json()["ingest_address"]


def _deliver(live_stack: LiveStack, *, raw: bytes, to: str, secret: str = INGEST_SECRET) -> httpx.Response:
    headers = {"x-ingest-to": to, "x-ingest-from": "sender@example.com", "content-type": "message/rfc822"}
    if secret:
        headers["x-ingest-secret"] = secret
    return live_stack.client.post("/ingest/email", content=raw, headers=headers)


def _replay(request: pytest.FixtureRequest, cassette: str) -> Any:
    recorder = recording.vcr_for(request, cassette_dir=CASSETTE_DIR)
    # The test's own calls to the live API must reach it; only the worker's outside calls are replayed.
    recorder.ignore_localhost = True
    return recorder.use_cassette(f"{cassette}.yaml", allow_playback_repeats=True)


def _poll_until_ready(authed: httpx.Client, *, timeout: float) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while True:
        pulled = authed.get("/sync/pull", params={"since": 0}).json()
        sources = pulled["rows"]["sources"]
        if sources and sources[0]["processing"] == "ready":
            return pulled
        if time.monotonic() > deadline:
            raise TimeoutError(f"newsletter was not ready within {timeout}s: {sources}")
        time.sleep(POLL_INTERVAL_SECONDS)


def _source_rows(live_stack: LiveStack) -> list[models.Source]:
    return _query(live_stack, sqlalchemy.select(models.Source))


def _llm_calls(live_stack: LiveStack) -> list[models.LlmCall]:
    return _query(live_stack, sqlalchemy.select(models.LlmCall).order_by(models.LlmCall.id))


def _query(live_stack: LiveStack, statement: Any) -> list[Any]:
    engine = session.engine_for(live_stack.database_url)
    try:
        with sqlalchemy.orm.Session(engine) as db:
            return list(db.scalars(statement))
    finally:
        engine.dispose()
