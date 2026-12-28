import { randomUUID } from "expo-crypto";

import type { BookState } from "@/books/books";
import type { Intent, Reaction } from "@/capture/types";
import { wireState, type FsrsFields, type GradedBy, type ReviewGrade } from "@/review/types";
import { MAX_TAKE_BODY_LENGTH, MAX_TAKE_TITLE_LENGTH, saveMakesVersion } from "@/takes/takes";
import type { DomainName } from "@/topics/domains";
import { BOOK_KIND, READING_STATE } from "@/ui/sourceLabels";

import { and, eq, inArray, isNotNull, isNull, max, min, sql } from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";

import type { AppDb } from "./client";
import {
  defineAction,
  enqueue,
  refetch,
  refetchAndShowOnSource,
  showOnSource,
  undoByTarget,
  type EnqueueOptions,
  type Tx,
  type UndoRule,
} from "./outbox";
import * as schema from "./schema";

// Every action writes its optimistic row(s) and its outbox entry in one transaction: a local change without its
// outbox row would never sync, and an outbox row without the change would show stale state until the next pull.
// Queuing the entry asks for the sync, and each action's definition says how to undo it if the server refuses.

// What the owner decides about a newsletter sender.
export type SenderStatus = "allowed" | "blocked";
export type PrimerTarget = "source" | "topic_primer";
// What a snooze applies to: a source, a topic primer, or a source's queued primer.
export type SnoozeTarget = PrimerTarget | "source_primer";
// Which queue entry a move repositions: the source itself or its queued primer.
export type QueueTarget = "source" | "source_primer";
export type ChosenTopic = { domain: DomainName; name: string; origin: "starter" | "user" };
export type ReviewInput = {
  cardId: string;
  grade: ReviewGrade;
  gradedBy: GradedBy;
  answer: string | null;
  missing: string | null;
  wasDue: boolean;
  reviewedAt: Date;
  stateBefore: FsrsFields;
  stateAfter: FsrsFields;
  replacesReviewId?: string | null;
};

const STATE_BY_INTENT: Record<Intent, string> = { finished: "consumed", queue: "queued" };

// Values may be SQL expressions (e.g. keep an existing read time), as drizzle's `set` allows.
function updateSource(tx: Tx, sourceId: string, values: SQLiteUpdateSetSource<typeof schema.sources>): void {
  tx.update(schema.sources)
    .set({ ...values, updatedAt: new Date().toISOString() })
    .where(eq(schema.sources.id, sourceId))
    .run();
}

// Mirrors the server's rule: one above the current top, or 0 for an empty queue. Queued sources and queued
// primers share one position space.
function topQueuePosition(tx: Tx): number {
  const sourceTop = tx
    .select({ lowest: min(schema.sources.queuePosition) })
    .from(schema.sources)
    .where(and(eq(schema.sources.state, "queued"), isNull(schema.sources.deletedAt)))
    .get()?.lowest;
  const primerTop = tx
    .select({ lowest: min(schema.sources.primerQueuePosition) })
    .from(schema.sources)
    .where(and(isNotNull(schema.sources.primerQueuePosition), isNull(schema.sources.deletedAt)))
    .get()?.lowest;
  const tops = [sourceTop, primerTop].filter((top): top is number => top != null);
  return tops.length === 0 ? 0 : Math.min(...tops) - 1;
}

// Queueing a newsletter's primer also writes it when it has none and nothing is running, as the server does; the
// pulled status replaces the optimistic "processing".
function primerQueuedValues(tx: Tx, sourceId: string): SQLiteUpdateSetSource<typeof schema.sources> {
  const source = tx.select().from(schema.sources).where(eq(schema.sources.id, sourceId)).get();
  const values = { primerQueuePosition: topQueuePosition(tx), primerSnoozedUntil: null };
  if (source?.kind !== "newsletter" || source.processing === "pending" || source.processing === "processing") {
    return values;
  }
  return hasPrimer(tx, sourceId) ? values : { ...values, processing: "processing", processingError: null };
}

function hasPrimer(tx: Tx, sourceId: string): boolean {
  const primer = tx
    .select({ id: schema.artifacts.id })
    .from(schema.artifacts)
    .where(
      and(
        eq(schema.artifacts.sourceId, sourceId),
        eq(schema.artifacts.kind, "primer"),
        eq(schema.artifacts.isCurrent, 1),
      ),
    )
    .get();
  return primer !== undefined;
}

function topicDomain(tx: Tx, topicId: string): string | undefined {
  return tx.select().from(schema.topics).where(eq(schema.topics.id, topicId)).get()?.domain;
}

// Topic names are stored with their whitespace collapsed, as the server stores them.
function cleanTopicName(name: string): string {
  return name.split(/\s+/).filter(Boolean).join(" ");
}

const addSourceAction = defineAction("add_source", showOnSource);

