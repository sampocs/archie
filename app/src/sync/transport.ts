import { asc, eq, inArray, ne } from "drizzle-orm";

import { apiFetch } from "@/api/client";
import type { AppDb } from "@/db/client";
// Loaded for its action definitions: undoRefused looks a refused action up by name, including one queued before launch.
import "@/db/actions";
import { undoRefused, type ActionPayload } from "@/db/outbox";
import * as schema from "@/db/schema";
import { getSessionEpoch } from "@/auth/sessionEpoch";
import { cardChangesValues } from "@/ask/cardChanges";
import { cardSetValues } from "@/ask/cardSets";
import { cardVersionValues, proposalValues } from "@/edits/types";

import type {
  OutboxEntry,
  PullPage,
  PushResult,
  SyncStore,
  SyncTransport,
} from "./engine";

export function createApiTransport(
  getSessionKey: () => string | null,
): SyncTransport {
  return {
    async push(actions: OutboxEntry[]): Promise<PushResult[]> {
      const response = (await apiFetch("/sync/push", {
        method: "POST",
        body: { actions },
        sessionKey: getSessionKey(),
      })) as { results: PushResult[] };
      return response.results;
    },

    async pull(since: number): Promise<PullPage> {
      return (await apiFetch(`/sync/pull?since=${since}`, {
        sessionKey: getSessionKey(),
      })) as PullPage;
    },
  };
}

