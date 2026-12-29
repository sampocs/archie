import { and, eq, inArray, isNull } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";

import { parseBriefContent, storiesInOrder } from "@/brief/brief";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { Screen } from "@/theme/components/Screen";
import { SelectableText } from "@/theme/components/SelectableText";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { WEEKDAYS } from "@/today/todayLabels";
import type { DomainName } from "@/topics/domains";
import { ArtworkTile } from "@/ui/ArtworkTile";
import { GroupedList } from "@/ui/GroupedList";
import { RowPressable } from "@/ui/RowPressable";
import { Kicker } from "@/ui/Kicker";
import { monogramFor } from "@/ui/monogram";

type SourceRow = typeof schema.sources.$inferSelect;

const SOURCE_ART_SIZE = 34;

/** One brief story, a step deeper: its fuller paragraph and the newsletters that covered it. */
export default function BriefStoryScreen() {
  const { index, brief: briefId } = useLocalSearchParams<{
    index: string;
    brief: string;
  }>();
  const router = useRouter();
  const theme = useTheme();
  const { data: briefs } = useLiveQuery(
    db.select().from(schema.briefs).where(eq(schema.briefs.id, briefId)),
    [briefId],
  );

  const content = briefs[0] ? parseBriefContent(briefs[0].content) : null;
  const entry = content ? storiesInOrder(content)[Number(index)] : undefined;
  const sourceIds = entry?.story.source_ids ?? [];
  const { data: sources } = useLiveQuery(
    db
      .select()
      .from(schema.sources)
      .where(
        and(
          inArray(schema.sources.id, sourceIds),
          isNull(schema.sources.deletedAt),
        ),
      ),
    [sourceIds.join(",")],
  );

  if (!entry) return <Screen title="Story" onBack={router.back} />;

  // Rows follow the story's own source order.
  const sourcesById = new Map(sources.map((source) => [source.id, source]));
  const covering = sourceIds.flatMap((id) => sourcesById.get(id) ?? []);

  return (
    <Screen title="" onBack={router.back}>
      <View style={{ gap: theme.spacing.sm, paddingHorizontal: 6 }}>
        <Kicker domain={entry.domain} suffix="Story" />
        <SelectableText variant="articleTitle">{entry.story.headline}</SelectableText>
      </View>
      <View style={{ paddingHorizontal: 6 }}>
        <SelectableText variant="readingBody">{entry.story.detail}</SelectableText>
      </View>
      <GroupedList testID="story-covered-by" title="Covered by">
        {covering.map((source) => (
          <CoveringRow key={source.id} source={source} domain={entry.domain} />
        ))}
      </GroupedList>
    </Screen>
  );
}

function CoveringRow({
  source,
  domain,
}: {
  source: SourceRow;
  domain: DomainName;
}) {
  const router = useRouter();
  const subject = source.title ?? "Untitled";

  return (
    <RowPressable
      testID={`story-source-${source.id}`}
      onPress={() => router.push({ pathname: "/source/[id]", params: { id: source.id } })}
      style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 11 }}
    >
      <ArtworkTile
        imageUrl={null}
        domain={domain}
        monogram={monogramFor(source)}
        size={SOURCE_ART_SIZE}
      />
      <View style={{ flex: 1 }}>
        <Text variant="headline" style={{ fontSize: 14 }} numberOfLines={1}>
          {source.sender ?? "Newsletter"}
        </Text>
        <Text
          variant="secondary"
          tone="ink3"
          style={{ fontSize: 12.5 }}
          numberOfLines={1}
        >
          {`${subject} · ${WEEKDAYS[new Date(source.createdAt).getDay()]}`}
        </Text>
      </View>
    </RowPressable>
  );
}