export async function addSource(
  db: AppDb,
  input: { url: string; intent: Intent; reaction?: Reaction | null; note?: string | null; queuePrimer?: boolean },
): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();
  // The server accepts a queued primer only with the queued intent.
  const queuePrimer = input.intent === "queue" && Boolean(input.queuePrimer);

  db.transaction((tx) => {
    const top = topQueuePosition(tx);
    tx.insert(schema.sources)
      .values({
        id,
        url: input.url,
        kind: "link",
        state: STATE_BY_INTENT[input.intent],
        intent: input.intent,
        reaction: input.reaction ?? null,
        note: input.note || null,
        queuePosition: input.intent === "queue" ? top : null,
        // Optimistically just above the item, so it's read first; the pulled row has the server's position.
        primerQueuePosition: queuePrimer ? top - 1 : null,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    enqueue(tx, addSourceAction, {
      id,
      url: input.url,
      intent: input.intent,
      // Unset options are omitted from the wire payload, not sent as null.
      ...(input.reaction ? { reaction: input.reaction } : {}),
      ...(input.note ? { note: input.note } : {}),
      ...(queuePrimer ? { queue_primer: true } : {}),
    });
  });

  return id;
}

const addBookAction = defineAction("add_book", showOnSource);

/**
 * A book from the + sheet or the share sheet. Reading queues its primer (the server writes it and puts it at the top
 * of the queue; the book itself never is); Finished carries the owner's thoughts, which steer the refresher and cards.
 * The server dedupes by URL, so adding a book already being read as Finished finishes that one.
 */
export function addBook(
  db: AppDb,
  input: {
    url: string;
    title: string;
    author: string | null;
    imageUrl: string | null;
    state: BookState;
    note?: string | null;
  },
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  const reading = input.state === "reading";
  // The server takes thoughts only with a finished book.
  const note = reading ? null : input.note?.trim() || null;

  db.transaction((tx) => {
    tx.insert(schema.sources)
      .values({
        id,
        url: input.url,
        title: input.title,
        author: input.author,
        imageUrl: input.imageUrl,
        kind: BOOK_KIND,
        state: reading ? READING_STATE : "consumed",
        // Unused for books; the server stores "finished" for both states.
        intent: "finished",
        note,
        primerQueuePosition: reading ? topQueuePosition(tx) : null,
        // The primer or the refresher starts writing as soon as the action lands.
        processing: "processing",
        createdAt: now,
        updatedAt: now,
      })
      .run();

    enqueue(tx, addBookAction, {
      id,
      url: input.url,
      title: input.title,
      author: input.author,
      image_url: input.imageUrl,
      state: input.state,
      ...(note ? { note } : {}),
    });
  });

  return id;
}

const retrySourceAction = defineAction("retry_source", (tx, payload, reason) => {
  if (!payload.id) return;
  // The refused retry never started the pipeline, so take back the optimistic "processing".
  tx.update(schema.sources)
    .set({ syncError: reason, processing: "failed" })
    .where(eq(schema.sources.id, payload.id))
    .run();
});

// Optimistically shows "Processing" while the retry action syncs; the server's pulled status replaces it.
export async function retrySource(
  db: AppDb,
  sourceId: string,
  capture?: { title: string | null; text: string },
): Promise<void> {
  db.transaction((tx) => {
    tx.update(schema.sources)
      .set({ processing: "processing", processingError: null })
      .where(eq(schema.sources.id, sourceId))
      .run();
    enqueue(tx, retrySourceAction, { id: sourceId, ...(capture ? { capture } : {}) });
  });
}

const finishSourceAction = defineAction("finish_source", showOnSource);

export function finishSource(
  db: AppDb,
  input: { sourceId: string; reaction: Reaction | null; note: string | null; queuePrimer?: boolean },
): void {
  db.transaction((tx) => {
    const source = tx.select().from(schema.sources).where(eq(schema.sources.id, input.sourceId)).get();
    // A finished book gets its refresher written. Nothing else is processed again: cards come from a chat afterwards.
    const reanalyze = source?.kind === BOOK_KIND ? { processing: "processing", processingError: null } : {};
    updateSource(tx, input.sourceId, {
      state: "consumed",
      snoozedUntil: null,
      ...(input.reaction ? { reaction: input.reaction } : {}),
      ...(input.note ? { note: input.note } : {}),
      ...(input.queuePrimer ? primerQueuedValues(tx, input.sourceId) : {}),
      ...reanalyze,
    });
    enqueue(tx, finishSourceAction, {
      id: input.sourceId,
      ...(input.reaction ? { reaction: input.reaction } : {}),
      ...(input.note ? { note: input.note } : {}),
      ...(input.queuePrimer ? { queue_primer: true } : {}),
    });
  });
}

const queuePrimerAction = defineAction("queue_primer", refetchAndShowOnSource);

/** Puts the source's primer in the queue as its own entry (at the top), or takes it out. */
export function queuePrimer(db: AppDb, sourceId: string, queued: boolean): void {
  db.transaction((tx) => {
    const values = queued ? primerQueuedValues(tx, sourceId) : { primerQueuePosition: null };
    updateSource(tx, sourceId, values);
    enqueue(tx, queuePrimerAction, { id: sourceId, queued });
  });
}

/** "Mark as done" on a queued primer: it leaves the queue and counts as read. */
export function finishPrimer(db: AppDb, sourceId: string): void {
  db.transaction((tx) => {
    updateSource(tx, sourceId, { primerQueuePosition: null, primerOpenedAt: new Date().toISOString() });
    enqueue(tx, queuePrimerAction, { id: sourceId, queued: false });
    enqueue(tx, setPrimerOpenedAction, { target: "source", id: sourceId, opened: true });
  });
}

const requestPrimerAction = defineAction("request_primer", refetchAndShowOnSource);

/** A newsletter's primer, written on request; the button reads "Writing primer…" until it syncs. */
export function requestPrimer(db: AppDb, sourceId: string): void {
  db.transaction((tx) => {
    updateSource(tx, sourceId, { processing: "processing", processingError: null });
    enqueue(tx, requestPrimerAction, { id: sourceId });
  });
}

const returnToInboxAction = defineAction("return_to_inbox", refetchAndShowOnSource);

/** Off the queue without finishing or deleting it: the source waits in the inbox, where Add to queue brings it back. */
export function returnToInbox(db: AppDb, sourceId: string): void {
  db.transaction((tx) => {
    updateSource(tx, sourceId, { state: "inbox", queuePosition: null });
    enqueue(tx, returnToInboxAction, { id: sourceId });
  });
}

const setReadAction = defineAction("set_read", showOnSource);

export function setRead(db: AppDb, sourceId: string, read: boolean): void {
  db.transaction((tx) => {
    updateSource(tx, sourceId, { readAt: read ? new Date().toISOString() : null });
    enqueue(tx, setReadAction, { id: sourceId, read });
  });
}

const setPrimerOpenedAction = defineAction("set_primer_opened", undoByTarget);

export function setPrimerOpened(db: AppDb, target: PrimerTarget, id: string, opened: boolean): void {
  const openedAt = opened ? new Date().toISOString() : null;
  db.transaction((tx) => {
    if (target === "source") updateSource(tx, id, { primerOpenedAt: openedAt });
    else tx.update(schema.topicPrimers).set({ openedAt }).where(eq(schema.topicPrimers.id, id)).run();
    enqueue(tx, setPrimerOpenedAction, { target, id, opened });
  });
}

const snoozeAction = defineAction("snooze", undoByTarget);

export function snooze(db: AppDb, target: SnoozeTarget, id: string, until: Date | null): void {
  const snoozedUntil = until ? until.toISOString() : null;
  db.transaction((tx) => {
    if (target === "topic_primer") {
      tx.update(schema.topicPrimers).set({ snoozedUntil }).where(eq(schema.topicPrimers.id, id)).run();
    } else if (target === "source_primer") {
      const source = tx.select().from(schema.sources).where(eq(schema.sources.id, id)).get();
      // A snoozed queued primer comes back at the top of the queue, like a source.
      const queued = until && source?.primerQueuePosition != null;
      const position = queued ? { primerQueuePosition: topQueuePosition(tx) } : {};
      updateSource(tx, id, { primerSnoozedUntil: snoozedUntil, ...position });
    } else {
      const source = tx.select().from(schema.sources).where(eq(schema.sources.id, id)).get();
      // A snoozed queued item comes back at the top of the queue.
      const position = until && source?.state === "queued" ? { queuePosition: topQueuePosition(tx) } : {};
      updateSource(tx, id, { snoozedUntil, ...position });
    }
    enqueue(tx, snoozeAction, { target, id, until: snoozedUntil });
  });
}

const setQueuePositionAction = defineAction("set_queue_position", undoByTarget);

export function setQueuePosition(db: AppDb, sourceId: string, position: number, target: QueueTarget = "source"): void {
  db.transaction((tx) => {
    updateSource(tx, sourceId, target === "source" ? { queuePosition: position } : { primerQueuePosition: position });
    enqueue(tx, setQueuePositionAction, { id: sourceId, position, target });
  });
}

const goDeeperAction = defineAction("go_deeper", refetchAndShowOnSource);

export function goDeeper(db: AppDb, sourceId: string): void {
  const now = new Date().toISOString();
  db.transaction((tx) => {
    updateSource(tx, sourceId, {
      state: "consumed",
      processing: "processing",
      snoozedUntil: null,
      // The server's go_deeper turns cards back on, so the phone shows the same before the next pull.
      cardsOff: 0,
      readAt: sql`coalesce(${schema.sources.readAt}, ${now})`,
    });
    enqueue(tx, goDeeperAction, { id: sourceId });
  });
}

const readLaterAction = defineAction("read_later", showOnSource);

export function readLater(db: AppDb, sourceId: string): void {
  db.transaction((tx) => {
    updateSource(tx, sourceId, { state: "queued", snoozedUntil: null, queuePosition: topQueuePosition(tx) });
    enqueue(tx, readLaterAction, { id: sourceId });
  });
}

const deleteSourceAction = defineAction("delete_source", showOnSource);

/** Returns the outbox entry's id, as every delete that can be held for its Undo does (db/heldDelete.ts). */
export function deleteSource(db: AppDb, sourceId: string, options?: EnqueueOptions): string {
  return db.transaction((tx) => {
    updateSource(tx, sourceId, { deletedAt: new Date().toISOString() });
    return enqueue(tx, deleteSourceAction, { id: sourceId }, options);
  });
}

const sameSender = (first: string | null, second: string | null) =>
  Boolean(first?.trim()) && first?.trim().toLowerCase() === second?.trim().toLowerCase();

// Its payload names a source or a sender; the pull restores the pending sources and the sender alike.
const setSenderStatusAction = defineAction("set_sender_status", refetch);

/**
 * Allow or Block the sender of a newsletter waiting on that decision. Locally it takes effect on the tapped source and
 * on every other pending source from the same sender (same display name, ignoring case and padding, or same address),
 * so their cards go at once: Allow un-pends them and shows them processing, Block deletes them. The server applies the
 * same decision to every identifier it knows, and the next pull corrects whatever this missed.
 */
export function judgeSender(db: AppDb, sourceId: string, status: SenderStatus): void {
  db.transaction((tx) => {
    const tapped = tx.select().from(schema.sources).where(eq(schema.sources.id, sourceId)).get();
    const pending = tx
      .select()
      .from(schema.sources)
      .where(and(eq(schema.sources.senderPending, true), isNull(schema.sources.deletedAt)))
      .all();
    const affected = pending.filter(
      (source) =>
        source.id === sourceId ||
        (tapped !== undefined &&
          (sameSender(source.sender, tapped.sender) || sameSender(source.senderAddress, tapped.senderAddress))),
    );
    const effect: SQLiteUpdateSetSource<typeof schema.sources> =
      status === "allowed"
        ? { senderPending: false, processing: "pending" }
        : { deletedAt: new Date().toISOString() };
    for (const source of affected) updateSource(tx, source.id, effect);

    enqueue(tx, setSenderStatusAction, { source_id: sourceId, status });
  });
}

/** Unblock (or re-block) a sender from Settings. */
export function setSenderStatus(db: AppDb, senderId: string, status: SenderStatus): void {
  db.transaction((tx) => {
    tx.update(schema.newsletterSenders)
      .set({ status, updatedAt: new Date().toISOString() })
      .where(eq(schema.newsletterSenders.id, senderId))
      .run();
    enqueue(tx, setSenderStatusAction, { sender_id: senderId, status });
  });
}

// The server never created the topic, so its optimistic row would otherwise linger forever.
const addTopicAction = defineAction("add_topic", (tx, payload) => {
  if (payload.id) tx.delete(schema.topics).where(eq(schema.topics.id, payload.id)).run();
});

export function addTopic(db: AppDb, input: { domain: DomainName; name: string }): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  const name = cleanTopicName(input.name);
  db.transaction((tx) => {
    // The server writes a primer for every added topic, so the page can say it's coming right away.
    tx.insert(schema.topics)
      .values({
        id,
        domain: input.domain,
        name,
        origin: "user",
        createdAt: now,
        updatedAt: now,
        primerRequestedAt: now,
      })
      .run();
    enqueue(tx, addTopicAction, { id, domain: input.domain, name });
  });
  return id;
}

