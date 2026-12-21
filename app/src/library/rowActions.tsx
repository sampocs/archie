import { useRouter } from "expo-router";
import { ReactNode, useState } from "react";

import { useAskAvailable } from "@/ask/useAskAvailable";

import {
  deleteSource,
  finishPrimer,
  queuePrimer,
  setPrimerOpened,
  setRead,
  type PrimerTarget,
  type SnoozeTarget,
} from "@/db/actions";
import { db } from "@/db/client";
import { sourceCardsPath } from "@/item/sourceCards";
import { startSourceCards } from "@/item/startSourceCards";
import { requestSync } from "@/sync/useSync";
import { FinishSheet } from "@/ui/FinishSheet";
import { haptic } from "@/ui/haptics";
import { SnoozeSheet } from "@/ui/SnoozeSheet";
import { useOnline } from "@/ui/useOnline";

import type { LibrarySource } from "./join";
import type { LibraryEntry, LibraryFilter } from "./sections";
import type { SwipeAction } from "./SwipeRow";
import type { QueueEntry } from "./visibility";

// Swipe buttons and sheets are opened from any row, so the list hands rows these instead of each owning a sheet.
export type RowActions = { openSnooze: (target: SnoozeTarget, id: string) => void; openFinish: (id: string) => void };

type Sheet = { kind: "snooze"; target: SnoozeTarget; id: string } | { kind: "finish"; id: string };

/** The row actions for a list, and the snooze or finish sheet they open, to render once beside the list. */
export function useRowActions(sources: LibrarySource[]): { rowActions: RowActions; sheets: ReactNode } {
  const router = useRouter();
  const cardsPath = sourceCardsPath(useAskAvailable(), useOnline());
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const rowActions: RowActions = {
    openSnooze: (target, id) => {
      setSheet({ kind: "snooze", target, id });
      setSheetOpen(true);
    },
    openFinish: (id) => {
      setSheet({ kind: "finish", id });
      setSheetOpen(true);
    },
  };
  const finishing = sheet?.kind === "finish" ? sources.find((source) => source.id === sheet.id) : undefined;

  const sheets = (
    <>
      {sheet?.kind === "snooze" ? (
        <SnoozeSheet target={sheet.target} id={sheet.id} visible={sheetOpen} onClose={() => setSheetOpen(false)} />
      ) : null}
      {sheet?.kind === "finish" ? (
        <FinishSheet
          key={sheet.id}
          sourceId={sheet.id}
          primerWords={finishing?.primerWords ?? null}
          cardsOff={finishing?.cardsOff === 1}
          cardsPath={cardsPath}
          onMakeCards={() => {
            if (finishing && cardsPath !== null) startSourceCards(router, finishing, cardsPath);
          }}
          visible={sheetOpen}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}
    </>
  );
  return { rowActions, sheets };
}

export function queueLibraryEntry(entry: QueueEntry): LibraryEntry {
  return { kind: entry.kind === "source" ? "source" : "queuedPrimer", source: entry.source };
}

/** The swipe buttons for a row: what fits its state, or none. Every action syncs right away. */
export function swipeActions(entry: LibraryEntry, filter: LibraryFilter, rowActions: RowActions): SwipeAction[] {
  if (entry.kind === "topicPrimer") {
    return primerActions("topic_primer", entry.primer.id, entry.primer.openedAt, rowActions);
  }
  if (entry.kind === "queuedPrimer") return queuedPrimerActions(entry.source.id, rowActions);

  const source = entry.source;
  const snoozeAction: SwipeAction = {
    key: "snooze",
    label: "Snooze",
    tone: "neutral",
    testID: `swipe-snooze-${source.id}`,
    onPress: () => rowActions.openSnooze("source", source.id),
  };

  if (filter === "primers") return primerActions("source", source.id, source.primerOpenedAt, rowActions);
  if (source.state === "queued") {
    return [
      snoozeAction,
      {
        key: "finish",
        label: "Finished",
        tone: "gotIt",
        testID: `swipe-finish-${source.id}`,
        onPress: () => rowActions.openFinish(source.id),
      },
    ];
  }
  if (source.kind === "newsletter" && (source.state === "inbox" || source.state === "briefed")) {
    return [
      snoozeAction,
      {
        key: "read",
        label: source.readAt ? "Mark unread" : "Mark read",
        tone: "chrome",
        testID: `swipe-read-${source.id}`,
        onPress: () => {
          setRead(db, source.id, !source.readAt);
          haptic("light");
          requestSync();
        },
      },
    ];
  }
  if (source.state === "consumed") {
    return [
      {
        key: "delete",
        label: "Delete",
        tone: "missed",
        testID: `swipe-delete-${source.id}`,
        onPress: () => {
          deleteSource(db, source.id);
          haptic("success");
          requestSync();
        },
      },
    ];
  }
  return [];
}

function primerActions(target: PrimerTarget, id: string, openedAt: string | null, rowActions: RowActions): SwipeAction[] {
  return [
    {
      key: "snooze",
      label: "Snooze",
      tone: "neutral",
      testID: `swipe-snooze-${id}`,
      onPress: () => rowActions.openSnooze(target, id),
    },
    {
      key: "read",
      label: openedAt ? "Mark unread" : "Mark read",
      tone: "chrome",
      testID: `swipe-read-${id}`,
      onPress: () => {
        setPrimerOpened(db, target, id, !openedAt);
        haptic("light");
        requestSync();
      },
    },
  ];
}

// A queued primer swipes like a queued source: done (off the queue, read), snooze, or just off the queue.
function queuedPrimerActions(sourceId: string, rowActions: RowActions): SwipeAction[] {
  return [
    {
      key: "snooze",
      label: "Snooze",
      tone: "neutral",
      testID: `swipe-snooze-primer-${sourceId}`,
      onPress: () => rowActions.openSnooze("source_primer", sourceId),
    },
    {
      key: "remove",
      label: "Remove",
      tone: "chrome",
      testID: `swipe-remove-primer-${sourceId}`,
      onPress: () => {
        queuePrimer(db, sourceId, false);
        haptic("light");
        requestSync();
      },
    },
    {
      key: "done",
      label: "Done",
      tone: "gotIt",
      testID: `swipe-done-primer-${sourceId}`,
      onPress: () => {
        finishPrimer(db, sourceId);
        haptic("success");
        requestSync();
      },
    },
  ];
}
