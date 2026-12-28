import { Pressable, PressableProps, StyleSheet } from "react-native";

import { fontFamily } from "../type";
import { useTheme } from "../useTheme";
import { Text } from "./Text";

const SMALL_HEIGHT = 32;

type ButtonProps = Omit<PressableProps, "children" | "style"> & {
  label: string;
  // Primary is chrome (graphite); secondary is a white surface card (card shadow), same height and radius.
  variant?: "primary" | "secondary";
  // Overrides the label's tone, e.g. a signal color for a done state.
  labelColor?: string;
  // Truncates the label to this many lines (side-by-side buttons keep to one).
  numberOfLines?: number;
  // Small sits inside a list row (Unblock, Restore).
  size?: "regular" | "small";
};

export function Button({ label, variant = "primary", labelColor, numberOfLines, size = "regular", disabled, ...rest }: ButtonProps) {
  const theme = useTheme();
  const isPrimary = variant === "primary";
  const isSmall = size === "small";

  return (
    <Pressable
      {...rest}
      disabled={disabled}
      hitSlop={isSmall ? 6 : undefined}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: isPrimary ? theme.colors.chrome : theme.colors.surface,
          borderRadius: isSmall ? theme.radii.chip : theme.radii.button,
          height: isSmall ? SMALL_HEIGHT : theme.spacing.buttonHeight,
          paddingHorizontal: isSmall ? 14 : 20,
          opacity: disabled ? 0.4 : 1,
          ...(isPrimary ? null : secondaryCard(theme.scheme === "light", theme.colors.cardEdge)),
          transform: [{ scale: pressed ? 0.97 : 1 }],
        },
      ]}
    >
      <Text
        variant={isSmall ? "secondary" : "headline"}
        tone={isPrimary ? "onChrome" : "ink"}
        numberOfLines={numberOfLines}
        style={[isSmall ? { fontFamily: fontFamily.semibold } : null, labelColor ? { color: labelColor } : null]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

// Mirrors Card: hairline + soft shadow in light, hairline border only in dark.
function secondaryCard(isLight: boolean, borderColor: string) {
  return {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor,
    ...(isLight ? { shadowColor: "#0E0E0C", shadowOpacity: 0.06, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } } : null),
  };
}

const styles = StyleSheet.create({
  button: { alignItems: "center", justifyContent: "center" },
});