const renameTopicAction = defineAction("rename_topic", refetch);

export function renameTopic(db: AppDb, topicId: string, name: string): void {
  const cleaned = cleanTopicName(name);
  db.transaction((tx) => {
    tx.update(schema.topics)
      .set({ name: cleaned, updatedAt: new Date().toISOString() })
      .where(eq(schema.topics.id, topicId))
      .run();
    enqueue(tx, renameTopicAction, { id: topicId, name: cleaned });
  });
}

const mergeTopicAction = defineAction("merge_topic", refetch);

export function mergeTopic(db: AppDb, topicId: string, intoId: string): void {
  db.transaction((tx) => {
    const now = new Date().toISOString();
    const domain = topicDomain(tx, intoId);

    // An unknown target leaves the sources' domain as it was rather than blanking it.
    tx.update(schema.sources)
      .set({ topicId: intoId, updatedAt: now, ...(domain && { domain }) })
      .where(eq(schema.sources.topicId, topicId))
      .run();
    tx.update(schema.topics).set({ mergedIntoId: intoId, updatedAt: now }).where(eq(schema.topics.id, topicId)).run();
    enqueue(tx, mergeTopicAction, { id: topicId, into_id: intoId });
  });
}

const removeTopicAction = defineAction("remove_topic", refetch);

