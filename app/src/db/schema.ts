import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const sources = sqliteTable("sources", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  title: text("title"),
  kind: text("kind").notNull(),
  state: text("state").notNull(),
  intent: text("intent").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  syncError: text("sync_error"),
  // Server-derived pipeline status (pending, processing, ready, failed, unsupported).
  processing: text("processing").notNull().default("pending"),
  processingError: text("processing_error"),
  reaction: text("reaction"),
  note: text("note"),
  mergedIntoId: text("merged_into_id"),
  // Newsletter sender (display name or address); null for other kinds.
  sender: text("sender"),
  // Filing, artwork and reading state (M4). `queuePosition`: lower is higher in the queue.
  domain: text("domain"),
  topicId: text("topic_id"),
  imageUrl: text("image_url"),
  queuePosition: real("queue_position"),
  readAt: text("read_at"),
  snoozedUntil: text("snoozed_until"),
  primerOpenedAt: text("primer_opened_at"),
  // The source's primer as its own queue entry: same position space as `queuePosition`; null = not queued.
  primerQueuePosition: real("primer_queue_position"),
  primerSnoozedUntil: text("primer_snoozed_until"),
  newsletterKind: text("newsletter_kind"),
  cardsOff: integer("cards_off").notNull().default(0),
  // When the user starred it; null = not starred. Favorites sort newest star first.
  favoritedAt: text("favorited_at"),
  // When an article or episode came out; null when unknown and for newsletters (sent and saved the same day).
  publishedAt: text("published_at"),
  // How long the full text is: its words and, for an episode or video, its running time. Null until the text is read.
  wordCount: integer("word_count"),
  durationSeconds: integer("duration_seconds"),
  // The link a signup-confirmation email asks the owner to open; null for every other source.
  confirmUrl: text("confirm_url"),
  // A Bear note's Markdown body, and when it was last edited in Bear; null for every other source.
  noteMarkdown: text("note_markdown"),
  noteEditedAt: text("note_edited_at"),
  // When the user refreshed the note (re-imported it from Bear), and whether that came from the queue; null = never.
  refreshedAt: text("refreshed_at"),
  refreshedFromQueue: integer("refreshed_from_queue").notNull().default(0),
  // When the user skipped a refresh prompt for the note; null = never.
  refreshSkippedAt: text("refresh_skipped_at"),
  // The sender's address (lower-cased) when the server saw one; null for other kinds and older newsletters.
  senderAddress: text("sender_address"),
  // A newsletter from a sender the owner hasn't allowed yet: stored and unread until Allow or Block.
  senderPending: integer("sender_pending", { mode: "boolean" }).notNull().default(false),
  // A chat item (kind chat): the Ask chat it was saved from; null for other kinds, and once that chat is deleted.
  chatConversationId: text("chat_conversation_id"),
  // A book's author(s) as one display string; null for other kinds and when the lookup found none.
  author: text("author"),
});

export const artifacts = sqliteTable("artifacts", {
  id: text("id").primaryKey(),
  sourceId: text("source_id").notNull(),
  kind: text("kind").notNull(),
  version: integer("version").notNull(),
  // JSON-encoded content object.
  content: text("content").notNull(),
  isCurrent: integer("is_current").notNull(),
  createdAt: text("created_at").notNull(),
  // Who made this version: archie, chat_edit or restore (see the versions sheet).
  origin: text("origin").notNull().default("archie"),
  // An Ask edit's one-line description.
  instruction: text("instruction"),
});

export const cards = sqliteTable("cards", {
  id: text("id").primaryKey(),
  // Exactly one origin is set: a source (its summary's cards, or foundation cards from its primer), a topic primer
  // (foundation cards), a take (take cards) or an Ask chat (chat cards). Later origins add their
  // own column; see review/eligibility.ts.
  sourceId: text("source_id"),
  topicPrimerId: text("topic_primer_id"),
  takeId: text("take_id"),
  // Which version of the take the card was written from.
  takeVersionId: text("take_version_id"),
  kind: text("kind").notNull(),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  // 0-5 bullet lines (usually 0-3) shown after answering and never graded, joined by "\n"; "" when none.
  detail: text("detail").notNull().default(""),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
  // FSRS state; the phone schedules and the server stores what it last sent.
  fsrsState: text("fsrs_state").notNull().default("new"),
  stability: real("stability"),
  difficulty: real("difficulty"),
  dueAt: text("due_at"),
  lastReviewAt: text("last_review_at"),
  reps: integer("reps").notNull().default(0),
  lapses: integer("lapses").notNull().default(0),
  // A card made from an Ask answer: the chat and the answer it came from.
  conversationId: text("conversation_id"),
  messageId: text("message_id"),
  // The current version; card_versions holds the history once the card has changed.
  version: integer("version").notNull().default(1),
  // Not reviewable before this (an imported book's cards are released over a few weeks); null = at once.
  availableAt: text("available_at"),
});

