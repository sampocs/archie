import { Pressable, ScrollView } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import { haptic } from "./haptics";

type FilterChipsProps<Key extends string> = {
  options: { key: Key; label: string; count: number }[];
  selected: Key;
  onChange: (key: Key) => void;
  // Each chip is `<prefix>-<key>` and its count `<prefix>-count-<key>`.
  testIDPrefix: string;
};

/** One row of filter chips with counts; it scrolls sideways when they don't fit. */
export function FilterChips<Key extends string>({ options, selected, onChange, testIDPrefix }: FilterChipsProps<Key>) {
  const theme = useTheme();

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.spacing.sm }}>
      {options.map(({ key, label, count }) => {
        const isSelected = key === selected;
        const tone = isSelected ? "onChrome" : "ink2";
        return (
          <Pressable
            key={key}
            testID={`${testIDPrefix}-${key}`}
            onPress={() => {
              haptic("selection");
              onChange(key);
            }}
            style={{
              flexDirection: "row",
              gap: theme.spacing.xs,
              paddingHorizontal: theme.spacing.md,
              paddingVertical: 7,
              borderRadius: 999,
              backgroundColor: isSelected ? theme.colors.chrome : theme.colors.surface,
            }}
          >
            <Text variant="secondary" tone={tone}>
              {label}
            </Text>
            <Text testID={`${testIDPrefix}-count-${key}`} variant="secondary" tone={tone} style={{ opacity: 0.55 }}>
              {count}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