export function removeTopic(db: AppDb, topicId: string): void {
  db.transaction((tx) => {
    const now = new Date().toISOString();
    tx.update(schema.topics).set({ removedAt: now, updatedAt: now }).where(eq(schema.topics.id, topicId)).run();

    // The server re-files these; until then they show without a topic, never under the removed one.
    tx.update(schema.sources).set({ topicId: null, updatedAt: now }).where(eq(schema.sources.topicId, topicId)).run();
    enqueue(tx, removeTopicAction, { id: topicId });
  });
}

const restoreTopicAction = defineAction("restore_topic", refetch);

export function restoreTopic(db: AppDb, topicId: string): void {
  db.transaction((tx) => {
    tx.update(schema.topics).set({ removedAt: null, updatedAt: new Date().toISOString() }).where(eq(schema.topics.id, topicId)).run();
    enqueue(tx, restoreTopicAction, { id: topicId });
  });
}

const setSourceTopicAction = defineAction("set_source_topic", showOnSource);

export function setSourceTopic(db: AppDb, sourceId: string, topicId: string): void {
  db.transaction((tx) => {
    // An unknown topic keeps the source's existing domain.
    const domain = topicDomain(tx, topicId);
    updateSource(tx, sourceId, { topicId, ...(domain && { domain }) });
    enqueue(tx, setSourceTopicAction, { id: sourceId, topic_id: topicId });
  });
}

const requestTopicPrimerAction = defineAction("request_topic_primer", refetch);

export function requestTopicPrimer(db: AppDb, topicId: string): void {
  db.transaction((tx) => {
    tx.update(schema.topics)
      .set({ primerRequestedAt: new Date().toISOString() })
      .where(eq(schema.topics.id, topicId))
      .run();
    enqueue(tx, requestTopicPrimerAction, { id: topicId });
  });
}

