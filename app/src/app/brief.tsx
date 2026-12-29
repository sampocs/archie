import { and, desc, inArray, isNull } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useRouter } from "expo-router";
import { useState } from "react";
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  View,
} from "react-native";

import {
  briefReadingMinutes,
  briefSinceLabel,
  briefTitle,
  essayCountLabel,
  isOpenBrief,
  parseBriefContent,
  storiesInOrder,
  storyCountLabel,
  type BriefContent,
  type NumberedStory,
} from "@/brief/brief";
import { finishBrief, readLater } from "@/db/actions";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { Button } from "@/theme/components/Button";
import { Card } from "@/theme/components/Card";
import { Screen } from "@/theme/components/Screen";
import { SelectableText } from "@/theme/components/SelectableText";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { domainLabel, type DomainName } from "@/topics/domains";
import { GroupedList } from "@/ui/GroupedList";
import { haptic } from "@/ui/haptics";
import { RowPressable } from "@/ui/RowPressable";
import { useNow } from "@/ui/useNow";

type SourceRow = typeof schema.sources.$inferSelect;
type DomainSection = { domain: DomainName; stories: NumberedStory[] };

const PROGRESS_HEIGHT = 3;
// The room an essay's row keeps for its "Add to queue".
const QUEUE_WIDTH = 86;

/** The brief, read straight through: stories by domain, also happening, essays worth reading, then Mark as done. */
export default function BriefScreen() {
  const router = useRouter();
  const theme = useTheme();
  const now = useNow();
  const [progress, setProgress] = useState(0);
  const { data: briefs } = useLiveQuery(
    db.select().from(schema.briefs).orderBy(desc(schema.briefs.createdAt)),
  );

  // The open brief; once Done closes it, the screen keeps showing it (now the newest done one) while it leaves.
  const brief = briefs.find(isOpenBrief) ?? briefs[0];
  const sourceIds = brief ? (JSON.parse(brief.sourceIds) as string[]) : [];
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
    [brief?.sourceIds],
  );
  const content = brief ? parseBriefContent(brief.content) : null;

  function trackProgress(event: NativeSyntheticEvent<NativeScrollEvent>): void {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const scrollable = contentSize.height - layoutMeasurement.height;
    setProgress(
      scrollable > 0
        ? Math.min(1, Math.max(0, contentOffset.y / scrollable))
        : 1,
    );
  }

  const progressBar = (
    <View
      style={{
        height: PROGRESS_HEIGHT,
        borderRadius: PROGRESS_HEIGHT,
        marginHorizontal: theme.spacing.gutterText,
        backgroundColor: theme.colors.line,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          height: "100%",
          width: `${progress * 100}%`,
          backgroundColor: theme.colors.chrome,
        }}
      />
    </View>
  );

  if (!brief || !content) return <Screen title="Brief" onBack={router.back} />;

  const minutes = `${briefReadingMinutes(content)} min`;
  const meta = brief.since
    ? `${briefSinceLabel(brief.since, now)} · ${minutes}`
    : minutes;

  const briefId = brief.id;
  function done(): void {
    finishBrief(db, briefId);
    haptic("success");
    router.back();
  }

  return (
    <Screen
      title=""
      onBack={router.back}
      subheader={progressBar}
      onScroll={trackProgress}
    >
      <View testID="brief-screen" style={styles.title}>
        <Text variant="articleTitle">{briefTitle(now)}</Text>
        <Text variant="monoLabel" tone="ink3">
          {meta}
        </Text>
      </View>

      {domainSections(content).map((section) => (
        <DomainStories
          key={section.stories[0].index}
          briefId={briefId}
          section={section}
        />
      ))}

      {content.also.length > 0 ? (
        <Card testID="brief-also" style={{ gap: 6 }}>
          <Text variant="kicker" tone="ink2">
            Also happening
          </Text>
          {content.also.map((line, index) => (
            <View
              key={index}
              style={{ flexDirection: "row", gap: theme.spacing.sm }}
            >
              <Text variant="secondary" tone="ink2" style={styles.alsoLine}>
                •
              </Text>
              <SelectableText
                variant="secondary"
                tone="ink2"
                style={[styles.alsoLine, { flex: 1 }]}
              >
                {line.text}
              </SelectableText>
            </View>
          ))}
        </Card>
      ) : null}

      {content.essays.length > 0 ? (
        <WorthReading content={content} sources={sources} />
      ) : null}

      {isOpenBrief(brief) ? (
        <View style={{ gap: theme.spacing.sm }}>
          <Button testID="brief-done" label="Mark as done" onPress={done} />
          <Text variant="secondary" tone="ink3" style={styles.hint}>
            Marks these stories and the essays you didn't queue as briefed. The
            next newsletter starts a new brief.
          </Text>
        </View>
      ) : null}
    </Screen>
  );
}

// Consecutive stories of one domain form its section; the content is stored in display order.
function domainSections(content: BriefContent): DomainSection[] {
  const sections: DomainSection[] = [];
  for (const entry of storiesInOrder(content)) {
    const last = sections.at(-1);
    if (last && last.domain === entry.domain) last.stories.push(entry);
    else sections.push({ domain: entry.domain, stories: [entry] });
  }
  return sections;
}