export const topics = sqliteTable("topics", {
  id: text("id").primaryKey(),
  domain: text("domain").notNull(),
  name: text("name").notNull(),
  // starter | archie | user
  origin: text("origin").notNull(),
  removedAt: text("removed_at"),
  mergedIntoId: text("merged_into_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  // Phone only (a pull never writes it): when this phone asked for a primer, so the topic page can say it's coming.
  primerRequestedAt: text("primer_requested_at"),
});

export const topicPrimers = sqliteTable("topic_primers", {
  id: text("id").primaryKey(),
  topicId: text("topic_id").notNull(),
  version: integer("version").notNull(),
  isCurrent: integer("is_current").notNull(),
  // JSON-encoded { markdown }.
  content: text("content").notNull(),
  openedAt: text("opened_at"),
  snoozedUntil: text("snoozed_until"),
  createdAt: text("created_at").notNull(),
  origin: text("origin").notNull().default("archie"),
  instruction: text("instruction"),
});

export const outbox = sqliteTable("outbox", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  // JSON-encoded action payload.
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull(),
  // "held": a delete waiting out its Undo; it isn't sent until released (db/heldDelete.ts).
  status: text("status", { enum: ["pending", "held", "rejected"] }).notNull(),
  error: text("error"),
});

export const syncState = sqliteTable("sync_state", {
  // Always 1: a single-row table.
  id: integer("id").primaryKey(),
  position: integer("position").notNull(),
  lastPushFailed: integer("last_push_failed").notNull(),
  // Epoch ms of the last successful pull; null until the first one. The problems banner reads it to tell a server that
  // has gone unreachable.
  lastServerContactAt: integer("last_server_contact_at"),
});

// The rolling newsletter brief (M5): the open one and recently finished ones, as the server sends them.
export const briefs = sqliteTable("briefs", {
  id: text("id").primaryKey(),
  // open | done
  status: text("status").notNull(),
  // JSON-encoded { domains, also, essays }; null while the first version is being written.
  content: text("content"),
  // JSON-encoded array of the newsletter ids the content covers.
  sourceIds: text("source_ids").notNull(),
  since: text("since"),
  version: integer("version").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  doneAt: text("done_at"),
});

// The phone's own review log; reviews are pushed but never pulled. "I actually knew it" reads the replaced
// review's stateBefore from here.
export const reviews = sqliteTable("reviews", {
  id: text("id").primaryKey(),
  cardId: text("card_id").notNull(),
  grade: text("grade").notNull(),
  gradedBy: text("graded_by").notNull(),
  answer: text("answer"),
  missing: text("missing"),
  wasDue: integer("was_due").notNull(),
  reviewedAt: text("reviewed_at").notNull(),
  // JSON-encoded FsrsFields (review/types.ts).
  stateBefore: text("state_before").notNull(),
  stateAfter: text("state_after").notNull(),
  replacesReviewId: text("replaces_review_id"),
});

// Phone only, one row (id 1) once the user changes anything; absent means the defaults.
export const reviewSettings = sqliteTable("review_settings", {
  id: integer("id").primaryKey(),
  reminderEnabled: integer("reminder_enabled").notNull(),
  // Minutes after local midnight.
  reminderMinutes: integer("reminder_minutes").notNull(),
  // Cards per day; 0 is Off. NULL (a row saved before the cap existed) reads as the default.
  dailyLimit: integer("daily_limit"),
});

// Newsletter senders the owner has decided on; only the server makes the rows (Allow / Block on a source), the phone
// reads them for Settings → Blocked senders and flips a row's status on Unblock.
export const newsletterSenders = sqliteTable("newsletter_senders", {
  id: text("id").primaryKey(),
  // What the phone shows: the display name, else the address or domain.
  label: text("label").notNull(),
  // allowed | blocked
  status: text("status").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  changeSeq: integer("change_seq").notNull(),
});

// Collections (their own Library tab): just-for-fun scrapbooks. Their posts live in their own table and are never sources,
// so no library, search, Today or review query can see them.
export const collections = sqliteTable("collections", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  // Tile order; a new collection goes at the end.
  position: real("position").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
});

