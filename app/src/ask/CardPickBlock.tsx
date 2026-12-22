import { inArray } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { View } from "react-native";

import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import { pickLine, type CardPick } from "./cardPick";
import { STRUCK, Tick } from "./ProposalParts";

/**
 * Above a question asked from review's card sheet, in Archie's place: the cards the sheet showed, ticked as they were
 * sent, so the chat keeps them in view. A card since removed is struck; one this phone no longer has is left out.
 */
export function CardPickBlock({
  pick,
  index,
}: {
  pick: CardPick;
  index: number;
}) {
  const theme = useTheme();
  const { data } = useLiveQuery(
    db.select().from(schema.cards).where(inArray(schema.cards.id, pick.shown)),
    [pick.shown.join(",")],
  );
  const byId = new Map(data.map((card) => [card.id, card]));
  const cards = pick.shown.flatMap((id) => byId.get(id) ?? []);

  return (
    <View testID={`chat-pick-${index}`} style={{ gap: theme.spacing.sm }}>
      <Text tone="ink2">{pickLine(pick)}</Text>
      <Card style={{ paddingVertical: theme.spacing.xs }}>
        {cards.map((card, row) => {
          const picked = pick.picked.includes(card.id);
          const gone = card.deletedAt !== null;
          return (
            <View
              key={card.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: theme.spacing.md,
                paddingVertical: theme.spacing.sm,
                borderTopWidth: row === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
                opacity: picked ? 1 : STRUCK,
              }}
            >
              <Tick
                testID={`chat-pick-${index}-tick-${row}`}
                label={card.question}
                kept={picked}
              />
              <Text
                testID={`chat-pick-${index}-row-${row}`}
                numberOfLines={2}
                style={{
                  flex: 1,
                  textDecorationLine: gone ? "line-through" : "none",
                }}
              >
                {card.question}
              </Text>
            </View>
          );
        })}
      </Card>
    </View>
  );
}
