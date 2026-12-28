import { inArray } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useRouter } from "expo-router";
import { View } from "react-native";

import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { GroupedList } from "@/ui/GroupedList";
import { RowPressable } from "@/ui/RowPressable";
import { kindLabel } from "@/ui/sourceLabels";

import { takeSourceIds } from "./facts";
import type { TakeRow } from "./takes";

/** "From": the items that fed a take, in the order they did. A removed one is left out. */
export function TakeFrom({ take }: { take: TakeRow }) {
  const theme = useTheme();
  const router = useRouter();
  const ids = takeSourceIds(take);
  const { data } = useLiveQuery(
    db.select().from(schema.sources).where(inArray(schema.sources.id, ids)),
    [take.sourceIds],
  );
  const sources = ids.flatMap((id) => data.find((source) => source.id === id && source.deletedAt === null) ?? []);
  if (sources.length === 0) return null;

  return (
    <View style={{ marginTop: theme.spacing.sm }}>
      <GroupedList testID="take-from" title="From">
        {sources.map((source) => (
          <RowPressable
            key={source.id}
            testID={`take-from-${source.id}`}
            onPress={() => router.push({ pathname: "/source/[id]", params: { id: source.id } })}
            style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md, paddingVertical: theme.spacing.md }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text numberOfLines={2}>{source.title ?? source.url}</Text>
              <Text variant="secondary" tone="ink3" numberOfLines={1}>
                {[kindLabel(source.kind), source.author].filter(Boolean).join(" · ")}
              </Text>
            </View>
            <Text tone="ink3">›</Text>
          </RowPressable>
        ))}
      </GroupedList>
    </View>
  );
}
