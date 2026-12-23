import { requestSync } from "./useSync";

/**
 * Wraps a change made through its own server route rather than the outbox, and pulls once it settles. A refused or cut
 * off call pulls too: the server may already hold a newer state than the phone shows.
 */
export async function syncAfter<T>(change: Promise<T>): Promise<T> {
  try {
    return await change;
  } finally {
    requestSync();
  }
}
