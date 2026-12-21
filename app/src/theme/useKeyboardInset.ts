import { useEffect, useState } from "react";
import { Dimensions, Keyboard, KeyboardEvent, KeyboardMetrics, LayoutAnimation } from "react-native";

/**
 * How far the keyboard covers a full-height page from the bottom, or null while it is down, tracked only when
 * `enabled`. It replaces KeyboardAvoidingView under a pinned footer: that view works out its padding asynchronously, so
 * a keyboard show and hide arriving together let the stale show land last, leaving its height as blank space under the
 * footer with the keyboard gone. Here both events set the same state synchronously, so the last one always wins.
 */
export function useKeyboardInset(enabled: boolean): number | null {
  const [inset, setInset] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const show = Keyboard.addListener("keyboardWillShow", (event) => {
      animateWithKeyboard(event);
      setInset(keyboardOverlap(event.endCoordinates, Dimensions.get("window").height));
    });
    const hide = Keyboard.addListener("keyboardWillHide", (event) => {
      animateWithKeyboard(event);
      setInset(null);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [enabled]);
  return enabled ? inset : null;
}

/** How much of a view ending at `viewBottom` (window points) the keyboard covers. */
export function keyboardOverlap(keyboard: KeyboardMetrics, viewBottom: number): number {
  // With Prefer Cross-Fade Transitions on, iOS reports a zero frame; treating its top as 0 would pad the whole page.
  if (keyboard.screenY === 0 && keyboard.height === 0) return 0;
  return Math.max(viewBottom - keyboard.screenY, 0);
}

/** The page's next layout change (the footer rising or settling) moves with the keyboard, as KeyboardAvoidingView did. */
function animateWithKeyboard(event: KeyboardEvent): void {
  if (!event.duration) return;
  // RCTLayoutAnimation refuses durations under 10ms.
  const duration = Math.max(event.duration, 10);
  LayoutAnimation.configureNext({ duration, update: { duration, type: LayoutAnimation.Types[event.easing] } });
}
