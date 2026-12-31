import { createContext, ReactNode, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture, type PanGesture } from "react-native-gesture-handler";

// A drag is the page's once it is this far sideways, unless it went this far up or down first (a scroll).
const CLAIM_OFFSET = 20;
const SCROLL_OFFSET = 12;
// It then counts if it travels this much further, or ends in a flick this fast.
const SWIPE_DISTANCE = 50;
const SWIPE_VELOCITY = 500;

/** The page swipe around a row, for a row with swipe actions of its own to hold back; undefined outside one. */
export const PageSwipeContext = createContext<PanGesture | undefined>(undefined);

type PageSwipeProps = { onSwipeLeft: () => void; onSwipeRight: () => void; children: ReactNode };

/** A screen whose sides switch with a sideways swipe anywhere on it, except on rows that swipe themselves. */
export function PageSwipe({ onSwipeLeft, onSwipeRight, children }: PageSwipeProps) {
  // Every swipe row holds this gesture back, so a new one each render would set all of them up again; it is built once
  // and reads the current callbacks through this.
  const latest = useRef({ onSwipeLeft, onSwipeRight });
  latest.current = { onSwipeLeft, onSwipeRight };

  const panConfig = useMemo(
    () => ({
      runOnJS: true,
      activeOffsetX: [-CLAIM_OFFSET, CLAIM_OFFSET] as [number, number],
      failOffsetY: [-SCROLL_OFFSET, SCROLL_OFFSET] as [number, number],
      onDeactivate: (event: { canceled: boolean; translationX: number; velocityX: number }) => {
        if (event.canceled) return;

        // A closing flick decides over the distance, so flicking back undoes a long drag.
        const flicked = Math.abs(event.velocityX) > SWIPE_VELOCITY;
        if (!flicked && Math.abs(event.translationX) <= SWIPE_DISTANCE) return;
        const movement = flicked ? event.velocityX : event.translationX;
        if (movement < 0) latest.current.onSwipeLeft();
        else latest.current.onSwipeRight();
      },
    }),
    [],
  );
  const pan = usePanGesture(panConfig);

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
