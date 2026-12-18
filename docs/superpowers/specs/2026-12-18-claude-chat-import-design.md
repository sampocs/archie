# Claude chat import: design

## Why

Make cards (`2026-11-09-chat-cards-design.md`) works only on chats started in Ask. The owner often has the
conversation in Claude instead, and wants to bring it into Archie and make cards from it the same way, as if it had
been had in Archie.

## What the owner sees

- **In Claude**, Share on a chat makes a public snapshot link (`https://claude.ai/share/<uuid>`). Sending it to Archie
  from the share sheet shows **Chat from Claude** with one button, **Import into Ask** (no save options), which opens
  Archie. Pasting the link into Add does the same: the save options give way to **Import into Ask**.
- **The import screen** (`archie://ask/import?share=<uuid>`, title "Import chat") shows the thinking row,
  "Reading the chat from Claude…" then "Saving it to Ask…", and opens the new chat once the pull brings it (or after
  8 s, and it fills in). Failures read as a line with **Try again**: the link is no longer shared, the chat had nothing
  answered, Claude or Archie couldn't be reached, or the owner is signed out.
- **The chat** is an ordinary Ask chat under Claude's title: the owner's messages as questions, Claude's replies as
  answers (unlabelled, no citations), Make cards at the end. Make cards, Update cards, Save and follow-up questions
  behave exactly as in any chat; Archie's model reads Claude's replies as its own earlier answers. A Chat item made
  from it shows the transcript with "Archie" as the speaker, like any chat.

## Decisions

- **The phone reads the chat, not the server.** Claude's share page loads the chat as JSON from
  `/api/chat_snapshots/<uuid>?rendering_mode=messages`. A server request (the cloud, Railway) gets Cloudflare's
  "Just a moment" 403; a real browser loads the page. So a hidden `react-native-webview` opens the share page and,
  after each load, the page fetches its own snapshot (same origin, Cloudflare's clearance included) and posts the body
  back. A 403/429/503 is Cloudflare still checking and is skipped until the next load; 404/410 means unshared; 30 s
  without an answer is unreachable. The web view is incognito, with Safari's user-agent suffix.
- **Imported in the app, not the share extension.** The extension only opens the host app at the import route: a
  web view of claude.ai is heavy for an extension, and the app is where the chat opens.
- **Only the words.** `text` content blocks, joined with blank lines (a message's flat `text` when it has none).
  Thinking, tool calls and results (artifacts included), images and attachments are left out. Turns from the same side
  are joined, an opening reply and an unanswered last question are dropped, and past 400 messages the latest are
  kept, so the chat alternates from a question to an answer as every Ask chat does. Each message is cut to 200,000
  characters.
- **A plain Ask chat, no new columns.** No migration: nothing marks a chat as imported, and importing the same link
  twice makes two chats (re-sharing after continuing in Claude gives an updated copy). The chat keeps Claude's title
  (cut to 60 characters, "Chat from Claude" when none) and is never queued for `name_chat`.
- **Anyone signed in may import**; it calls no model. Make cards in it still needs Ask (whitelisted).

## Server

`POST /ask/imports` (`archie_api/ask/import_routes.py`) `{conversation_id, title, messages: [{role, text}]}`:
2–400 messages alternating user/assistant from a question to an answer, each 1–200,000 characters and not blank
(422 otherwise). Under the user write lock: 409 if the id is already a chat; else the conversation and its messages
in one transaction, each message `complete`, created 1 ms after the one before (so order survives one transaction's
`now()`), an answer's `segments` one `background` segment without citations, a question's null. Returns
`{conversation_id, title, message_count}` with 201. The phone pulls the chat like any other.

## App

- `src/ask/claudeShare.ts`: `claudeShareId`, the share and snapshot addresses, `chatFromSnapshot` (the rules above).
- `src/ask/ClaudeChatReader.tsx`: the hidden web view.
- `src/app/ask/import.tsx`: the import screen; `importClaudeChat` in `src/ask/api.ts`.
- `ShareSheet.tsx` and `add.tsx`: a Claude share link shows Import into Ask.
- New native dependency `react-native-webview` (SDK 58's 14.0.1): needs a new build.

## Testing

- Python e2e `test_chat_import_e2e.py`: pulled in order with the right segments, the next question's history holds
  the imported turns, title tidying, refusals for chats that don't alternate, 409 on a reused id.
- Jest `claudeShare.test.ts`: link matching and snapshot parsing.
- Maestro `claude_import.yaml` (`CLAUDE_SHARE_URL=… make maestro-claude-import`): paste the link into Add, import, land
  in the chat with Make cards. Reads claude.ai live; spends nothing on models. The share sheet path is checked by hand.
