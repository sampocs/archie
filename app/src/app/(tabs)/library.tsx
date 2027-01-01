import { useLocalSearchParams, useRouter } from "expo-router";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Pressable, View } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";

import { CollectionsView } from "@/library/CollectionsView";
import { useTabLibraryState } from "@/library/LibraryDataProvider";
import { LibraryList } from "@/library/LibraryList";
import {
  filterEntries,
  isLibraryFilter,
  narrowedEntries,
  type LibraryChip,
  type Narrowing,
} from "@/library/sections";
import { starredSources } from "@/library/favorites";
import type { LibraryData } from "@/library/join";
import { Screen, ScreenPage } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";
import { AddButton } from "@/ui/AddButton";
import { haptic } from "@/ui/haptics";
import { SidePager, SidePagerHeader, useSidePager } from "@/ui/SidePager";
import { useScrollPaging } from "@/ui/useScrollPaging";

// The list draws a page of rows at a time: drawing a whole library at once would hold up the tab's first view. In a
// Release build on the simulator, 40 rows show 140 ms after the tap, and each further row adds about 2 ms.
const ROWS_PAGE = 40;
const LOAD_MORE_DISTANCE = 1000;

const FADED_TITLE = 0.28;

// The things to learn from, and the just-for-fun posts saved to look back at.
type Side = "library" | "collections";

const SIDES: { side: Side; title: string }[] = [
  { side: "library", title: "Library" },
  { side: "collections", title: "Collections" },
];

export default function LibraryScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ filter?: string; at?: string }>();
  const [side, setSide] = useState<Side>("library");
  // Known before the next render, so a link's own jump to Library isn't taken for a swipe.
  const shownSide = useRef<Side>("library");
  const pager = useSidePager();
  // Collections is drawn right after the tab's first view, so a swipe finds it ready without holding that view up.
  const drawCollections = useDeferredValue(true, false);

  // Today links here with a filter (LibrarySide applies it) while the tab may be on Collections.
  useEffect(() => {
    if (!isLibraryFilter(params.filter)) return;
    shownSide.current = "library";
    setSide("library");
    pager.show(0, false);
  }, [params.filter, params.at]);

  function handlePageChange(index: number): void {
    const next = SIDES[index].side;
    if (next === shownSide.current) return;
    shownSide.current = next;
    haptic("selection");
    Keyboard.dismiss();
    setSide(next);
  }

  return (
    <Screen
      title="Library"
      titleView={
        <SidePagerHeader control={pager} pageCount={SIDES.length}>
          <SideTitles side={side} position={pager.position} onPress={(index) => pager.show(index, true)} />
        </SidePagerHeader>
      }
      headerRight={<AddButton testID="library-add" onPress={() => router.push("/add")} />}
      pager={
        <SidePager
          control={pager}
          onPageChange={handlePageChange}
          pages={[
            { key: "library", content: <LibrarySide active={side === "library"} /> },
            {
              key: "collections",
              content: drawCollections ? <CollectionsSide active={side === "collections"} /> : null,
            },
          ]}
        />
      }
    />
  );
}

/** Library's own side: search, filter chips and the chosen list. */
function LibrarySide({ active }: { active: boolean }) {
  const theme = useTheme();
  const { data, loaded } = useTabLibraryState();
  const params = useLocalSearchParams<{ filter?: string; at?: string }>();
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<LibraryChip>("queued");
  const [narrowing, setNarrowing] = useState<Narrowing | null>(null);

  const { limit, onScroll } = useScrollPaging({
    total: rowCount({ data, chip, narrowing }),
    pageSize: ROWS_PAGE,
    loadMoreDistance: LOAD_MORE_DISTANCE,
    listKey: `${chip}-${narrowing}`,
  });

  // Today links here with a filter (and a fresh `at`, so the same link works twice) while the tab may be mounted.
  useEffect(() => {
    if (!isLibraryFilter(params.filter)) return;
    setChip(params.filter === "queued" ? "queued" : "all");
    setNarrowing(params.filter !== "queued" && params.filter !== "all" ? params.filter : null);
    setQuery("");
  }, [params.filter, params.at]);

  // Kept as it is while only `active` changes, so switching sides doesn't draw every row again mid-swipe.
  const content = useMemo(
    () => (
      <View style={{ gap: theme.spacing.lg }}>
        <TextField
          testID="library-search"
          placeholder="Search your library"
          value={query}
          onChangeText={setQuery}
          clearButtonMode="while-editing"
        />
        <LibraryList
          data={data}
          loaded={loaded}
          query={query}
          chip={chip}
          narrowing={narrowing}
          limit={limit}
          onChipChange={setChip}
          onNarrowingChange={setNarrowing}
        />
      </View>
    ),
    [theme, data, loaded, query, chip, narrowing, limit],
  );

  return (
    <ScreenPage active={active} onScroll={query.trim() === "" ? onScroll : undefined}>
      {content}
    </ScreenPage>
  );
}

function CollectionsSide({ active }: { active: boolean }) {
  const content = useMemo(() => <CollectionsView />, []);
  return <ScreenPage active={active}>{content}</ScreenPage>;
}

type SideTitlesProps = { side: Side; position: SharedValue<number>; onPress: (index: number) => void };

/** The screen's two sides as two large titles; the one not showing is faded, and a tap or a swipe switches to it. */
function SideTitles({ side, position, onPress }: SideTitlesProps) {
  const theme = useTheme();

  return (
    <View style={{ flexDirection: "row", gap: theme.spacing.lg }}>
      {SIDES.map((option, index) => (
        <Pressable
          key={option.side}
          testID={`library-side-${option.side}`}
          accessibilityRole="tab"
          accessibilityState={{ selected: option.side === side }}
          hitSlop={8}
          onPress={() => onPress(index)}
        >
          <SideTitle title={option.title} index={index} position={position} />
        </Pressable>
      ))}
    </View>
  );
}

/** One side's title, fading in or out with the finger as its side comes and goes. */
function SideTitle({ title, index, position }: { title: string; index: number; position: SharedValue<number> }) {
  const fade = useAnimatedStyle(() => ({
    opacity: interpolate(Math.abs(position.value - index), [0, 1], [1, FADED_TITLE], Extrapolation.CLAMP),
  }));

  return (
    <Animated.View style={fade}>
      {/* Both titles and ＋ just fit the narrowest iPhone, so these don't grow with the text size setting. */}
      <Text variant="largeTitle" allowFontScaling={false}>
        {title}
      </Text>
    </Animated.View>
  );
}

function rowCount(list: { data: LibraryData; chip: LibraryChip; narrowing: Narrowing | null }): number {
  if (list.chip === "queued") return filterEntries(list.data, "queued").length;
  if (list.chip === "all") return narrowedEntries(list.data, list.narrowing).length;
  if (list.chip === "favorites") return starredSources(list.data.sources).length;
  // Takes draws its own short list whole.
  return 0;
}
