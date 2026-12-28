import { View } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

const SIZES = { regular: 22, small: 18 } as const;

/** The app's one checkbox, drawn only: the row around it takes the tap and says what it is. */
export function CheckBox({ checked, size = "regular" }: { checked: boolean; size?: keyof typeof SIZES }) {
  const theme = useTheme();
  const side = SIZES[size];

  return (
    <View
      style={{
        width: side,
        height: side,
        borderRadius: Math.round(side * 0.27),
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1.5,
        borderColor: checked ? theme.colors.chrome : theme.colors.ink3,
        backgroundColor: checked ? theme.colors.chrome : "transparent",
      }}
    >
      {checked ? (
        <Text tone="onChrome" allowFontScaling={false} style={{ fontSize: Math.round(side * 0.64) }}>
          ✓
        </Text>
      ) : null}
    </View>
  );
}
