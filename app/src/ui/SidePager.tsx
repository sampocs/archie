import { createContext, ReactNode, useMemo } from "react";
import { useWindowDimensions, View } from "react-native";
import { GestureDetector, useNativeGesture, usePanGesture, type NativeGesture } from "react-native-gesture-handler";
import Animated, {
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue,
  type AnimatedRef,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

/** The pager around a row, for a row with swipe actions of its own to hold back; undefined outside one. */
export const PagerGestureContext = createContext<NativeGesture | undefined>(undefined);

// How far a drag on the header goes before it is a swipe rather than a tap on a title.
const HEADER_CLAIM_OFFSET = 10;
// A swipe on the header that ends this fast switches sides however short it was.
const HEADER_FLICK_VELOCITY = 300;

export type SidePagerControl = {
  scroller: AnimatedRef<Animated.ScrollView>;
  // Where the pager is, in pages: 0.5 is halfway to the second. Follows the finger without waiting for React.
  position: SharedValue<number>;
  show: (index: number, animated: boolean) => void;
};

/** What a screen needs to move its SidePager, and to draw what moves with it. */
export function useSidePager(): SidePagerControl {
  const { width } = useWindowDimensions();
  const scroller = useAnimatedRef<Animated.ScrollView>();
  const position = useSharedValue(0);

  function show(index: number, animated: boolean): void {
    scheduleOnUI(() => {
      "worklet";
      scrollTo(scroller, index * width, 0, animated);
    });
  }

  return { scroller, position, show };
}

type SidePagerProps = {
  control: SidePagerControl;
  // Each fills the screen's width and scrolls up and down by itself.
  pages: { key: string; content: ReactNode }[];
  // The page now showing the most, as soon as it does, not once the pager settles.
  onPageChange: (index: number) => void;
};

/**
 * A screen's sides next to each other, following a sideways swipe that starts anywhere except on a row that swipes
 * itself. It is a native scroll view, so iOS itself tells a sideways swipe from a scroll, as in its own apps.
 */
export function SidePager({ control, pages, onPageChange }: SidePagerProps) {
  const { width } = useWindowDimensions();
  const { scroller, position } = control;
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
          // Every frame, also at 120 Hz, for what moves with the finger.
          scrollEventThrottle={1}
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

/** Wraps the header above a SidePager, which the pager doesn't cover: a sideways swipe on it moves the pager too. */
export function SidePagerHeader(props: { control: SidePagerControl; pageCount: number; children: ReactNode }) {
  const { scroller, position } = props.control;
  const { width } = useWindowDimensions();
  const last = props.pageCount - 1;
  const start = useSharedValue(0);

  const pan = usePanGesture({
    activeOffsetX: [-HEADER_CLAIM_OFFSET, HEADER_CLAIM_OFFSET],
    onActivate: () => {
      "worklet";
      start.value = position.value;
    },
    onUpdate: (event) => {
      "worklet";
      const page = Math.min(Math.max(start.value - event.translationX / width, 0), last);
      scrollTo(scroller, page * width, 0, false);
    },
    onDeactivate: (event) => {
      "worklet";
      const flicked = Math.abs(event.velocityX) > HEADER_FLICK_VELOCITY;
      const nearest = Math.round(position.value);
      const ahead = event.velocityX < 0 ? Math.ceil(position.value) : Math.floor(position.value);
      scrollTo(scroller, (flicked ? ahead : nearest) * width, 0, true);
    },
  });

  return (
    <GestureDetector gesture={pan}>
      <View collapsable={false}>{props.children}</View>
    </GestureDetector>
  );
}
