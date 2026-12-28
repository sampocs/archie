import type { ReactNode } from "react";
import type { LayoutRectangle } from "react-native";

import { finishPrimer, queuePrimer, returnToInbox, setQueuePosition } from "@/db/actions";
import { db } from "@/db/client";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { haptic } from "@/ui/haptics";

import { useHoldMenu } from "./HoldRow";
import { positionAfterMove } from "./queue";
import { QueueMenuAction, queueMenuItems } from "./queueMenu";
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

/**
 * The queue's rows, for inside a grouped list's card. Holding a row lifts it: moving straight away drags it to a new
 * place, and keeping still a beat opens its menu. With the menu open, sliding onto an item and letting go picks it;
 * letting go elsewhere leaves the menu open to tap.
 */
export function QueueList({ entries, rowActions, renderRow, limit, testIDPrefix }: QueueListProps) {
  const menu = useHoldMenu();

  function open(entry: QueueEntry, frame: LayoutRectangle): void {
    const index = entries.findIndex((queued) => queued.key === entry.key);
    const items = queueMenuItems(entry, index === 0).map((item) => ({
      ...item,
      onPick: () => runMenuAction(entries, entry, item.action, rowActions),
    }));
    menu.open({ items, frame, preview: renderRow(entry, index) });
  }

  return (
    <>
      <ReorderableQueue
        entries={entries}
        limit={limit}
        testIDPrefix={testIDPrefix}
        onHold={open}
        onTrack={menu.track}
        onRelease={menu.release}
        renderRow={renderRow}
      />
      {menu.element}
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
