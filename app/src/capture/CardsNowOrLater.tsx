import { View } from "react-native";

import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

// Room for the tick where the sheet scrolls (Add) and so gives it no height to fill.
const SAVED_MIN_HEIGHT = 220;

type CardsNowOrLaterProps = { onNow: () => void; onLater: () => void };

/**
 * After saving something finished with Make cards ticked: make them now, in a chat, or leave them on Today. The item is
 * already on Today's waiting list when this shows, so closing the sheet instead is the same as Later. Shared by the Add
 * screen and the share extension, so it uses no database or router.
 */
export function CardsNowOrLater({ onNow, onLater }: CardsNowOrLaterProps) {
  const theme = useTheme();

  return (
    <>
      <View
        style={{
          flexGrow: 1,
          minHeight: SAVED_MIN_HEIGHT,
          alignItems: "center",
          justifyContent: "center",
          gap: theme.spacing.md,
        }}
      >
        <Text variant="largeTitle">✓</Text>
        <Text variant="headline">Saved to Archie</Text>
      </View>
      <View style={{ gap: theme.spacing.lg }}>
        <Button testID="cards-now" label="Make cards now" onPress={onNow} />
        <Button testID="cards-later" label="Later, on Today" variant="secondary" onPress={onLater} />
      </View>
    </>
  );
}
