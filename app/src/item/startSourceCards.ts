import type { useRouter } from "expo-router";

import { MAKE_CARDS_MESSAGE } from "@/ask/cardSets";
import { openChat } from "@/ask/openChat";
import { clearNoteCardsWaiting, markNoteCardsWaiting } from "@/db/actions";
import { db } from "@/db/client";
import { setPendingRefreshToast } from "@/notes/pendingToast";
import { CARDS_LATER_MESSAGE } from "@/notes/refresher";

import type { SourceCardsPath } from "./sourceCards";

/**
 * Starts making a done item's cards: the chat about it with `Make cards` sent (saving there closes the chat and the
 * item together, as for a note), or, offline, a place on Today's waiting banner and a "Cards saved for later" toast.
 */
export function startSourceCards(
  router: ReturnType<typeof useRouter>,
  source: { id: string; title: string | null; url: string },
  path: SourceCardsPath,
): void {
  const title = source.title ?? source.url;
  if (path === "chat") {
    // Today's banner must not offer again what this chat is about to make.
    clearNoteCardsWaiting(db, source.id);
    openChat(router, { kind: "source", id: source.id, title }, MAKE_CARDS_MESSAGE, true);
    return;
  }
  markNoteCardsWaiting(db, source.id);
  setPendingRefreshToast({ sourceId: source.id, title, message: CARDS_LATER_MESSAGE });
}
