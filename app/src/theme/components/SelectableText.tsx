import { UITextView } from "@bsky.app/react-native-uitextview";
import { createContext, useContext } from "react";
import { type StyleProp, StyleSheet, type TextStyle } from "react-native";

import { useAllowFontScaling } from "../fontScaling";
import { textStyles } from "../type";
import { useTheme } from "../useTheme";
import type { TextProps } from "./Text";

/**
 * Text to read and copy from: a hold selects words, with the system's handles and Copy menu. React Native's own
 * `selectable` can only copy the whole block on iOS. For text that isn't itself a button; plain `Text` for the rest.
 *
 * Text nested in it must be a SelectableText too, or it isn't drawn as part of the block. `textTransform` has no effect.
 */
export function SelectableText({ variant = "body", tone = "ink", domain, style, ...rest }: TextProps) {
  const theme = useTheme();
  const color = domain ? theme.domains[domain] : theme.colors[tone];
  const allowFontScaling = useAllowFontScaling();
  const isNested = useContext(NestedContext);

  return (
    <NestedContext.Provider value={true}>
      <UITextView
        uiTextView
        selectable
        allowFontScaling={allowFontScaling}
        {...rest}
        style={definedOnly([isNested ? null : FONT_KERNING, textStyles[variant], { color }, style])}
      />
    </NestedContext.Provider>
  );
}

// Whether this text sits inside another SelectableText, whose letter spacing it then keeps.
const NestedContext = createContext(false);

// UITextView's own default is 0, which iOS takes as "no kerning" and sets the text slightly wider than plain Text. NaN is
// React Native's "not set", so the font's kerning applies.
const FONT_KERNING: TextStyle = { letterSpacing: NaN };

// In nested Text an undefined style value means "as the text around it" (a heading's plain spans keep its bold font);
// UITextView merges the styles itself and would take it as "unset", which is the system font.
function definedOnly(style: StyleProp<TextStyle>): TextStyle {
  return Object.fromEntries(Object.entries(StyleSheet.flatten(style) ?? {}).filter(([, value]) => value !== undefined));
}