// The server created none of these topics, so their optimistic rows would otherwise linger forever.
const chooseTopicsAction = defineAction("choose_topics", (tx, payload) => {
  const topicIds = (payload.topics ?? []).map((topic) => topic.id);
  tx.delete(schema.topics).where(inArray(schema.topics.id, topicIds)).run();
});

export function chooseTopics(db: AppDb, topics: ChosenTopic[]): void {
  const now = new Date().toISOString();
  const rows = topics.map((topic) => ({ ...topic, id: randomUUID() }));
  db.transaction((tx) => {
    for (const row of rows) {
      tx.insert(schema.topics)
        .values({
          id: row.id,
          domain: row.domain,
          name: row.name,
          origin: row.origin,
          createdAt: now,
          updatedAt: now,
          // The server writes primers only for topics the user typed in, not for starter picks.
          primerRequestedAt: row.origin === "user" ? now : null,
        })
        .run();
    }
    enqueue(tx, chooseTopicsAction, { topics: rows.map((row) => ({ id: row.id, domain: row.domain, name: row.name })) });
  });
}

const chooseEpisodeAction = defineAction("choose_episode", refetchAndShowOnSource);

export function chooseEpisode(db: AppDb, sourceId: string, guid: string): void {
  db.transaction((tx) => {
    updateSource(tx, sourceId, { processing: "processing", processingError: null });
    enqueue(tx, chooseEpisodeAction, { id: sourceId, guid });
  });
}

// Restores the brief and the newsletters it marked briefed.
const finishBriefAction = defineAction("finish_brief", refetch);

/**
 * "Mark as done" on the brief: it closes, and the newsletters it covers that are still in the inbox become briefed (queued
 * or finished ones are left alone, as the server does). It sends the newsletters this brief showed, so one that landed
 * while the owner was reading stays unbriefed and goes into the next brief.
 */
export function finishBrief(db: AppDb, briefId: string): void {
  db.transaction((tx) => {
    const brief = tx.select().from(schema.briefs).where(eq(schema.briefs.id, briefId)).get();
    if (!brief) return;
    const now = new Date().toISOString();

    tx.update(schema.briefs)
      .set({ status: "done", doneAt: now, updatedAt: now })
      .where(eq(schema.briefs.id, briefId))
      .run();

    const sourceIds = JSON.parse(brief.sourceIds) as string[];
    tx.update(schema.sources)
      .set({ state: "briefed", updatedAt: now })
      .where(and(inArray(schema.sources.id, sourceIds), eq(schema.sources.state, "inbox")))
      .run();
    enqueue(tx, finishBriefAction, { id: briefId, source_ids: sourceIds });
  });
}

const reviewCardAction = defineAction("review_card", refetch);

/** Logs a graded answer and schedules the card at once (offline too); the server keeps the latest review's state. */
export function reviewCard(db: AppDb, input: ReviewInput): string {
  const reviewId = randomUUID();
  const reviewedAt = input.reviewedAt.toISOString();
  db.transaction((tx) => {
    tx.insert(schema.reviews)
      .values({
        id: reviewId,
        cardId: input.cardId,
        grade: input.grade,
        gradedBy: input.gradedBy,
        answer: input.answer,
        missing: input.missing,
        wasDue: input.wasDue ? 1 : 0,
        reviewedAt,
        stateBefore: JSON.stringify(input.stateBefore),
        stateAfter: JSON.stringify(input.stateAfter),
        replacesReviewId: input.replacesReviewId ?? null,
      })
      .run();
    tx.update(schema.cards).set(input.stateAfter).where(eq(schema.cards.id, input.cardId)).run();
    enqueue(tx, reviewCardAction, {
      id: input.cardId,
      review_id: reviewId,
      grade: input.grade,
      graded_by: input.gradedBy,
      answer: input.answer,
      missing: input.missing,
      was_due: input.wasDue,
      reviewed_at: reviewedAt,
      state_before: wireState(input.stateBefore),
      state_after: wireState(input.stateAfter),
      replaces_review_id: input.replacesReviewId ?? null,
    });
  });
  return reviewId;
}

const dropCardAction = defineAction("drop_card", refetch);

/** Remove card: the card goes, and the server saves a "not this" preference. */
export function dropCard(db: AppDb, cardId: string, options?: EnqueueOptions): string {
  return db.transaction((tx) => {
    tx.update(schema.cards).set({ deletedAt: new Date().toISOString() }).where(eq(schema.cards.id, cardId)).run();
    return enqueue(tx, dropCardAction, { id: cardId }, options);
  });
}

const setCardsOffAction = defineAction("set_cards_off", refetchAndShowOnSource);

/** "Remove cards" retires the source's cards; turning cards back on only clears the flag, as the server does. */
export function setCardsOff(db: AppDb, sourceId: string, off: boolean): void {
  db.transaction((tx) => {
    if (off) {
      updateSource(tx, sourceId, { cardsOff: 1 });
      tx.update(schema.cards)
        .set({ deletedAt: new Date().toISOString() })
        .where(and(eq(schema.cards.sourceId, sourceId), isNull(schema.cards.deletedAt)))
        .run();
    } else {
      // The server only clears the flag (a refreshed note or finished book also gets its cards rewritten in the
      // background): nothing to show as processing. Any other item's cards come from a chat.
      updateSource(tx, sourceId, { cardsOff: 0 });
    }
    enqueue(tx, setCardsOffAction, { id: sourceId, off });
  });
}

