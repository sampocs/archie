import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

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
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";
import { AddButton } from "@/ui/AddButton";
import { haptic } from "@/ui/haptics";
import { useScrollPaging } from "@/ui/useScrollPaging";

// The list draws a page of rows at a time: drawing a whole library at once would hold up the tab's first view. In a
// Release build on the simulator, 40 rows show 140 ms after the tap, and each further row adds about 2 ms.
const ROWS_PAGE = 40;
const LOAD_MORE_DISTANCE = 1000;

// The things to learn from, and the just-for-fun posts saved to look back at.
type Side = "library" | "collections";

const SIDES: { side: Side; title: string }[] = [
  { side: "library", title: "Library" },
  { side: "collections", title: "Collections" },
];

export default function LibraryScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { data, loaded } = useTabLibraryState();
  const params = useLocalSearchParams<{ filter?: string; at?: string }>();
  const [side, setSide] = useState<Side>("library");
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
    setSide("library");
    setChip(params.filter === "queued" ? "queued" : "all");
    setNarrowing(params.filter !== "queued" && params.filter !== "all" ? params.filter : null);
    setQuery("");
  }, [params.filter, params.at]);

  return (
    <Screen
      title="Library"
      titleView={<SideTitles side={side} onChange={setSide} />}
      onScroll={side === "library" && query.trim() === "" ? onScroll : undefined}
      headerRight={<AddButton testID="library-add" onPress={() => router.push("/add")} />}
    >
      {side === "library" ? (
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
      ) : (
        <CollectionsView />
      )}
    </Screen>
  );
}

/** The screen's two sides as two large titles; the one not showing is faded, and a tap switches to it. */
function SideTitles({ side, onChange }: { side: Side; onChange: (side: Side) => void }) {
  const theme = useTheme();

  return (
    <View style={{ flexDirection: "row", gap: theme.spacing.lg }}>
      {SIDES.map((option) => {
        const selected = option.side === side;
        return (
          <Pressable
            key={option.side}
            testID={`library-side-${option.side}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            hitSlop={8}
            onPress={() => {
              haptic("selection");
              onChange(option.side);
            }}
          >
            {/* Both titles and ＋ just fit the narrowest iPhone, so these don't grow with the text size setting. */}
            <Text variant="largeTitle" allowFontScaling={false} style={{ opacity: selected ? 1 : 0.28 }}>
              {option.title}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function rowCount(list: { data: LibraryData; chip: LibraryChip; narrowing: Narrowing | null }): number {
  if (list.chip === "queued") return filterEntries(list.data, "queued").length;
  if (list.chip === "all") return narrowedEntries(list.data, list.narrowing).length;
  if (list.chip === "favorites") return starredSources(list.data.sources).length;
  // Takes draws its own short list whole.
  return 0;
}
