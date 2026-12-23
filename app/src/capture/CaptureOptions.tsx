import type { ReactNode } from "react";
import { Switch, View } from "react-native";

import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";

import { CaptureChoice, chooseIntent, Destination, Reaction } from "./types";

type CaptureOptionsProps = {
  value: CaptureChoice;
  onChange: (choice: CaptureChoice) => void;
  /** The destination picker (dropdown in the app, chips in the extension); the third choice shows only with it. */
  collectionPicker?: ReactNode;
  /** False hides Make cards: an account without Ask has no chat to make them in. */
  offersCards: boolean;
};

const REACTIONS: { reaction: Reaction; label: string }[] = [
  { reaction: "skimmed", label: "Skimmed" },
  { reaction: "full", label: "All of it" },
];

// Shared by the app's Add screen and the share extension, so it only uses theme components and react-native.
export function CaptureOptions({ value, onChange, collectionPicker, offersCards }: CaptureOptionsProps) {
  const selectIntent = (intent: Destination) =>
    onChange(chooseIntent(value, intent, value.collection ?? undefined));

  return (
    <View style={{ gap: 12 }}>
      <Button
        testID="intent-finished"
        label="Finished"
        variant={value.intent === "finished" ? "primary" : "secondary"}
        onPress={() => selectIntent("finished")}
      />
      <Button
        testID="intent-queue"
        label="Queue it"
        variant={value.intent === "queue" ? "primary" : "secondary"}
        onPress={() => selectIntent("queue")}
      />
      {collectionPicker && (
        <Button
          testID="intent-collection"
          label="Save to a collection"
          variant={value.intent === "collection" ? "primary" : "secondary"}
          onPress={() => selectIntent("collection")}
        />
      )}

      {collectionPicker && value.intent === "collection" && collectionPicker}

      {value.intent === "finished" && (
        <View style={{ gap: 12 }}>
          <Text variant="secondary" tone="ink2">
            How far did you get?
          </Text>
          {REACTIONS.map(({ reaction, label }) => (
            <Button
              key={reaction}
              testID={`reaction-${reaction}`}
              label={label}
              variant={value.reaction === reaction ? "primary" : "secondary"}
              onPress={() =>
                onChange({
                  ...value,
                  reaction: value.reaction === reaction ? null : reaction,
                })
              }
            />
          ))}
          <TextField
            testID="capture-note"
            value={value.note}
            onChangeText={(note) => onChange({ ...value, note })}
            placeholder="Anything confusing?"
            maxLength={2000}
          />
          {offersCards && (
            <SwitchRow
              testID="capture-make-cards"
              title="Make cards"
              detail="Pick them on Today once the summary is ready"
              value={value.makeCards}
              onChange={(makeCards) => onChange({ ...value, makeCards })}
            />
          )}
        </View>
      )}

      {value.intent === "queue" && (
        <SwitchRow
          testID="queue-primer"
          title="Queue the primer too"
          value={value.queuePrimer}
          onChange={(queuePrimer) => onChange({ ...value, queuePrimer })}
        />
      )}
    </View>
  );
}

type SwitchRowProps = {
  testID: string;
  title: string;
  detail?: string;
  value: boolean;
  onChange: (value: boolean) => void;
};

function SwitchRow({ testID, title, detail, value, onChange }: SwitchRowProps) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text>{title}</Text>
        {detail ? (
          <Text variant="secondary" tone="ink3">
            {detail}
          </Text>
        ) : null}
      </View>
      <Switch testID={testID} accessibilityLabel={title} value={value} onValueChange={onChange} />
    </View>
  );
}