const setFavoriteAction = defineAction("set_favorite", refetchAndShowOnSource);

/** Stars or unstars a source; starring again keeps the first star's time, as the server does. */
export function setFavorite(db: AppDb, sourceId: string, favorited: boolean): void {
  db.transaction((tx) => {
    const favoritedAt = favorited ? sql`coalesce(${schema.sources.favoritedAt}, ${new Date().toISOString()})` : null;
    updateSource(tx, sourceId, { favoritedAt });
    enqueue(tx, setFavoriteAction, { id: sourceId, favorited });
  });
}

const refreshNoteAction = defineAction("refresh_note", refetchAndShowOnSource);

/**
 * Marks a note refreshed from Bear (consuming it); `counted` says whether the refresh came from the queue, and
 * `makeCards` false means the owner makes its cards in an Ask chat rather than the server writing them.
 */
export function refreshNote(db: AppDb, sourceId: string, counted: boolean, makeCards: boolean): void {
  db.transaction((tx) => refreshNoteIn(tx, sourceId, counted, makeCards));
}

/** Refreshes a note and records it as waiting for its cards in one transaction (Make cards later). */
export function refreshNoteForLater(db: AppDb, sourceId: string, counted: boolean): void {
  db.transaction((tx) => {
    refreshNoteIn(tx, sourceId, counted, false);
    markNoteCardsWaiting(tx, sourceId);
  });
}

function refreshNoteIn(tx: Tx, sourceId: string, counted: boolean, makeCards: boolean): void {
  const at = new Date().toISOString();
  updateSource(tx, sourceId, { refreshedAt: at, refreshedFromQueue: counted ? 1 : 0, state: "consumed" });
  // make_cards false: the owner makes the cards in an Ask chat, so the server queues none.
  enqueue(tx, refreshNoteAction, { id: sourceId, counted, at, make_cards: makeCards });
}

/**
 * Records an item as waiting for its cards (Make cards tapped offline); Today's banner offers to finish it in a
 * chat. Local to this phone: no outbox entry. A second call keeps the first time.
 */
export function markNoteCardsWaiting(db: Pick<AppDb, "insert">, sourceId: string): void {
  db.insert(schema.waitingNoteCards)
    .values({ sourceId, waitingAt: new Date().toISOString() })
    .onConflictDoNothing()
    .run();
}

/** Takes a note off the waiting list (its chat was opened). Local only, like marking it. */
export function clearNoteCardsWaiting(db: AppDb, sourceId: string): void {
  db.delete(schema.waitingNoteCards).where(eq(schema.waitingNoteCards.sourceId, sourceId)).run();
}

const skipNoteAction = defineAction("skip_note", refetchAndShowOnSource);

/** Dismisses a note's refresh prompt without refreshing it. */
export function skipNote(db: AppDb, sourceId: string): void {
  db.transaction((tx) => {
    const at = new Date().toISOString();
    updateSource(tx, sourceId, { refreshSkippedAt: at });
    enqueue(tx, skipNoteAction, { id: sourceId, at });
  });
}

export const MAX_COLLECTION_NAME_LENGTH = 100;

// Stored as the server stores it (whitespace collapsed), and cut to its limit so a typed name is never rejected.
function cleanCollectionName(name: string): string {
  // By code point, so an emoji is never cut in half (a lone surrogate cannot be encoded by the server).
  const collapsed = name.split(/\s+/).filter(Boolean).join(" ");
  return Array.from(collapsed).slice(0, MAX_COLLECTION_NAME_LENGTH).join("");
}

// A new collection goes after the last live one, as on the server.
function endCollectionPosition(tx: Tx): number {
  const last = tx
    .select({ highest: max(schema.collections.position) })
    .from(schema.collections)
    .where(isNull(schema.collections.deletedAt))
    .get()?.highest;
  return last == null ? 0 : last + 1;
}

function updateCollectionItem(tx: Tx, itemId: string, values: SQLiteUpdateSetSource<typeof schema.collectionItems>): void {
  tx.update(schema.collectionItems)
    .set({ ...values, updatedAt: new Date().toISOString() })
    .where(eq(schema.collectionItems.id, itemId))
    .run();
}

// The server never created the collection, so it and the posts saved into it go.
const createCollectionAction = defineAction("create_collection", (tx, payload) => {
  if (!payload.id) return;
  tx.delete(schema.collectionItems).where(eq(schema.collectionItems.collectionId, payload.id)).run();
  tx.delete(schema.collections).where(eq(schema.collections.id, payload.id)).run();
});

/** Makes an empty collection at the end of the list; returns its id. */
export function createCollection(db: AppDb, name: string): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  const cleaned = cleanCollectionName(name);
  db.transaction((tx) => {
    tx.insert(schema.collections)
      .values({ id, name: cleaned, position: endCollectionPosition(tx), createdAt: now, updatedAt: now })
      .run();
    enqueue(tx, createCollectionAction, { id, name: cleaned });
  });
  return id;
}

const updateCollectionAction = defineAction("update_collection", refetch);

export function renameCollection(db: AppDb, collectionId: string, name: string): void {
  const cleaned = cleanCollectionName(name);
  db.transaction((tx) => {
    tx.update(schema.collections)
      .set({ name: cleaned, updatedAt: new Date().toISOString() })
      .where(eq(schema.collections.id, collectionId))
      .run();
    enqueue(tx, updateCollectionAction, { id: collectionId, name: cleaned });
  });
}

