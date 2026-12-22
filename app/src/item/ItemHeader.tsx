import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import type * as schema from "@/db/schema";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { ArtworkTile } from "@/ui/ArtworkTile";
import { Kicker } from "@/ui/Kicker";
import { monogramFor } from "@/ui/monogram";
import { ProcessingLine } from "@/ui/ProcessingLine";
import { BOOK_KIND, colorDomain, datedByline, kindLabel } from "@/ui/sourceLabels";
import { useNow } from "@/ui/useNow";

type SourceRow = typeof schema.sources.$inferSelect;

export const REACTION_LABELS: Record<string, string> = {
  skimmed: "Skimmed",
  full: "All of it",
  // Retired verdicts, still on older sources.
  easy: "Easy",
  mostly: "Mostly followed",
  lost: "Parts lost me",
};

function Chip({ testID, label, onPress }: { testID: string; label: string; onPress?: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      disabled={!onPress}
      onPress={onPress}
      style={{
        backgroundColor: theme.colors.press,
        borderRadius: theme.radii.chip,
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.xs,
      }}
    >
      <Text variant="secondary">{label}</Text>
    </Pressable>
  );
}

/** Cover (a book's as a portrait), kicker, dated by-line, and the reaction/topic chips with the item's status after them. */
export function ItemHeader({
  source,
  topicName,
  kicker,
  status,
}: {
  source: SourceRow;
  topicName: string | null;
  // Replaces the domain-and-kind kicker, e.g. a signup confirmation's "Newsletter · Signup confirmation".
  kicker?: { label: string; suffix?: string };
  // Where the item is (Queued, Inbox, …), on the chips' line so it doesn't take a line of its own.
  status?: ReactNode;
}) {
  const theme = useTheme();
  const router = useRouter();
  const now = useNow();
  const showTopic = source.topicId !== null && topicName !== null;

  return (
    <View style={{ gap: theme.spacing.md }}>
      <View style={{ flexDirection: "row", gap: theme.spacing.md, alignItems: "center" }}>
        <ArtworkTile
          imageUrl={source.imageUrl}
          domain={colorDomain(source)}
          monogram={monogramFor(source)}
          size={source.kind === BOOK_KIND ? 120 : 92}
          circle={source.kind === "x"}
          portrait={source.kind === BOOK_KIND}
        />
        <View style={{ flex: 1, gap: theme.spacing.xs }}>
          <Kicker domain={colorDomain(source)} label={kicker?.label} suffix={kicker ? kicker.suffix : kindLabel(source.kind)} />
          <Text testID="item-byline" variant="secondary" tone="ink2">
            {/* The star is repeated in the by-line so it's visible below the navbar too. */}
            {`${datedByline(source, now)}${source.favoritedAt ? " · ★ Favorite" : ""}`}
          </Text>
        </View>
      </View>
      {source.reaction || showTopic || status ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing.sm }}>
          {source.reaction ? (
            <Chip testID="item-reaction-chip" label={REACTION_LABELS[source.reaction] ?? source.reaction} />
          ) : null}
          {showTopic ? (
            <Chip testID="item-topic-chip" label={topicName} onPress={() => router.push(`/topic/${source.topicId}`)} />
          ) : null}
          {status}
        </View>
      ) : null}
      <ProcessingLine source={source} />
    </View>
  );
}
