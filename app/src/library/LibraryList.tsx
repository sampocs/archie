import { useRouter } from "expo-router";
import { ReactNode, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { useFirstSyncPending } from "@/sync/useSync";
import { useTakesData } from "@/takes/useTakesData";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { GroupedList } from "@/ui/GroupedList";
import { haptic } from "@/ui/haptics";
import { ItemRow } from "@/ui/ItemRow";
import { ProcessingLine } from "@/ui/ProcessingLine";
import { QueuedPrimerRow } from "@/ui/QueuedPrimerRow";
import { NoteMetaProvider, useNoteMeta } from "@/notes/NoteMetaContext";
import { SourceRow } from "@/ui/SourceRow";
import { StatusTagView } from "@/ui/StatusTagView";
import { useNow } from "@/ui/useNow";

import { ConfirmCards, SenderCards } from "./ConfirmCard";
import type { LibraryData, LibrarySource, TopicPrimerRow, TopicRow } from "./join";
import { QueueList } from "./QueueList";
import { swipeActions, useRowActions, type RowActions } from "./rowActions";
import { matchesQuery, searchText } from "./search";
import {
  byWeek,
  entryKey,
  entrySnoozedUntil,
  filterCounts,
  filterEntries,
  firstEntries,
  LIBRARY_FILTERS,
  type LibraryEntry,
  type LibraryFilter,
} from "./sections";
import { renderableResults, SearchResultsView } from "./SearchResultsView";
import { formatReturnTime } from "./snooze";
import { localExtras } from "./serverSearch";
import { SwipeRow } from "./SwipeRow";
import { useServerSearch } from "./useServerSearch";
import { statusTag, upNext } from "./visibility";

type LibraryListProps = {
  data: LibraryData;
  // Whether `data` has been read from the phone's database yet; until then an empty list says nothing.
  loaded: boolean;
  query: string;
  filter: LibraryFilter;
  // How many of the filter's rows to draw.
  limit: number;
  onFilterChange: (filter: LibraryFilter) => void;
};


const FILTER_LABELS: Record<LibraryFilter, string> = {
  all: "All",
  queued: "Queued",
  reading: "Reading",
  done: "Done",
  inbox: "Inbox",
  primers: "Primers",
};

/** The Library list: filter chips over time sections (or the queue), or search results while a query is typed. */
export function LibraryList(props: LibraryListProps) {
  const now = useNow();

  return (
    <NoteMetaProvider sources={props.data.sources} now={now}>
      <LibraryListBody {...props} />
    </NoteMetaProvider>
  );
}

function LibraryListBody({ data, loaded, query, filter, limit, onFilterChange }: LibraryListProps) {
  const theme = useTheme();
  const now = useNow();
  const { rowActions, sheets } = useRowActions(data.sources);
  const searching = query.trim() !== "";
  const empty = loaded ? <EmptyFilter data={data} /> : null;

  return (
    <View style={{ gap: theme.spacing.section }}>
      {searching ? (
        <SearchResults data={data} query={query} rowActions={rowActions} />
      ) : (
        <>
          <FilterChips filter={filter} counts={filterCounts(data, now)} onChange={onFilterChange} />
          {/* Waiting signup confirmations sit above the list on every chip. */}
          <ConfirmCards confirmations={data.confirmations} />
          {/* Newsletters from a sender nobody has allowed yet wait below them, also on every chip. */}
          <SenderCards pendingSenders={data.pendingSenders} />
          {filter === "queued" ? (
            <QueueBody data={data} limit={limit} empty={empty} now={now} rowActions={rowActions} />
          ) : (
            <WeekBody data={data} filter={filter} limit={limit} empty={empty} now={now} rowActions={rowActions} />
          )}
        </>
      )}
      {sheets}
    </View>
  );
}

function FilterChips(props: {
  filter: LibraryFilter;
  counts: Record<LibraryFilter, number>;
  onChange: (filter: LibraryFilter) => void;
}) {
  const theme = useTheme();

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.spacing.sm }}>
      {LIBRARY_FILTERS.map((filter) => {
        const selected = filter === props.filter;
        return (
          <Pressable
            key={filter}
            testID={`filter-${filter}`}
            onPress={() => {
              haptic("selection");
              props.onChange(filter);
            }}
            style={{
              flexDirection: "row",
              gap: theme.spacing.xs,
              paddingHorizontal: theme.spacing.md,
              paddingVertical: 7,
              borderRadius: 999,
              backgroundColor: selected ? theme.colors.chrome : theme.colors.surface,
            }}
          >
            <Text variant="secondary" tone={selected ? "onChrome" : "ink2"}>
              {FILTER_LABELS[filter]}
            </Text>
            {filter === "all" ? null : (
              <Text
                testID={`filter-count-${filter}`}
                variant="secondary"
                tone={selected ? "onChrome" : "ink2"}
                style={{ opacity: 0.55 }}
              >
                {props.counts[filter]}
              </Text>
            )}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

type BodyProps = { data: LibraryData; limit: number; empty: ReactNode; now: Date; rowActions: RowActions };

function QueueBody({ data, limit, empty, now, rowActions }: BodyProps) {
  const queue = upNext(data.sources, now);
  const snoozed = byWeek(filterEntries(data, "queued"), now).snoozed;

  if (queue.length === 0 && snoozed.length === 0) return empty;

  return (
    <>
      {queue.length > 0 ? (
        <GroupedList>
          <QueueList
            entries={queue}
            limit={limit}
            rowActions={rowActions}
            renderRow={(entry) =>
              entry.kind === "source" ? (
                <LibraryItem source={entry.source} trailing={<></>} />
              ) : (
                <QueuedPrimerRow source={entry.source} testID={`queued-primer-${entry.source.id}`} />
              )
            }
          />
        </GroupedList>
      ) : null}
      <SnoozedSection
        entries={snoozed.slice(0, Math.max(limit - queue.length, 0))}
        total={snoozed.length}
        filter="queued"
        now={now}
        rowActions={rowActions}
      />
    </>
  );
}

function WeekBody(props: BodyProps & { filter: LibraryFilter }) {
  const entries = filterEntries(props.data, props.filter);
  const all = byWeek(entries, props.now);
  const sections = firstEntries(all, props.limit);

  if (entries.length === 0) return props.empty;

  const section = (title: string, sectionEntries: LibraryEntry[]): ReactNode =>
    sectionEntries.length === 0 ? null : (
      <GroupedList title={title}>
        {sectionEntries.map((entry) => (
          <EntryRow key={entryKey(entry)} entry={entry} filter={props.filter} rowActions={props.rowActions} />
        ))}
      </GroupedList>
    );

  return (
    <>
      {section("This week", sections.thisWeek)}
      {section("Earlier", sections.earlier)}
      <SnoozedSection
        entries={sections.snoozed}
        total={all.snoozed.length}
        filter={props.filter}
        now={props.now}
        rowActions={props.rowActions}
      />
    </>
  );
}

function SnoozedSection(props: {
  entries: LibraryEntry[];
  // How many are snoozed in all; `entries` may hold only the first of them.
  total: number;
  filter: LibraryFilter;
  now: Date;
  rowActions: RowActions;
}) {
  if (props.entries.length === 0) return null;

  return (
    <GroupedList testID="library-snoozed" title={`Snoozed · ${props.total}`}>
      {props.entries.map((entry) => (
        <EntryRow
          key={entryKey(entry)}
          entry={entry}
          filter={props.filter}
          rowActions={props.rowActions}
          trailing={
            <Text variant="monoLabel" tone="ink3" style={{ textTransform: "none" }}>
              {formatReturnTime(new Date(entrySnoozedUntil(entry)!), props.now)}
            </Text>
          }
        />
      ))}
    </GroupedList>
  );
}

function SearchResults(props: { data: LibraryData; query: string; rowActions: RowActions }) {
  const { view, results } = useServerSearch(props.query);
  const offlineLine = view.offlineLine ? (
    <Text testID="search-offline" variant="secondary" tone="ink3">
      Offline · searching titles and notes
    </Text>
  ) : null;
  const takes = useTakesData();
  const localMatches = props.data.sources.filter((source) => matchesQuery(searchText(source), props.query));
  const serverRows = view.mode === "server" ? renderableResults({ results, data: props.data, takes }) : [];

  // The server indexes only passage text, so on-phone matches it didn't return (no text yet, notes, titles) follow it.
  const localIds = localMatches.map((source) => source.id);
  const extraIds = new Set(view.mode === "server" ? localExtras(results, localIds) : localIds);
  const extras = localMatches.filter((source) => extraIds.has(source.id));

  if (serverRows.length === 0 && extras.length === 0) {
    return (
      <View style={{ gap: 8 }}>
        {offlineLine}
        <Text testID="library-search-empty" tone="ink2">
          No matches for “{props.query.trim()}”
        </Text>
      </View>
    );
  }

  return (
    <View style={{ gap: 8 }}>
      {offlineLine}
      {serverRows.length > 0 ? <SearchResultsView data={props.data} results={serverRows} /> : null}
      {extras.length > 0 ? (
        <GroupedList>
          {extras.map((source) => (
            <EntryRow key={source.id} entry={{ kind: "source", source }} filter="all" rowActions={props.rowActions} />
          ))}
        </GroupedList>
      ) : null}
    </View>
  );
}

function EntryRow(props: { entry: LibraryEntry; filter: LibraryFilter; rowActions: RowActions; trailing?: ReactNode }) {
  const { entry } = props;
  return (
    <SwipeRow actions={swipeActions(entry, props.filter, props.rowActions)}>
      {entry.kind === "source" ? (
        <LibraryItem source={entry.source} trailing={props.trailing} filter={props.filter} />
      ) : entry.kind === "queuedPrimer" ? (
        <QueuedPrimerRow source={entry.source} testID={`queued-primer-${entry.source.id}`} end={props.trailing} />
      ) : (
        <TopicPrimerItem primer={entry.primer} topic={entry.topic} trailing={props.trailing} />
      )}
    </SwipeRow>
  );
}

function LibraryItem(props: { source: LibrarySource; trailing?: ReactNode; filter?: LibraryFilter }) {
  const { source, trailing } = props;
  const theme = useTheme();
  const router = useRouter();
  const asPrimer = props.filter === "primers";
  const noteMeta = useNoteMeta(source);
  const [expanded, setExpanded] = useState(false);

  return (
    <View testID={`source-${source.id}`}>
      <SourceRow
        source={source}
        testID={`source-row-${source.id}`}
        meta={noteMeta}
        onPress={
          asPrimer
            ? () => router.push({ pathname: "/primer/[id]", params: { id: source.id } })
            : undefined
        }
        end={
          <View style={{ alignItems: "flex-end", gap: theme.spacing.xs }}>
            {trailing ?? <StatusTagView tag={asPrimer ? "Primer" : statusTag(source)} testID={`status-${source.id}`} />}
            {source.syncError ? (
              <Pressable testID={`source-error-${source.id}`} onPress={() => setExpanded((open) => !open)} hitSlop={8}>
                <Text variant="secondary" style={{ color: theme.signals.missed }}>
                  ⚠ Not synced
                </Text>
              </Pressable>
            ) : null}
          </View>
        }
      />
      {source.syncError && expanded ? (
        <Text variant="secondary" tone="ink2">
          {source.syncError}
        </Text>
      ) : null}
      {/* The status tag already says Processing; the line below only adds a failure or an unsupported reason. */}
      {statusTag(source) === "Processing" ? null : <ProcessingLine source={source} />}
    </View>
  );
}

function TopicPrimerItem(props: { primer: TopicPrimerRow; topic: TopicRow; trailing?: ReactNode }) {
  const router = useRouter();
  const { primer, topic } = props;

  return (
    <ItemRow
      testID={`topic-primer-${primer.id}`}
      artwork={{ imageUrl: null, domain: topic.domain, monogram: "◆", unread: !primer.openedAt }}
      kicker={{ domain: topic.domain, suffix: "Topic primer" }}
      title={topic.name}
      meta="Primer"
      end={props.trailing ?? <StatusTagView tag="Primer" />}
      onPress={() => router.push({ pathname: "/topic/[id]", params: { id: topic.id } })}
    />
  );
}

function EmptyFilter({ data }: { data: LibraryData }) {
  const firstSyncPending = useFirstSyncPending();

  // Nothing on the phone at all may only mean it hasn't pulled the library yet (a new phone, or a fresh sign-in).
  if (firstSyncPending && data.sources.length === 0 && data.topicPrimers.length === 0) {
    return (
      <Text testID="library-syncing" tone="ink2">
        Syncing your library…
      </Text>
    );
  }

  return (
    <Text testID="library-empty" tone="ink2">
      Nothing here yet. Paste a link in ＋.
    </Text>
  );
}
