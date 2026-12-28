import { Pressable, View } from "react-native";

import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { CheckBox } from "@/ui/CheckBox";

// Shared by the multi-card proposals in a chat (CardSetProposal, CardChangesProposal): each passes its own testIDs.

/** How faded an unkept card is. */
export const STRUCK = 0.45;

/** The block's top line, "▤ Cheat sheet · <title> ›": it opens what the proposal is about. */
export function HeaderLine({
  testID,
  text,
  onPress,
}: {
  testID: string;
  text: string;
  onPress: (() => void) | null;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress ?? undefined}
      disabled={onPress === null}
      hitSlop={6}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.sm,
      }}
    >
      <Text
        numberOfLines={1}
        style={{ flex: 1, fontFamily: fontFamily.semibold }}
      >
        {text}
      </Text>
      {onPress ? <Text tone="ink3">›</Text> : null}
    </Pressable>
  );
}

/** The small Keep tick: what VoiceOver and Maestro see as the checkbox; a tap on it lands on the card around it. */
export function Tick({
  testID,
  label,
  kept,
}: {
  testID: string;
  label: string;
  kept: boolean;
}) {
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: kept }}
    >
      <CheckBox checked={kept} size="small" />
    </View>
  );
}

// iOS draws a dashed border only around a whole box, so the rule is a one-point-high dashed box.
export function DashedRule() {
  const theme = useTheme();
  return (
    <View
      style={{
        height: 1,
        borderWidth: 1,
        borderRadius: 1,
        borderStyle: "dashed",
        borderColor: theme.colors.line,
      }}
    />
  );
}

type DecideButtonsProps = {
  online: boolean;
  // testIDs: `<idPrefix>-<action>` for the chrome button, `-discard` and `-offline`.
  idPrefix: string;
  action: string;
  label: string;
  // The chrome button alone is also off when nothing is kept.
  actionDisabled: boolean;
  disabled: boolean;
  onAction: () => void;
  onDiscard: () => void;
};

/** A proposal's footer, at its right: × to discard, then the chrome action (Save 3, Apply 2), or "Needs a connection" offline. */
export function DecideButtons({
  online,
  idPrefix,
  action,
  label,
  actionDisabled,
  disabled,
  onAction,
  onDiscard,
}: DecideButtonsProps) {
  const theme = useTheme();
  if (!online) {
    return (
      <Text testID={`${idPrefix}-offline`} variant="secondary" tone="ink3">
        Needs a connection
      </Text>
    );
  }
  const off = disabled || actionDisabled;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.sm,
      }}
    >
      <Pressable
        testID={`${idPrefix}-discard`}
        accessibilityLabel="Discard"
        hitSlop={10}
        disabled={disabled}
        onPress={onDiscard}
        style={{ opacity: disabled ? 0.4 : 1 }}
      >
        <Text tone="ink3" style={{ fontSize: 18 }}>
          ×
        </Text>
      </Pressable>
      <Pressable
        testID={`${idPrefix}-${action}`}
        disabled={off}
        onPress={onAction}
        style={{
          backgroundColor: theme.colors.chrome,
          borderRadius: theme.radii.chip,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: 6,
          marginLeft: theme.spacing.xs,
          opacity: off ? 0.4 : 1,
        }}
      >
        <Text
          variant="secondary"
          tone="onChrome"
          style={{ fontFamily: fontFamily.semibold }}
        >
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * A proposal that is over without being kept, on one line: what it was on the left, how it ended on the right, and an
 * optional action after it (Show, to open its rows read-only).
 */
export function CollapsedLine({
  testID,
  statusTestID,
  left,
  right,
  action,
}: {
  testID: string;
  statusTestID: string;
  left: string;
  right: string;
  action?: { testID: string; label: string; onPress: () => void };
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        gap: theme.spacing.md,
        borderWidth: 1,
        borderColor: theme.colors.cardEdge,
        backgroundColor: theme.colors.surface,
        borderRadius: theme.radii.chip,
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.sm,
      }}
    >
      <Text
        variant="secondary"
        tone="ink3"
        numberOfLines={1}
        style={{ flexShrink: 1 }}
      >
        {left}
      </Text>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.md,
        }}
      >
        <Text testID={statusTestID} variant="secondary" tone="ink3">
          {right}
        </Text>
        {action ? (
          <InlineAction
            testID={action.testID}
            label={action.label}
            onPress={action.onPress}
          />
        ) : null}
      </View>
    </View>
  );
}

/** A small underlined action after a status line (Open, Undo). */
export function InlineAction({
  testID,
  label,
  accessibilityLabel,
  disabled,
  onPress,
}: {
  testID: string;
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
      disabled={disabled}
      onPress={onPress}
    >
      <Text
        variant="secondary"
        tone="ink2"
        style={{
          textDecorationLine: "underline",
          fontFamily: fontFamily.semibold,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
