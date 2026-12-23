import { useEffect, type ReactNode } from "react";
import { Keyboard, type StyleProp, type ViewStyle } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

// Close to the curve iOS moves its keyboard on.
const KEYBOARD_EASING = Easing.bezier(0.38, 0.7, 0.125, 1);

type KeyboardPaddingViewProps = {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  // Bottom padding while the keyboard is down, e.g. the tab bar or home indicator, both of which the keyboard covers.
  restingInset?: number;
  enabled?: boolean;
};

/**
 * Pads its bottom by the keyboard's height, moving with the keyboard. It must reach the bottom of the screen.
 *
 * Use it instead of React Native's KeyboardAvoidingView, which animates by calling LayoutAnimation.configureNext. That
 * applies to every layout change on screen, not just its own padding: sending a long chat message shrinks the text box
 * as the keyboard goes down, and the footer could be left at the tall box's height, with a blank band beside the box.
 * A KeyboardAvoidingView on any mounted screen does this, including a tab behind the one being typed on.
 */
export function KeyboardPaddingView({ children, style, restingInset = 0, enabled = true }: KeyboardPaddingViewProps) {
  // The keyboard's height while it is up, 0 while it is down.
  const keyboard = useSharedValue(0);

  useEffect(() => {
    if (!enabled) return;
    const moveTo = (height: number, duration: number) => {
      keyboard.value = withTiming(height, { duration, easing: KEYBOARD_EASING });
    };
    const show = Keyboard.addListener("keyboardWillShow", (event) => moveTo(event.endCoordinates.height, event.duration));
    const hide = Keyboard.addListener("keyboardWillHide", (event) => moveTo(0, event.duration));
    return () => {
      show.remove();
      hide.remove();
      keyboard.value = 0;
    };
  }, [enabled, keyboard]);

  const padding = useAnimatedStyle(() => ({ paddingBottom: Math.max(keyboard.value, restingInset) }), [restingInset]);

  return <Animated.View style={[style, padding]}>{children}</Animated.View>;
}
