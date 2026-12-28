import { Ionicons } from "@expo/vector-icons";
import { View } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

/** The line under an item's title: a clock and how long the original and its summary take. */
export function ItemLengths({ text }: { text: string }) {
  const theme = useTheme();

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.xs }}>
      <Ionicons name="time-outline" size={16} color={theme.colors.ink2} />
      <Text testID="item-lengths" variant="secondary" tone="ink2" style={{ flexShrink: 1 }}>
        {text}
      </Text>
    </View>
  );
}
