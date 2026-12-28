import type { LayoutRectangle } from "react-native";
import type { SFSymbol } from "expo-symbols";

import type { QueueEntry } from "./visibility";

export enum QueueMenuAction {
  MoveToTop = "moveToTop",
  Snooze = "snooze",
  Finish = "finish",
  RemoveFromQueue = "removeFromQueue",
  Delete = "delete",
  PrimerDone = "primerDone",
  RemovePrimer = "removePrimer",
}

// How a held row's menu draws an item. `action` names it for tests. `startsGroup`: a thicker divider goes above it, as
// iOS menus set apart their sections (and the destructive tail).
export type MenuLook = {
  action: string;
  label: string;
  icon: SFSymbol;
  destructive?: boolean;
  startsGroup?: boolean;
};

export type QueueMenuItem = MenuLook & { action: QueueMenuAction };

const item = (
  action: QueueMenuAction,
  label: string,
  icon: SFSymbol,
  options: { destructive?: boolean; startsGroup?: boolean } = {},
): QueueMenuItem => ({ action, label, icon, ...options });

/**
 * What holding a queue row offers. A queued primer leaves the queue (done, or just off it) without touching its source;
 * a source leaves it finished, deleted, or just off it (to the inbox). Move to top is left out for the row already on
 * top. The icons match the item page's "…" menu where the two share an action.
 */
export function queueMenuItems(entry: QueueEntry, isFirst: boolean): QueueMenuItem[] {
  const top = isFirst ? [] : [item(QueueMenuAction.MoveToTop, "Move to top", "arrow.up.to.line")];
  const snooze = item(QueueMenuAction.Snooze, "Snooze…", "clock", { startsGroup: !isFirst });

  if (entry.kind === "primer") {
    return [
      ...top,
      snooze,
      item(QueueMenuAction.PrimerDone, "Mark as done", "checkmark.circle"),
      item(QueueMenuAction.RemovePrimer, "Remove from queue", "minus.circle"),
    ];
  }

  return [
    ...top,
    snooze,
    item(QueueMenuAction.Finish, "Mark as done…", "checkmark.circle"),
    item(QueueMenuAction.RemoveFromQueue, "Remove from queue", "minus.circle"),
    item(QueueMenuAction.Delete, "Delete", "trash", { destructive: true, startsGroup: true }),
  ];
}

// The measures of the item page's native "…" menu (iOS 26): rows, the space above the first and below the last, and
// the gap between groups that holds their hairline divider.
// Wider than the native menu's 250, so "Change to talking point" and "Remove from favorites" fit on one line.
const MENU_WIDTH = 290;
const ITEM_HEIGHT = 42;
export const MENU_PADDING = 10;
export const GROUP_GAP = 21;
const GAP = 8;
const SIDE_INSET = 16;

// `itemTops`: each item's top, from the menu's top; the menu is as tall as `height`.
export type MenuPlace = { top: number; left: number; width: number; itemHeight: number; itemTops: number[]; height: number };
type Screen = { width: number; height: number; insetTop: number; insetBottom: number };

/** Where a held row's menu goes: just below the row, or above it when it would run off the bottom of the screen. */
export function menuPlace(frame: LayoutRectangle, items: MenuLook[], screen: Screen): MenuPlace {
  const itemTops: number[] = [];
  let height = MENU_PADDING;
  for (const entry of items) {
    if (entry.startsGroup && itemTops.length > 0) height += GROUP_GAP;
    itemTops.push(height);
    height += ITEM_HEIGHT;
  }
  height += MENU_PADDING;

  const below = frame.y + frame.height + GAP;
  const fitsBelow = below + height <= screen.height - screen.insetBottom - GAP;
  const top = fitsBelow ? below : Math.max(screen.insetTop + GAP, frame.y - GAP - height);
  const left = Math.min(frame.x + SIDE_INSET, screen.width - MENU_WIDTH - SIDE_INSET);
  return { top, left, width: MENU_WIDTH, itemHeight: ITEM_HEIGHT, itemTops, height };
}

/** Which item a point (window coordinates) is over, or null outside the menu, in its padding or on a group divider. */
export function menuItemAt(place: MenuPlace, x: number, y: number): number | null {
  if (x < place.left || x > place.left + place.width) return null;
  const offset = y - place.top;
  const index = place.itemTops.findIndex((itemTop) => offset >= itemTop && offset < itemTop + place.itemHeight);
  return index === -1 ? null : index;
}
