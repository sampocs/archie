import { useRouter } from "expo-router";
import { ReactNode, useState } from "react";
import { Pressable, View } from "react-native";

import { useFirstSyncPending } from "@/sync/useSync";
import { useTakesData } from "@/takes/useTakesData";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { FilterChips } from "@/ui/FilterChips";
import { GroupedList } from "@/ui/GroupedList";
import { ItemRow } from "@/ui/ItemRow";
import { ProcessingLine } from "@/ui/ProcessingLine";
import { QueuedPrimerRow } from "@/ui/QueuedPrimerRow";
import { NoteMetaProvider, useNoteMeta } from "@/notes/NoteMetaContext";
import { SourceRow } from "@/ui/SourceRow";
import { StatusTagView } from "@/ui/StatusTagView";
import { useNow } from "@/ui/useNow";

import { ConfirmCards, SenderCards } from "./ConfirmCard";
import { domainChips } from "./domainStats";
import { DomainTopics } from "./DomainTopics";
import { starredSources } from "./favorites";
import { FavoritesList } from "./FavoritesList";
import type { LibraryData, LibrarySource, TopicPrimerRow, TopicRow } from "./join";
import { NarrowMenu } from "./NarrowMenu";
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
  isLibraryStatus,
  narrowedEntries,
  type LibraryChip,
  type LibraryEntry,
  type LibraryFilter,
  type Narrowing,
} from "./sections";
import { renderableResults, SearchResultsView } from "./SearchResultsView";
import { formatReturnTime } from "./snooze";
import { localExtras } from "./serverSearch";
import { SwipeRow } from "./SwipeRow";
import { TakesView } from "./TakesView";
import { useServerSearch } from "./useServerSearch";
import { statusTag, upNext } from "./visibility";

type LibraryListProps = {
  data: LibraryData;
  // Whether `data` has been read from the phone's database yet; until then an empty list says nothing.
  loaded: boolean;
  query: string;
  chip: LibraryChip;
  // What Everything is narrowed to; the other chips ignore it.
  narrowing: Narrowing | null;
  // How many of the list's rows to draw.
  limit: number;
  onChipChange: (chip: LibraryChip) => void;
  onNarrowingChange: (narrowing: Narrowing | null) => void;
};

/** The Library side: filter chips over the chosen list, or search results while a query is typed. */
export function LibraryList(props: LibraryListProps) {
  const now = useNow();

  return (
    <NoteMetaProvider sources={props.data.sources} now={now}>
      <LibraryListBody {...props} />
    </NoteMetaProvider>
  );
}

function LibraryListBody(props: LibraryListProps) {
  const { data, loaded, query, chip, narrowing, limit } = props;
  const theme = useTheme();
  const now = useNow();
  const takes = useTakesData();
  const { rowActions, sheets } = useRowActions(data.sources);

  if (query.trim() !== "") {
    return (
      <View>
        <SearchResults data={data} query={query} rowActions={rowActions} />
        {sheets}
      </View>
    );
  }

  const counts = filterCounts(data, now);
  const chips: { key: LibraryChip; label: string; count: number }[] = [
    { key: "queued", label: "Queued", count: counts.queued },
    { key: "all", label: "Everything", count: counts.all },
    { key: "favorites", label: "★ Favorites", count: starredSources(data.sources).length },
    { key: "takes", label: "Takes", count: takes.length },
  ];
  const body = { data, limit, now, rowActions };

  return (
    <View style={{ gap: theme.spacing.lg }}>
      <FilterChips options={chips} selected={chip} onChange={props.onChipChange} testIDPrefix="filter" />
      {chip === "takes" ? (
        <TakesView />
      ) : (
        <>
          {/* Waiting signup confirmations sit above every list of items. */}
          <ConfirmCards confirmations={data.confirmations} />
          {/* Newsletters from a sender nobody has allowed yet wait below them. */}
          <SenderCards pendingSenders={data.pendingSenders} />
        </>
      )}
      {chip === "queued" ? (
        <QueueBody {...body} empty={loaded ? <EmptyList data={data} line="Nothing queued." /> : null} />
      ) : null}
      {chip === "all" ? (
        <EverythingBody
          {...body}
          empty={loaded ? <EmptyList data={data} line="Nothing here yet." /> : null}
          narrowing={narrowing}
          onNarrowingChange={props.onNarrowingChange}
        />
      ) : null}
      {chip === "favorites" ? <FavoritesList data={data} loaded={loaded} limit={limit} /> : null}
      {sheets}
    </View>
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

function EverythingBody(
  props: BodyProps & { narrowing: Narrowing | null; onNarrowingChange: (narrowing: Narrowing | null) => void },
) {
  const theme = useTheme();
  const { data, narrowing, limit, now, rowActions } = props;
  const entries = narrowedEntries(data, narrowing);
  const all = byWeek(entries, now);
  const sections = firstEntries(all, limit);
  const filter = isLibraryStatus(narrowing) ? narrowing : "all";
  const topics = narrowing === null || isLibraryStatus(narrowing) ? [] : domainChips(data, narrowing);
  const menu = <NarrowMenu data={data} now={now} narrowing={narrowing} onChange={props.onNarrowingChange} />;

  const dated = [
    { title: "This week", entries: sections.thisWeek },
    { title: "Earlier", entries: sections.earlier },
  ].filter((section) => section.entries.length > 0);
  // The menu sits at the right of whatever heading comes first, so it stays put as the list under it changes.
  const menuOnFirstSection = topics.length === 0 && dated.length > 0;

  return (
    <>
      {menuOnFirstSection ? null : (
        <View style={{ gap: theme.spacing.sm }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text variant="monoLabel" tone="ink3">
              {topics.length > 0 ? "Topics" : ""}
            </Text>
            {menu}
          </View>
          {topics.length > 0 ? <DomainTopics chips={topics} topics={data.topics} /> : null}
        </View>
      )}
      {entries.length === 0 ? props.empty : null}
      {dated.map((section, index) => (
        <GroupedList
          key={section.title}
          title={section.title}
          right={menuOnFirstSection && index === 0 ? menu : undefined}
        >
          {section.entries.map((entry) => (
            <EntryRow key={entryKey(entry)} entry={entry} filter={filter} rowActions={rowActions} />
          ))}
        </GroupedList>
      ))}
      <SnoozedSection
        entries={sections.snoozed}
        total={all.snoozed.length}
        filter={filter}
        now={now}
        rowActions={rowActions}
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

/** `line` when the list alone is empty; a whole library with nothing in it says how to start one. */
function EmptyList({ data, line }: { data: LibraryData; line: string }) {
  const firstSyncPending = useFirstSyncPending();

  const libraryEmpty = data.sources.length === 0 && data.topicPrimers.length === 0;

  // Nothing on the phone at all may only mean it hasn't pulled the library yet (a new phone, or a fresh sign-in).
  if (firstSyncPending && libraryEmpty) {
    return (
      <Text testID="library-syncing" tone="ink2">
        Syncing your library…
      </Text>
    );
  }

  return (
    <Text testID="library-empty" tone="ink2">
      {libraryEmpty ? "Nothing here yet. Paste a link in ＋." : line}
    </Text>
  );
}
