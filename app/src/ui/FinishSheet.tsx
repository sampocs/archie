import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import type { Reaction } from "@/capture/types";
import { finishSource, setCardsOff } from "@/db/actions";
import { db } from "@/db/client";
import { makeCardsDetail, type SourceCardsPath } from "@/item/sourceCards";
import { readingMinutes } from "@/library/primer";
import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";

import { BottomSheet } from "./BottomSheet";
import { haptic } from "./haptics";

// `primerWords` gives the queued primer's reading time; null while the primer is still being written. `cardsOff` is the
// source's "Remove cards", which the cards row starts from. `cardsPath` is where Make cards goes (null hides the
// row: no Ask on this account). `onMakeCards` runs once the sheet has finished closing after a Save with the row
// ticked, so the chat it opens isn't pushed under a closing sheet. `onFinished` runs then too, after any other Save: the
// item's page leaves there, while a list stays put. `book` turns the sheet into a book's "Finished it":
// thoughts only.
type FinishSheetProps = {
  sourceId: string;
  primerWords: number | null;
  cardsOff: boolean;
  cardsPath: SourceCardsPath | null;
  onMakeCards: () => void;
  onFinished?: () => void;
  book?: { title: string };
  visible: boolean;
  onClose: () => void;
};

const AMOUNTS: { reaction: Reaction; label: string }[] = [
  { reaction: "skimmed", label: "Skimmed" },
  { reaction: "full", label: "All of it" },
];

/**
 * "How far did you get?": how much was taken in (Skimmed / All of it) and the note are both optional, so Save alone
 * marks the source done. "Queue the primer" starts unticked; ticked, Save also queues the primer. "Make cards"
 * starts ticked unless the source's cards are off: Save with it ticked goes on to make them in a chat (or leaves them
 * waiting on Today when offline), and unticked turns the source's cards off like "Remove cards". Nothing makes
 * cards before that. A book's variant ("Finished <title>") asks only what stuck, which steers its refresher and cards;
 * Done finishes it.
 */
export function FinishSheet(props: FinishSheetProps) {
  const { sourceId, primerWords, cardsOff, cardsPath, onMakeCards, onFinished, book, visible, onClose } = props;
  const theme = useTheme();
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const [note, setNote] = useState("");
  const [queuePrimer, setQueuePrimer] = useState(false);
  const [makeCards, setMakeCards] = useState(!cardsOff);
  // What a Save goes on to do; read once the sheet is gone, and null when it was closed without saving.
  const afterSave = useRef<"makeCards" | "finished" | null>(null);

  // Start the cards row from the source's current setting each time the sheet opens, since the menu or a pull can
  // change it while the sheet is closed.
  useEffect(() => {
    if (visible) setMakeCards(!cardsOff);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  function save(): void {
    const hasCardsRow = !book && cardsPath !== null;
    if (hasCardsRow && makeCards === cardsOff) setCardsOff(db, sourceId, !makeCards);
    finishSource(db, { sourceId, reaction, note: note.trim() || null, queuePrimer });
    haptic("success");
    afterSave.current = hasCardsRow && makeCards ? "makeCards" : "finished";
    onClose();
  }

  function afterClose(): void {
    const next = afterSave.current;
    afterSave.current = null;
    if (next === "makeCards") onMakeCards();
    if (next === "finished") onFinished?.();
  }

  if (book) {
    return (
      <BottomSheet visible={visible} onClose={onClose} onDismiss={afterClose} testID="finish-sheet">
        <Text variant="headline">{`Finished ${book.title}`}</Text>
        <TextField
          testID="finish-note"
          placeholder="What stuck with you?"
          value={note}
          onChangeText={setNote}
          maxLength={2000}
          multiline
        />
        <Text variant="secondary" tone="ink3">
          Archie researches the book and writes a refresher and cards, focused on what you mention.
        </Text>
        <Button testID="finish-save" label="Done" onPress={save} />
      </BottomSheet>
    );
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} onDismiss={afterClose} testID="finish-sheet">
      <Text variant="headline">How far did you get?</Text>
      <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
        {AMOUNTS.map((amount) => (
          <Pressable
            key={amount.reaction}
            testID={`finish-${amount.reaction}`}
            onPress={() => {
              haptic("selection");
              setReaction((current) => (current === amount.reaction ? null : amount.reaction));
            }}
            style={{
              flex: 1,
              borderRadius: theme.radii.chip,
              paddingVertical: theme.spacing.md,
              alignItems: "center",
              borderWidth: 1.5,
              borderColor: reaction === amount.reaction ? theme.colors.ink2 : theme.colors.line,
            }}
          >
            <Text variant="secondary">{amount.label}</Text>
          </Pressable>
        ))}
      </View>
      <CheckRow
        testID="finish-queue-primer"
        title="Queue the primer"
        detail={`${primerLength(primerWords)} so you can come back to it`}
        checked={queuePrimer}
        onToggle={() => setQueuePrimer((current) => !current)}
      />
      {cardsPath !== null ? (
        <CheckRow
          testID="finish-make-cards"
          title="Make cards"
          detail={makeCardsDetail(cardsPath)}
          checked={makeCards}
          onToggle={() => setMakeCards((current) => !current)}
        />
      ) : null}
      {/* The mic waits for voice input (a follow-up); typing works now. */}
      <TextField
        testID="finish-note"
        placeholder="Anything confusing? (optional)"
        value={note}
        onChangeText={setNote}
        multiline
      />
      <Button testID="finish-save" label="Save" onPress={save} />
    </BottomSheet>
  );
}

function primerLength(primerWords: number | null): string {
  return primerWords === null ? "◆" : `◆ ${readingMinutes(primerWords)} min ·`;
}

function CheckRow(props: { testID: string; title: string; detail: string; checked: boolean; onToggle: () => void }) {
  const theme = useTheme();
  const box = 22;

  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: props.checked }}
      onPress={() => {
        haptic("selection");
        props.onToggle();
      }}
      style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}
    >
      <View
        style={{
          width: box,
          height: box,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1.5,
          borderColor: props.checked ? theme.colors.chrome : theme.colors.line,
          backgroundColor: props.checked ? theme.colors.chrome : "transparent",
        }}
      >
        {props.checked ? <Text tone="onChrome">✓</Text> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="headline">{props.title}</Text>
        <Text variant="secondary" tone="ink3">
          {props.detail}
        </Text>
      </View>
    </Pressable>
  );
}
