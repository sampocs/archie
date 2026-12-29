import { eq, inArray } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { MAKE_CARDS_MESSAGE } from "@/ask/cardSets";
import { openChat } from "@/ask/openChat";
import { ThinkingRow } from "@/ask/ThinkingRow";
import { useAskAvailable } from "@/ask/useAskAvailable";
import { clearNoteCardsWaiting, markNoteCardsWaiting } from "@/db/actions";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { cardsReadiness, savedItem } from "@/item/cardsReady";
import { requestSync } from "@/sync/useSync";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { useOnline } from "@/ui/useOnline";

// A summary usually takes about ten seconds; the regular sync polls once a minute.
const POLL_MS = 3_000;

/**
 * Target of `archie://ask/make-cards?source=<id>` (Make cards now, in the share sheet or Add): waits for the link just
 * saved to be read, then opens the chat that makes its cards. The item stays on Today's waiting list until that chat
 * opens, so leaving early loses nothing. With no session the root layout shows sign-in instead of this route.
 */
export default function MakeCardsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { source: sourceId = "" } = useLocalSearchParams<{ source: string }>();
  const online = useOnline();
  const askAvailable = useAskAvailable();
  const [startedAt] = useState(() => Date.now());
  const item = useSavedItem(sourceId);
  const readiness = cardsReadiness(item);

  // Usually already there; this covers a share whose hand-over through the Keychain failed.
  useEffect(() => {
    if (sourceId) markNoteCardsWaiting(db, sourceId);
  }, [sourceId]);

  useEffect(() => {
    if (!online || readiness === "ready") return;
    requestSync();
    const timer = setInterval(requestSync, POLL_MS);
    return () => clearInterval(timer);
  }, [online, readiness]);

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !item || readiness !== "ready" || !online || askAvailable !== true) return;
    opened.current = true;
    // Today's banner must not offer again what this chat is about to make.
    clearNoteCardsWaiting(db, sourceId);
    clearNoteCardsWaiting(db, item.id);
    // Over Today, as from its banner: saving the cards closes the chat and lands there, not on whatever was open before.
    router.dismissTo("/(tabs)/today");
    openChat(router, { kind: "source", id: item.id, title: item.title ?? item.url }, MAKE_CARDS_MESSAGE, true);
  }, [item, readiness, online, askAvailable, sourceId, router]);

  return (
    <Screen title="Make cards" onBack={() => router.dismissTo("/(tabs)/today")}>
      {item ? (
        <Text variant="headline" numberOfLines={2}>
          {item.title ?? item.url}
        </Text>
      ) : null}
      {askAvailable === false ? (
        <Text testID="make-cards-unavailable" tone="ink2">
          Ask isn't available on this account
        </Text>
      ) : readiness === "unreadable" ? (
        <Text testID="make-cards-unreadable" tone="ink2">
          Archie couldn't read this link, so there's nothing to make cards from yet.
        </Text>
      ) : (
        <View testID="make-cards-reading" style={{ gap: theme.spacing.md }}>
          {online ? <ThinkingRow label="Reading it…" startedAt={startedAt} /> : <Text tone="ink2">Needs a connection</Text>}
          <Text variant="secondary" tone="ink3">
            You can leave. If you do, the cards wait for you on Today.
          </Text>
        </View>
      )}
    </Screen>
  );
}

/** The saved link's item, read live: its own row, or the one the server merged it into. */
function useSavedItem(sourceId: string) {
  const { data: saved } = useLiveQuery(
    db.select().from(schema.sources).where(eq(schema.sources.id, sourceId)),
    [sourceId],
  );
  const mergedIntoId = saved[0]?.mergedIntoId ?? null;
  const { data: rows } = useLiveQuery(
    db
      .select()
      .from(schema.sources)
      .where(inArray(schema.sources.id, mergedIntoId ? [sourceId, mergedIntoId] : [sourceId])),
    [sourceId, mergedIntoId],
  );
  return savedItem(rows, sourceId);
}
