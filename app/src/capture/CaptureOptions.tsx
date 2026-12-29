import type { ReactNode } from "react";
import { View } from "react-native";

import { Button } from "@/theme/components/Button";
import { TextField } from "@/theme/components/TextField";

import { AmountPicker, CheckRow } from "./FinishFields";
import { CaptureChoice, chooseIntent, Destination } from "./types";

type CaptureOptionsProps = {
  value: CaptureChoice;
  onChange: (choice: CaptureChoice) => void;
  /** The destination picker (dropdown in the app, chips in the extension); the third choice shows only with it. */
  collectionPicker?: ReactNode;
  /** False hides Make cards: an account without Ask has no chat to make them in. */
  offersCards: boolean;
};

// Shared by the app's Add screen and the share extension, so it uses no database, router or SwiftUI.
export function CaptureOptions({ value, onChange, collectionPicker, offersCards }: CaptureOptionsProps) {
  const selectIntent = (intent: Destination) =>
    onChange(chooseIntent(value, intent, value.collection ?? undefined));

  return (
    <View style={{ gap: 12 }}>
      <Button
        testID="intent-finished"
        label="Mark as done"
        variant={value.intent === "finished" ? "primary" : "secondary"}
        onPress={() => selectIntent("finished")}
      />
      <Button
        testID="intent-queue"
        label="Add to queue"
        variant={value.intent === "queue" ? "primary" : "secondary"}
        onPress={() => selectIntent("queue")}
      />
      {collectionPicker && (
        <Button
          testID="intent-collection"
          label="Add to collection"
          variant={value.intent === "collection" ? "primary" : "secondary"}
          onPress={() => selectIntent("collection")}
        />
      )}

      {collectionPicker && value.intent === "collection" && collectionPicker}

      {value.intent === "finished" && (
        <View style={{ gap: 12 }}>
          <AmountPicker
            testIDPrefix="reaction"
            value={value.reaction}
            onChange={(reaction) => onChange({ ...value, reaction })}
          />
          {offersCards && (
            <CheckRow
              testID="capture-make-cards"
              title="Make cards"
              checked={value.makeCards}
              onToggle={() => onChange({ ...value, makeCards: !value.makeCards })}
            />
          )}
          <TextField
            testID="capture-note"
            value={value.note}
            onChangeText={(note) => onChange({ ...value, note })}
            placeholder="Anything confusing? (optional)"
            maxLength={2000}
          />
        </View>
      )}

      {value.intent === "queue" && (
        <CheckRow
          testID="queue-primer"
          title="Queue the primer too"
          checked={value.queuePrimer}
          onToggle={() => onChange({ ...value, queuePrimer: !value.queuePrimer })}
        />
      )}
    </View>
  );
}
