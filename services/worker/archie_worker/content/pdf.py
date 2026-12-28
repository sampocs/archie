"""PDF text: reading the pages' words out of a fetched PDF, and finding it a title."""

from __future__ import annotations

import pathlib
import re
import urllib.parse

import pypdfium2

from archie_worker import content

_SIGNATURE = b"%PDF-"

# PDFium's marks for a hyphen that only splits a word across two lines (whole-page text, then text by area).
_SPLIT_WORD = re.compile(r"[\ufffe\x02](?:\r?\n)?")
_PAGE_NUMBER_LINE = re.compile(r"\n\s*\d{1,4}\s*\Z")
# Titles that writing tools fill in by themselves: "Microsoft Word - draft3.docx", "untitled", "report_final.indd".
_TOOL_TITLE = re.compile(r"^(microsoft \w+ - .*|untitled.*|about:blank|\S+\.\w{2,5})$", re.IGNORECASE)

_MIN_TITLE_LENGTH = 4
_MAX_TITLE_LINES = 4
# Lines of one heading differ a little in height, since each is measured from its own letters.
_SAME_SIZE_SHARE = 0.8


def is_pdf(body: bytes | bytearray) -> bool:
    """Whether a downloaded body is a PDF, by its first bytes: file hosts often send a wrong or generic type."""
    return body.startswith(_SIGNATURE)


def extract(*, body: bytes, url: str) -> content.ExtractedText | None:
    """The PDF's text and title, or None when it can't be opened (damaged, cut off or locked with a password).

    A scanned PDF opens but has no words, so its text is empty.
    """
    try:
        document = pypdfium2.PdfDocument(body)
    except pypdfium2.PdfiumError:
        return None

    try:
        return content.ExtractedText(title=_title(document, url=url), text=_text(document))
    except pypdfium2.PdfiumError:
        # A page inside an otherwise readable file is damaged.
        return None
    finally:
        document.close()


def _text(document: pypdfium2.PdfDocument) -> str:
    """The pages' text, blank line between pages, read only until the length cap."""
    pages: list[str] = []
    length = 0
    for page in document:
        page_text = _SPLIT_WORD.sub("", page.get_textpage().get_text_range()).replace("\r\n", "\n")
        page_text = _PAGE_NUMBER_LINE.sub("", page_text).strip()
        pages.append(page_text)

        length += len(page_text)
        if length >= content.MAX_TEXT_LENGTH:
            break

    return "\n\n".join(page_text for page_text in pages if page_text)[: content.MAX_TEXT_LENGTH]


def _title(document: pypdfium2.PdfDocument, *, url: str) -> str | None:
    """The title the PDF carries, else the largest text on its first page, else its file name."""
    own_title = document.get_metadata_dict().get("Title", "").strip()
    if own_title and not _TOOL_TITLE.match(own_title):
        return own_title

    file_name = pathlib.PurePosixPath(urllib.parse.unquote(urllib.parse.urlsplit(url).path)).stem
    return _largest_text(document) or file_name or None


def _largest_text(document: pypdfium2.PdfDocument) -> str | None:
    """The first page's tallest line, with the lines of the same size right after it."""
    if len(document) == 0:
        return None

    text_page = document[0].get_textpage()
    lines: list[tuple[float, str]] = []
    for index in range(text_page.count_rects()):
        left, bottom, right, top = text_page.get_rect(index)
        text = _SPLIT_WORD.sub("", text_page.get_text_bounded(left, bottom, right, top)).strip()
        # Taller than wide is text set sideways (arXiv's margin stamp) or a single decorative letter.
        if len(text) >= _MIN_TITLE_LENGTH and right - left > top - bottom:
            lines.append((top - bottom, text))
    if not lines:
        return None

    tallest = max(height for height, _ in lines)
    start = next(index for index, (height, _) in enumerate(lines) if height == tallest)
    title_lines: list[str] = []
    for height, text in lines[start : start + _MAX_TITLE_LINES]:
        if height < tallest * _SAME_SIZE_SHARE:
            break
        title_lines.append(text)
    return " ".join(title_lines)
