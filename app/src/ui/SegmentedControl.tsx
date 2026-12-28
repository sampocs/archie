import { Pressable, StyleSheet, View } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import { haptic } from "./haptics";

type SegmentedControlProps<Key extends string> = {
  options: readonly { key: Key; label: string }[];
  value: Key;
  onChange: (key: Key) => void;
  // Each segment's testID is this, a dash and its key.
  testIDPrefix: string;
};

/** The app's one sliding toggle: a few choices side by side, the chosen one raised. */
export function SegmentedControl<Key extends string>({ options, value, onChange, testIDPrefix }: SegmentedControlProps<Key>) {
  const theme = useTheme();

  return (
    <View style={{ flexDirection: "row", backgroundColor: theme.colors.press, borderRadius: 10, padding: 2 }}>
      {options.map(({ key, label }) => {
        const selected = key === value;
        return (
          <Pressable
            key={key}
            testID={`${testIDPrefix}-${key}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => {
              if (selected) return;
              haptic("selection");
              onChange(key);
            }}
            style={[
              { flex: 1, alignItems: "center", paddingVertical: theme.spacing.sm, borderRadius: 8 },
              selected ? { backgroundColor: theme.colors.surface } : null,
              selected && theme.scheme === "light" ? styles.shadow : null,
            ]}
          >
            <Text variant="secondary" tone={selected ? "ink" : "ink3"}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  shadow: { shadowColor: "#0E0E0C", shadowOpacity: 0.1, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } },
});
