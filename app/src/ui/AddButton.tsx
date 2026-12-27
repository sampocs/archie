import { Ionicons } from "@expo/vector-icons";
import { Pressable } from "react-native";

import { useTheme } from "@/theme/useTheme";

import { haptic } from "./haptics";

const SIZE = 36;

/** The filled ＋ circle in a header, which opens the add sheet. */
export function AddButton({ testID, onPress }: { testID: string; onPress: () => void }) {
  const theme = useTheme();

  return (
    <Pressable
      testID={testID}
      accessibilityLabel="Add"
      onPress={() => {
        haptic("light");
        onPress();
      }}
      hitSlop={8}
      style={{
        width: SIZE,
        height: SIZE,
        borderRadius: SIZE / 2,
        backgroundColor: theme.colors.chrome,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Ionicons name="add" size={24} color={theme.colors.onChrome} />
    </Pressable>
  );
}
