import { randomUUID } from "expo-crypto";

import { eq } from "drizzle-orm";

import type { AppDb } from "./client";
import * as schema from "./schema";

// The outbox holds every local change the server hasn't seen yet. Queuing one asks for a sync on its own, and each
// action is defined together with what to undo if the server refuses it, so a new action can't forget either.

export type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

/** The payload fields undo rules read; each action sends its own subset. */
export type ActionPayload = {
  id?: string;
  topics?: { id: string }[];
  target?: string;
  version_id?: string;
};

/** Undoes an action's optimistic edit after the server refused it, inside the transaction that records the refusal. */
export type UndoRule = (tx: Tx, payload: ActionPayload, reason: string) => void;

export type OutboxAction = { type: string };

const undoRules = new Map<string, UndoRule>();

/** Declares an outbox action by its wire name, with its undo rule. */
export function defineAction(type: string, undo: UndoRule): OutboxAction {
  undoRules.set(type, undo);
  return { type };
}

/** Records an action to send, in the same transaction as its optimistic edit, and asks for a sync once that commits. */
export function enqueue(tx: Tx, action: OutboxAction, payload: Record<string, unknown>): void {
  tx.insert(schema.outbox)
    .values({
      id: randomUUID(),
      type: action.type,
      payload: JSON.stringify(payload),
      createdAt: new Date().toISOString(),
      status: "pending",
    })
    .run();
  announceQueued();
}

/** Runs the refused action's undo rule. */
export function undoRefused(tx: Tx, type: string, payload: ActionPayload, reason: string): void {
  // An action left in the outbox by an older app version may no longer be defined; its source still shows the failure.
  const undo = undoRules.get(type) ?? showOnSource;
  undo(tx, payload, reason);
}

const queuedListeners = new Set<() => void>();
let announcing = false;

/** Calls `listener` after local changes are queued; returns the unsubscribe. */
export function onActionQueued(listener: () => void): () => void {
  queuedListeners.add(listener);
  return () => queuedListeners.delete(listener);
}

// Transactions are synchronous, so a microtask always runs after the commit: a sync started any earlier would read the
// outbox from inside the open transaction. Actions queued in the same tick share one call.
function announceQueued(): void {
  if (announcing) return;
  announcing = true;
  queueMicrotask(() => {
    announcing = false;
    queuedListeners.forEach((listener) => listener());
  });
}

// ---- Shared undo rules ----

/** Shows the refusal on the source the action changed. */
export const showOnSource: UndoRule = (tx, payload, reason) => {
  if (!payload.id) return;
  tx.update(schema.sources).set({ syncError: reason }).where(eq(schema.sources.id, payload.id)).run();
};

/**
 * Restores the server's copy of whatever the action changed. A refusal doesn't bump the row's change_seq, so no
 * ordinary pull would undo the optimistic edit; rewinding the position makes the next pull re-send everything.
 */
export const refetch: UndoRule = (tx) => {
  tx.update(schema.syncState).set({ position: 0 }).where(eq(schema.syncState.id, 1)).run();
};

/** Restores the server's copy and shows the refusal on the source. */
export const refetchAndShowOnSource: UndoRule = (tx, payload, reason) => {
  refetch(tx, payload, reason);
  showOnSource(tx, payload, reason);
};

/** For actions that take a target: a topic primer has no source row, and a queued primer's position needs restoring. */
export const undoByTarget: UndoRule = (tx, payload, reason) => {
  if (payload.target === "topic_primer") refetch(tx, payload, reason);
  else if (payload.target === "source_primer") refetchAndShowOnSource(tx, payload, reason);
  else showOnSource(tx, payload, reason);
};
