import { useEffect, useRef, useState } from "react";

import { AmountPicker, CheckRow } from "@/capture/FinishFields";
import type { Reaction } from "@/capture/types";
import { finishSource, setCardsOff } from "@/db/actions";
import { db } from "@/db/client";
import type { SourceCardsPath } from "@/item/sourceCards";
import { readingMinutes } from "@/library/primer";
import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";

import { BottomSheet } from "./BottomSheet";
import { haptic } from "./haptics";

// `primerWords` gives the queued primer's reading time; null while the primer is still being written. `cardsOff` is the
// source's "Remove cards", which a ticked Make cards undoes. `cardsPath` is where Make cards goes (null hides the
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

/**
 * "How far did you get?": how much was taken in (Skimmed / All of it) and the note are both optional, so Save alone
 * marks the source done. "Queue the primer" starts unticked; ticked, Save also queues the primer. "Make cards"
 * starts unticked too: Save with it ticked goes on to make them in a chat (or leaves them waiting on Today when
 * offline), and unticked leaves the source's cards as they are, so any it already has stay. Nothing makes cards
 * before that. A book's variant ("Finished <title>") asks only what stuck, which steers its refresher and cards;
 * Done finishes it.
 */
export function FinishSheet(props: FinishSheetProps) {
  const { sourceId, primerWords, cardsOff, cardsPath, onMakeCards, onFinished, book, visible, onClose } = props;
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const [note, setNote] = useState("");
  const [queuePrimer, setQueuePrimer] = useState(false);
  const [makeCards, setMakeCards] = useState(false);
  // What a Save goes on to do; read once the sheet is gone, and null when it was closed without saving.
  const afterSave = useRef<"makeCards" | "finished" | null>(null);

  // A tick left in a sheet that was closed without saving doesn't carry over to the next time it opens.
  useEffect(() => {
    if (visible) setMakeCards(false);
  }, [visible]);

  function save(): void {
    const wantsCards = !book && cardsPath !== null && makeCards;
    if (wantsCards && cardsOff) setCardsOff(db, sourceId, false);
    finishSource(db, { sourceId, reaction, note: note.trim() || null, queuePrimer });
    haptic("success");
    afterSave.current = wantsCards ? "makeCards" : "finished";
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
      <AmountPicker testIDPrefix="finish" value={reaction} onChange={setReaction} />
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
