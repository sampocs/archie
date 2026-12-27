/** Which failed pages the phone reads itself, and what counts as having read one. Pure; see `PageReaderRoot`. */

// The worker's `FailureReason.TEXT_MISSING` (services/worker/archie_worker/errors.py), word for word: the server was
// turned away by the page or found too little text on it.
export const PAGE_UNREADABLE_ERROR = "Couldn't read this page. Share it from Safari to capture it.";
// The server's own minimum for an article: a shorter read would only fail there again.
export const MIN_PAGE_WORDS = 50;
// The server rejects longer values (see `archie_api/sync/capture.py`).
const MAX_TEXT_CHARS = 400_000;
const MAX_TITLE_CHARS = 500;

// What a site shows a browser it is still checking, or has turned away, instead of the page.
const CHECK_TITLES = /^(just a moment|attention required|access denied|are you a robot|security check|verify)/i;
const SIGN_IN_PATHS = /\/(log-?in|sign-?in|sign-?up|register)(\/|$)/i;

type FailedSource = {
  id: string;
  url: string;
  kind: string;
  processing: string;
  processingError: string | null;
  deletedAt: string | null;
};

export type PageCapture = { title: string | null; text: string };

/** Whether the server couldn't read this source's page, so the phone should. */
export function needsPageRead(source: Omit<FailedSource, "id" | "url">): boolean {
  return (
    source.kind === "article" &&
    source.processing === "failed" &&
    source.processingError === PAGE_UNREADABLE_ERROR &&
    source.deletedAt === null
  );
}

/** The next page to read: the first the server couldn't, that this phone hasn't tried yet. */
export function nextPageToRead<T extends FailedSource>(sources: T[], tried: ReadonlySet<string>): T | null {
  return sources.find((source) => needsPageRead(source) && !tried.has(source.id)) ?? null;
}

/** The page's title and text from the reader script's message; null when it isn't the article itself. */
export function captureFromMessage(data: string): PageCapture | null {
  const message = parseMessage(data);
  if (!message) return null;

  const { path, title, text } = message;
  if (CHECK_TITLES.test(title.trim()) || SIGN_IN_PATHS.test(path)) return null;
  if (wordCount(text) < MIN_PAGE_WORDS) return null;
  return {
    title: Array.from(title.trim()).slice(0, MAX_TITLE_CHARS).join("") || null,
    text: text.slice(0, MAX_TEXT_CHARS),
  };
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function parseMessage(data: string): { path: string; title: string; text: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { path, title, text } = value as Record<string, unknown>;
  return typeof path === "string" && typeof title === "string" && typeof text === "string"
    ? { path, title, text }
    : null;
}
