import { View, type StyleProp, type TextStyle } from "react-native";

import { SelectableText } from "@/theme/components/SelectableText";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

type DetailBulletsProps = {
  lines: string[];
  // The line text's tone; the bullet itself is always ink3.
  tone: "ink2" | "ink3";
  testID?: string;
  // Laid over each line's text, e.g. a removed card's strike-through.
  style?: StyleProp<TextStyle>;
  // Lets a hold select and copy a line; leave it off inside anything tappable.
  selectable?: boolean;
};

/** A card's detail lines as bullets (nothing when there are none). */
export function DetailBullets({ lines, tone, testID, style, selectable = false }: DetailBulletsProps) {
  const theme = useTheme();
  if (lines.length === 0) return null;
  const Line = selectable ? SelectableText : Text;
  return (
    <View style={{ gap: theme.spacing.xs }}>
      {lines.map((line, index) => (
        <View key={index} style={{ flexDirection: "row", gap: theme.spacing.sm }}>
          <Text variant="secondary" tone="ink3">
            •
          </Text>
          <Line testID={testID} variant="secondary" tone={tone} style={[{ flex: 1 }, style]}>
            {line}
          </Line>
        </View>
      ))}
    </View>
  );
}
