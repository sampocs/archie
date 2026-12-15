import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import type { CardSet } from "@/review/cardSet";
import type { ReviewData } from "@/review/eligibility";
import { KIND_LABELS } from "@/review/labels";
import { cardDueLabel } from "@/review/summary";
import { CardListRow } from "@/review/ui/CardListRow";
import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { BottomSheet } from "@/ui/BottomSheet";
import { GroupedList } from "@/ui/GroupedList";
import { useNow } from "@/ui/useNow";

// The list scrolls within this share of the screen, so the chat button and hint stay in view.
const LIST_HEIGHT_SHARE = 0.55;

type CardSetSheetProps = {
  set: CardSet;
  // The session's live review data, for each row's due line.
  data: ReviewData;
  // The card being reviewed: marked "This card" and highlighted.
  currentId: string;
  visible: boolean;
  // Editing in chat needs a connection (as Edit card does); row taps and swipe-remove stay available offline.
  online: boolean;
  onClose: () => void;
  // Fires once the sheet has fully dismissed: the session navigates from here, so the next screen isn't under its Modal.
  onDismiss: () => void;
  // The sheet only reports taps: the session closes it, then navigates on dismiss.
  onOpenCard: (id: string) => void;
  onOpenChat: () => void;
};

/**
 * Every live card from the current card's item, over the review session: tap one to edit it, swipe to remove it, or
 * edit them together in a chat (online only). Done, the backdrop or a drag down closes it.
 */
export function CardSetSheet({ set, data, currentId, visible, online, onClose, onDismiss, onOpenCard, onOpenChat }: CardSetSheetProps) {
  const theme = useTheme();
  const now = useNow();
  const { height } = useWindowDimensions();

  return (
    <BottomSheet testID="card-set-sheet" visible={visible} onClose={onClose} onDismiss={onDismiss}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: theme.spacing.md }}>
        <Text testID="card-set-title" variant="headline" numberOfLines={1} style={{ flex: 1 }}>
          {`${set.title} · ${set.cards.length}`}
        </Text>
        <Pressable testID="card-set-done" accessibilityRole="button" onPress={onClose} hitSlop={12}>
          <Text tone="ink2">Done</Text>
        </Pressable>
      </View>
      <ScrollView style={{ maxHeight: height * LIST_HEIGHT_SHARE }}>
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
              />
            );
          })}
        </GroupedList>
      </ScrollView>
      <Button testID="card-set-chat" label="Edit these in chat" disabled={!online} onPress={onOpenChat} />
      {online ? null : (
        <Text variant="secondary" tone="ink3" style={{ textAlign: "center" }}>
          Needs a connection
        </Text>
      )}
      <Text variant="secondary" tone="ink3" style={{ textAlign: "center" }}>
        Tap a card to edit it · swipe to remove
      </Text>
    </BottomSheet>
  );
}