/** Deletes a collection and, as the server does, every post in it. */
export function deleteCollection(db: AppDb, collectionId: string): void {
  const now = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(schema.collections)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.collections.id, collectionId))
      .run();
    tx.update(schema.collectionItems)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(schema.collectionItems.collectionId, collectionId), isNull(schema.collectionItems.deletedAt)))
      .run();
    enqueue(tx, updateCollectionAction, { id: collectionId, deleted: true });
  });
}

// The server never saved the post, so its optimistic row goes.
const addCollectionItemAction = defineAction("add_collection_item", (tx, payload) => {
  if (payload.id) tx.delete(schema.collectionItems).where(eq(schema.collectionItems.id, payload.id)).run();
});

/** Saves a link into a collection (never as a source); the server fills in its preview. Returns the post's id. */
export function addCollectionItem(db: AppDb, input: { collectionId: string; url: string }): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.transaction((tx) => {
    // "link" until the pulled row carries the server's x / youtube / link, as addSource does for sources.
    tx.insert(schema.collectionItems)
      .values({ id, collectionId: input.collectionId, url: input.url, kind: "link", createdAt: now, updatedAt: now })
      .run();
    enqueue(tx, addCollectionItemAction, { id, collection_id: input.collectionId, url: input.url });
  });
  return id;
}

const updateCollectionItemAction = defineAction("update_collection_item", refetch);

/** A blank note clears it. */
export function editCollectionItemNote(db: AppDb, itemId: string, note: string): void {
  const cleaned = note.trim() || null;
  db.transaction((tx) => {
    updateCollectionItem(tx, itemId, { note: cleaned });
    enqueue(tx, updateCollectionItemAction, { id: itemId, note: cleaned });
  });
}

export function moveCollectionItem(db: AppDb, itemId: string, collectionId: string): void {
  db.transaction((tx) => {
    updateCollectionItem(tx, itemId, { collectionId });
    enqueue(tx, updateCollectionItemAction, { id: itemId, collection_id: collectionId });
  });
}

export function removeCollectionItem(db: AppDb, itemId: string, options?: EnqueueOptions): string {
  return db.transaction((tx) => {
    updateCollectionItem(tx, itemId, { deletedAt: new Date().toISOString() });
    return enqueue(tx, updateCollectionItemAction, { id: itemId, deleted: true }, options);
  });
}

export { MAX_TAKE_BODY_LENGTH, MAX_TAKE_TITLE_LENGTH };

// Stored as the server stores it (whitespace collapsed), cut by code point so a typed title is never rejected.
function cleanTakeTitle(title: string): string {
  const collapsed = title.split(/\s+/).filter(Boolean).join(" ");
  return Array.from(collapsed).slice(0, MAX_TAKE_TITLE_LENGTH).join("");
}

function currentTakeVersion(tx: Tx, takeId: string) {
  const take = tx.select().from(schema.takes).where(eq(schema.takes.id, takeId)).get();
  if (!take) return undefined;
  return tx
    .select()
    .from(schema.takeVersions)
    .where(and(eq(schema.takeVersions.takeId, takeId), eq(schema.takeVersions.version, take.currentVersion)))
    .get();
}

// What a take's page shows while the server looks its facts up.
const FACTS_CHECKING = "checking";
// Every new take is stored as one; the app no longer tells kinds apart.
const TAKE_KIND = "opinion";

// The take's next version, as the server will number it; the take then shows it.
function insertTakeVersion(
  tx: Tx,
  input: { takeId: string; versionId: string; body: string | null; rawBody: string; cleaned: boolean; origin: string; now: string },
): void {
  const take = tx.select().from(schema.takes).where(eq(schema.takes.id, input.takeId)).get();
  if (!take) return;
  const version = take.currentVersion + 1;
  tx.insert(schema.takeVersions)
    .values({
      id: input.versionId,
      takeId: input.takeId,
      version,
      body: input.body,
      rawBody: input.rawBody,
      cleaned: input.cleaned ? 1 : 0,
      cleanFailed: 0,
      origin: input.origin,
      createdAt: input.now,
    })
    .run();
  tx.update(schema.takes)
    // A version still being cleaned has its facts looked up once the clean text lands.
    .set({ currentVersion: version, updatedAt: input.now, ...(input.body === null ? {} : { factsStatus: FACTS_CHECKING }) })
    .where(eq(schema.takes.id, input.takeId))
    .run();
}

// The server made no version (and, for a new take, no take): drop ours, point the take back at its newest remaining
// version (or drop a take left with none), and restore the server's copy.
const undoTakeVersion: UndoRule = (tx, payload, reason) => {
  const takeId = payload.id;
  if (!takeId) return;

  if (payload.version_id) {
    tx.delete(schema.takeVersions).where(eq(schema.takeVersions.id, payload.version_id)).run();
  }
  const newest = tx
    .select({ version: max(schema.takeVersions.version) })
    .from(schema.takeVersions)
    .where(eq(schema.takeVersions.takeId, takeId))
    .get()?.version;
  if (newest == null) {
    tx.delete(schema.takes).where(eq(schema.takes.id, takeId)).run();
  } else {
    tx.update(schema.takes).set({ currentVersion: newest }).where(eq(schema.takes.id, takeId)).run();
  }
  refetch(tx, payload, reason);
};

const saveTakeAction = defineAction("save_take", undoTakeVersion);

