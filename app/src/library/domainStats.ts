import type { DomainName } from "@/topics/domains";

import { isLiveTopic, type LibraryData, type TopicRow } from "./join";

// `unreadPrimer`: the topic's current primer exists and nobody has opened it.
export type DomainChip = { topic: TopicRow; count: number; own: boolean; unreadPrimer: boolean };

/** A domain's live topics: those with items, biggest first, then the ones the user added that have none yet. */
export function domainChips(data: LibraryData, domain: DomainName): DomainChip[] {
  const topics = data.topics.filter((topic) => isLiveTopic(topic) && topic.domain === domain);
  const unreadPrimerTopics = new Set(
    data.topicPrimers.filter((primer) => primer.isCurrent === 1 && !primer.openedAt).map((primer) => primer.topicId),
  );
  const topicCounts = new Map<string, number>();
  for (const source of data.sources) {
    if (source.topicId) topicCounts.set(source.topicId, (topicCounts.get(source.topicId) ?? 0) + 1);
  }

  const withItems = topics
    .filter((topic) => topicCounts.has(topic.id))
    .map((topic) => ({
      topic,
      count: topicCounts.get(topic.id) ?? 0,
      own: false,
      unreadPrimer: unreadPrimerTopics.has(topic.id),
    }))
    .sort((a, b) => b.count - a.count || a.topic.name.localeCompare(b.topic.name));
  const ownEmpty = topics
    .filter((topic) => topic.origin === "user" && !topicCounts.has(topic.id))
    .map((topic) => ({ topic, count: 0, own: true, unreadPrimer: unreadPrimerTopics.has(topic.id) }))
    .sort((a, b) => a.topic.name.localeCompare(b.topic.name));

  return [...withItems, ...ownEmpty];
}
