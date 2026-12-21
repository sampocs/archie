import { ReactNode } from "react";

import { useTheme } from "@/theme/useTheme";
import { RowBleedContext } from "@/ui/GroupedList";

import { ReorderableQueue } from "./ReorderableQueue";
import { queueLibraryEntry, swipeActions, type RowActions } from "./rowActions";
import { SwipeRow } from "./SwipeRow";
import type { QueueEntry } from "./visibility";

type QueueListProps = {
  entries: QueueEntry[];
  rowActions: RowActions;
  renderRow: (entry: QueueEntry, index: number) => ReactNode;
  // Only the first `limit` entries show (Today's Up next grows as it scrolls); Library shows them all.
  limit?: number;
  // A row follows the queue inside the same card (Show more), so the last queue row's swipe isn't rounded off.
  hasFooter?: boolean;
  testIDPrefix?: string;
};

/** The queue's rows, for inside a grouped list's card: hold and drag to reorder, swipe left to snooze or finish. */
export function QueueList({ entries, rowActions, renderRow, limit, hasFooter = false, testIDPrefix }: QueueListProps) {
  const theme = useTheme();
  const lastShown = Math.min(limit ?? entries.length, entries.length) - 1;

  return (
    <ReorderableQueue
      entries={entries}
      limit={limit}
      testIDPrefix={testIDPrefix}
      renderRow={(entry, index) => (
        <RowBleedContext.Provider
          value={{
            left: theme.spacing.lg,
            right: theme.spacing.lg,
            roundTop: index === 0,
            roundBottom: index === lastShown && !hasFooter,
          }}
        >
          <SwipeRow actions={swipeActions(queueLibraryEntry(entry), "queued", rowActions)}>
            {renderRow(entry, index)}
          </SwipeRow>
        </RowBleedContext.Provider>
      )}
    />
  );
}
