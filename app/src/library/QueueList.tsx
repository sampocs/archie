import { ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useWindowDimensions, type LayoutRectangle } from "react-native";
import { FullWindowOverlay } from "react-native-screens";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { deleteSource, finishPrimer, queuePrimer, returnToInbox, setQueuePosition } from "@/db/actions";
import { db } from "@/db/client";
import { requestSync } from "@/sync/useSync";
import { TabBarInsetContext } from "@/theme/tabBarInset";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";
import { Toast } from "@/ui/Toast";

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
  // Only the first `limit` entries show (Today's Up next grows as it scrolls); Library shows them all.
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
export function QueueList({ entries: allEntries, rowActions, renderRow, limit, testIDPrefix }: QueueListProps) {
  const theme = useTheme();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const tabBarInset = useContext(TabBarInsetContext);
  const deletion = usePendingDelete();
  // A source waiting out its Undo is already gone from the list, with its queued primer.
  const entries = allEntries.filter((entry) => entry.source.id !== deletion.pendingId);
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
    if (item.action === QueueMenuAction.Delete) {
      deletion.start(entry.source.id);
      haptic("success");
      return;
    }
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
      {deletion.pendingId ? (
        // Its own overlay window, so the toast floats over the tab bar's screen rather than scrolling with the list.
        <FullWindowOverlay>
          <Toast
            message="Deleted"
            actionLabel="Undo"
            onAction={deletion.undo}
            onHide={deletion.commit}
            bottom={tabBarInset + theme.spacing.lg}
          />
        </FullWindowOverlay>
      ) : null}
    </>
  );
}

/**
 * Delete waits out its Undo before it happens: the server has no undelete, so the row only hides until the toast goes,
 * and the delete is sent then. A second delete, or leaving the screen, sends the one still waiting at once.
 */
function usePendingDelete(): { pendingId: string | null; start: (id: string) => void; undo: () => void; commit: () => void } {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pending = useRef<string | null>(null);

  const commit = useCallback(() => {
    const id = pending.current;
    pending.current = null;
    setPendingId(null);
    if (id === null) return;
    deleteSource(db, id);
    requestSync();
  }, []);

  const undo = useCallback(() => {
    pending.current = null;
    setPendingId(null);
  }, []);

  const start = useCallback(
    (id: string) => {
      commit();
      pending.current = id;
      setPendingId(id);
    },
    [commit],
  );

  useEffect(() => commit, [commit]);

  return { pendingId, start, undo, commit };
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
      // Handled by the caller, which holds it back for Undo.
      return;
    case QueueMenuAction.PrimerDone:
      finishPrimer(db, id);
      haptic("success");
      break;
    case QueueMenuAction.RemovePrimer:
      queuePrimer(db, id, false);
      haptic("light");
      break;
  }
  requestSync();
}
