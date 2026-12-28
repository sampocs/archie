import { StyleSheet, View } from "react-native";

import { Button } from "@/theme/components/Button";
import { useTheme } from "@/theme/useTheme";

type EndOfReadingDoneProps = { testID: string; onPress: () => void };

/**
 * "Mark as done" again after the last line of a queued item's summary or primer, so finishing what you read in the app
 * doesn't mean scrolling back up to the button at the top (which stays, for things consumed elsewhere).
 */
export function EndOfReadingDone({ testID, onPress }: EndOfReadingDoneProps) {
  const theme = useTheme();

  return (
    <View
      style={{
        paddingTop: theme.spacing.md,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.line,
      }}
    >
      <Button testID={testID} label="Mark as done" onPress={onPress} />
    </View>
  );
}
