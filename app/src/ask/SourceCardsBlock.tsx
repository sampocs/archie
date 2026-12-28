import { and, asc, eq, isNull } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { View } from "react-native";

import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { detailLines } from "@/review/detail";
import { DetailBullets } from "@/review/ui/DetailBullets";
import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";

type SourceCard = typeof schema.cards.$inferSelect;

/**
 * The top of a chat opened by an item's Edit cards: the item's live cards, all in a list like a proposed
 * set, so the owner sees what they're changing before asking. It reads the phone's rows, so an applied change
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
  const total = cards.length;
  if (total === 0) return null;

  return (
    <View testID="source-cards" style={{ gap: theme.spacing.sm }}>
      <Text tone="ink2">{`Your ${total} ${total === 1 ? "card" : "cards"} on this. Ask for any change: reword, add or remove.`}</Text>
      <Card style={{ padding: theme.spacing.md }}>
        <View testID="source-cards-list" style={{ gap: theme.spacing.md }}>
          {cards.map((card, index) => (
            <ListRow key={card.id} card={card} index={index} />
          ))}
        </View>
      </Card>
    </View>
  );
}

/** One card, numbered. */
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
