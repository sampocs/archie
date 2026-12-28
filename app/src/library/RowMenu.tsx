import { BlurView } from "expo-blur";
import { SymbolView } from "expo-symbols";
import { ReactNode } from "react";
import { Pressable, Text as RNText, StyleSheet, View, type LayoutRectangle } from "react-native";
import Animated, { FadeIn, ZoomIn } from "react-native-reanimated";
import { FullWindowOverlay } from "react-native-screens";

import { useTheme } from "@/theme/useTheme";

import { GROUP_GAP, type MenuPlace, type MenuLook } from "./queueMenu";

type RowMenuProps<Item extends MenuLook> = {
  items: Item[];
  // Where the menu sits, in window coordinates (`menuPlace`).
  place: MenuPlace;
  // The item the held finger is over, shown pressed; letting go there picks it.
  highlighted: number | null;
  // The held row, drawn again over the dimmed screen at `frame` (its content's place in the window), still lifted,
  // so it is plain which row the menu belongs to after the finger lets go.
  preview: ReactNode;
  frame: LayoutRectangle;
  onPick: (item: Item) => void;
  onClose: () => void;
};

const OPEN_MS = 160;
const LIFT_SCALE = 1.02;
// The row's content sits inside the card's padding; its lifted copy spans the card's width again.
const ROW_INSET = 16;
const DIM = { light: "rgba(14, 14, 12, 0.18)", dark: "rgba(0, 0, 0, 0.45)" } as const;
// The item page's native "…" menu (iOS 26), matched: a warm glass panel with large corners and a bright rim, icons in a
// column on the leading side, the system font, no lines between rows and a short inset hairline between groups, a
// rounded highlight under the held item, and systemRed for destructive items.
const MENU_RADIUS = 28;
const PANEL = { light: "rgba(250, 249, 244, 0.86)", dark: "rgba(40, 38, 34, 0.86)" } as const;
const RIM = { light: "rgba(255, 255, 255, 0.9)", dark: "rgba(255, 255, 255, 0.12)" } as const;
const GROUP_DIVIDER = { light: "rgba(14, 14, 12, 0.1)", dark: "rgba(255, 255, 255, 0.14)" } as const;
const HIGHLIGHT = { light: "rgba(14, 14, 12, 0.08)", dark: "rgba(255, 255, 255, 0.12)" } as const;
const DESTRUCTIVE = { light: "#FF3B30", dark: "#FF453A" } as const;
const DIVIDER_INSET = 24;
const HIGHLIGHT_INSET = 8;
const ICON_CENTER = 40;
const ICON_BOX = 24;
const TEXT_LEFT = 65;

/**
 * The menu a held row opens, in the queue and in every other list. It is drawn in an overlay window rather than a
 * modal: presenting a modal would cancel the touch still holding the row, and that touch must stay alive so moving it
 * can turn the hold into a drag.
 * A touch anywhere outside the menu closes it.
 */
export function RowMenu<Item extends MenuLook>({
  items,
  place,
  highlighted,
  preview,
  frame,
  onPick,
  onClose,
}: RowMenuProps<Item>) {
  const theme = useTheme();

  return (
    <FullWindowOverlay>
      {/* No exit animation: a fading overlay window outlived the menu and swallowed the next hold on a row. */}
      <Animated.View entering={FadeIn.duration(OPEN_MS)} style={StyleSheet.absoluteFill}>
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
            shadowOpacity: 0.12,
            shadowRadius: 30,
            shadowOffset: { width: 0, height: 10 },
          }}
        >
          <BlurView
            tint={theme.scheme === "dark" ? "systemMaterialDark" : "systemMaterialLight"}
            intensity={100}
            style={{
              flex: 1,
              borderRadius: MENU_RADIUS,
              borderCurve: "continuous",
              overflow: "hidden",
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: RIM[theme.scheme],
            }}
          >
            <View style={[StyleSheet.absoluteFill, { backgroundColor: PANEL[theme.scheme] }]} />
            {items.map((item, index) => {
              const top = place.itemTops[index];
              const color = item.destructive ? DESTRUCTIVE[theme.scheme] : theme.colors.ink;
              return (
                <View key={item.action}>
                  {item.startsGroup && index > 0 ? (
                    <View
                      style={{
                        position: "absolute",
                        top: top - GROUP_GAP / 2,
                        left: DIVIDER_INSET,
                        right: DIVIDER_INSET,
                        height: StyleSheet.hairlineWidth * 2,
                        backgroundColor: GROUP_DIVIDER[theme.scheme],
                      }}
                    />
                  ) : null}
                  <Pressable
                    testID={`queue-menu-${item.action}`}
                    accessibilityRole="menuitem"
                    accessibilityLabel={item.label}
                    onPress={() => onPick(item)}
                    style={{ position: "absolute", top, left: 0, right: 0, height: place.itemHeight, justifyContent: "center" }}
                  >
                    {({ pressed }) => (
                      <>
                        {pressed || index === highlighted ? (
                          <View
                            style={{
                              position: "absolute",
                              top: 0,
                              bottom: 0,
                              left: HIGHLIGHT_INSET,
                              right: HIGHLIGHT_INSET,
                              borderRadius: place.itemHeight / 2,
                              backgroundColor: HIGHLIGHT[theme.scheme],
                            }}
                          />
                        ) : null}
                        <SymbolView
                          name={item.icon}
                          size={17}
                          weight="regular"
                          tintColor={color}
                          style={{ position: "absolute", left: ICON_CENTER - ICON_BOX / 2, width: ICON_BOX, height: ICON_BOX }}
                        />
                        {/* The system font at the size of an iOS menu row, as the native menu draws it. */}
                        <RNText
                          numberOfLines={1}
                          style={{ marginLeft: TEXT_LEFT, marginRight: theme.spacing.lg, fontSize: 17, color }}
                        >
                          {item.label}
                        </RNText>
                      </>
                    )}
                  </Pressable>
                </View>
              );
            })}
          </BlurView>
        </Animated.View>
      </Animated.View>
    </FullWindowOverlay>
  );
}
