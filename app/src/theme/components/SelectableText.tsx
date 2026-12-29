import { UITextView } from "@bsky.app/react-native-uitextview";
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

  return (
    <UITextView
      uiTextView
      selectable
      allowFontScaling={allowFontScaling}
      {...rest}
      style={definedOnly([textStyles[variant], { color }, style])}
    />
  );
}

// In nested Text an undefined style value means "as the text around it" (a heading's plain spans keep its bold font);
// UITextView merges the styles itself and would take it as "unset", which is the system font.
function definedOnly(style: StyleProp<TextStyle>): TextStyle {
  return Object.fromEntries(Object.entries(StyleSheet.flatten(style) ?? {}).filter(([, value]) => value !== undefined));
}
