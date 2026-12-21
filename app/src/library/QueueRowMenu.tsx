import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, ZoomIn } from "react-native-reanimated";
import { FullWindowOverlay } from "react-native-screens";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import type { MenuPlace, QueueMenuItem } from "./queueMenu";

type QueueRowMenuProps = {
  items: QueueMenuItem[];
  // Where the menu sits, in window coordinates (`queueMenuPlace`).
  place: MenuPlace;
  // The item the held finger is over, shown pressed; letting go there picks it.
  highlighted: number | null;
  onPick: (item: QueueMenuItem) => void;
  onClose: () => void;
};

const OPEN_MS = 160;

/**
 * The menu a held queue row opens. It is drawn in an overlay window rather than a modal: presenting a modal would
 * cancel the touch still holding the row, and that touch must stay alive so moving it can turn the hold into a drag.
 * A touch anywhere outside the menu closes it.
 */
export function QueueRowMenu({ items, place, highlighted, onPick, onClose }: QueueRowMenuProps) {
  const theme = useTheme();

  return (
    <FullWindowOverlay>
      <Animated.View entering={FadeIn.duration(OPEN_MS)} exiting={FadeOut.duration(OPEN_MS)} style={StyleSheet.absoluteFill}>
        {/* A touch start, not a tap, closes it: a scroll that begins outside the menu shouldn't leave it hanging. */}
        <View testID="queue-menu-backdrop" style={StyleSheet.absoluteFill} onTouchStart={onClose} />
        <Animated.View
          testID="queue-menu"
          entering={ZoomIn.duration(OPEN_MS)}
          style={{
            position: "absolute",
            top: place.top,
            left: place.left,
            width: place.width,
            borderRadius: 14,
            overflow: "hidden",
            backgroundColor: theme.colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.cardEdge,
            shadowColor: "#000000",
            shadowOpacity: 0.2,
            shadowRadius: 18,
            shadowOffset: { width: 0, height: 8 },
          }}
        >
          {items.map((item, index) => (
            <Pressable
              key={item.action}
              testID={`queue-menu-${item.action}`}
              accessibilityRole="menuitem"
              onPress={() => onPick(item)}
              style={({ pressed }) => ({
                height: place.itemHeight,
                justifyContent: "center",
                paddingHorizontal: theme.spacing.lg,
                backgroundColor: pressed || index === highlighted ? theme.colors.press : theme.colors.surface,
                borderTopWidth: index > 0 ? StyleSheet.hairlineWidth : 0,
                borderTopColor: theme.colors.line,
              })}
            >
              <Text style={item.destructive ? { color: theme.signals.missed } : undefined}>{item.label}</Text>
            </Pressable>
          ))}
        </Animated.View>
      </Animated.View>
    </FullWindowOverlay>
  );
}
