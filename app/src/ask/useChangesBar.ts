import {
  createContext,
  useCallback,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  View,
} from "react-native";
import type { ScrollView } from "react-native-gesture-handler";

type ViewNode = ComponentRef<typeof View>;
type ScrollNode = ComponentRef<typeof ScrollView>;

import { onScreen } from "./cardChanges";

// Space left above the proposal when the bar scrolls back to it.
const SCROLL_MARGIN = 16;

/**
 * Lets the open card-changes proposal hand its outer view to the page, so the page can tell when it is scrolled out of
 * view and scroll back to it. Null outside a page that tracks it.
 */
export const ChangesBarContext = createContext<
  ((view: ViewNode | null) => void) | null
>(null);

/** What a chat page wires up for the waiting-changes bar: from `useChangesBar`. */
export type ChangesBar = {
  // Spread onto the page's Screen.
  screen: {
    scrollRef: React.RefObject<ScrollNode | null>;
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onScrollLayout: (event: LayoutChangeEvent) => void;
    onContentSizeChange: () => void;
  };
  // On the View that holds the chat, the first thing in the scroll content: proposals are measured against it.
  rootRef: React.RefObject<ViewNode | null>;
  onRootLayout: (event: LayoutChangeEvent) => void;
  // Provided through ChangesBarContext to the open proposal.
  register: (view: ViewNode | null) => void;
  // The open proposal is mounted but scrolled out of view.
  offScreen: boolean;
  scrollToProposal: () => void;
};

/**
 * Tracks whether a chat's open card-changes proposal is in view. Measured again on every scroll and whenever the
 * content changes size (an answer streaming in, a row folding), since either can move the proposal in or out of view.
 */
export function useChangesBar(): ChangesBar {
  const scrollRef = useRef<ScrollNode | null>(null);
  const rootRef = useRef<ViewNode | null>(null);
  const proposalRef = useRef<ViewNode | null>(null);
  const rootTop = useRef(0);
  const scrollY = useRef(0);
  const viewportHeight = useRef(0);
  const proposalTop = useRef<number | null>(null);
  const [offScreen, setOffScreen] = useState(false);

  const measure = useCallback(() => {
    const proposal = proposalRef.current;
    const root = rootRef.current;
    if (!proposal || !root || viewportHeight.current === 0) {
      proposalTop.current = null;
      setOffScreen(false);
      return;
    }
    proposal.measureLayout(
      root,
      (_x: number, y: number, _width: number, height: number) => {
        const top = rootTop.current + y;
        proposalTop.current = top;
        const viewport = {
          top: scrollY.current,
          bottom: scrollY.current + viewportHeight.current,
        };
        setOffScreen(!onScreen({ top, bottom: top + height }, viewport));
      },
      () => setOffScreen(false),
    );
  }, []);

  const register = useCallback(
    (view: ViewNode | null) => {
      proposalRef.current = view;
      measure();
    },
    [measure],
  );

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollY.current = event.nativeEvent.contentOffset.y;
      measure();
    },
    [measure],
  );

  const onScrollLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewportHeight.current = event.nativeEvent.layout.height;
      measure();
    },
    [measure],
  );

  const onRootLayout = useCallback(
    (event: LayoutChangeEvent) => {
      rootTop.current = event.nativeEvent.layout.y;
      measure();
    },
    [measure],
  );

  const scrollToProposal = useCallback(() => {
    if (proposalTop.current === null) return;
    scrollRef.current?.scrollTo({
      y: Math.max(0, proposalTop.current - SCROLL_MARGIN),
      animated: true,
    });
  }, []);

  return {
    screen: {
      scrollRef,
      onScroll,
      onScrollLayout,
      onContentSizeChange: measure,
    },
    rootRef,
    onRootLayout,
    register,
    offScreen,
    scrollToProposal,
  };
}
