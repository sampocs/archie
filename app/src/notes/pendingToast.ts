import { useSyncExternalStore } from "react";

/**
 * The note whose Done was just tapped; the toast root waits for its cards to land, then clears it. `message` is set
 * when there is nothing to wait for, a Done that makes no cards now ("Note done", "Cards saved for later") or cards the
 * owner just saved in a chat: the toast shows at once with that text.
 */
export type PendingRefreshToast = { sourceId: string; title: string; message?: string };

let pending: PendingRefreshToast | null = null;
const listeners = new Set<() => void>();

function publish(next: PendingRefreshToast | null): void {
  pending = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setPendingRefreshToast(entry: PendingRefreshToast): void {
  publish(entry);
}

export function clearPendingRefreshToast(): void {
  publish(null);
}

export function usePendingRefreshToast(): PendingRefreshToast | null {
  return useSyncExternalStore(subscribe, () => pending);
}
