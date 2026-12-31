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

/**
 * One row of filter chips with counts. It is sized so Library's four fit across a 393pt phone with three-digit counts;
 * it scrolls sideways when they don't, as with large text.
 */
export function FilterChips<Key extends string>({ options, selected, onChange, testIDPrefix }: FilterChipsProps<Key>) {
  const theme = useTheme();

  return (
    <ScrollView
      horizontal
      // Leaves a tap on the status bar to the page: iOS ignores it when two scroll views claim it.
      scrollsToTop={false}
      // Chips that all fit leave a sideways drag to the page around them.
      alwaysBounceHorizontal={false}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 5 }}
    >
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
              alignItems: "baseline",
              gap: 3,
              paddingHorizontal: theme.spacing.sm,
              paddingVertical: 7,
              borderRadius: 999,
              backgroundColor: isSelected ? theme.colors.chrome : theme.colors.surface,
            }}
          >
            <Text variant="secondary" tone={tone} style={{ fontSize: 13 }}>
              {label}
            </Text>
            <Text
              testID={`${testIDPrefix}-count-${key}`}
              variant="secondary"
              tone={tone}
              style={{ fontSize: 11, opacity: 0.55 }}
            >
              {count}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
