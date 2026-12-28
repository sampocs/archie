/** What holding a row offers outside the queue: the same actions the item's own page has, one list per kind of row. */

import {
  finishPrimer,
  queuePrimer,
  readLater,
  returnToInbox,
  setFavorite,
  setPrimerOpened,
  setRead,
  type PrimerTarget,
  type SnoozeTarget,
} from "@/db/actions";
import { db } from "@/db/client";
import { queueEntries } from "@/item/menuVisibility";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { haptic } from "@/ui/haptics";

import type { HoldMenuItem } from "./HoldRow";
import type { LibrarySource } from "./join";
import type { RowActions } from "./rowActions";
import type { LibraryEntry, LibraryFilter } from "./sections";

/** The menu for a row in Everything, Snoozed or search. */
export function entryMenuItems(entry: LibraryEntry, filter: LibraryFilter, rowActions: RowActions): HoldMenuItem[] {
  if (entry.kind === "topicPrimer") {
    return primerMenuItems("topic_primer", entry.primer.id, entry.primer.openedAt, rowActions);
  }
  if (entry.kind === "queuedPrimer") return queuedPrimerMenuItems(entry.source.id, rowActions);
  if (filter === "primers") {
    return primerMenuItems("source", entry.source.id, entry.source.primerOpenedAt, rowActions);
  }
  return sourceMenuItems(entry.source, rowActions);
}

/** The menu for an item's row: what fits where the item is, then Delete. A favorite can also be unstarred. */
export function sourceMenuItems(source: LibrarySource, rowActions: RowActions): HoldMenuItem[] {
  return [
    ...stateItems(source, rowActions),
    ...(source.favoritedAt === null
      ? []
      : [
          {
            action: "unstar",
            label: "Remove from favorites",
            icon: "star.slash" as const,
            onPick: () => {
              setFavorite(db, source.id, false);
              haptic("light");
            },
          },
        ]),
    {
      action: "delete",
      label: "Delete",
      icon: "trash",
      destructive: true,
      startsGroup: true,
      onPick: () => deleteWithUndo("source", source.id),
    },
  ];
}

function stateItems(source: LibrarySource, rowActions: RowActions): HoldMenuItem[] {
  const inInbox = source.state === "inbox" || source.state === "briefed";
  // Notes, chats and books are never queued, and a finished item has nothing left to schedule.
  if (!queueEntries(source, source.primerWords).snooze || (source.state !== "queued" && !inInbox)) return [];

  const snooze = snoozeItem("source", source.id, rowActions);
  if (source.state === "queued") {
    return [
      snooze,
      {
        action: "finish",
        label: "Mark as done…",
        icon: "checkmark.circle",
        onPick: () => rowActions.openFinish(source.id),
      },
      {
        action: "removeFromQueue",
        label: "Remove from queue",
        icon: "minus.circle",
        onPick: () => {
          returnToInbox(db, source.id);
          haptic("light");
        },
      },
    ];
  }

  return [
    {
      action: "addToQueue",
      label: "Add to queue",
      icon: "text.badge.plus",
      onPick: () => {
        readLater(db, source.id);
        haptic("success");
      },
    },
    snooze,
    ...(source.kind === "newsletter" ? [readItem(source.readAt, (read) => setRead(db, source.id, read))] : []),
  ];
}

function primerMenuItems(
  target: PrimerTarget,
  id: string,
  openedAt: string | null,
  rowActions: RowActions,
): HoldMenuItem[] {
  return [
    snoozeItem(target, id, rowActions),
    readItem(openedAt, (opened) => setPrimerOpened(db, target, id, opened)),
  ];
}

function queuedPrimerMenuItems(sourceId: string, rowActions: RowActions): HoldMenuItem[] {
  return [
    snoozeItem("source_primer", sourceId, rowActions),
    {
      action: "primerDone",
      label: "Mark as done",
      icon: "checkmark.circle",
      onPick: () => {
        finishPrimer(db, sourceId);
        haptic("success");
      },
    },
    {
      action: "removePrimer",
      label: "Remove from queue",
      icon: "minus.circle",
      onPick: () => {
        queuePrimer(db, sourceId, false);
        haptic("light");
      },
    },
  ];
}

function snoozeItem(target: SnoozeTarget, id: string, rowActions: RowActions): HoldMenuItem {
  return { action: "snooze", label: "Snooze…", icon: "clock", onPick: () => rowActions.openSnooze(target, id) };
}

function readItem(readAt: string | null, setTo: (read: boolean) => void): HoldMenuItem {
  return {
    action: "read",
    label: readAt ? "Mark as unread" : "Mark as read",
    icon: readAt ? "envelope.badge" : "envelope.open",
    onPick: () => {
      setTo(!readAt);
      haptic("light");
    },
  };
}
