import { apiFetch } from "@/api/client";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import type {
  PulledCardChangeProposal,
  PulledCardSetProposal,
} from "@/sync/engine";

import { cardChangesValues } from "./cardChanges";
import { cardSetValues } from "./cardSets";
import type { ImportedChat } from "./claudeShare";

/**
 * Saves a proposed card set with the cards the owner kept (indices into its cards), into the chat's Library item. The
 * server's answer is stored at once so the block shows Saved before a pull; the item and its cards arrive with the
 * pull the caller requests.
 */
export async function saveCardSet(input: {
  proposalId: string;
  kept: number[];
  sessionKey: string;
}): Promise<PulledCardSetProposal> {
  return storeAnswer(
    await apiFetch(`/ask/card-sets/${input.proposalId}/save`, {
      method: "POST",
      sessionKey: input.sessionKey,
      body: { kept: input.kept },
    }),
  );
}

/** Discards a proposed card set; stored at once, as for Save. */
export async function discardCardSet(input: {
  proposalId: string;
  sessionKey: string;
}): Promise<PulledCardSetProposal> {
  return storeAnswer(
    await apiFetch(`/ask/card-sets/${input.proposalId}/discard`, {
      method: "POST",
      sessionKey: input.sessionKey,
    }),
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
  return storeCardChanges(
    await apiFetch(`/ask/card-changes/${input.proposalId}/apply`, {
      method: "POST",
      sessionKey: input.sessionKey,
      body: { kept: input.kept },
    }),
  );
}

/** Undoes an applied card-changes proposal, all or nothing (a 409 when a card changed since); stored at once. */
export async function undoCardChanges(input: {
  proposalId: string;
  sessionKey: string;
}): Promise<PulledCardChangeProposal> {
  return storeCardChanges(
    await apiFetch(`/ask/card-changes/${input.proposalId}/undo`, {
      method: "POST",
      sessionKey: input.sessionKey,
    }),
  );
}

/** Discards an open card-changes proposal; stored at once. */
export async function discardCardChanges(input: {
  proposalId: string;
  sessionKey: string;
}): Promise<PulledCardChangeProposal> {
  return storeCardChanges(
    await apiFetch(`/ask/card-changes/${input.proposalId}/discard`, {
      method: "POST",
      sessionKey: input.sessionKey,
    }),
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
 * Saves a chat read from a Claude share link as an Ask chat under `conversationId`; it reaches the phone with the next
 * pull, like any chat.
 */
export async function importClaudeChat(input: {
  conversationId: string;
  chat: ImportedChat;
  sessionKey: string;
}): Promise<void> {
  await apiFetch("/ask/imports", {
    method: "POST",
    sessionKey: input.sessionKey,
    body: {
      conversation_id: input.conversationId,
      title: input.chat.title,
      messages: input.chat.messages,
    },
  });
}
