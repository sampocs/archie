import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { requestTopicPrimer, restoreTopic } from "@/db/actions";
import { db } from "@/db/client";
import { useTargetVersions } from "@/edits/useTargetVersions";
import { VersionsSheet } from "@/edits/VersionsSheet";
import { PrimerResource } from "@/item/PrimerButton";
import { HoldRow } from "@/library/HoldRow";
import { isLiveTopic } from "@/library/join";
import { primerMarkdown, wordCount } from "@/library/primer";
import { useRowActions } from "@/library/rowActions";
import { sourceMenuItems } from "@/library/rowMenus";
import { useLibraryData } from "@/library/useLibraryData";
import { statusTag } from "@/library/visibility";
import { Button } from "@/theme/components/Button";
import { Card } from "@/theme/components/Card";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { TopicMenu } from "@/topics/TopicMenu";
import { MoreMenu } from "@/ui/NativeMenu";
import { GroupedList } from "@/ui/GroupedList";
import { haptic } from "@/ui/haptics";
import { showToast } from "@/ui/toasts";
import { Kicker } from "@/ui/Kicker";
import { useNow } from "@/ui/useNow";
import { noteMeta, refresherQueue } from "@/notes/refresher";
import { kindLabel } from "@/ui/sourceLabels";
import { SourceRow } from "@/ui/SourceRow";

// After this long without a primer, the "writing" state gives way to "Create primer" again.
const PRIMER_WAIT_MS = 10 * 60 * 1000;

export default function TopicScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const theme = useTheme();
  const data = useLibraryData();
  const now = useNow();
  const primerVersions = useTargetVersions("topic_primer", id).entries.length;
  const { rowActions, sheets } = useRowActions(data.sources);
  const [versionsOpen, setVersionsOpen] = useState(false);

  const topic = data.topics.find((candidate) => candidate.id === id);
  const primer = data.topicPrimers.find((candidate) => candidate.topicId === id);
  const mergedIntoId = topic?.mergedIntoId ?? null;

  // A merged topic no longer exists on its own; follow it to the winner.
  useEffect(() => {
    if (mergedIntoId) router.replace({ pathname: "/topic/[id]", params: { id: mergedIntoId } });
  }, [mergedIntoId, router]);

  if (!topic || mergedIntoId) return <Screen title="Topic" onBack={router.back} />;

  const sources = data.sources.filter((source) => source.topicId === topic.id);
  const noteQueue = refresherQueue(data.sources);
  const done = sources.filter((source) => source.state === "consumed").length;
  const queued = sources.filter((source) => source.state === "queued").length;
  const writing =
    !primer && topic.primerRequestedAt !== null && now.getTime() - new Date(topic.primerRequestedAt).getTime() < PRIMER_WAIT_MS;

  const menuButton = isLiveTopic(topic) ? (
    <TopicMenu
      topic={topic}
      topics={data.topics}
      followMerge
      askPrimer={primer ? { id: primer.id, title: topic.name } : undefined}
      onPrimerVersions={primerVersions > 1 ? () => setVersionsOpen(true) : undefined}
    >
      {(items) => <MoreMenu testID="topic-more" items={items} accessibilityLabel="Topic actions" />}
    </TopicMenu>
  ) : undefined;

  return (
    <View style={{ flex: 1 }}>
    <Screen title="" onBack={router.back} headerRight={menuButton}>
      <View style={{ gap: theme.spacing.sm }}>
        <Kicker domain={topic.domain} suffix="Topic" />
        <Text variant="articleTitle" testID="topic-name">
          {topic.name}
        </Text>
        <Text tone="ink3" testID="topic-counts">
          {`${sources.length} items · ${done} done · ${queued} queued`}
        </Text>
      </View>

      {topic.removedAt ? (
        <Card style={{ gap: theme.spacing.md }}>
          <Text>You removed this topic.</Text>
          <Button
            testID="topic-restore"
            label="Restore"
            variant="secondary"
            onPress={() => {
              restoreTopic(db, topic.id);
              haptic("success");
            }}
          />
        </Card>
      ) : (
        <PrimerResource
          testID="topic-primer"
          kind={primer ? "open" : writing ? "writing" : "create"}
          words={primer ? wordCount(primerMarkdown(primer.content)) : null}
          opened={Boolean(primer?.openedAt)}
          onOpen={() => router.push({ pathname: "/topic-primer/[id]", params: { id: topic.id } })}
          onCreate={() => requestTopicPrimer(db, topic.id)}
        />
      )}

      {sources.length > 0 ? (
        <GroupedList title="Items">
          {sources.map((source) => (
            <HoldRow key={source.id} items={sourceMenuItems(source, rowActions)}>
              <SourceRow
                source={source}
                testID={`topic-item-${source.id}`}
                meta={
                  source.kind === "note"
                    ? noteMeta(source, noteQueue, now)
                    : `${kindLabel(source.kind)} · ${statusTag(source)}`
                }
              />
            </HoldRow>
          ))}
        </GroupedList>
      ) : null}

      {sheets}
      <VersionsSheet
        target={{ kind: "topic_primer", id }}
        visible={versionsOpen}
        onClose={() => setVersionsOpen(false)}
        onRestored={(version) => showToast({ message: `Restored version ${version}` })}
      />
    </Screen>
    </View>
  );
}