function DomainStories({
  briefId,
  section,
}: {
  briefId: string;
  section: DomainSection;
}) {
  const theme = useTheme();
  const router = useRouter();

  return (
    <View testID={`brief-domain-${section.domain}`} style={{ gap: 10 }}>
      <View style={styles.domainHeading}>
        <View
          style={[
            styles.domainSquare,
            { backgroundColor: theme.domains[section.domain] },
          ]}
        />
        <Text variant="headline" style={styles.domainLabel}>
          {domainLabel(section.domain)}
        </Text>
        <Text variant="monoLabel" tone="ink3" style={{ textTransform: "none" }}>
          {storyCountLabel(section.stories.length)}
        </Text>
      </View>
      <Card style={{ paddingVertical: theme.spacing.xs }}>
        {section.stories.map(({ index, story }, position) => (
          <View
            key={index}
            testID={`brief-story-${index}`}
            style={[
              styles.story,
              position > 0 && {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: theme.colors.line,
              },
            ]}
          >
            <SelectableText variant="headline" style={styles.storyHeadline}>
              {story.headline}
            </SelectableText>
            <SelectableText style={styles.storyBody}>
              {story.body}
              {story.why ? (
                <SelectableText
                  tone="ink2"
                  style={styles.storyBody}
                >{` ${story.why}`}</SelectableText>
              ) : null}
            </SelectableText>
            <Pressable
              testID={`brief-story-${index}-sources`}
              hitSlop={8}
              onPress={() => {
                haptic("light");
                router.push({
                  pathname: "/brief/story/[index]",
                  params: { index: String(index), brief: briefId },
                });
              }}
              style={{ alignSelf: "flex-start", marginTop: 6 }}
            >
              <Text
                variant="secondary"
                tone="ink2"
                style={{ fontFamily: fontFamily.semibold, fontSize: 13 }}
              >
                {`Sources · ${story.source_ids.length} ›`}
              </Text>
            </Pressable>
          </View>
        ))}
      </Card>
    </View>
  );
}

function WorthReading({
  content,
  sources,
}: {
  content: BriefContent;
  sources: SourceRow[];
}) {
  const router = useRouter();
  const sourcesById = new Map(sources.map((source) => [source.id, source]));

  function queue(sourceId: string): void {
    readLater(db, sourceId);
    haptic("success");
  }

  return (
    <View style={{ gap: 10 }}>
      <View style={styles.titleRow}>
        <Text variant="headline">Worth reading</Text>
        <Text variant="monoLabel" tone="ink3">
          {essayCountLabel(content.essays.length)}
        </Text>
      </View>
      <GroupedList>
        {content.essays.map((essay) => {
          const source = sourcesById.get(essay.source_id);
          const queued = source?.state === "queued";
          return (
            <View key={essay.source_id}>
              <RowPressable
                testID={`brief-essay-${essay.source_id}`}
                onPress={() =>
                  router.push({
                    pathname: "/source/[id]",
                    params: { id: essay.source_id },
                  })
                }
                style={styles.essay}
              >
                <View style={{ flex: 1, gap: 3 }}>
                  <Text variant="kicker" tone="ink3" numberOfLines={1}>
                    {source?.sender ?? "Newsletter"}
                  </Text>
                  <Text
                    variant="headline"
                    style={{ fontSize: 14.5, lineHeight: 14.5 * 1.3 }}
                    numberOfLines={2}
                  >
                    {source?.title ?? "Untitled"}
                  </Text>
                  <Text
                    variant="secondary"
                    tone="ink2"
                    style={{ fontSize: 12.5 }}
                  >
                    {essay.pitch}
                  </Text>
                </View>
              </RowPressable>
              {/* Beside the row, not in it: inside, the row takes its taps and hides it from VoiceOver. */}
              <Pressable
                testID={`brief-essay-${essay.source_id}-queue`}
                disabled={queued}
                hitSlop={8}
                style={styles.essayQueue}
                onPress={() => queue(essay.source_id)}
              >
                <Text
                  variant="secondary"
                  style={{ fontFamily: fontFamily.semibold, fontSize: 13 }}
                >
                  {queued ? "✓ Queued" : "Add to queue"}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </GroupedList>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { gap: 4 },
  titleRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  domainHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  domainSquare: { width: 10, height: 10, borderRadius: 3 },
  domainLabel: {
    flex: 1,
    fontFamily: fontFamily.bold,
    fontSize: 17,
    letterSpacing: -0.025 * 17,
  },
  story: { paddingVertical: 13 },
  storyHeadline: {
    fontSize: 15.5,
    letterSpacing: -0.015 * 15.5,
    lineHeight: 15.5 * 1.3,
    marginBottom: 4,
  },
  storyBody: { fontSize: 14.5, lineHeight: 14.5 * 1.55 },
  essay: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingRight: QUEUE_WIDTH + 10,
  },
  essayQueue: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    width: QUEUE_WIDTH,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  alsoLine: { lineHeight: 13.5 * 1.5 },
  hint: {
    textAlign: "center",
    fontSize: 12.5,
    lineHeight: 12.5 * 1.4,
    paddingHorizontal: 14,
  },
});
