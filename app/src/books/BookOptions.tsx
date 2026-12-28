import { useState } from "react";
import { Image, View } from "react-native";

import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";
import { SegmentedControl } from "@/ui/SegmentedControl";

import { BOOK_STATES, bookMatchLine, type BookChoice, type BookMatch, type BookState } from "./books";

// Shared by the app's + sheet and the share extension, so it only uses theme components and react-native.

const STATE_LABELS: Record<BookState, string> = { reading: "Reading", finished: "Done" };
const COVER_HEIGHT = 72;

/** The matched book: its cover (when there is one), title and "author · year". */
export function BookMatchCard({ match }: { match: Pick<BookMatch, "title" | "author" | "year" | "coverUrl"> }) {
  const theme = useTheme();
  const [coverFailed, setCoverFailed] = useState(false);
  const line = bookMatchLine(match);

  return (
    <Card testID="book-match" style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}>
      {match.coverUrl && !coverFailed ? (
        <Image
          testID="book-match-cover"
          source={{ uri: match.coverUrl }}
          onError={() => setCoverFailed(true)}
          style={{
            width: (COVER_HEIGHT * 2) / 3,
            height: COVER_HEIGHT,
            borderRadius: 4,
            backgroundColor: theme.colors.press,
          }}
        />
      ) : null}
      <View style={{ flex: 1, gap: theme.spacing.xs }}>
        <Text testID="book-match-title" variant="headline" numberOfLines={3}>
          {match.title}
        </Text>
        {line ? (
          <Text testID="book-match-line" variant="secondary" tone="ink2" numberOfLines={2}>
            {line}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

/** Reading | Done, and under Done the optional "What stuck with you?" box. */
export function BookOptions({ value, onChange }: { value: BookChoice; onChange: (choice: BookChoice) => void }) {
  const theme = useTheme();

  return (
    <View style={{ gap: theme.spacing.md }}>
      <SegmentedControl
        options={BOOK_STATES.map((key) => ({ key, label: STATE_LABELS[key] }))}
        value={value.state}
        onChange={(state) => onChange({ ...value, state })}
        testIDPrefix="book-state"
      />
      {value.state === "finished" ? (
        <TextField
          testID="book-note"
          value={value.note}
          onChangeText={(note) => onChange({ ...value, note })}
          placeholder="What stuck with you? (optional)"
          maxLength={2000}
          multiline
        />
      ) : (
        <Text variant="secondary" tone="ink3">
          You'll get a spoiler-free primer now. Tap Mark as done on the book when you're done.
        </Text>
      )}
    </View>
  );
}
