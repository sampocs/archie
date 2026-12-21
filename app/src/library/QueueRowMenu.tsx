import { BlurView } from "expo-blur";
import { SymbolView } from "expo-symbols";
import { ReactNode } from "react";
import { Pressable, Text as RNText, StyleSheet, View, type LayoutRectangle } from "react-native";
import Animated, { FadeIn, FadeOut, ZoomIn } from "react-native-reanimated";
import { FullWindowOverlay } from "react-native-screens";

import { useTheme } from "@/theme/useTheme";

import { GROUP_GAP, type MenuPlace, type QueueMenuItem } from "./queueMenu";

type QueueRowMenuProps = {
  items: QueueMenuItem[];
  // Where the menu sits, in window coordinates (`queueMenuPlace`).
  place: MenuPlace;
  // The item the held finger is over, shown pressed; letting go there picks it.
  highlighted: number | null;
  // The held row, drawn again over the dimmed screen at `frame` (its content's place in the window), still lifted,
  // so it is plain which row the menu belongs to after the finger lets go.
  preview: ReactNode;
  frame: LayoutRectangle;
  onPick: (item: QueueMenuItem) => void;
  onClose: () => void;
};

const OPEN_MS = 160;
const LIFT_SCALE = 1.02;
// The row's content sits inside the card's padding; its lifted copy spans the card's width again.
const ROW_INSET = 16;
const DIM = { light: "rgba(14, 14, 12, 0.18)", dark: "rgba(0, 0, 0, 0.45)" } as const;
// iOS menu colors over its material: the row separators, the thicker group divider, a pressed row, and red for
// destructive items (systemRed).
const MENU_RADIUS = 13;
const ITEM_DIVIDER = { light: "rgba(60, 60, 67, 0.29)", dark: "rgba(84, 84, 88, 0.6)" } as const;
const GROUP_DIVIDER = { light: "rgba(0, 0, 0, 0.08)", dark: "rgba(0, 0, 0, 0.3)" } as const;
const HIGHLIGHT = { light: "rgba(0, 0, 0, 0.1)", dark: "rgba(255, 255, 255, 0.12)" } as const;
const DESTRUCTIVE = "#FF3B30";

/**
 * The menu a held queue row opens. It is drawn in an overlay window rather than a modal: presenting a modal would
 * cancel the touch still holding the row, and that touch must stay alive so moving it can turn the hold into a drag.
 * A touch anywhere outside the menu closes it.
 */
export function QueueRowMenu({ items, place, highlighted, preview, frame, onPick, onClose }: QueueRowMenuProps) {
  const theme = useTheme();

  return (
    <FullWindowOverlay>
      <Animated.View entering={FadeIn.duration(OPEN_MS)} exiting={FadeOut.duration(OPEN_MS)} style={StyleSheet.absoluteFill}>
        {/* A touch start, not a tap, closes it: a scroll that begins outside the menu shouldn't leave it hanging. */}
        <View
          testID="queue-menu-backdrop"
          style={[StyleSheet.absoluteFill, { backgroundColor: DIM[theme.scheme] }]}
          onTouchStart={onClose}
        />
        {/* Only a picture of the row: touches pass through to the backdrop, and it stays out of the accessibility tree. */}
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            top: frame.y,
            left: frame.x - ROW_INSET,
            width: frame.width + 2 * ROW_INSET,
            paddingHorizontal: ROW_INSET,
            borderRadius: theme.radii.card,
            backgroundColor: theme.colors.surface,
            transform: [{ scale: LIFT_SCALE }],
            shadowColor: theme.colors.ink,
            shadowOpacity: 0.18,
            shadowRadius: 10,
            shadowOffset: { width: 0, height: 4 },
          }}
        >
          {preview}
        </View>
        {/* Shadow and clip need two views: a view that clips its corners can't cast a shadow outside them. */}
        <Animated.View
          testID="queue-menu"
          entering={ZoomIn.duration(OPEN_MS)}
          style={{
            position: "absolute",
            top: place.top,
            left: place.left,
            width: place.width,
            height: place.height,
            borderRadius: MENU_RADIUS,
            shadowColor: "#000000",
            shadowOpacity: 0.18,
            shadowRadius: 24,
            shadowOffset: { width: 0, height: 10 },
          }}
        >
          <BlurView
            tint={theme.scheme === "dark" ? "systemThickMaterialDark" : "systemThickMaterialLight"}
            intensity={100}
            style={{ flex: 1, borderRadius: MENU_RADIUS, overflow: "hidden" }}
          >
            {items.map((item, index) => (
              <View key={item.action}>
                {item.startsGroup && index > 0 ? (
                  <View style={{ height: GROUP_GAP, backgroundColor: GROUP_DIVIDER[theme.scheme] }} />
                ) : index > 0 ? (
                  <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: ITEM_DIVIDER[theme.scheme] }} />
                ) : null}
                <Pressable
                  testID={`queue-menu-${item.action}`}
                  accessibilityRole="menuitem"
                  accessibilityLabel={item.label}
                  onPress={() => onPick(item)}
                  style={({ pressed }) => ({
                    height: place.itemHeight - (index > 0 && !item.startsGroup ? StyleSheet.hairlineWidth : 0),
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: theme.spacing.lg,
                    gap: theme.spacing.md,
                    backgroundColor: pressed || index === highlighted ? HIGHLIGHT[theme.scheme] : "transparent",
                  })}
                >
                  {/* The system font and size of an iOS menu row, as the item page's "…" menu draws it. */}
                  <RNText
                    numberOfLines={1}
                    style={{ flex: 1, fontSize: 17, color: item.destructive ? DESTRUCTIVE : theme.colors.ink }}
                  >
                    {item.label}
                  </RNText>
                  <SymbolView
                    name={item.icon}
                    size={19}
                    tintColor={item.destructive ? DESTRUCTIVE : theme.colors.ink}
                    style={{ width: 22, height: 22 }}
                  />
                </Pressable>
              </View>
            ))}
          </BlurView>
        </Animated.View>
      </Animated.View>
    </FullWindowOverlay>
  );
}
