import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { Button } from "@/theme/components/Button";
import { FilterChips } from "@/ui/FilterChips";
import { GroupedList } from "@/ui/GroupedList";
import { useNow } from "@/ui/useNow";
import { takeMenuItems } from "@/takes/takeMenuItems";
import { TakeRow } from "@/takes/TakeRow";
import { filterTakes, TAKE_FILTER_LABELS, TAKE_FILTERS, takeFilterCounts, type TakeFilter } from "@/takes/takes";
import { useTakesData } from "@/takes/useTakesData";

import { HoldRow } from "./HoldRow";

const EMPTY_FILTER_LINES: Record<TakeFilter, string> = {
  all: "",
  opinion: "No opinions yet.",
  talking_point: "No talking points yet.",
};

/** Library's Takes filter: the owner's takes, most recently updated first, filtered by kind. */
export function TakesView() {
  const theme = useTheme();
  const router = useRouter();
  const takes = useTakesData();
  const now = useNow();
  const [filter, setFilter] = useState<TakeFilter>("all");

  if (takes.length === 0) {
    return (
      <View testID="takes-view" style={{ alignItems: "center", gap: theme.spacing.md, paddingVertical: theme.spacing.xl }}>
        <Text testID="takes-empty" tone="ink2">
          Things you think, in your own words
        </Text>
        <Button testID="takes-write" label="Write a take" variant="secondary" onPress={() => router.push("/take/edit")} />
      </View>
    );
  }

  const shown = filterTakes(takes, filter);
  const counts = takeFilterCounts(takes);

  return (
    <View testID="takes-view" style={{ gap: theme.spacing.lg }}>
      <FilterChips
        options={TAKE_FILTERS.map((key) => ({ key, label: TAKE_FILTER_LABELS[key], count: counts[key] }))}
        selected={filter}
        onChange={setFilter}
        testIDPrefix="takes-filter"
      />
      {shown.length === 0 ? (
        <Text testID="takes-filter-empty" tone="ink2">
          {EMPTY_FILTER_LINES[filter]}
        </Text>
      ) : (
        <GroupedList>
          {shown.map((take) => (
            <HoldRow key={take.id} items={takeMenuItems(router, take)}>
              <TakeRow take={take} now={now} />
            </HoldRow>
          ))}
        </GroupedList>
      )}
    </View>
  );
}
