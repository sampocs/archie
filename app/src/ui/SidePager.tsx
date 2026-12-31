import { createContext, ReactNode, Ref, useImperativeHandle, useMemo } from "react";
import { useWindowDimensions, View } from "react-native";
import { GestureDetector, useNativeGesture, type NativeGesture } from "react-native-gesture-handler";
import Animated, {
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

/** The pager around a row, for a row with swipe actions of its own to hold back; undefined outside one. */
export const PagerGestureContext = createContext<NativeGesture | undefined>(undefined);

export type SidePagerHandle = { show: (index: number, animated: boolean) => void };

type SidePagerProps = {
  ref?: Ref<SidePagerHandle>;
  // Each fills the screen's width and scrolls up and down by itself.
  pages: { key: string; content: ReactNode }[];
  // Where the pager is, in pages: 0.5 is halfway to the second. Follows the finger without waiting for React.
  position: SharedValue<number>;
  // The page now showing the most, as soon as it does, not once the pager settles.
  onPageChange: (index: number) => void;
};

/**
 * A screen's sides next to each other, following a sideways swipe that starts anywhere except on a row that swipes
 * itself. It is a native scroll view, so iOS itself tells a sideways swipe from a scroll, as in its own apps.
 */
export function SidePager({ ref, pages, position, onPageChange }: SidePagerProps) {
  const { width } = useWindowDimensions();
  const scroller = useAnimatedRef<Animated.ScrollView>();
  // Built once: every swipe row holds it back, so a new one each render would set all of them up again.
  const gesture = useNativeGesture(useMemo(() => ({ disallowInterruption: true, shouldCancelWhenOutside: false }), []));

  const onScroll = useAnimatedScrollHandler((event) => {
    position.value = event.contentOffset.x / width;
  });
  useAnimatedReaction(
    () => Math.round(position.value),
    (page, previous) => {
      if (previous !== null && page !== previous) scheduleOnRN(onPageChange, page);
    },
  );

  useImperativeHandle(
    ref,
    () => ({
      show: (index, animated) => {
        scheduleOnUI(() => {
          "worklet";
          scrollTo(scroller, index * width, 0, animated);
        });
      },
    }),
    [scroller, width],
  );

  return (
    <PagerGestureContext.Provider value={gesture}>
      <GestureDetector gesture={gesture}>
        <Animated.ScrollView
          ref={scroller}
          horizontal
          pagingEnabled
          bounces={false}
          // One swipe goes one way: sideways to the other side, or up and down the page.
          directionalLockEnabled
          showsHorizontalScrollIndicator={false}
          scrollsToTop={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          scrollEventThrottle={16}
          onScroll={onScroll}
        >
          {pages.map((page) => (
            <View key={page.key} style={{ width }}>
              {page.content}
            </View>
          ))}
        </Animated.ScrollView>
      </GestureDetector>
    </PagerGestureContext.Provider>
  );
}
