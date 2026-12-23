import { count, eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import * as Network from "expo-network";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { getSessionEpoch } from "@/auth/sessionEpoch";
import { db } from "@/db/client";
import { onActionQueued } from "@/db/outbox";
import * as schema from "@/db/schema";

import { createSyncScheduler, runSync } from "./engine";
import { createApiTransport, createDbSyncStore } from "./transport";

const POLL_INTERVAL_MS = 60_000;

// After local changes reach the server, the backend worker fills in the title a moment later; pull a few times to
// pick it up rather than waiting for the next poll.
const FOLLOW_UP_DELAYS_MS = [2_000, 5_000, 10_000];

// The active hook instance registers its trigger here so non-React callers can request a sync.
let activeTrigger: (() => void) | null = null;

/**
 * Pulls soon, for a change made on the server (a route call, a chat answer being written). Local changes never need
 * this: queuing an action syncs on its own (db/outbox.ts).
 */
export function requestSync(): void {
  activeTrigger?.();
}

// Whether this session has finished a sync run that reached the server; until then an empty local database may only
// mean the phone hasn't pulled yet.
let firstRunDone = false;
const firstRunListeners = new Set<() => void>();

function setFirstRunDone(done: boolean): void {
  if (firstRunDone === done) return;
  firstRunDone = done;
  firstRunListeners.forEach((listener) => listener());
}

// How many sync runs have reached the server this app run; screens that show server-side state refetch when it moves.
let completedRuns = 0;
const completedRunListeners = new Set<() => void>();

function markRunCompleted(): void {
  completedRuns += 1;
  completedRunListeners.forEach((listener) => listener());
}

// How many sync runs have finished this app run, whatever the outcome; until one has, a stale stored server contact
// time says nothing about whether the server is reachable now.
let finishedRuns = 0;
const finishedRunListeners = new Set<() => void>();

function markRunFinished(): void {
  finishedRuns += 1;
  finishedRunListeners.forEach((listener) => listener());
}

type UseSyncArgs = { sessionKey: string | null; onUnauthorized: () => void };

export function useSync({ sessionKey, onUnauthorized }: UseSyncArgs): void {
  // Refs keep the long-lived triggers pointed at the latest values without re-subscribing.
  const sessionKeyRef = useRef(sessionKey);
  const onUnauthorizedRef = useRef(onUnauthorized);
  sessionKeyRef.current = sessionKey;
  onUnauthorizedRef.current = onUnauthorized;

  const hasSession = sessionKey !== null;

  useEffect(() => {
    if (!hasSession) return;

    const transport = createApiTransport(() => sessionKeyRef.current);
    let followUpTimers: ReturnType<typeof setTimeout>[] = [];
    // Replaces any pending follow-ups so repeated pushes don't pile up timers.
    const scheduleFollowUps = () => {
      followUpTimers.forEach(clearTimeout);
      followUpTimers = FOLLOW_UP_DELAYS_MS.map((delay) => setTimeout(fire, delay));
    };
    setFirstRunDone(false);
    let ended = false;
    const trigger = createSyncScheduler(async () => {
      // A fresh store per run pins the run to the session it started in; see createDbSyncStore.
      const store = createDbSyncStore(db, getSessionEpoch());
      let outcome: Awaited<ReturnType<typeof runSync>>;
      try {
        outcome = await runSync(store, transport, scheduleFollowUps);
      } finally {
        if (!ended) markRunFinished();
      }
      // Only a pull that went through settles it; offline, the phone keeps saying it's syncing until it can. A run
      // from a session that has since ended says nothing about this one.
      if (outcome === "synced" && !ended) {
        setFirstRunDone(true);
        markRunCompleted();
      }
      if (outcome === "unauthorized") onUnauthorizedRef.current();
    });
    const fire = () => void trigger().catch(() => undefined);

    activeTrigger = fire;
    fire();

    const unsubscribeQueued = onActionQueued(fire);
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "active") fire();
    });
    const networkSub = Network.addNetworkStateListener((state) => {
      if (state.isConnected) fire();
    });
    const interval = setInterval(() => {
      if (AppState.currentState === "active") fire();
    }, POLL_INTERVAL_MS);

    return () => {
      ended = true;
      if (activeTrigger === fire) activeTrigger = null;
      followUpTimers.forEach(clearTimeout);
      unsubscribeQueued();
      appStateSub.remove();
      networkSub.remove();
      clearInterval(interval);
    };
  }, [hasSession]);
}

/** True until this session has synced: an empty library before then may only mean the phone hasn't pulled yet. */
export function useFirstSyncPending(): boolean {
  const done = useSyncExternalStore(
    (listener) => {
      firstRunListeners.add(listener);
      return () => firstRunListeners.delete(listener);
    },
    () => firstRunDone,
  );
  return !done;
}

/** A count that rises after each sync run that reached the server, for effects that refetch once a sync completes. */
export function useCompletedSyncRuns(): number {
  return useSyncExternalStore(
    (listener) => {
      completedRunListeners.add(listener);
      return () => completedRunListeners.delete(listener);
    },
    () => completedRuns,
  );
}

/** A count that rises after each sync run that finished this app run, reached the server or not. */
export function useFinishedSyncRuns(): number {
  return useSyncExternalStore(
    (listener) => {
      finishedRunListeners.add(listener);
      return () => finishedRunListeners.delete(listener);
    },
    () => finishedRuns,
  );
}

export function useSyncStatus(): { waiting: number; offline: boolean } {
  const { data: waitingRows } = useLiveQuery(
    db.select({ waiting: count() }).from(schema.outbox).where(eq(schema.outbox.status, "pending")),
  );
  const { data: stateRows } = useLiveQuery(
    db.select({ failed: schema.syncState.lastPushFailed }).from(schema.syncState).where(eq(schema.syncState.id, 1)),
  );

  return { waiting: waitingRows[0]?.waiting ?? 0, offline: stateRows[0]?.failed === 1 };
}
