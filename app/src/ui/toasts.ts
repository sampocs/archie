import { useSyncExternalStore } from "react";

/** One message for `ToastRoot`. `onExpire` runs once it goes without its action taken: time ran out, or another came. */
export type ToastMessage = { message: string; actionLabel?: string; onAction?: () => void; onExpire?: () => void };

export type ShownToast = ToastMessage & { id: number };

let shown: ShownToast | null = null;
let lastId = 0;
const listeners = new Set<() => void>();

function publish(next: ShownToast | null): void {
  shown = next;
  listeners.forEach((listener) => listener());
}

/** Shows a message over whatever screen is up, including one navigated to meanwhile. It replaces the one showing. */
export function showToast(toast: ToastMessage): void {
  const replaced = shown;
  lastId += 1;
  publish({ ...toast, id: lastId });
  replaced?.onExpire?.();
}

/** Takes the toast's action. */
export function actOnToast(id: number): void {
  if (shown?.id !== id) return;
  const { onAction } = shown;
  publish(null);
  onAction?.();
}

/** Lets the toast go without its action. */
export function expireToast(id: number): void {
  if (shown?.id !== id) return;
  const { onExpire } = shown;
  publish(null);
  onExpire?.();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useShownToast(): ShownToast | null {
  return useSyncExternalStore(subscribe, () => shown);
}
