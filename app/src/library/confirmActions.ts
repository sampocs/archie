import { AppState, Linking } from "react-native";

import { deleteSource, judgeSender } from "@/db/actions";
import { db } from "@/db/client";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { haptic } from "@/ui/haptics";

import { isGmailForwarding } from "./confirmations";
import type { SourceRow } from "./join";

let confirmInFlight = false;

/**
 * Opens the confirmation link in Safari and, once the owner comes back (whatever they did there), deletes the email:
 * they have seen the page, so the card has done its job. Confirming also allows the newsletter's sender (so its issues
 * aren't held as a new sender), except for Gmail forwarding, whose sender is Google, not a newsletter. Resolves true
 * only when the email was deleted; an app closed while they are away keeps it.
 */
export async function confirmSignup(source: Pick<SourceRow, "id" | "confirmUrl" | "sender" | "title">): Promise<boolean> {
  if (!source.confirmUrl || confirmInFlight) return false;

  confirmInFlight = true;
  haptic("light");
  // Listening before the link opens, since the app can leave the screen before openURL settles.
  const visit = watchForReturn();
  try {
    await Linking.openURL(source.confirmUrl);
    await visit.returned;
  } catch {
    // Safari never opened, so the owner hasn't seen the page: keep the email.
    return false;
  } finally {
    visit.stop();
    confirmInFlight = false;
  }

  if (!isGmailForwarding(source)) judgeSender(db, source.id, "allowed");
  deleteSource(db, source.id);
  haptic("success");
  return true;
}

/** Resolves once the app has gone to the background and is on screen again. */
function watchForReturn(): { returned: Promise<void>; stop: () => void } {
  let left = false;
  let markReturned: () => void = () => {};
  const returned = new Promise<void>((resolve) => {
    markReturned = resolve;
  });
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") left = true;
    if (state === "active" && left) markReturned();
  });

  return { returned, stop: () => subscription.remove() };
}

/** Deletes a confirmation email without opening its link. */
export function dismissSignup(sourceId: string): void {
  deleteWithUndo("source", sourceId);
}
