import { and, eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";

import { finishPrimer, setPrimerOpened } from "@/db/actions";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { PrimerPage } from "@/item/PrimerPage";
import { primerMarkdown } from "@/library/primer";
import { Screen } from "@/theme/components/Screen";
import { haptic } from "@/ui/haptics";

/** A source's primer on its own: a link back to its item, and "Mark as done" (top and end) while it's queued. */
export default function PrimerScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data: sources } = useLiveQuery(db.select().from(schema.sources).where(eq(schema.sources.id, id)), [id]);
  const { data: primers } = useLiveQuery(
    db
      .select()
      .from(schema.artifacts)
      .where(
        and(eq(schema.artifacts.sourceId, id), eq(schema.artifacts.kind, "primer"), eq(schema.artifacts.isCurrent, 1)),
      ),
    [id],
  );

  const source = sources[0];
  const markdown = primers[0] ? primerMarkdown(primers[0].content) : null;
  const needsMark = markdown !== null && source !== undefined && source.primerOpenedAt === null;

  // Opening the primer marks it read; a queued one stays in the queue until "Mark as done".
  useEffect(() => {
    if (!needsMark) return;
    setPrimerOpened(db, "source", id, true);
  }, [needsMark, id]);

  if (!source || source.deletedAt) return <Screen title="Primer" onBack={router.back} />;

  function markDone(): void {
    finishPrimer(db, source.id);
    haptic("success");
    router.back();
  }

  return (
    <PrimerPage
      domain={source.domain}
      subject={source.title ?? source.url}
      markdown={markdown}
      onBack={router.back}
      onOpenSubject={() => router.push({ pathname: "/source/[id]", params: { id: source.id } })}
      onDone={source.primerQueuePosition === null ? undefined : markDone}
    />
  );
}
