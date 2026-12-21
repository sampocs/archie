import type { LayoutRectangle } from "react-native";

import type { QueueEntry } from "./visibility";

export enum QueueMenuAction {
  MoveToTop = "moveToTop",
  Snooze = "snooze",
  Finish = "finish",
  BackToInbox = "backToInbox",
  Delete = "delete",
  PrimerDone = "primerDone",
  RemovePrimer = "removePrimer",
}

export type QueueMenuItem = { action: QueueMenuAction; label: string; destructive: boolean };

const item = (action: QueueMenuAction, label: string, destructive = false): QueueMenuItem => ({
  action,
  label,
  destructive,
});

/**
 * What holding a queue row offers. A queued primer leaves the queue (done, or just off it) without touching its source;
 * a source can go back to the inbox only if it came from one (a newsletter), and every other way out is Finished or
 * Delete. Move to top is left out for the row already on top.
 */
export function queueMenuItems(entry: QueueEntry, isFirst: boolean): QueueMenuItem[] {
  const top = isFirst ? [] : [item(QueueMenuAction.MoveToTop, "Move to top")];

  if (entry.kind === "primer") {
    return [
      ...top,
      item(QueueMenuAction.Snooze, "Snooze…"),
      item(QueueMenuAction.PrimerDone, "Mark done"),
      item(QueueMenuAction.RemovePrimer, "Remove from queue"),
    ];
  }

  const inbox = entry.source.kind === "newsletter" ? [item(QueueMenuAction.BackToInbox, "Back to inbox")] : [];
  return [
    ...top,
    item(QueueMenuAction.Snooze, "Snooze…"),
    item(QueueMenuAction.Finish, "Finished…"),
    ...inbox,
    item(QueueMenuAction.Delete, "Delete", true),
  ];
}

const MENU_WIDTH = 250;
const ITEM_HEIGHT = 46;
const GAP = 8;
const SIDE_INSET = 16;

export type MenuPlace = { top: number; left: number; width: number; itemHeight: number };
type Screen = { width: number; height: number; insetTop: number; insetBottom: number };

/** Where a held row's menu goes: just below the row, or above it when it would run off the bottom of the screen. */
export function queueMenuPlace(frame: LayoutRectangle, itemCount: number, screen: Screen): MenuPlace {
  const height = itemCount * ITEM_HEIGHT;
  const below = frame.y + frame.height + GAP;
  const fitsBelow = below + height <= screen.height - screen.insetBottom - GAP;
  const top = fitsBelow ? below : Math.max(screen.insetTop + GAP, frame.y - GAP - height);
  const left = Math.min(frame.x + SIDE_INSET, screen.width - MENU_WIDTH - SIDE_INSET);
  return { top, left, width: MENU_WIDTH, itemHeight: ITEM_HEIGHT };
}

/** Which item a point (window coordinates) is over, or null outside the menu. */
export function menuItemAt(place: MenuPlace, itemCount: number, x: number, y: number): number | null {
  if (x < place.left || x > place.left + place.width || y < place.top) return null;
  const index = Math.floor((y - place.top) / place.itemHeight);
  return index < itemCount ? index : null;
}