export const collectionItems = sqliteTable("collection_items", {
  id: text("id").primaryKey(),
  collectionId: text("collection_id").notNull(),
  url: text("url").notNull(),
  // x | youtube | link; "link" until the server classifies it.
  kind: text("kind").notNull(),
  // The preview the server fetches once: caption or title, who posted it, thumbnail, a video's length.
  title: text("title"),
  author: text("author"),
  imageUrl: text("image_url"),
  durationSeconds: integer("duration_seconds"),
  note: text("note"),
  // pending | ready | failed
  metadataStatus: text("metadata_status").notNull().default("pending"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
});

// Takes (Library → Takes): what the owner thinks, a claim (the title) and their reasons (the body). Only the body is
// versioned; the counterpoint and facts are Archie's, about the version shown.
export const takes = sqliteTable("takes", {
  id: text("id").primaryKey(),
  // No longer shown: an opinion and a talking point are the same thing to the owner.
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  // The take_versions.version the take page shows.
  currentVersion: integer("current_version").notNull(),
  counterpoint: text("counterpoint"),
  // JSON-encoded `[{ side, fact, source, url }]` (see takes/facts.ts).
  facts: text("facts").notNull().default("[]"),
  // checking | ready | failed; null when no look-up was started.
  factsStatus: text("facts_status"),
  // JSON-encoded ids of the sources whose chats fed the take, oldest first.
  sourceIds: text("source_ids").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
});

export const takeVersions = sqliteTable("take_versions", {
  id: text("id").primaryKey(),
  takeId: text("take_id").notNull(),
  version: integer("version").notNull(),
  // What the take page shows (markdown); null while Clean it up runs.
  body: text("body"),
  // What the owner typed or dictated.
  rawBody: text("raw_body").notNull(),
  cleaned: integer("cleaned").notNull(),
  // Clean it up gave up: body holds the raw text and the page offers Try again.
  cleanFailed: integer("clean_failed").notNull().default(0),
  createdAt: text("created_at").notNull(),
  // owner for a save in the editor; chat_edit and restore otherwise.
  origin: text("origin").notNull().default("owner"),
});

// Saved Ask chats, written by the server and pulled; the phone only deletes one (an outbox action).
export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  aboutKind: text("about_kind"),
  aboutSourceId: text("about_source_id"),
  aboutTopicPrimerId: text("about_topic_primer_id"),
  aboutTakeId: text("about_take_id"),
  aboutCardId: text("about_card_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  role: text("role").notNull(),
  text: text("text").notNull(),
  // An answer's segments as JSON (`AnswerSegment[]`); a question's are null or its Keep ticks (`storedChoice`).
  segments: text("segments"),
  webSearch: integer("web_search").notNull().default(0),
  status: text("status").notNull(),
  createdAt: text("created_at").notNull(),
});

// A card's earlier questions and answers; the server writes versions 1 and 2 on a card's first change.
export const cardVersions = sqliteTable("card_versions", {
  id: text("id").primaryKey(),
  cardId: text("card_id").notNull(),
  version: integer("version").notNull(),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  detail: text("detail").notNull().default(""),
  origin: text("origin").notNull(),
  instruction: text("instruction"),
  createdAt: text("created_at").notNull(),
});

// Edits Ask proposed in a chat. The phone applies, undoes or discards one through the edit routes, never the outbox.
export const editProposals = sqliteTable("edit_proposals", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  targetKind: text("target_kind").notNull(),
  targetId: text("target_id").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  baseVersion: integer("base_version").notNull(),
  // JSON-encoded content in its edit shape (see edits/content.ts).
  before: text("before").notNull(),
  after: text("after").notNull(),
  status: text("status").notNull(),
  appliedVersion: integer("applied_version"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Card sets Ask proposed in a chat (a cheat sheet and cards). The phone saves or discards one through the card-set
// routes, never the outbox.
export const cardSetProposals = sqliteTable("card_set_proposals", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  title: text("title").notNull(),
  // Markdown; it becomes the chat item's primer on Save.
  cheatSheet: text("cheat_sheet").notNull(),
  // JSON-encoded `[{ kind, question, answer }]`.
  cards: text("cards").notNull(),
  // JSON-encoded `[{ title, reasons, counterpoint, flag, ticked, adds_to }]`.
  takes: text("takes").notNull().default("[]"),
  // proposed | saved | replaced | discarded
  status: text("status").notNull(),
  savedSourceId: text("saved_source_id"),
  // JSON-encoded indices of the cards Save kept; null until saved.
  kept: text("kept"),
  // Likewise for the takes.
  keptTakes: text("kept_takes"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Card changes Ask proposed in a chat: several rows (edited, new or removed cards) on one item, applied and undone as
// one. The phone applies, undoes or discards one through the card-changes routes, never the outbox.
export const cardChangeProposals = sqliteTable("card_change_proposals", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  // source | take | topic_primer; a topic's item id is the topic primer current when proposed.
  itemKind: text("item_kind").notNull(),
  itemId: text("item_id").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  // JSON-encoded rows: `[{ change, card_id, kind, question, answer, detail, before, base_version }]`.
  changes: text("changes").notNull(),
  // proposed | applied | undone | discarded | replaced | stale
  status: text("status").notNull(),
  // JSON-encoded indices of the rows Apply kept; null until applied.
  kept: text("kept"),
  // JSON-encoded `[{ index, card_id, version }]`: what Apply wrote; null until applied.
  applied: text("applied"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Items whose cards the owner wants but couldn't make yet (offline, or just added as Finished and still being
// summarized); Today's banner offers to finish them in a chat. Local to this phone: never synced, never touched by a pull.
export const waitingNoteCards = sqliteTable("waiting_note_cards", {
  sourceId: text("source_id").primaryKey(),
  waitingAt: text("waiting_at").notNull(),
});

// Failed pages this phone has already tried to read itself (see `src/reader/`), so each is read once until the owner
// taps Retry. Local to this phone: never synced, never touched by a pull.
export const pageReads = sqliteTable("page_reads", {
  sourceId: text("source_id").primaryKey(),
  readAt: text("read_at").notNull(),
});
