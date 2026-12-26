import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { DomainsView } from "@/library/DomainsView";
import { useTabLibraryState } from "@/library/LibraryDataProvider";
import { LibraryList } from "@/library/LibraryList";
import { filterEntries, isLibraryFilter, type LibraryFilter } from "@/library/sections";
import { SavedView } from "@/library/SavedView";
import { TakesView } from "@/library/TakesView";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";
import { useScrollPaging } from "@/ui/useScrollPaging";

const HEADER_ADD_SIZE = 36;

// The list draws a page of rows at a time: drawing a whole library at once would hold up the tab's first view. In a
// Release build on the simulator, 40 rows show 140 ms after the tap, and each further row adds about 2 ms.
const ROWS_PAGE = 40;
const LOAD_MORE_DISTANCE = 1000;

type Mode = "all" | "domains" | "saved" | "takes";

const MODES: { mode: Mode; label: string }[] = [
  { mode: "all", label: "All" },
  { mode: "domains", label: "Domains" },
  { mode: "saved", label: "Collections" },
  { mode: "takes", label: "Takes" },
];

export default function LibraryScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { data, loaded } = useTabLibraryState();
  const params = useLocalSearchParams<{ filter?: string; at?: string }>();
  const [mode, setMode] = useState<Mode>("all");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>(isLibraryFilter(params.filter) ? params.filter : "all");

  const { limit, onScroll } = useScrollPaging({
    total: filterEntries(data, filter).length,
    pageSize: ROWS_PAGE,
    loadMoreDistance: LOAD_MORE_DISTANCE,
    listKey: filter,
  });

  // Today links here with a filter (and a fresh `at`, so the same link works twice) while the tab may be mounted.
  useEffect(() => {
    if (!isLibraryFilter(params.filter)) return;
    setMode("all");
    setFilter(params.filter);
    setQuery("");
  }, [params.filter, params.at]);

  return (
    <Screen
      title="Library"
      onScroll={mode === "all" && query.trim() === "" ? onScroll : undefined}
      headerRight={
        // Adding starts here now that the ＋ tab is gone: the same filled chrome circle, opening the add sheet.
        <Pressable
          testID="library-add"
          accessibilityLabel="Add"
          onPress={() => {
            haptic("light");
            router.push("/add");
          }}
          hitSlop={8}
          style={{
            width: HEADER_ADD_SIZE,
            height: HEADER_ADD_SIZE,
            borderRadius: HEADER_ADD_SIZE / 2,
            backgroundColor: theme.colors.chrome,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Ionicons name="add" size={24} color={theme.colors.onChrome} />
        </Pressable>
      }
    >
      <View style={{ flexDirection: "row", backgroundColor: theme.colors.press, borderRadius: theme.radii.chip, padding: 3 }}>
        {MODES.map((option) => (
          <Pressable
            key={option.mode}
            testID={`library-mode-${option.mode}`}
            onPress={() => {
              haptic("selection");
              setMode(option.mode);
            }}
            style={{
              flex: 1,
              alignItems: "center",
              paddingVertical: theme.spacing.sm,
              borderRadius: theme.radii.chip - 3,
              backgroundColor: mode === option.mode ? theme.colors.surface : "transparent",
            }}
          >
            <Text variant="secondary" tone={mode === option.mode ? "ink" : "ink2"}>
              {option.label}
            </Text>
          </Pressable>
        ))}
      </View>
      {/* Search and filter chips belong to All. */}
      {mode === "all" ? (
        <>
          <TextField testID="library-search" placeholder="Search your library" value={query} onChangeText={setQuery} />
          <LibraryList
            data={data}
            loaded={loaded}
            query={query}
            filter={filter}
            limit={limit}
            onFilterChange={setFilter}
          />
        </>
      ) : null}
      {mode === "domains" ? <DomainsView data={data} /> : null}
      {mode === "saved" ? <SavedView data={data} /> : null}
      {mode === "takes" ? <TakesView /> : null}
    </Screen>
  );
}
