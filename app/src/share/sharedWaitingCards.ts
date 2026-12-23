import * as SecureStore from "expo-secure-store";

import { SHARED_OPTIONS } from "@/auth/keychain";

import { parseSharedWaitingCards } from "./sharedWaitingCardsFormat";

// Sources shared as Finished with Make cards on. The extension can't open the app's database, so it leaves their ids in
// the shared Keychain group and the app moves them onto Today's waiting list (`SharedWaitingCardsRoot`).
export const SHARED_WAITING_CARDS_KEY = "archie.waitingCards";

async function readSharedWaitingCards(): Promise<string[]> {
  return parseSharedWaitingCards(await SecureStore.getItemAsync(SHARED_WAITING_CARDS_KEY, SHARED_OPTIONS));
}

export async function addSharedWaitingCards(sourceId: string): Promise<void> {
  const sourceIds = [...(await readSharedWaitingCards()), sourceId];
  await SecureStore.setItemAsync(SHARED_WAITING_CARDS_KEY, JSON.stringify(sourceIds), SHARED_OPTIONS);
}

/** Hands every id left by the extension to `store`, and forgets them only once it has them. */
export async function drainSharedWaitingCards(store: (sourceIds: string[]) => void): Promise<void> {
  const sourceIds = await readSharedWaitingCards();
  if (sourceIds.length === 0) return;
  store(sourceIds);
  await clearSharedWaitingCards();
}

/** Also run on sign-out: the ids belong to the account that shared them. */
export async function clearSharedWaitingCards(): Promise<void> {
  await SecureStore.deleteItemAsync(SHARED_WAITING_CARDS_KEY, SHARED_OPTIONS);
}
