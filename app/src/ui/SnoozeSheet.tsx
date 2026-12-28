import DateTimePicker from "@react-native-community/datetimepicker";
import { useState } from "react";
import { ScrollView } from "react-native";

import { snooze, type SnoozeTarget } from "@/db/actions";
import { db } from "@/db/client";
import { formatReturnTime, pickedDateUntil, snoozeChoices } from "@/library/snooze";
import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import { BottomSheet } from "./BottomSheet";
import { haptic } from "./haptics";
import { RowPressable } from "./RowPressable";
import { useNow } from "./useNow";

type SnoozeSheetProps = { target: SnoozeTarget; id: string; visible: boolean; onClose: () => void };

function ChoiceRow({ testID, label, time, onPress }: { testID: string; label: string; time?: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <RowPressable
      testID={testID}
      onPress={onPress}
      style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: theme.spacing.md }}
    >
      <Text>{label}</Text>
      {time ? (
        <Text variant="monoLabel" tone="ink3">
          {time}
        </Text>
      ) : null}
    </RowPressable>
  );
}

/** Snooze presets (resolved to a clock time on the right) plus a date picker. */
export function SnoozeSheet({ target, id, visible, onClose }: SnoozeSheetProps) {
  const now = useNow();
  const [picking, setPicking] = useState(false);
  const [pickedDay, setPickedDay] = useState(() => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));

  function choose(until: Date): void {
    snooze(db, target, id, until);
    haptic("success");
    setPicking(false);
    onClose();
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} testID="snooze-sheet" title="Snooze until">
      {snoozeChoices(now).map((choice) => (
        <ChoiceRow
          key={choice.key}
          testID={`snooze-${choice.key}`}
          label={choice.label}
          time={formatReturnTime(choice.until, now)}
          onPress={() => choose(choice.until)}
        />
      ))}
      <ChoiceRow testID="snooze-pick" label="Pick a date…" onPress={() => setPicking(true)} />
      {picking ? (
        <>
          {/* On a short screen the calendar scrolls, so the button under it stays in reach. */}
          <ScrollView>
            <DateTimePicker
              value={pickedDay}
              mode="date"
              display="inline"
              minimumDate={new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)}
              onChange={(_, day) => day && setPickedDay(day)}
            />
          </ScrollView>
          <Button
            testID="snooze-pick-confirm"
            label={`Snooze until ${formatReturnTime(pickedDateUntil(pickedDay), now)}`}
            onPress={() => choose(pickedDateUntil(pickedDay))}
          />
        </>
      ) : null}
    </BottomSheet>
  );
}
