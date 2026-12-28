import { ReactNode, useRef, useState } from "react";
import { useWindowDimensions, type LayoutRectangle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { finishPrimer, queuePrimer, returnToInbox, setQueuePosition } from "@/db/actions";
import { db } from "@/db/client";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { haptic } from "@/ui/haptics";

import { positionAfterMove } from "./queue";
import { menuItemAt, QueueMenuAction, queueMenuItems, queueMenuPlace, type MenuPlace, type QueueMenuItem } from "./queueMenu";
import { QueueRowMenu } from "./QueueRowMenu";
import { ReorderableQueue } from "./ReorderableQueue";
import type { RowActions } from "./rowActions";
import type { QueueEntry } from "./visibility";

type QueueListProps = {
  entries: QueueEntry[];
  rowActions: RowActions;
  renderRow: (entry: QueueEntry, index: number) => ReactNode;
  // Only the first `limit` entries show; both Today's Up next and Library's queue grow as they scroll.
  limit?: number;
  testIDPrefix?: string;
};

type OpenMenu = {
  entry: QueueEntry;
  index: number;
  frame: LayoutRectangle;
  items: QueueMenuItem[];
  place: MenuPlace;
  highlighted: number | null;
};

/**
 * The queue's rows, for inside a grouped list's card. Holding a row lifts it: moving straight away drags it to a new
 * place, and keeping still a beat opens its menu. With the menu open, sliding onto an item and letting go picks it;
 * letting go elsewhere leaves the menu open to tap.
 */
export function QueueList({ entries, rowActions, renderRow, limit, testIDPrefix }: QueueListProps) {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [menu, setMenuState] = useState<OpenMenu | null>(null);
  // The lift can arrive right after the last move, before React re-renders with its highlight; this has it already.
  const latestMenu = useRef<OpenMenu | null>(null);

  function setMenu(next: OpenMenu | null): void {
    latestMenu.current = next;
    setMenuState(next);
  }

  function open(entry: QueueEntry, frame: LayoutRectangle): void {
    const index = entries.findIndex((queued) => queued.key === entry.key);
    const items = queueMenuItems(entry, index === 0);
    const screen = { width: window.width, height: window.height, insetTop: insets.top, insetBottom: insets.bottom };
    setMenu({ entry, index, frame, items, place: queueMenuPlace(frame, items, screen), highlighted: null });
  }

  function track(x: number, y: number): void {
    const current = latestMenu.current;
    if (!current) return;
    const highlighted = menuItemAt(current.place, x, y);
    if (highlighted === current.highlighted) return;
    if (highlighted !== null) haptic("selection");
    setMenu({ ...current, highlighted });
  }

  function release(): void {
    const current = latestMenu.current;
    if (current?.highlighted == null) return;
    pick(current.entry, current.items[current.highlighted]);
  }

  function pick(entry: QueueEntry, item: QueueMenuItem): void {
    setMenu(null);
    runMenuAction(entries, entry, item.action, rowActions);
  }

  return (
    <>
      <ReorderableQueue
        entries={entries}
        limit={limit}
        testIDPrefix={testIDPrefix}
        onHold={open}
        onTrack={track}
        onRelease={release}
        renderRow={renderRow}
      />
      {menu ? (
        <QueueRowMenu
          items={menu.items}
          place={menu.place}
          highlighted={menu.highlighted}
          preview={renderRow(menu.entry, menu.index)}
          frame={menu.frame}
          onPick={(item) => pick(menu.entry, item)}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </>
  );
}

/** Carries out a menu pick; the ones that need a choice first (snooze, finish) open their sheet instead. */
function runMenuAction(entries: QueueEntry[], entry: QueueEntry, action: QueueMenuAction, rowActions: RowActions): void {
  const id = entry.source.id;
  const primer = entry.kind === "primer";

  switch (action) {
    case QueueMenuAction.Snooze:
      rowActions.openSnooze(primer ? "source_primer" : "source", id);
      return;
    case QueueMenuAction.Finish:
      rowActions.openFinish(id);
      return;
    case QueueMenuAction.MoveToTop: {
      // Sources and primers share one position space, as a drag does.
      const positions = entries.map((queued, index) => queued.position ?? index);
      const from = entries.findIndex((queued) => queued.key === entry.key);
      setQueuePosition(db, id, positionAfterMove(positions, from, 0), primer ? "source_primer" : "source");
      haptic("light");
      break;
    }
    case QueueMenuAction.RemoveFromQueue:
      returnToInbox(db, id);
      haptic("light");
      break;
    case QueueMenuAction.Delete:
      deleteWithUndo("source", id);
      break;
    case QueueMenuAction.PrimerDone:
      finishPrimer(db, id);
      haptic("success");
      break;
    case QueueMenuAction.RemovePrimer:
      queuePrimer(db, id, false);
      haptic("light");
      break;
  }
}
