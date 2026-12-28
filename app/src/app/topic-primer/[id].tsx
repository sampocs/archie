import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";

import { setPrimerOpened } from "@/db/actions";
import { db } from "@/db/client";
import { PrimerPage } from "@/item/PrimerPage";
import { useLibraryData } from "@/library/useLibraryData";
import { primerMarkdown } from "@/library/primer";
import { Screen } from "@/theme/components/Screen";

/** A topic's primer, by the topic's id. */
export default function TopicPrimerScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const data = useLibraryData();

  const topic = data.topics.find((candidate) => candidate.id === id);
  const primer = data.topicPrimers.find((candidate) => candidate.topicId === id);

  // Opening the primer marks it opened (once), which clears its unread dot in Settings → Topics.
  const unopenedId = primer && !primer.openedAt ? primer.id : null;
  useEffect(() => {
    if (unopenedId) setPrimerOpened(db, "topic_primer", unopenedId, true);
  }, [unopenedId]);

  if (!topic || !primer) return <Screen title="Primer" onBack={router.back} />;

  return (
    <PrimerPage
      domain={topic.domain}
      subject={topic.name}
      markdown={primerMarkdown(primer.content)}
      onBack={router.back}
      onOpenSubject={() => router.push({ pathname: "/topic/[id]", params: { id: topic.id } })}
    />
  );
}
