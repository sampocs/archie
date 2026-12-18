"""Turn a raw RFC 822 email into the few fields a newsletter source needs.

The message is outside input: it is parsed as data, its HTML is reduced to markdown by trafilatura (headings and
paragraphs kept), and nothing in it is ever executed. No link is followed: a signup confirmation (a newsletter's
"confirm your signup" mail, or Gmail's forwarding confirmation) is recognised here and its link is kept in
`confirm_url`, only stored, never fetched. The one thing loaded is each `<img>` URL, listed in `image_urls`: for a
newsletter from an allowed sender the worker loads them once, discarding the bytes, because senders count an image
load as an open and stop mailing a subscription that never opens (see `archie_worker.handlers.load_images`).
"""

from __future__ import annotations

import email
import email.message
import email.policy
import email.utils
import hashlib
import html.parser
import re
from dataclasses import dataclass

import lxml.etree
import lxml.html
import trafilatura
from archie_db import senders

MAX_TEXT_LENGTH = 400_000
MIN_HTML_WORDS = 50
# A table row this short (all cells together) is a line of figures, like a market ticker, not page layout.
MAX_JOINED_ROW_WORDS = 12
_CELL_SEPARATOR = " · "
_ROW_JOIN_BLOCKERS = frozenset({"h1", "h2", "h3", "h4", "h5", "h6", "style", "script"})

_WEB_URL_IN_LIST_POST = re.compile(r"<(https://[^>\s]+)>")
_WEB_URL_IN_BODY = re.compile(r"View this post on the web at (https://\S+)")
# The text of a newsletter's "open the web version" link, compared lower-cased with whitespace collapsed.
_WEB_VERSION_LINK_TEXTS = frozenset(
    {"view online", "view in browser", "view in your browser", "read online", "view this email in your browser"}
)
# The text of a signup-confirmation link, compared the same way.
_CONFIRM_LINK_TEXTS = frozenset(
    {
        "confirm signup",
        "confirm sign up",
        "confirm your signup",
        "confirm subscription",
        "confirm your subscription",
        "confirm my subscription",
        "confirm your email",
        "confirm email",
        "confirm email address",
        "confirm your email address",
        "verify email",
        "verify your email",
        "verify email address",
        "verify your email address",
        "yes, subscribe me",
        "yes, subscribe me to this list",
        "activate",
        "activate account",
        "activate your account",
        "activate subscription",
        "activate your subscription",
    }
)
# A regular issue can carry a stray "Confirm subscription" link, so the subject has to say it too (lower-cased).
_CONFIRM_SUBJECT_WORDS = ("confirm", "verify", "activate")
MAX_IMAGE_URLS = 40
MAX_IMAGE_URL_LENGTH = 2048
MAX_CONFIRM_URL_LENGTH = 2048  # the width of the `Source.confirm_url` column
_GMAIL_FORWARDING_SENDER = "forwarding-noreply@google.com"
_GMAIL_FORWARDING_SUBJECT = "Forwarding Confirmation"
# The `vf-` link confirms; the `uf-` link next to it cancels and is never taken.
_GMAIL_CONFIRM_URL = re.compile(r"https://mail-settings\.google\.com/mail/vf-[^\s<>\"]+")
_HTTPS_PREFIX = "https://"
_HTTP_PREFIX = "http://"
_ANCHOR_TAG = "a"
_HREF_ATTRIBUTE = "href"
_IMAGE_TAG = "img"
_SRC_ATTRIBUTE = "src"
_MESSAGE_ID_FALLBACK_PREFIX = "sha256:"
MAX_MESSAGE_ID_LENGTH = 998  # the width of the `Source.newsletter_message_id` column


@dataclass(frozen=True)
class ParsedEmail:
    """What the ingest endpoint reads from an email."""

    subject: str | None
    sender: str | None
    # The From address and the List-Id header's id, both lower-cased: what the sender allowlist matches on.
    sender_address: str | None
    list_id: str | None
    message_id: str
    web_url: str | None
    text: str
    # Set when this is a signup confirmation: the https link that confirms it (see `_confirm_url`).
    confirm_url: str | None
    # Every http(s) `<img src>` of the HTML part as https, de-duplicated, in document order, capped (see `_image_urls`).
    image_urls: list[str]