/**
 * Writes a new take (`id: null`) or saves an edit. A new version is made only when the server will make one
 * (`saveMakesVersion`); the old facts stay until the server has looked them up again. Returns the take's id.
 */
export function saveTake(
  db: AppDb,
  input: { id: string | null; title: string; body: string; clean: boolean },
): string {
  const id = input.id ?? randomUUID();
  const versionId = randomUUID();
  const now = new Date().toISOString();
  const title = cleanTakeTitle(input.title);
  const body = input.body.trim();
  db.transaction((tx) => {
    const existing = tx.select().from(schema.takes).where(eq(schema.takes.id, id)).get();
    if (existing) {
      // The title is the claim, so a new one has its facts looked up again even when the reasons didn't change.
      const factsStatus = existing.title === title ? existing.factsStatus : FACTS_CHECKING;
      tx.update(schema.takes).set({ title, factsStatus, updatedAt: now }).where(eq(schema.takes.id, id)).run();
    } else {
      tx.insert(schema.takes)
        .values({ id, kind: TAKE_KIND, title, currentVersion: 0, createdAt: now, updatedAt: now })
        .run();
    }

    if (saveMakesVersion(currentTakeVersion(tx, id) ?? null, { body, clean: input.clean })) {
      insertTakeVersion(tx, {
        takeId: id,
        versionId,
        body: input.clean ? null : body,
        rawBody: body,
        cleaned: input.clean,
        origin: "owner",
        now,
      });
    }
    enqueue(tx, saveTakeAction, { id, version_id: versionId, title, body, clean: input.clean });
  });
  return id;
}

const updateTakeAction = defineAction("update_take", refetch);

/** Deletes a take and, as the server does, takes its cards out of review. */
export function deleteTake(db: AppDb, takeId: string): void {
  const now = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(schema.takes).set({ deletedAt: now, updatedAt: now }).where(eq(schema.takes.id, takeId)).run();
    tx.update(schema.cards)
      .set({ deletedAt: now })
      .where(and(eq(schema.cards.takeId, takeId), isNull(schema.cards.deletedAt)))
      .run();
    enqueue(tx, updateTakeAction, { id: takeId, deleted: true });
  });
}

export const MAX_CHAT_TITLE_LENGTH = 60;

const renameConversationAction = defineAction("rename_conversation", refetch);

/** Renames a saved chat; a blank title does nothing, and a long one is cut as the server cuts it. */
export function renameConversation(db: AppDb, conversationId: string, title: string): void {
  // By code point, so an emoji is never cut in half.
  const cleaned = Array.from(title.trim()).slice(0, MAX_CHAT_TITLE_LENGTH).join("");
  if (!cleaned) return;

  db.transaction((tx) => {
    tx.update(schema.conversations)
      .set({ title: cleaned })
      .where(eq(schema.conversations.id, conversationId))
      .run();
    enqueue(tx, renameConversationAction, { id: conversationId, title: cleaned });
  });
}

const deleteConversationAction = defineAction("delete_conversation", refetch);

/** Deletes a saved chat (cards made from it stay in Review). */
export function deleteConversation(db: AppDb, conversationId: string, options?: EnqueueOptions): string {
  const now = new Date().toISOString();
  return db.transaction((tx) => {
    tx.update(schema.conversations)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.conversations.id, conversationId))
      .run();
    return enqueue(tx, deleteConversationAction, { id: conversationId }, options);
  });
}

const restoreTakeVersionAction = defineAction("restore_take_version", undoTakeVersion);

/** Saves an earlier version again as the newest, exactly as it was (no new cleanup). */
export function restoreTakeVersion(db: AppDb, takeId: string, version: number): void {
  const versionId = randomUUID();
  const now = new Date().toISOString();
  db.transaction((tx) => {
    const earlier = tx
      .select()
      .from(schema.takeVersions)
      .where(and(eq(schema.takeVersions.takeId, takeId), eq(schema.takeVersions.version, version)))
      .get();
    if (!earlier) return;
    insertTakeVersion(tx, {
      takeId,
      versionId,
      body: earlier.body ?? earlier.rawBody,
      rawBody: earlier.rawBody,
      cleaned: earlier.cleaned === 1,
      origin: "restore",
      now,
    });
    enqueue(tx, restoreTakeVersionAction, { id: takeId, version, version_id: versionId });
  });
}

const retryTakeCleanupAction = defineAction("retry_take_cleanup", refetch);

/** Try again after Clean it up gave up: the page shows "Cleaning up…" until the cleaned version arrives. */
export function retryTakeCleanup(db: AppDb, takeId: string, versionId: string): void {
  db.transaction((tx) => {
    tx.update(schema.takeVersions)
      .set({ body: null, cleanFailed: 0 })
      .where(eq(schema.takeVersions.id, versionId))
      .run();
    enqueue(tx, retryTakeCleanupAction, { id: takeId, version_id: versionId });
  });
}

const retryTakeFactsAction = defineAction("retry_take_facts", refetch);

/** Try again on a take whose fact look-up gave up. */
export function retryTakeFacts(db: AppDb, takeId: string): void {
  db.transaction((tx) => {
    tx.update(schema.takes).set({ factsStatus: FACTS_CHECKING }).where(eq(schema.takes.id, takeId)).run();
    enqueue(tx, retryTakeFactsAction, { id: takeId });
  });
}
