import { and, asc, eq, isNull } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useState } from "react";
import { View } from "react-native";

import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { detailLines } from "@/review/detail";
import { DetailBullets } from "@/review/ui/DetailBullets";
import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";

import { DashedRule, PagerToggle } from "./ProposalParts";
import { useCardSetMode } from "./useCardSets";

type SourceCard = typeof schema.cards.$inferSelect;

/**
 * The top of a chat opened by an item's Edit cards: the item's live cards, one at a time or all in a list like a
 * proposed set, so the owner sees what they're changing before asking. It reads the phone's rows, so an applied change
 * shows here at once. The model sees the same cards, in the order the server lists them (oldest first).
 */
export function SourceCardsBlock({ sourceId }: { sourceId: string }) {
  const theme = useTheme();
  const { data: cards } = useLiveQuery(
    db
      .select()
      .from(schema.cards)
      .where(
        and(
          eq(schema.cards.sourceId, sourceId),
          isNull(schema.cards.deletedAt),
        ),
      )
      .orderBy(asc(schema.cards.createdAt), asc(schema.cards.id)),
    [sourceId],
  );
  const [page, setPage] = useState(0);
  const [mode, setMode] = useCardSetMode();
  const total = cards.length;
  if (total === 0) return null;
  // A card removed by an applied change can leave the page past the end.
  const shown = Math.min(page, total - 1);

  return (
    <View testID="source-cards" style={{ gap: theme.spacing.sm }}>
      <Text tone="ink2">{`Your ${total} ${total === 1 ? "card" : "cards"} on this. Ask for any change: reword, add or remove.`}</Text>
      <Card style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}>
        {mode === "pager" ? (
          <CardFace card={cards[shown]} index={shown} />
        ) : null}
        {mode === "list" ? (
          <View testID="source-cards-list" style={{ gap: theme.spacing.sm }}>
            {cards.map((card, index) => (
              <ListRow key={card.id} card={card} index={index} />
            ))}
          </View>
        ) : null}
        <PagerToggle
          idPrefix="source-cards"
          mode={mode}
          page={shown}
          total={total}
          onPage={setPage}
          onMode={setMode}
        />
      </Card>
    </View>
  );
}

/** One card of the pager: CARD n, the question, then the answer and its detail under a dashed rule. */
function CardFace({ card, index }: { card: SourceCard; index: number }) {
  const theme = useTheme();
  return (
    <View
      testID="source-cards-card"
      style={{
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.chip,
        padding: theme.spacing.md,
        gap: theme.spacing.sm,
      }}
    >
      <Text variant="monoLabel" tone="ink3">{`Card ${index + 1}`}</Text>
      <Text style={{ fontFamily: fontFamily.semibold }}>{card.question}</Text>
      <DashedRule />
      <Text variant="secondary" tone="ink2">
        {card.answer}
      </Text>
      <DetailBullets lines={detailLines(card.detail)} tone="ink3" />
    </View>
  );
}

/** One numbered row of See all. */
function ListRow({ card, index }: { card: SourceCard; index: number }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <Text variant="secondary">
        <Text variant="monoLabel" tone="ink3">{`${index + 1}  `}</Text>
        <Text style={{ fontFamily: fontFamily.semibold }}>{card.question}</Text>
      </Text>
      <Text variant="secondary">{card.answer}</Text>
      <DetailBullets lines={detailLines(card.detail)} tone="ink3" />
    </View>
  );
}
