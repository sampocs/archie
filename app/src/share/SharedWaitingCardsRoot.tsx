import { useEffect } from "react";
import { AppState } from "react-native";

import { getSessionEpoch } from "@/auth/sessionEpoch";
import { markNoteCardsWaiting } from "@/db/actions";
import { db } from "@/db/client";

import { drainSharedWaitingCards } from "./sharedWaitingCards";

/**
 * Moves the sources shared with Make cards on onto Today's waiting list, at launch and whenever the app returns to the
 * foreground. Mounted only while signed in; renders nothing.
 */
export function SharedWaitingCardsRoot() {
  useEffect(() => {
    // A failed Keychain read keeps the ids for the next foreground.
    const drain = () => {
      const epoch = getSessionEpoch();
      void drainSharedWaitingCards((sourceIds) => {
        // Signed out mid-read: these ids must not land in the next account's list.
        if (epoch !== getSessionEpoch()) return;
        db.transaction((tx) => sourceIds.forEach((sourceId) => markNoteCardsWaiting(tx, sourceId)));
      }).catch(() => undefined);
    };

    drain();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") drain();
    });
    return () => subscription.remove();
  }, []);

  return null;
}
