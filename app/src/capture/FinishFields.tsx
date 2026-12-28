import { Pressable, View } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";

import type { Reaction } from "./types";

// The questions asked when something is finished, shared by the Add screen, the share extension and the Mark as done
// sheet so they look the same in all three.

const AMOUNTS: { reaction: Reaction; label: string }[] = [
  { reaction: "skimmed", label: "Skimmed" },
  { reaction: "full", label: "All of it" },
];

type AmountPickerProps = {
  value: Reaction | null;
  onChange: (reaction: Reaction | null) => void;
  /** Each box's testID is this, a dash and its reaction. */
  testIDPrefix: string;
};

/** "How far did you get?" over Skimmed and All of it, side by side; tapping the picked one clears it. */
export function AmountPicker({ value, onChange, testIDPrefix }: AmountPickerProps) {
  const theme = useTheme();

  return (
    <>
      <Text variant="headline">How far did you get?</Text>
      <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
        {AMOUNTS.map((amount) => (
          <Pressable
            key={amount.reaction}
            testID={`${testIDPrefix}-${amount.reaction}`}
            onPress={() => {
              haptic("selection");
              onChange(value === amount.reaction ? null : amount.reaction);
            }}
            style={{
              flex: 1,
              borderRadius: theme.radii.chip,
              paddingVertical: theme.spacing.md,
              alignItems: "center",
              borderWidth: 1.5,
              borderColor: value === amount.reaction ? theme.colors.ink2 : theme.colors.line,
            }}
          >
            <Text variant="secondary">{amount.label}</Text>
          </Pressable>
        ))}
      </View>
    </>
  );
}

type CheckRowProps = { testID: string; title: string; detail?: string; checked: boolean; onToggle: () => void };

/** A checkbox with its title, and a quieter line under it when there is more to say. */
export function CheckRow({ testID, title, detail, checked, onToggle }: CheckRowProps) {
  const theme = useTheme();
  const box = 22;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      onPress={() => {
        haptic("selection");
        onToggle();
      }}
      style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}
    >
      <View
        style={{
          width: box,
          height: box,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1.5,
          borderColor: checked ? theme.colors.chrome : theme.colors.line,
          backgroundColor: checked ? theme.colors.chrome : "transparent",
        }}
      >
        {checked ? <Text tone="onChrome">✓</Text> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="headline">{title}</Text>
        {detail ? (
          <Text variant="secondary" tone="ink3">
            {detail}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
