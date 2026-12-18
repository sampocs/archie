import { useRouter } from "expo-router";
import { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { dropCard } from "@/db/actions";
import { db } from "@/db/client";
import { SwipeRow } from "@/library/SwipeRow";
import type { CardRow } from "@/review/types";
import { requestSync } from "@/sync/useSync";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";

// A highlighted row's tint: the partly signal at 12% (hex alpha), over the row's surface.
const HIGHLIGHT_ALPHA = "1F";

type CardListRowProps = {
  card: CardRow;
  // The grey line under the question, e.g. "Concept · Due today"; " · Edited" is added for an edited card.
  detail: string;
  index: number;
  // Row, Remove and Versions test ids are `${testIDPrefix}-row-${index}`, `-remove-` and `-versions-`.
  testIDPrefix: string;
  // Offers a Versions swipe action on an edited card.
  onVersions?: () => void;
  end?: ReactNode;
  // Before the question, e.g. a tick with its own tap target.
  start?: ReactNode;
  // The card page's back label (where the row lives, e.g. "Review"); "Back" when absent.
  backLabel?: string;
  // Called on a tap instead of opening the card's page, for a list that navigates itself (a sheet closes first).
  onPress?: () => void;
  // Marks the row with a tint, e.g. the card being reviewed in the session's card set.
  highlighted?: boolean;
};

/**
 * One card in a list: its question and detail line; tap opens the card's page (or calls `onPress`), swipe to Remove
 * (or see Versions).
 */
export function CardListRow({
  card,
  detail,
  index,
  testIDPrefix,
  onVersions,
  end,
  start,
  backLabel,
  onPress,
  highlighted = false,
}: CardListRowProps) {
  const theme = useTheme();
  const router = useRouter();
  const edited = card.version > 1;

  return (
    <SwipeRow
      tint={highlighted ? `${theme.signals.partly}${HIGHLIGHT_ALPHA}` : undefined}
      actions={[
        ...(edited && onVersions
          ? [
              {
                key: "versions",
                label: "Versions",
                tone: "neutral" as const,
                testID: `${testIDPrefix}-versions-${index}`,
                onPress: onVersions,
              },
            ]
          : []),
        {
          key: "remove",
          label: "Remove",
          tone: "missed",
          testID: `${testIDPrefix}-remove-${index}`,
          onPress: () => {
            dropCard(db, card.id);
            requestSync();
            haptic("success");
          },
        },
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}>
        {/* Outside the row's Pressable, which VoiceOver and Maestro see as one element that hides what is inside it. */}
        {start}
        <Pressable
          testID={`${testIDPrefix}-row-${index}`}
          onPress={onPress ?? (() => router.push({ pathname: "/card/[id]", params: { id: card.id, from: backLabel } }))}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: theme.spacing.md, paddingVertical: theme.spacing.md }}
        >
          <View style={{ flex: 1, gap: theme.spacing.xs }}>
            <Text>{card.question}</Text>
            <Text variant="secondary" tone="ink3">
              {`${detail}${edited ? " · Edited" : ""}`}
            </Text>
          </View>
          {end}
        </Pressable>
      </View>
    </SwipeRow>
  );
}