// `runEpoch` is the session epoch when the sync run started. Every write is a no-op once it has changed (the user
// signed out and the local database was wiped), so a late response can't repopulate it. The check runs inside the
// transaction, and the drivers are synchronous, so nothing can slip in between the check and the write.
export function createDbSyncStore(
  db: AppDb,
  runEpoch: number = getSessionEpoch(),
): SyncStore {
  const signedOutSinceStart = () => getSessionEpoch() !== runEpoch;

  return {
    async pendingActions(limit) {
      const rows = db
        .select()
        .from(schema.outbox)
        .where(eq(schema.outbox.status, "pending"))
        .orderBy(asc(schema.outbox.createdAt), asc(schema.outbox.id))
        .limit(limit)
        .all();
      return rows.map((row) => ({
        id: row.id,
        type: row.type,
        payload: JSON.parse(row.payload),
      }));
    },

    async removeActions(ids) {
      if (ids.length === 0) return;
      db.transaction((tx) => {
        if (signedOutSinceStart()) return;
        tx.delete(schema.outbox).where(inArray(schema.outbox.id, ids)).run();
      });
    },

    async rejectAction(id, reason) {
      db.transaction((tx) => {
        if (signedOutSinceStart()) return;
        const entry = tx
          .select()
          .from(schema.outbox)
          .where(eq(schema.outbox.id, id))
          .get();
        tx.update(schema.outbox)
          .set({ status: "rejected", error: reason })
          .where(eq(schema.outbox.id, id))
          .run();
        if (!entry) return;

        undoRefused(tx, entry.type, JSON.parse(entry.payload) as ActionPayload, reason);
      });
    },

    async getPosition() {
      const row = db
        .select()
        .from(schema.syncState)
        .where(eq(schema.syncState.id, 1))
        .get();
      return row?.position ?? 0;
    },

    async applyPage(page) {
      db.transaction((tx) => {
        if (signedOutSinceStart()) return;

        // A row (source, card, topic, topic primer, brief, collection, saved post, take, the take version an action
        // made or changed, or a chat) with an unsent local action keeps its local copy; it returns on a later pull
        // once the push bumps its change_seq. No timestamp comparison: phone and server clocks can't be trusted.
        const unsent = new Set(
          tx
            .select()
            .from(schema.outbox)
            .where(ne(schema.outbox.status, "rejected"))
            .all()
            .flatMap((entry) => {
              const payload = JSON.parse(entry.payload) as { id?: string; version_id?: string };
              return [payload.id, payload.version_id];
            }),
        );

        for (const source of page.rows.sources) {
          if (unsent.has(source.id)) continue;

          // Server copy wins: a push always happens first, so it already includes our local changes
          // (except actions queued mid-sync, skipped above).
          // syncError is deliberately left out of the update set.
          const values = {
            url: source.url,
            title: source.title,
            kind: source.kind,
            state: source.state,
            intent: source.intent,
            createdAt: source.created_at,
            updatedAt: source.updated_at,
            deletedAt: source.deleted_at,
            processing: source.processing,
            processingError: source.processing_error,
            reaction: source.reaction,
            note: source.note,
            mergedIntoId: source.merged_into_id,
            sender: source.sender,
            domain: source.domain,
            topicId: source.topic_id,
            imageUrl: source.image_url,
            queuePosition: source.queue_position,
            readAt: source.read_at,
            snoozedUntil: source.snoozed_until,
            primerOpenedAt: source.primer_opened_at,
            primerQueuePosition: source.primer_queue_position,
            primerSnoozedUntil: source.primer_snoozed_until,
            newsletterKind: source.newsletter_kind,
            cardsOff: source.cards_off ? 1 : 0,
            favoritedAt: source.favorited_at ?? null,
            publishedAt: source.published_at ?? null,
            confirmUrl: source.confirm_url ?? null,
            noteMarkdown: source.note_markdown ?? null,
            noteEditedAt: source.note_edited_at ?? null,
            refreshedAt: source.refreshed_at ?? null,
            refreshedFromQueue: source.refreshed_from_queue ? 1 : 0,
            refreshSkippedAt: source.refresh_skipped_at ?? null,
            senderAddress: source.sender_address ?? null,
            senderPending: source.sender_pending ?? false,
            chatConversationId: source.chat_conversation_id ?? null,
            author: source.author ?? null,
            wordCount: source.word_count ?? null,
            durationSeconds: source.duration_seconds ?? null,
          };
          tx.insert(schema.sources)
            .values({ id: source.id, ...values })
            .onConflictDoUpdate({ target: schema.sources.id, set: values })
            .run();
        }

        for (const artifact of page.rows.artifacts) {
          const values = {
            sourceId: artifact.source_id,
            kind: artifact.kind,
            version: artifact.version,
            content: JSON.stringify(artifact.content),
            isCurrent: artifact.is_current ? 1 : 0,
            createdAt: artifact.created_at,
            origin: artifact.origin ?? "archie",
            instruction: artifact.instruction ?? null,
          };
          tx.insert(schema.artifacts)
            .values({ id: artifact.id, ...values })
            .onConflictDoUpdate({ target: schema.artifacts.id, set: values })
            .run();
        }

        for (const card of page.rows.cards) {
          if (unsent.has(card.id)) continue;
          const values = {
            sourceId: card.source_id,
            topicPrimerId: card.topic_primer_id ?? null,
            kind: card.kind,
            question: card.question,
            answer: card.answer,
            detail: card.detail ?? "",
            createdAt: card.created_at,
            deletedAt: card.deleted_at,
            fsrsState: card.fsrs_state ?? "new",
            stability: card.stability ?? null,
            difficulty: card.difficulty ?? null,
            dueAt: card.due_at ?? null,
            lastReviewAt: card.last_review_at ?? null,
            reps: card.reps ?? 0,
            lapses: card.lapses ?? 0,
            takeId: card.take_id ?? null,
            takeVersionId: card.take_version_id ?? null,
            conversationId: card.conversation_id ?? null,
            messageId: card.message_id ?? null,
            version: card.version ?? 1,
            availableAt: card.available_at ?? null,
          };
          tx.insert(schema.cards)
            .values({ id: card.id, ...values })
            .onConflictDoUpdate({ target: schema.cards.id, set: values })
            .run();
        }

        for (const topic of page.rows.topics ?? []) {
          if (unsent.has(topic.id)) continue;
          // primerRequestedAt is phone-only and deliberately left out.
          const values = {
            domain: topic.domain,
            name: topic.name,
            origin: topic.origin,
            removedAt: topic.removed_at,
            mergedIntoId: topic.merged_into_id,
            createdAt: topic.created_at,
            updatedAt: topic.updated_at,
          };
          tx.insert(schema.topics)
            .values({ id: topic.id, ...values })
            .onConflictDoUpdate({ target: schema.topics.id, set: values })
            .run();
        }

        for (const primer of page.rows.topic_primers ?? []) {
          if (unsent.has(primer.id)) continue;
          const values = {
            topicId: primer.topic_id,
            version: primer.version,
            isCurrent: primer.is_current ? 1 : 0,
            content: JSON.stringify(primer.content),
            openedAt: primer.opened_at,
            snoozedUntil: primer.snoozed_until,
            createdAt: primer.created_at,
            origin: primer.origin ?? "archie",
            instruction: primer.instruction ?? null,
          };
          tx.insert(schema.topicPrimers)
            .values({ id: primer.id, ...values })
            .onConflictDoUpdate({ target: schema.topicPrimers.id, set: values })
            .run();
        }

        for (const brief of page.rows.briefs ?? []) {
          if (unsent.has(brief.id)) continue;
          const values = {
            status: brief.status,
            content: brief.content == null ? null : JSON.stringify(brief.content),
            sourceIds: JSON.stringify(brief.source_ids),
            since: brief.since,
            version: brief.version,
            createdAt: brief.created_at,
            updatedAt: brief.updated_at,
            doneAt: brief.done_at,
          };
          tx.insert(schema.briefs)
            .values({ id: brief.id, ...values })
            .onConflictDoUpdate({ target: schema.briefs.id, set: values })
            .run();
        }

        for (const collection of page.rows.collections ?? []) {
          if (unsent.has(collection.id)) continue;
          const values = {
            name: collection.name,
            position: collection.position,
            createdAt: collection.created_at,
            updatedAt: collection.updated_at,
            deletedAt: collection.deleted_at,
          };
          tx.insert(schema.collections)
            .values({ id: collection.id, ...values })
            .onConflictDoUpdate({ target: schema.collections.id, set: values })
            .run();
        }

        for (const item of page.rows.collection_items ?? []) {
          if (unsent.has(item.id)) continue;
          const values = {
            collectionId: item.collection_id,
            url: item.url,
            kind: item.kind,
            title: item.title,
            author: item.author,
            imageUrl: item.image_url,
            durationSeconds: item.duration_seconds,
            note: item.note,
            metadataStatus: item.metadata_status,
            createdAt: item.created_at,
            updatedAt: item.updated_at,
            deletedAt: item.deleted_at,
          };
          tx.insert(schema.collectionItems)
            .values({ id: item.id, ...values })
            .onConflictDoUpdate({ target: schema.collectionItems.id, set: values })
            .run();
        }

        for (const take of page.rows.takes ?? []) {
          if (unsent.has(take.id)) continue;
          const values = {
            kind: take.kind,
            title: take.title,
            currentVersion: take.current_version,
            counterpoint: take.counterpoint ?? null,
            facts: JSON.stringify(take.facts ?? []),
            factsStatus: take.facts_status ?? null,
            sourceIds: JSON.stringify(take.source_ids ?? []),
            createdAt: take.created_at,
            updatedAt: take.updated_at,
            deletedAt: take.deleted_at,
          };
          tx.insert(schema.takes)
            .values({ id: take.id, ...values })
            .onConflictDoUpdate({ target: schema.takes.id, set: values })
            .run();
        }

        for (const version of page.rows.take_versions ?? []) {
          if (unsent.has(version.id)) continue;
          const values = {
            takeId: version.take_id,
            version: version.version,
            body: version.body,
            rawBody: version.raw_body,
            cleaned: version.cleaned ? 1 : 0,
            cleanFailed: version.clean_failed ? 1 : 0,
            createdAt: version.created_at,
            origin: version.origin ?? "owner",
          };
          tx.insert(schema.takeVersions)
            .values({ id: version.id, ...values })
            .onConflictDoUpdate({ target: schema.takeVersions.id, set: values })
            .run();
        }

        for (const conversation of page.rows.conversations ?? []) {
          if (unsent.has(conversation.id)) continue;
          const values = {
            title: conversation.title,
            aboutKind: conversation.about_kind,
            aboutSourceId: conversation.about_source_id,
            aboutTopicPrimerId: conversation.about_topic_primer_id,
            aboutTakeId: conversation.about_take_id,
            aboutCardId: conversation.about_card_id ?? null,
            createdAt: conversation.created_at,
            updatedAt: conversation.updated_at,
            deletedAt: conversation.deleted_at,
          };
          tx.insert(schema.conversations)
            .values({ id: conversation.id, ...values })
            .onConflictDoUpdate({ target: schema.conversations.id, set: values })
            .run();
        }

        for (const message of page.rows.messages ?? []) {
          const values = {
            conversationId: message.conversation_id,
            role: message.role,
            text: message.text,
            segments: message.segments === null ? null : JSON.stringify(message.segments),
            webSearch: message.web_search ? 1 : 0,
            status: message.status,
            createdAt: message.created_at,
          };
          tx.insert(schema.messages)
            .values({ id: message.id, ...values })
            .onConflictDoUpdate({ target: schema.messages.id, set: values })
            .run();
        }

        for (const version of page.rows.card_versions ?? []) {
          const values = cardVersionValues(version);
          tx.insert(schema.cardVersions)
            .values({ id: version.id, ...values })
            .onConflictDoUpdate({ target: schema.cardVersions.id, set: values })
            .run();
        }

        // Proposals change only through the edit routes, whose answer is stored at once (edits/api.ts), so a pulled
        // row is never older than what the phone shows.
        for (const proposal of page.rows.edit_proposals ?? []) {
          const values = proposalValues(proposal);
          tx.insert(schema.editProposals)
            .values({ id: proposal.id, ...values })
            .onConflictDoUpdate({ target: schema.editProposals.id, set: values })
            .run();
        }

        // Like edit proposals: Save and Discard store the route's answer at once (ask/api.ts), so a pulled row is never
        // older than what the phone shows.
        for (const proposal of page.rows.card_set_proposals ?? []) {
          const values = cardSetValues(proposal);
          tx.insert(schema.cardSetProposals)
            .values({ id: proposal.id, ...values })
            .onConflictDoUpdate({ target: schema.cardSetProposals.id, set: values })
            .run();
        }

        // Like card sets: Apply, Undo and Discard store the route's answer at once (ask/api.ts).
        for (const proposal of page.rows.card_change_proposals ?? []) {
          const values = cardChangesValues(proposal);
          tx.insert(schema.cardChangeProposals)
            .values({ id: proposal.id, ...values })
            .onConflictDoUpdate({ target: schema.cardChangeProposals.id, set: values })
            .run();
        }

        for (const sender of page.rows.newsletter_senders ?? []) {
          const values = {
            label: sender.label,
            status: sender.status,
            createdAt: sender.created_at,
            updatedAt: sender.updated_at,
            changeSeq: sender.change_seq,
          };
          tx.insert(schema.newsletterSenders)
            .values({ id: sender.id, ...values })
            .onConflictDoUpdate({ target: schema.newsletterSenders.id, set: values })
            .run();
        }

        // Every applied page is a successful pull, so it also stamps the last time the server answered.
        tx.update(schema.syncState)
          .set({ position: page.position, lastServerContactAt: Date.now() })
          .where(eq(schema.syncState.id, 1))
          .run();
      });
    },

    async setLastPushFailed(failed) {
      db.transaction((tx) => {
        if (signedOutSinceStart()) return;
        tx.update(schema.syncState)
          .set({ lastPushFailed: failed ? 1 : 0 })
          .where(eq(schema.syncState.id, 1))
          .run();
      });
    },
  };
}
