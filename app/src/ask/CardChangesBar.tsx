import { Pressable, View } from "react-native";

import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";

import { applyCardChanges } from "./api";
import { applyLabel, waitingLine, type CardChangesView } from "./cardChanges";
import { useCardChangesActions } from "./CardChangesProposal";
import { keptIndices } from "./cardSets";

type CardChangesBarProps = {
  changes: CardChangesView;
  kept: boolean[];
  online: boolean;
  // Scrolls the chat back to the proposal, which hides the bar.
  onView: () => void;
  onToast: (message: string) => void;
  onApplied?: () => void;
};

/**
 * Above the composer while the chat's open card changes are scrolled out of view: "▤ 2 card changes waiting" and the
 * proposal's Apply. Tapping the bar scrolls back up to the proposal; Apply applies the rows not skipped there, as the
 * proposal's own Apply does. Offline only the line shows, since Apply needs a connection.
 */
export function CardChangesBar({
  changes,
  kept,
  online,
  onView,
  onToast,
  onApplied,
}: CardChangesBarProps) {
  const theme = useTheme();
  const { busy, act } = useCardChangesActions(onToast, onApplied);
  const keptCount = keptIndices(kept).length;
  const off = busy || keptCount === 0;

  return (
    <Pressable
      testID="card-changes-bar"
      accessibilityRole="button"
      accessibilityHint="Scrolls back to the card changes"
      onPress={onView}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.md,
        backgroundColor: theme.colors.chrome,
        borderRadius: theme.radii.card,
        paddingLeft: theme.spacing.md,
        paddingRight: theme.spacing.sm,
        minHeight: 44,
      }}
    >
      <Text
        variant="secondary"
        tone="onChrome"
        numberOfLines={1}
        style={{ flex: 1, fontFamily: fontFamily.semibold }}
      >
        {`▤ ${waitingLine(keptCount)}`}
      </Text>
      {online ? (
        <Pressable
          testID="card-changes-bar-apply"
          disabled={off}
          hitSlop={6}
          onPress={() =>
            act(
              (key) =>
                applyCardChanges({
                  proposalId: changes.id,
                  kept: keptIndices(kept),
                  sessionKey: key,
                }),
              null,
            )
          }
          style={{
            backgroundColor: theme.colors.surface,
            borderRadius: theme.radii.chip,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: 6,
            opacity: off ? 0.5 : 1,
          }}
        >
          <Text variant="secondary" style={{ fontFamily: fontFamily.semibold }}>
            {applyLabel(keptCount)}
          </Text>
        </Pressable>
      ) : (
        <View style={{ paddingRight: theme.spacing.sm }}>
          <Text variant="secondary" tone="onChrome">
            ⌃
          </Text>
        </View>
      )}
    </Pressable>
  );
}
