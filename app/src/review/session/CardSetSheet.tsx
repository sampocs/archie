import { useEffect, useState } from "react";
import { Keyboard, Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import { cardPickOf, type CardPick } from "@/ask/cardPick";
import { Composer } from "@/ask/Composer";
import { Tick } from "@/ask/ProposalParts";
import type { CardSet } from "@/review/cardSet";
import type { ReviewData } from "@/review/eligibility";
import { KIND_LABELS } from "@/review/labels";
import { cardDueLabel } from "@/review/summary";
import { CardListRow } from "@/review/ui/CardListRow";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { BottomSheet } from "@/ui/BottomSheet";
import { GroupedList } from "@/ui/GroupedList";
import { useNow } from "@/ui/useNow";

// The list scrolls within this share of the screen, so the message box and hint stay in view; less while typing, as
// the keyboard takes the rest.
const LIST_HEIGHT_SHARE = 0.5;
const LIST_HEIGHT_SHARE_TYPING = 0.22;
// The tick is small; its touch target reaches the row's height and a little past the gutter.
const TICK_HIT_SLOP = { top: 14, bottom: 14, left: 14, right: 10 };

type CardSetSheetProps = {
  set: CardSet;
  // The session's live review data, for each row's due line.
  data: ReviewData;
  // The card being reviewed: marked "This card" and highlighted.
  currentId: string;
  visible: boolean;
  // Asking for changes needs a connection (as Edit card does); row taps and swipe-remove stay available offline.
  online: boolean;
  onClose: () => void;
  // Fires once the sheet has fully dismissed: the session navigates from here, so the next screen isn't under its Modal.
  onDismiss: () => void;
  // The sheet only reports taps: the session closes it, then navigates on dismiss.
  onOpenCard: (id: string) => void;
  // What to change and the cards it is about: the session opens the chat, which asks it at once.
  onAsk: (text: string, pick: CardPick) => void;
};

/**
 * Every live card from the current card's item, over the review session: tap one to edit it, swipe to remove it, or
 * tick the ones to change and say how (online only), which opens a chat listing them. Done, the backdrop or a drag down
 * closes it.
 */
export function CardSetSheet({ set, data, currentId, visible, online, onClose, onDismiss, onOpenCard, onAsk }: CardSetSheetProps) {
  const theme = useTheme();
  const now = useNow();
  const { height } = useWindowDimensions();
  const typing = useKeyboardShown();
  const [ticked, setTicked] = useState<boolean[]>(() => set.cards.map(() => true));
  const cardIds = set.cards.map((card) => card.id).join(",");

  // Every card starts ticked, and again whenever the cards change (one removed, or the next card's set); a trip to a
  // card's page and back keeps the ticks.
  useEffect(() => setTicked(cardIds.split(",").map(() => true)), [cardIds]);

  const allTicked = ticked.every(Boolean);
  const pick = cardPickOf(
    set.cards.map((card) => card.id),
    ticked,
  );
  const toggle = (index: number) => setTicked((previous) => previous.map((tick, at) => (at === index ? !tick : tick)));

  return (
    <BottomSheet testID="card-set-sheet" visible={visible} onClose={onClose} onDismiss={onDismiss}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: theme.spacing.md }}>
        <Text testID="card-set-title" variant="headline" numberOfLines={1} style={{ flex: 1 }}>
          {`${set.title} · ${set.cards.length}`}
        </Text>
        <Pressable
          testID="card-set-tick-all"
          accessibilityRole="button"
          onPress={() => setTicked(set.cards.map(() => !allTicked))}
          hitSlop={12}
        >
          <Text tone="ink2">{allTicked ? "Untick all" : "Tick all"}</Text>
        </Pressable>
        <Pressable testID="card-set-done" accessibilityRole="button" onPress={onClose} hitSlop={12}>
          <Text tone="ink2">Done</Text>
        </Pressable>
      </View>
      <ScrollView style={{ maxHeight: height * (typing ? LIST_HEIGHT_SHARE_TYPING : LIST_HEIGHT_SHARE) }}>
        <GroupedList>
          {set.cards.map((card, index) => {
            const current = card.id === currentId;
            return (
              <CardListRow
                key={card.id}
                card={card}
                detail={
                  current ? "This card" : `${KIND_LABELS[card.kind] ?? card.kind} · ${cardDueLabel(card, data, now)}`
                }
                index={index}
                testIDPrefix="card-set"
                highlighted={current}
                onPress={() => onOpenCard(card.id)}
                start={
                  <Pressable accessible={false} hitSlop={TICK_HIT_SLOP} onPress={() => toggle(index)}>
                    <Tick testID={`card-set-tick-${index}`} label={card.question} kept={ticked[index] ?? false} />
                  </Pressable>
                }
              />
            );
          })}
        </GroupedList>
      </ScrollView>
      <Composer
        placeholder={pick ? "Change the ticked cards…" : "Tick the cards to change"}
        disabled={!online}
        disabledLabel="Needs a connection"
        sendDisabled={pick === null}
        onSend={(text) => {
          if (pick) onAsk(text, pick);
        }}
      />
      <Text variant="secondary" tone="ink3" style={{ textAlign: "center" }}>
        Tap a card to edit it · swipe to remove
      </Text>
    </BottomSheet>
  );
}

/** Whether the keyboard is up (or on its way up), so the list can make room for it. */
function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", () => setShown(true));
    const hide = Keyboard.addListener("keyboardWillHide", () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return shown;
}