def parse(raw: bytes) -> ParsedEmail:
    """Parse `raw` into a `ParsedEmail`; never raises on a malformed message, it just yields less."""
    message = email.message_from_bytes(raw, policy=email.policy.default)
    plain = _body_text(message, subtype="plain")
    html = _body_text(message, subtype="html")

    subject = _header_text(message, "Subject")

    return ParsedEmail(
        subject=subject,
        sender=_sender(message),
        sender_address=_sender_address(message),
        list_id=senders.normalize_list_id(_header_text(message, "List-Id")),
        message_id=_message_id(message, raw=raw),
        web_url=_web_url(message, plain=plain, html=html),
        text=_without_nul(_readable_text(html=html, plain=plain)[:MAX_TEXT_LENGTH]),
        confirm_url=_confirm_url(message, subject=subject, plain=plain, html=html),
        image_urls=_image_urls(html),
    )


def local_part(recipient: str) -> str:
    """The lower-cased text before `@`, without a `+tag` suffix."""
    return recipient.partition("@")[0].partition("+")[0].strip().lower()


def _without_nul(value: str) -> str:
    # Postgres text can't hold NUL, and outside mail can contain anything.
    return value.replace("\x00", "")


def _header_text(message: email.message.Message, name: str) -> str | None:
    value = message[name]
    if value is None:
        return None
    text = _without_nul(str(value)).strip()
    return text or None


def _sender(message: email.message.Message) -> str | None:
    """The From display name, else its bare address."""
    from_header = _header_text(message, "From")
    if from_header is None:
        return None

    display_name, address = email.utils.parseaddr(from_header)
    return display_name.strip() or address or from_header


def _sender_address(message: email.message.Message) -> str | None:
    """The From address, lower-cased."""
    _, address = email.utils.parseaddr(_header_text(message, "From") or "")
    return address.strip().lower() or None


def _message_id(message: email.message.Message, *, raw: bytes) -> str:
    """The Message-ID without angle brackets; a hash of the bytes when absent or unstorable, so redelivery dedupes."""
    # Read the raw header: _header_text would strip a NUL, and an id that had one is not trusted.
    message_id = str(message["Message-ID"] or "").strip("<> ")
    if message_id and len(message_id) <= MAX_MESSAGE_ID_LENGTH and "\x00" not in message_id:
        return message_id
    return _MESSAGE_ID_FALLBACK_PREFIX + hashlib.sha256(raw).hexdigest()


def _web_url(message: email.message.Message, *, plain: str, html: str) -> str | None:
    """The post's page on the web, from the first of these that has one.

    The List-Post URL, then Substack's "View this post on the web" line, then an HTML link reading "View Online" or
    the like (https only).
    """
    list_post = _WEB_URL_IN_LIST_POST.search(_header_text(message, "List-Post") or "")
    if list_post:
        return list_post.group(1)

    in_body = _WEB_URL_IN_BODY.search(plain)
    if in_body:
        return in_body.group(1)
    return _web_version_link(html) if html else None


def _confirm_url(message: email.message.Message, *, subject: str | None, plain: str, html: str) -> str | None:
    """The link that confirms a signup, when this email is a confirmation request; None for any other email.

    Gmail's forwarding confirmation is recognised by its sender and subject; any other email needs a confirmation
    link in its HTML and a subject that says confirm, verify or activate.
    """
    if subject is None:
        return None

    _, from_address = email.utils.parseaddr(_header_text(message, "From") or "")
    if from_address.lower() == _GMAIL_FORWARDING_SENDER and _GMAIL_FORWARDING_SUBJECT in subject:
        gmail_link = _GMAIL_CONFIRM_URL.search(plain)
        return _confirm_link_within_limit(gmail_link.group(0) if gmail_link else None)

    if html and any(word in subject.lower() for word in _CONFIRM_SUBJECT_WORDS):
        return _confirm_link_within_limit(_first_link(html, link_texts=_CONFIRM_LINK_TEXTS))
    return None


def _confirm_link_within_limit(url: str | None) -> str | None:
    return url if url and len(url) <= MAX_CONFIRM_URL_LENGTH else None


def _web_version_link(html_text: str) -> str | None:
    """The https target of the first link whose text names the web version."""
    return _first_link(html_text, link_texts=_WEB_VERSION_LINK_TEXTS)


def _first_link(html_text: str, *, link_texts: frozenset[str]) -> str | None:
    finder = _LinkFinder(link_texts=link_texts)
    finder.feed(html_text)
    finder.close()
    return finder.url


