import { CHAT_KIND, READING_STATE } from "@/ui/sourceLabels";

import { isLiveTopic, type LibraryData, type LibrarySource, type TopicPrimerRow, type TopicRow } from "./join";
import { isSnoozed } from "./visibility";

export type LibraryFilter = "all" | "queued" | "reading" | "done" | "inbox" | "primers";

export const LIBRARY_FILTERS: LibraryFilter[] = ["all", "queued", "reading", "done", "inbox", "primers"];

export type LibraryEntry =
  | { kind: "source"; source: LibrarySource }
  // A source's primer queued as its own entry; only the Queued filter lists it.
  | { kind: "queuedPrimer"; source: LibrarySource }
  | { kind: "topicPrimer"; primer: TopicPrimerRow; topic: TopicRow };

export type WeekSections = { thisWeek: LibraryEntry[]; earlier: LibraryEntry[]; snoozed: LibraryEntry[] };

const WEEK_MS = 7 * 86_400_000;

export function isLibraryFilter(value: unknown): value is LibraryFilter {
  return LIBRARY_FILTERS.includes(value as LibraryFilter);
}

export function entryKey(entry: LibraryEntry): string {
  if (entry.kind === "source") return `source-${entry.source.id}`;
  if (entry.kind === "queuedPrimer") return `queued-primer-${entry.source.id}`;
  return `topic-primer-${entry.primer.id}`;
}

export function entryCreatedAt(entry: LibraryEntry): string {
  return entry.kind === "topicPrimer" ? entry.primer.createdAt : entry.source.createdAt;
}

export function entrySnoozedUntil(entry: LibraryEntry): string | null {
  if (entry.kind === "source") return entry.source.snoozedUntil;
  if (entry.kind === "queuedPrimer") return entry.source.primerSnoozedUntil;
  return entry.primer.snoozedUntil;
}

/**
 * The entries a filter shows, snoozed ones included (Decision 12); topic primers of removed or merged topics never
 * show. Queued lists queued primers too; Reading lists the books being read (Done has the finished ones); Primers
 * lists every source with a primer, plus topic primers. Chat items (whose cheat sheet is stored as a primer) show only
 * under All.
 */
export function filterEntries(data: LibraryData, filter: LibraryFilter): LibraryEntry[] {
  const sources = (keep: (source: LibrarySource) => boolean): LibraryEntry[] =>
    data.sources.filter(keep).map((source) => ({ kind: "source", source }));

  if (filter === "queued") {
    const queuedPrimers: LibraryEntry[] = data.sources
      .filter((source) => source.primerQueuePosition !== null)
      .map((source) => ({ kind: "queuedPrimer", source }));
    return [...sources((source) => source.state === "queued"), ...queuedPrimers];
  }
  if (filter === "reading") return sources((source) => source.state === READING_STATE);
  if (filter === "done") return sources((source) => source.state === "consumed");
  // Notes wait in Today's refresher, not the inbox; a chat item is never waiting to be read.
  if (filter === "inbox") {
    return sources(
      (source) =>
        source.kind !== "note" && source.kind !== CHAT_KIND && (source.state === "inbox" || source.state === "briefed"),
    );
  }
  if (filter === "primers") {
    return [
      ...sources((source) => source.kind !== CHAT_KIND && source.primerCreatedAt !== null),
      ...topicPrimerEntries(data),
    ];
  }
  return [...sources(() => true), ...topicPrimerEntries(data)];
}

/** How many entries each filter shows outside its Snoozed section. */
export function filterCounts(data: LibraryData, now: Date): Record<LibraryFilter, number> {
  const visible = (filter: LibraryFilter): number =>
    filterEntries(data, filter).filter((entry) => !isSnoozed({ snoozedUntil: entrySnoozedUntil(entry) }, now)).length;
  return {
    all: visible("all"),
    queued: visible("queued"),
    reading: visible("reading"),
    done: visible("done"),
    inbox: visible("inbox"),
    primers: visible("primers"),
  };
}

/** Splits entries into created in the last 7 days, older, and snoozed; newest first within each. */
export function byWeek(entries: LibraryEntry[], now: Date): WeekSections {
  const newestFirst = [...entries].sort((first, second) => entryCreatedAt(second).localeCompare(entryCreatedAt(first)));
  const snoozed = newestFirst.filter((entry) => isSnoozed({ snoozedUntil: entrySnoozedUntil(entry) }, now));
  const visible = newestFirst.filter((entry) => !snoozed.includes(entry));
  const isThisWeek = (entry: LibraryEntry): boolean =>
    now.getTime() - new Date(entryCreatedAt(entry)).getTime() <= WEEK_MS;

  return {
    thisWeek: visible.filter(isThisWeek),
    earlier: visible.filter((entry) => !isThisWeek(entry)),
    snoozed,
  };
}

/** The first `limit` entries across the sections, in the order the list shows them. */
export function firstEntries(sections: WeekSections, limit: number): WeekSections {
  const { thisWeek, earlier, snoozed } = sections;
  const room = (above: number): number => Math.max(limit - above, 0);
  return {
    thisWeek: thisWeek.slice(0, limit),
    earlier: earlier.slice(0, room(thisWeek.length)),
    snoozed: snoozed.slice(0, room(thisWeek.length + earlier.length)),
  };
}

function topicPrimerEntries(data: LibraryData): LibraryEntry[] {
  const topicsById = new Map(data.topics.map((topic) => [topic.id, topic]));
  return data.topicPrimers.flatMap((primer) => {
    const topic = topicsById.get(primer.topicId);
    if (!topic || !isLiveTopic(topic) || primer.isCurrent !== 1) return [];
    return [{ kind: "topicPrimer" as const, primer, topic }];
  });
}
