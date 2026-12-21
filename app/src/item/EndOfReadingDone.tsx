import { StyleSheet, View } from "react-native";

import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

type EndOfReadingDoneProps = { label: string; testID: string; onPress: () => void };

/**
 * "Mark as done" again after the last line of a queued item's summary or primer, so finishing what you read in the app
 * doesn't mean scrolling back up to the button at the top (which stays, for things consumed elsewhere).
 */
export function EndOfReadingDone({ label, testID, onPress }: EndOfReadingDoneProps) {
  const theme = useTheme();

  return (
    <View
      style={{
        gap: theme.spacing.sm,
        paddingTop: theme.spacing.md,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text variant="secondary" tone="ink3" style={{ textAlign: "center" }}>
        {label}
      </Text>
      <Button testID={testID} label="Mark as done" onPress={onPress} />
    </View>
  );
}
