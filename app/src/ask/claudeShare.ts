/**
 * A chat had in Claude, shared as a `claude.ai/share/<id>` link, read into the shape `POST /ask/imports` takes.
 *
 * The share page loads the chat from `/api/chat_snapshots/<id>` as JSON: `snapshot_name` and `chat_messages`, each with
 * a `sender` ("human" or "assistant") and `content` blocks, of which only `text` blocks are the chat's words (thinking,
 * tool calls and their results, images and attachments are left out). Some messages carry their words only in a flat
 * `text` field instead. Ask chats take turns from a question to an answer, so turns from the same side are joined, an
 * opening answer is dropped, and so is a last question Claude never answered.
 */

export type ImportedRole = "user" | "assistant";
export type ImportedMessage = { role: ImportedRole; text: string };
export type ImportedChat = {
  title: string | null;
  messages: ImportedMessage[];
};

// The server's limits: more messages than this keeps the latest ones, and a longer message is cut.
export const MAX_IMPORTED_MESSAGES = 400;
export const MAX_IMPORTED_MESSAGE_LENGTH = 200_000;

const SHARE_LINK =
  /https?:\/\/(?:www\.)?claude\.ai\/share\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const SENDER_ROLES: Record<string, ImportedRole> = {
  human: "user",
  assistant: "assistant",
};

/** The share id of the first Claude share link in `text`, lowercased; null when there is none. */
export function claudeShareId(text: string): string | null {
  return text.match(SHARE_LINK)?.[1]?.toLowerCase() ?? null;
}

export function claudeSharePageUrl(shareId: string): string {
  return `https://claude.ai/share/${shareId}`;
}

/** The address the share page itself reads the chat from; same-origin, so it is fetched from inside that page. */
export function claudeSnapshotPath(shareId: string): string {
  return `/api/chat_snapshots/${shareId}?rendering_mode=messages&render_all_tools=true`;
}

/** The chat in a snapshot, as question-answer turns; null when it holds no answered question. */
export function chatFromSnapshot(raw: unknown): ImportedChat | null {
  if (!isRecord(raw) || !Array.isArray(raw.chat_messages)) return null;

  const turns: ImportedMessage[] = [];
  for (const entry of raw.chat_messages) {
    const message = messageOf(entry);
    if (!message) continue;
    const previous = turns.at(-1);
    if (previous?.role === message.role) {
      previous.text = `${previous.text}\n\n${message.text}`;
    } else if (previous || message.role === "user") {
      turns.push(message);
    }
  }
  if (turns.at(-1)?.role === "user") turns.pop();

  // Keeps the latest turns, still starting with a question: the length stays even, so the cut lands on a pair.
  const kept = turns
    .slice(-MAX_IMPORTED_MESSAGES)
    .map((turn) => ({ ...turn, text: cut(turn.text) }));
  if (kept.length < 2) return null;

  const title =
    typeof raw.snapshot_name === "string" && raw.snapshot_name.trim()
      ? raw.snapshot_name.trim()
      : null;
  return { title, messages: kept };
}

function messageOf(entry: unknown): ImportedMessage | null {
  if (!isRecord(entry) || typeof entry.sender !== "string") return null;
  const role = SENDER_ROLES[entry.sender];
  if (!role) return null;

  const blocks = Array.isArray(entry.content) ? entry.content : [];
  const fromBlocks = blocks
    .filter(
      (block): block is { type: "text"; text: string } =>
        isRecord(block) && block.type === "text",
    )
    .map((block) => (typeof block.text === "string" ? block.text.trim() : ""))
    .filter(Boolean)
    .join("\n\n");
  const text =
    fromBlocks || (typeof entry.text === "string" ? entry.text.trim() : "");
  return text ? { role, text } : null;
}

// Counts code points, as the server's limit does, so an emoji at the boundary is dropped whole instead of halved.
function cut(text: string): string {
  if (text.length <= MAX_IMPORTED_MESSAGE_LENGTH) return text;
  return Array.from(text).slice(0, MAX_IMPORTED_MESSAGE_LENGTH).join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
