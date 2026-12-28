import { db } from "@/db/client";
import { holdDelete, undoHeldDelete, type DeletableKind } from "@/db/heldDelete";
import { releaseHeld } from "@/db/outbox";

import { haptic } from "./haptics";
import { showToast } from "./toasts";

/**
 * Deletes one item, card, chat or post with "Deleted · Undo". The server hears of it only once the toast goes, since it
 * can't undelete. `onUndone`: for a screen that moved on, such as a review session stepping back to the card.
 */
export function deleteWithUndo(kind: DeletableKind, id: string, onUndone?: () => void): void {
  const held = holdDelete(db, kind, id);
  haptic("success");
  showToast({
    message: "Deleted",
    actionLabel: "Undo",
    onAction: () => {
      if (!undoHeldDelete(db, held)) return;
      haptic("light");
      onUndone?.();
    },
    onExpire: () => releaseHeld(db, held.outboxId),
  });
}
