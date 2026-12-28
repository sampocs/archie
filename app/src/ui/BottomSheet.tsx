import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, useWindowDimensions, View } from "react-native";
import { GestureDetector, GestureHandlerRootView, usePanGesture } from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import { NO_BLEED, RowInsetContext } from "./GroupedList";
import { ToastRoot } from "./ToastRoot";

// A drag down the grabber past this distance, or a flick faster than this, closes the sheet; anything less springs back.
const CLOSE_DISTANCE = 90;
const CLOSE_VELOCITY = 800;
// The sheet slides in and out on its own while the dim behind it fades in place: a Modal's own "slide" would carry the
// dim up with the sheet.
const OPEN_MS = 300;
const CLOSE_MS = 220;

type BottomSheetProps = {
  visible: boolean;
  onClose: () => void;
  onDismiss?: () => void;
  // For a sheet that saves nothing: this small title at the left and Done at the right (`<testID>-done`), above the rest.
  title?: string;
  children: ReactNode;
  testID?: string;
};

/**
 * A modal sheet that slides up over a dimmed backdrop. Tapping the backdrop closes it, and so does dragging the grabber
 * strip at the top down. Only that strip drags, so a sheet's own scrolling content keeps scrolling. The sheet never rises
 * past the status bar: a ScrollView directly inside it shrinks to fit, so the grabber and Done stay in reach.
 * Anything else too tall runs off the bottom, so put content that can grow in a ScrollView.
 */
export function BottomSheet({ visible, onClose, onDismiss, title, children, testID }: BottomSheetProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  // The Modal stays up after `visible` turns false until the sheet has slid away, so closing animates too.
  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(visible);
  const offsetY = useSharedValue(visible ? 0 : screenHeight);
  const dim = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    if (visible) {
      // A sheet reopened mid-close comes back from where it is; one opened from nothing starts below the screen.
      if (!mountedRef.current) offsetY.value = screenHeight;
      mountedRef.current = true;
      setMounted(true);
      offsetY.value = withTiming(0, { duration: OPEN_MS, easing: Easing.out(Easing.cubic) });
      dim.value = withTiming(1, { duration: OPEN_MS });
      return;
    }
    if (!mountedRef.current) return;

    const unmount = (): void => {
      mountedRef.current = false;
      setMounted(false);
    };
    dim.value = withTiming(0, { duration: CLOSE_MS });
    offsetY.value = withTiming(screenHeight, { duration: CLOSE_MS, easing: Easing.in(Easing.cubic) }, (finished) => {
      "worklet";
      if (finished) scheduleOnRN(unmount);
    });
    // `screenHeight` is read when `visible` changes, not followed: a rotation mid-open needn't restart the slide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const panConfig = useMemo(
    () => ({
      activeOffsetY: [-6, 6] as [number, number],
      onUpdate: (event: { translationY: number }) => {
        "worklet";
        offsetY.value = Math.max(0, event.translationY);
      },
      onDeactivate: (event: { translationY: number; velocityY: number }) => {
        "worklet";
        // Closing slides the rest of the way down from where the drag let go.
        if (event.translationY > CLOSE_DISTANCE || event.velocityY > CLOSE_VELOCITY) {
          scheduleOnRN(onClose);
          return;
        }
        offsetY.value = withSpring(0, { duration: 250 });
      },
    }),
    [offsetY, onClose],
  );
  const pan = usePanGesture(panConfig);
  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offsetY.value }] }));
  const dimStyle = useAnimatedStyle(() => ({ opacity: dim.value }));

  return (
    <Modal transparent visible={mounted} animationType="none" onRequestClose={onClose} onDismiss={onDismiss}>
      {/* A Modal is its own native root, so gestures inside it need their own handler root. */}
      <GestureHandlerRootView style={{ flex: 1 }}>
        {/* Sheets with a text field (add or rename a topic, a note) must sit above the keyboard, not under it. */}
        <KeyboardAvoidingView
          behavior="padding"
          style={{ flex: 1, justifyContent: "flex-end", paddingTop: insets.top + theme.spacing.sm }}
        >
          <Animated.View style={[{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }, dimStyle]}>
            <Pressable
              testID={testID ? `${testID}-backdrop` : undefined}
              onPress={onClose}
              style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)" }}
            />
          </Animated.View>
          <Animated.View
            testID={testID}
            style={[
              {
                flexShrink: 1,
                backgroundColor: theme.colors.surface,
                borderTopLeftRadius: theme.radii.card,
                borderTopRightRadius: theme.radii.card,
                paddingHorizontal: theme.spacing.gutterCards,
                paddingBottom: insets.bottom + theme.spacing.lg,
                gap: theme.spacing.md,
              },
              sheetStyle,
            ]}
          >
            <GestureDetector gesture={pan}>
              {/* The whole top strip is the grabber's touch target, not just the 5pt bar. */}
              <View
                testID={testID ? `${testID}-grabber` : undefined}
                style={{ paddingTop: theme.spacing.md, paddingBottom: theme.spacing.xs, marginHorizontal: -theme.spacing.gutterCards }}
              >
                <View
                  style={{ alignSelf: "center", width: 36, height: 5, borderRadius: 3, backgroundColor: theme.colors.line }}
                />
              </View>
            </GestureDetector>
            {title === undefined ? null : (
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: theme.spacing.md }}>
                <Text variant="kicker" tone="ink3" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {title}
                </Text>
                <Pressable testID={testID ? `${testID}-done` : undefined} accessibilityRole="button" onPress={onClose} hitSlop={12}>
                  <Text tone="ink2">Done</Text>
                </Pressable>
              </View>
            )}
            {/* A row pressed straight in the sheet tints to its edges, as one in a card does. */}
            <RowInsetContext.Provider value={{ ...NO_BLEED, left: theme.spacing.gutterCards, right: theme.spacing.gutterCards }}>
              {children}
            </RowInsetContext.Provider>
          </Animated.View>
        </KeyboardAvoidingView>
        {/* A Modal covers the app's own toast, so a message raised from a sheet shows here too. */}
        {visible ? <ToastRoot /> : null}
      </GestureHandlerRootView>
    </Modal>
  );
}
