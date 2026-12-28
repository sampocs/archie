import { ReactNode, useContext } from "react";
import { View, type AccessibilityRole, type StyleProp, type ViewStyle } from "react-native";

import { useTheme } from "@/theme/useTheme";

import { RowInsetContext } from "./GroupedList";
import { haptic } from "./haptics";
import { Tappable } from "./Tappable";

type RowPressableProps = {
  onPress: () => void;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  // The row starts partway across, after a control of its own (a tick), so its tint stops at its own left edge.
  startsInside?: boolean;
};

// A scroll that begins on a row shouldn't flash it.
const PRESS_DELAY_MS = 70;

/** A row in a list that opens something: it tints out to the card's edges under the finger and ticks when tapped. */
export function RowPressable({ onPress, children, style, startsInside = false, ...rest }: RowPressableProps) {
  const theme = useTheme();
  const inset = useContext(RowInsetContext);
  const radius = theme.radii.card;

  return (
    <Tappable
      {...rest}
      unstable_pressDelay={PRESS_DELAY_MS}
      onPress={() => {
        haptic("light");
        onPress();
      }}
      style={style}
    >
      {({ pressed }) => (
        <>
          {pressed ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: startsInside ? 0 : -inset.left,
                right: -inset.right,
                backgroundColor: theme.colors.press,
                borderTopLeftRadius: inset.roundTop && !startsInside ? radius : 0,
                borderTopRightRadius: inset.roundTop ? radius : 0,
                borderBottomLeftRadius: inset.roundBottom && !startsInside ? radius : 0,
                borderBottomRightRadius: inset.roundBottom ? radius : 0,
              }}
            />
          ) : null}
          {children}
        </>
      )}
    </Tappable>
  );
}
