import { createContext, ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture, type PanGesture } from "react-native-gesture-handler";

// A drag counts once it travels this far or flicks this fast sideways.
const SWIPE_DISTANCE = 50;
const SWIPE_VELOCITY = 500;
// A drag is the page's once it is this far sideways, unless it went this far up or down first (a scroll).
const CLAIM_OFFSET = 20;
const SCROLL_OFFSET = 12;

/** The page swipe around a row, for a row with swipe actions of its own to hold back; undefined outside one. */
export const PageSwipeContext = createContext<PanGesture | undefined>(undefined);

type PageSwipeProps = { onSwipeLeft: () => void; onSwipeRight: () => void; children: ReactNode };

/** A screen whose sides switch with a sideways swipe anywhere on it, except on rows that swipe themselves. */
export function PageSwipe({ onSwipeLeft, onSwipeRight, children }: PageSwipeProps) {
  const pan = usePanGesture({
    runOnJS: true,
    activeOffsetX: [-CLAIM_OFFSET, CLAIM_OFFSET],
    failOffsetY: [-SCROLL_OFFSET, SCROLL_OFFSET],
    onDeactivate: (event) => {
      if (event.canceled) return;
      if (event.translationX < -SWIPE_DISTANCE || event.velocityX < -SWIPE_VELOCITY) onSwipeLeft();
      else if (event.translationX > SWIPE_DISTANCE || event.velocityX > SWIPE_VELOCITY) onSwipeRight();
    },
  });

  return (
    <PageSwipeContext.Provider value={pan}>
      <GestureDetector gesture={pan}>
        <View style={styles.page} collapsable={false}>
          {children}
        </View>
      </GestureDetector>
    </PageSwipeContext.Provider>
  );
}

const styles = StyleSheet.create({ page: { flex: 1 } });
