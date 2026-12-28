import { apiFetch } from "@/api/client";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import type {
  PulledCardChangeProposal,
  PulledCardSetProposal,
} from "@/sync/engine";
import { syncAfter } from "@/sync/syncAfter";

import { cardChangesValues } from "./cardChanges";
import { cardSetValues } from "./cardSets";
import type { ImportedChat } from "./claudeShare";

/**
 * Saves a proposed card set with the cards and takes the owner kept (indices into each), into the item it is about or the
 * chat's Library item. `newTakes` are the kept takes to save on their own instead of adding to one they hold. The
 * server's answer is stored at once so the block shows Saved before a pull; the item and its cards arrive with the
 * pull that follows.
 */
export async function saveCardSet(input: {
  proposalId: string;
  kept: number[];
  keptTakes: number[];
  newTakes: number[];
  sessionKey: string;
}): Promise<PulledCardSetProposal> {
  return syncAfter(
    apiFetch(`/ask/card-sets/${input.proposalId}/save`, {
      method: "POST",
      sessionKey: input.sessionKey,
      body: {
        kept: input.kept,
        kept_takes: input.keptTakes,
        new_takes: input.newTakes,
      },
    }).then(storeAnswer),
  );
}

/** Discards a proposed card set; stored at once, as for Save. */
export async function discardCardSet(input: {
  proposalId: string;
  sessionKey: string;
}): Promise<PulledCardSetProposal> {
  return syncAfter(
    apiFetch(`/ask/card-sets/${input.proposalId}/discard`, {
      method: "POST",
      sessionKey: input.sessionKey,
    }).then(storeAnswer),
  );
}

function storeAnswer(body: unknown): PulledCardSetProposal {
  const row = body as PulledCardSetProposal;
  const values = cardSetValues(row);
  db.insert(schema.cardSetProposals)
    .values({ id: row.id, ...values })
    .onConflictDoUpdate({ target: schema.cardSetProposals.id, set: values })
    .run();
  return row;
}

/**
 * Applies the kept rows of a card-changes proposal (indices into its rows), all or nothing. The answer is stored at once
 * so the block shows Applied (or Changed since, when a card moved on) before a pull; the cards follow with the pull.
 */
export async function applyCardChanges(input: {
  proposalId: string;
  kept: number[];
  sessionKey: string;
}): Promise<PulledCardChangeProposal> {
  return syncAfter(
    apiFetch(`/ask/card-changes/${input.proposalId}/apply`, {
      method: "POST",
      sessionKey: input.sessionKey,
      body: { kept: input.kept },
    }).then(storeCardChanges),
  );
}

/** Undoes an applied card-changes proposal, all or nothing (a 409 when a card changed since); stored at once. */
export async function undoCardChanges(input: {
  proposalId: string;
  sessionKey: string;
}): Promise<PulledCardChangeProposal> {
  return syncAfter(
    apiFetch(`/ask/card-changes/${input.proposalId}/undo`, {
      method: "POST",
      sessionKey: input.sessionKey,
    }).then(storeCardChanges),
  );
}

/** Discards an open card-changes proposal; stored at once. */
export async function discardCardChanges(input: {
  proposalId: string;
  sessionKey: string;
}): Promise<PulledCardChangeProposal> {
  return syncAfter(
    apiFetch(`/ask/card-changes/${input.proposalId}/discard`, {
      method: "POST",
      sessionKey: input.sessionKey,
    }).then(storeCardChanges),
  );
}

function storeCardChanges(body: unknown): PulledCardChangeProposal {
  const row = body as PulledCardChangeProposal;
  const values = cardChangesValues(row);
  db.insert(schema.cardChangeProposals)
    .values({ id: row.id, ...values })
    .onConflictDoUpdate({ target: schema.cardChangeProposals.id, set: values })
    .run();
  return row;
}

/**
 * Saves a chat read from a Claude share link as an Ask chat under `conversationId`; it reaches the phone with the pull
 * that follows, like any chat.
 */
export async function importClaudeChat(input: {
  conversationId: string;
  chat: ImportedChat;
  sessionKey: string;
}): Promise<void> {
  await syncAfter(
    apiFetch("/ask/imports", {
      method: "POST",
      sessionKey: input.sessionKey,
      body: {
        conversation_id: input.conversationId,
        title: input.chat.title,
        messages: input.chat.messages,
      },
    }),
  );
}
