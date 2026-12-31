import { ReactNode, useContext } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { NO_BLEED, RowBleedContext } from "@/ui/GroupedList";
import { haptic } from "@/ui/haptics";
import { PagerGestureContext } from "@/ui/SidePager";

export type SwipeTone = "neutral" | "chrome" | "gotIt" | "missed";

export type SwipeAction = { key: string; label: string; tone: SwipeTone; testID: string; onPress: () => void };

type SwipeRowProps = {
  actions: SwipeAction[];
  children: ReactNode;
  testID?: string;
  // A translucent color laid over the row's whole width (its bleed included), e.g. to mark the current card.
  tint?: string;
  // What the row sits on, when that isn't a card.
  background?: string;
};

// Wide enough for "Remove card" and "Mark as done" on two lines.
const ACTION_WIDTH = 80;

/** Swipe left to reveal up to three actions; the row closes after any of them. No actions, no swipe. */
export function SwipeRow({ actions, children, testID, tint, background: rowBackground }: SwipeRowProps) {
  const theme = useTheme();
  const bleed = useContext(RowBleedContext);
  const pager = useContext(PagerGestureContext);

  // Over the row's opaque surface, so a tint never lets the actions behind it show through.
  const tintLayer = tint ? (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />
  ) : null;

  if (actions.length === 0) {
    return (
      <View testID={testID}>
        {tintLayer}
        {children}
      </View>
    );
  }

  const background: Record<SwipeTone, string> = {
    neutral: theme.colors.ink3,
    chrome: theme.colors.chrome,
    gotIt: theme.signals.gotIt,
    missed: theme.signals.missed,
  };

  function renderActions(methods: SwipeableMethods): ReactNode {
    return (
      <View style={{ flexDirection: "row" }}>
        {actions.map((action) => (
          <Pressable
            key={action.key}
            testID={action.testID}
            onPress={() => {
              methods.close();
              action.onPress();
            }}
            style={{
              width: ACTION_WIDTH,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: theme.spacing.sm,
              backgroundColor: background[action.tone],
            }}
          >
            <Text variant="secondary" tone="onChrome" style={{ textAlign: "center" }}>
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
    );
  }

  return (
    <ReanimatedSwipeable
      testID={testID}
      // A swipe that starts on this row is always the row's, never the page's around it.
      block={pager}
      friction={2}
      rightThreshold={ACTION_WIDTH / 2}
      overshootRight={false}
      onSwipeableWillOpen={() => haptic("light")}
      renderRightActions={(_progress, _translation, methods) => renderActions(methods)}
      // Reaching past the list's padding to the card's edges, so the row slides out and the actions end flush with
      // the card instead of leaving a strip of padding beside them.
      containerStyle={{
        marginLeft: -bleed.left,
        marginRight: -bleed.right,
        overflow: "hidden",
        borderTopLeftRadius: bleed.roundTop ? theme.radii.card : 0,
        borderTopRightRadius: bleed.roundTop ? theme.radii.card : 0,
        borderBottomLeftRadius: bleed.roundBottom ? theme.radii.card : 0,
        borderBottomRightRadius: bleed.roundBottom ? theme.radii.card : 0,
      }}
      childrenContainerStyle={{
        backgroundColor: rowBackground ?? theme.colors.surface,
        paddingLeft: bleed.left,
        paddingRight: bleed.right,
      }}
    >
      {tintLayer}
      {/* A swipe row nested deeper inside this one starts from its own edges, not the card's. */}
      <RowBleedContext.Provider value={NO_BLEED}>{children}</RowBleedContext.Provider>
    </ReanimatedSwipeable>
  );
}
