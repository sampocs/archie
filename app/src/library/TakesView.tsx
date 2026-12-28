import { useRouter } from "expo-router";
import { View } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { Button } from "@/theme/components/Button";
import { GroupedList } from "@/ui/GroupedList";
import { useNow } from "@/ui/useNow";
import { takeMenuItems } from "@/takes/takeMenuItems";
import { TakeRow } from "@/takes/TakeRow";
import { useTakesData } from "@/takes/useTakesData";

import { HoldRow } from "./HoldRow";

/** Library's Takes filter: the owner's takes, most recently updated first. */
export function TakesView() {
  const theme = useTheme();
  const router = useRouter();
  const takes = useTakesData();
  const now = useNow();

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

  return (
    <View testID="takes-view" style={{ gap: theme.spacing.lg }}>
      <GroupedList>
        {takes.map((take) => (
          <HoldRow key={take.id} items={takeMenuItems(router, take)}>
            <TakeRow take={take} now={now} />
          </HoldRow>
        ))}
      </GroupedList>
    </View>
  );
}