class _LinkFinder(html.parser.HTMLParser):
    """Collects each link's text and keeps the first https one whose text is one of `link_texts`."""

    def __init__(self, *, link_texts: frozenset[str]) -> None:
        super().__init__()
        self.url: str | None = None
        self._link_texts = link_texts
        self._href: str | None = None
        self._text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != _ANCHOR_TAG:
            return
        self._href = dict(attrs).get(_HREF_ATTRIBUTE)
        self._text = []

    def handle_data(self, data: str) -> None:
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag != _ANCHOR_TAG or self._href is None:
            return

        link_text = " ".join("".join(self._text).split()).lower()
        href = self._href.strip()
        if self.url is None and link_text in self._link_texts and href.startswith(_HTTPS_PREFIX):
            self.url = href
        self._href = None


def _image_urls(html_text: str) -> list[str]:
    """The web image sources worth loading, as https: stripped, unique, at most `MAX_IMAGE_URL_LENGTH` long, and the
    first `MAX_IMAGE_URLS` of them."""
    finder = _ImageFinder()
    finder.feed(html_text)
    finder.close()
    return finder.urls


class _ImageFinder(html.parser.HTMLParser):
    """Collects each `<img>`'s http(s) `src`, as https, in document order, without repeats, up to `MAX_IMAGE_URLS`."""

    def __init__(self) -> None:
        super().__init__()
        self.urls: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != _IMAGE_TAG or len(self.urls) >= MAX_IMAGE_URLS:
            return

        source = _as_https((dict(attrs).get(_SRC_ATTRIBUTE) or "").strip())
        # Relative, data and cid sources load nothing from the sender, so they are skipped.
        if source.startswith(_HTTPS_PREFIX) and len(source) <= MAX_IMAGE_URL_LENGTH and source not in self.urls:
            self.urls.append(source)


def _as_https(source: str) -> str:
    """`source` with an `http://` scheme upgraded to https, as browsers upgrade mixed content.

    Some senders' open pixels are plain http (TLDR's, on an Amazon SES tracking domain), and the worker only fetches
    https. TLDR's tracking host answers the same path over https (checked 2026-12-18); a host that doesn't is
    logged as a miss.
    """
    if source[: len(_HTTP_PREFIX)].lower() == _HTTP_PREFIX:
        return _HTTPS_PREFIX + source[len(_HTTP_PREFIX) :]
    return source


def _body_text(message: email.message.Message, *, subtype: str) -> str:
    """The first text part of `subtype`, decoded; empty when there is none or it can't be decoded."""
    assert isinstance(message, email.message.EmailMessage)
    part = message.get_body(preferencelist=(subtype,))
    if part is None:
        return ""
    try:
        return str(part.get_content())
    except (LookupError, UnicodeDecodeError):
        # An unknown or wrong charset in outside mail only costs this part, not the whole message.
        return ""


def _readable_text(*, html: str, plain: str) -> str:
    """The HTML reduced to markdown when that yields a real article, else the plain part."""
    extracted = (
        trafilatura.extract(_with_short_rows_joined(html), output_format="markdown", include_comments=False)
        if html.strip()
        else None
    )
    if extracted and len(extracted.split()) >= MIN_HTML_WORDS:
        return extracted.strip()
    return plain.strip()


def _with_short_rows_joined(html: str) -> str:
    """The HTML with each short multi-cell table row turned into one cell, so its figures read as one line.

    Email layouts are tables, and trafilatura gives every cell its own paragraph, which turns a market ticker into
    one number per line. Rows are visited innermost first, so a row holding a nested table sees its flattened text.
    """
    try:
        root = lxml.html.document_fromstring(html)
    except (lxml.etree.ParserError, ValueError):
        # No elements at all, or an XML encoding declaration lxml refuses in a str: trafilatura copes on its own.
        return html
    for row in reversed(list(root.iter("tr"))):
        _join_short_row(row)
    return lxml.html.tostring(root, encoding="unicode")


def _join_short_row(row: lxml.html.HtmlElement) -> None:
    """Replace `row`'s cells with one paragraph of their texts when there are at least two and they are short."""
    # Headings would lose their markdown, and style or script text isn't text at all.
    if any(element.tag in _ROW_JOIN_BLOCKERS for element in row.iter()):
        return

    texts = [" ".join(cell.text_content().split()) for cell in row if cell.tag in ("td", "th")]
    filled = [text for text in texts if text]
    joined = _CELL_SEPARATOR.join(filled)
    if len(filled) < 2 or len(joined.split()) > MAX_JOINED_ROW_WORDS:
        return

    for child in list(row):
        row.remove(child)
    cell = lxml.html.Element("td")
    paragraph = lxml.html.Element("p")
    paragraph.text = joined
    cell.append(paragraph)
    row.append(cell)
