import { View } from "react-native";

import { Button } from "@/theme/components/Button";
import { useTheme } from "@/theme/useTheme";

import { useCardSetDecision } from "./CardSetProposal";
import { keptTotal, type CardSetPicks, type CardSetView } from "./cardSets";

/** Make cards under the chat's last answer, when no set is open. */
export function MakeCardsButton({
  index,
  onPress,
}: {
  index: number;
  onPress: () => void;
}) {
  return (
    <Button
      testID={`answer-make-cards-${index}`}
      variant="secondary"
      label="Make cards"
      onPress={onPress}
    />
  );
}

/**
 * Update cards beside the open set's Save, under the chat's last answer: Update cards has Ask bring the set up to date
 * with the chat since, and Save keeps it as it is without scrolling back up to it. Offline only Update cards shows
 * (it waits like any question); Save needs a connection.
 */
export function UpdateCardsRow({
  index,
  openSet,
  picks,
  online,
  onUpdate,
  onToast,
}: {
  index: number;
  openSet: CardSetView;
  picks: CardSetPicks;
  online: boolean;
  onUpdate: () => void;
  onToast: (message: string) => void;
}) {
  const theme = useTheme();
  const { busy, save } = useCardSetDecision(openSet, picks, onToast);
  const keptCount = keptTotal(picks);
  return (
    <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
      <View style={{ flex: 1 }}>
        <Button
          testID={`answer-update-cards-${index}`}
          variant="secondary"
          label="Update cards"
          numberOfLines={1}
          onPress={onUpdate}
        />
      </View>
      {online ? (
        <View style={{ flex: 1 }}>
          <Button
            testID={`answer-save-cards-${index}`}
            label={`Save ${keptCount}`}
            numberOfLines={1}
            disabled={busy || keptCount === 0}
            onPress={save}
          />
        </View>
      ) : null}
    </View>
  );
}
