import { and, eq, isNull } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";

import { retrySource } from "@/db/actions";
import { db } from "@/db/client";
import * as schema from "@/db/schema";

import { PageReader, type PageReadFailure } from "./PageReader";
import { nextPageToRead, type PageCapture } from "./pageReads";
import { forgetUnreachable, markPageRead, markUnreachable, setReadingId, useReaderState } from "./readerState";

/**
 * Reads the pages the server was turned away from, one at a time, and retries each source with the text it found.
 * Mounted only while signed in; shows nothing (`ProcessingLine` says a page is being read).
 */
export function PageReaderRoot() {
  const isActive = useIsAppActive();
  const { unreachable } = useReaderState();
  const { data: failed } = useLiveQuery(
    db
      .select()
      .from(schema.sources)
      .where(and(eq(schema.sources.processing, "failed"), isNull(schema.sources.deletedAt))),
  );
  const { data: reads, updatedAt: readsLoadedAt } = useLiveQuery(db.select().from(schema.pageReads));

  const tried = useMemo(() => new Set([...unreachable, ...reads.map((read) => read.sourceId)]), [unreachable, reads]);
  // iOS suspends a web view in the background, so a read only runs (and starts over) with the app open. Until the
  // tried list has loaded, every page would look untried.
  const page = isActive && readsLoadedAt ? nextPageToRead(failed, tried) : null;
  const pageId = page?.id ?? null;

  useEffect(() => {
    setReadingId(pageId);
    return () => setReadingId(null);
  }, [pageId]);

  if (!page) return null;

  function onRead(sourceId: string, capture: PageCapture): void {
    // Marked first: if the server still finds the text too short, the page must not be read in a loop.
    markPageRead(db, sourceId);
    void retrySource(db, sourceId, capture);
  }

  function onFailure(sourceId: string, failure: PageReadFailure): void {
    if (failure === "unreachable") markUnreachable(sourceId);
    else markPageRead(db, sourceId);
  }

  return (
    <PageReader
      key={page.id}
      url={page.url}
      onRead={(capture) => onRead(page.id, capture)}
      onFailure={(failure) => onFailure(page.id, failure)}
    />
  );
}

function useIsAppActive(): boolean {
  const [isActive, setIsActive] = useState(AppState.currentState !== "background");
  useEffect(() => {
    // "inactive" is a passing overlay (the app switcher, a call banner), not worth dropping a read for.
    const subscription = AppState.addEventListener("change", (state) => {
      // Coming back may mean a better signal, so pages that wouldn't open get another try.
      if (state === "background") forgetUnreachable();
      setIsActive(state !== "background");
    });
    return () => subscription.remove();
  }, []);
  return isActive;
}
