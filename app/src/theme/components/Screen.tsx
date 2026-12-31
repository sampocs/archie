import { ComponentRef, ReactNode, Ref, useContext, useEffect, useRef, useState } from "react";
import {
  GestureResponderEvent,
  Keyboard,
  KeyboardAvoidingView,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from "react-native";
// Gesture handler's ScrollView lets a drag handle's pan (the queue) win over scrolling.
import { GestureDetector, ScrollView, usePanGesture } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { TabBarInsetContext } from "../tabBarInset";
import { useTheme } from "../useTheme";
import { Text } from "./Text";

type ScreenProps = {
  title: string;
  // Drawn in place of the large title, e.g. Library's two titles that switch sides.
  titleView?: ReactNode;
  children?: ReactNode;
  // Drawn in place of the scrolling content, for a screen whose sides each scroll by themselves (in a ScreenPage).
  pager?: ReactNode;
  headerRight?: ReactNode;
  onBack?: () => void;
  // A compact nav bar instead of the large title: "‹ backLabel" on the left, the title on one ellipsized line.
  nav?: { title: string; backLabel: string };
  // Pinned below the scrolling content, e.g. a long form's submit button.
  footer?: ReactNode;
  // The footer is a composer (Ask): a drag scrolls what's above it, the message being replied to, instead of closing
  // the keyboard; a tap on the page still closes it, and so does a drag down on the composer itself.
  composer?: boolean;
  // Pinned between the header and the scrolling content, e.g. a reading-progress bar.
  subheader?: ReactNode;
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  // For a page that scrolls itself (a chat's bar scrolling back to its proposal) and tracks what is in view.
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
  onScrollLayout?: (event: LayoutChangeEvent) => void;
  onContentSizeChange?: (width: number, height: number) => void;
  // Presented as a modal sheet: the sheet already sits below the status bar, so no top safe-area inset.
  sheet?: boolean;
};

// Enough scroll events for a smooth progress bar without re-rendering on every frame.
const SCROLL_EVENT_THROTTLE_MS = 32;
// A touch on a composer page that moves less than this is a tap (closes the keyboard); anything more is a scroll.
const TAP_SLOP = 10;
// How far down a drag on the composer goes before it puts the keyboard away; a smaller one is a tap in the field.
const COMPOSER_DISMISS_DRAG = 12;

export function Screen({
  title,
  titleView,
  children,
  pager,
  headerRight,
  onBack,
  nav,
  footer,
  composer,
  subheader,
  onScroll,
  scrollRef,
  onScrollLayout,
  onContentSizeChange,
  sheet,
}: ScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const tabBarInset = useContext(TabBarInsetContext);
  // A page sheet has no tab bar, but its last control must still clear the home indicator.
  const bottomInset = sheet ? insets.bottom : tabBarInset;
  const keyboardShown = useKeyboardShown(footer !== undefined);
  // A footer clears the tab bar (on a tab screen) or the home indicator; with the keyboard up it sits just above the
  // keyboard instead, since the keyboard already covers both.
  const footerInset = keyboardShown ? 0 : Math.max(bottomInset, insets.bottom);
  const contentStyle: ViewStyle = {
    padding: theme.spacing.gutterCards,
    // A footer already clears the tab bar, so the content only needs a small gap above it.
    paddingBottom: theme.spacing.gutterCards + (footer ? theme.spacing.md : bottomInset),
    gap: theme.spacing.section,
  };

  // A pinned footer rides above the keyboard; otherwise a typed-in field would hide the screen's submit button.
  return (
    <KeyboardAvoidingView
      behavior="padding"
      enabled={footer !== undefined}
      style={[styles.root, { backgroundColor: theme.colors.bg, paddingTop: sheet ? theme.spacing.md : insets.top }]}
    >
      {nav ? (
        <View style={[styles.header, { paddingHorizontal: theme.spacing.gutterText, gap: theme.spacing.md }]}>
          <Pressable testID="screen-back" onPress={onBack} hitSlop={12} style={styles.navSide}>
            <Text tone="ink2" numberOfLines={1}>
              ‹ {nav.backLabel}
            </Text>
          </Pressable>
          <Text testID="screen-nav-title" variant="headline" numberOfLines={1} style={styles.navTitle}>
            {nav.title}
          </Text>
          <View style={[styles.navSide, styles.navRight]}>{headerRight}</View>
        </View>
      ) : (
        // Tapping the title area puts the keyboard away (e.g. after typing in Library search); buttons in it still win.
        <Pressable
          accessible={false}
          onPress={Keyboard.dismiss}
          style={[styles.header, { paddingHorizontal: theme.spacing.gutterText }]}
        >
          <View style={styles.titleGroup}>
            {onBack ? (
              <Pressable testID="screen-back" onPress={onBack} hitSlop={12}>
                <Text variant="largeTitle">‹</Text>
              </Pressable>
            ) : null}
            {titleView ?? <Text variant="largeTitle">{title}</Text>}
          </View>
          {headerRight}
        </Pressable>
      )}
      {subheader}
      {pager ?? (
        <ScrollView
          ref={scrollRef}
          onLayout={onScrollLayout}
          onContentSizeChange={onContentSizeChange}
          onScroll={onScroll}
          scrollEventThrottle={onScroll ? SCROLL_EVENT_THROTTLE_MS : undefined}
          contentContainerStyle={composer ? styles.grow : contentStyle}
          scrollIndicatorInsets={{ bottom: bottomInset }}
          // Under a composer the page decides itself when a touch closes the keyboard (TapToDismiss): the scroll view's
          // own "handled" check took the end of a drag over the card for a tap and closed the keyboard mid-read.
          keyboardShouldPersistTaps={composer ? "always" : "handled"}
          // Dragging the page puts the keyboard away, so controls under it (like the take editor's switch) are reachable.
          keyboardDismissMode={composer ? "none" : "on-drag"}
          // Scrolls a focused field (search, adding a topic) above the keyboard. A composer lives in the footer, which the
          // KeyboardAvoidingView already lifts: an inset here too would leave a keyboard's height of blank space under a chat.
          automaticallyAdjustKeyboardInsets={!composer}
        >
          {composer ? <TapToDismiss style={[styles.grow, contentStyle]}>{children}</TapToDismiss> : children}
        </ScrollView>
      )}
      {footer ? (
        <DragDownToDismiss enabled={composer === true}>
          <View
            style={{
              paddingHorizontal: theme.spacing.gutterCards,
              paddingTop: theme.spacing.md,
              paddingBottom: footerInset + theme.spacing.md,
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: theme.colors.line,
            }}
          >
            {footer}
          </View>
        </DragDownToDismiss>
      ) : null}
    </KeyboardAvoidingView>
  );
}

type ScreenPageProps = {
  // Whether this is the side showing; only it answers a tap on the status bar, the keyboard and VoiceOver.
  active: boolean;
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  children: ReactNode;
};

/** One side of a tab screen's `pager`: its content, scrolling as a plain Screen's does. */
export function ScreenPage({ active, onScroll, children }: ScreenPageProps) {
  const theme = useTheme();
  const tabBarInset = useContext(TabBarInsetContext);

  return (
    <ScrollView
      onScroll={onScroll}
      scrollEventThrottle={onScroll ? SCROLL_EVENT_THROTTLE_MS : undefined}
      contentContainerStyle={{
        padding: theme.spacing.gutterCards,
        paddingBottom: theme.spacing.gutterCards + tabBarInset,
        gap: theme.spacing.section,
      }}
      scrollIndicatorInsets={{ bottom: tabBarInset }}
      scrollsToTop={active}
      accessibilityElementsHidden={!active}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets={active}
    >
      {children}
    </ScrollView>
  );
}

/**
 * A composer page's content: a tap on it that no control takes (the card's text, the space under a short chat) closes
 * the keyboard, while a drag only scrolls. Controls inside sit deeper, so they take their own taps first and the keyboard
 * stays up for them. A drag hands the touch to the scroll view; the distance check covers a drag that doesn't.
 */
function TapToDismiss({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }) {
  const start = useRef<{ x: number; y: number } | null>(null);

  function release(event: GestureResponderEvent): void {
    const from = start.current;
    start.current = null;
    if (!from) return;
    const moved = Math.hypot(event.nativeEvent.pageX - from.x, event.nativeEvent.pageY - from.y);
    if (moved < TAP_SLOP) Keyboard.dismiss();
  }

  return (
    <View
      style={style}
      onStartShouldSetResponder={() => Keyboard.isVisible()}
      onResponderGrant={(event) => {
        start.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
      }}
      onResponderTerminate={() => {
        start.current = null;
      }}
      onResponderRelease={release}
    >
      {children}
    </View>
  );
}

/** Wraps a composer footer: a drag down on it puts the keyboard away, as in Messages. Upward and sideways drags don't. */
function DragDownToDismiss({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const pan = usePanGesture({
    enabled,
    runOnJS: true,
    activeOffsetY: COMPOSER_DISMISS_DRAG,
    failOffsetX: [-COMPOSER_DISMISS_DRAG, COMPOSER_DISMISS_DRAG],
    onActivate: () => Keyboard.dismiss(),
  });

  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}

/** Whether the keyboard is up (or on its way up), tracked only when `enabled`. */
function useKeyboardShown(enabled: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const show = Keyboard.addListener("keyboardWillShow", () => setShown(true));
    const hide = Keyboard.addListener("keyboardWillHide", () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [enabled]);
  return enabled && shown;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  grow: { flexGrow: 1 },
  titleGroup: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  // Equal sides keep the nav title centred. The title takes at most half the bar, so a back label like
  // "‹ Derivatives" still fits beside a long title; anything longer ellipsizes on one line rather than wrapping.
  navSide: { flex: 1, minWidth: 0 },
  navRight: { alignItems: "flex-end" },
  navTitle: { flexShrink: 1, maxWidth: "50%", textAlign: "center" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 12 },
});
