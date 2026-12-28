import { Linking, View } from "react-native";

import type * as schema from "@/db/schema";
import { Button } from "@/theme/components/Button";
import { useTheme } from "@/theme/useTheme";

import { originalUrl } from "./originalUrl";

type SourceRow = typeof schema.sources.$inferSelect;

/** Whether an item's page has the bar: it does when it has an original to open or is waiting in the queue. */
export function hasItemBar(source: SourceRow): boolean {
  return originalUrl(source.url) !== null || source.state === "queued";
}

/**
 * The bar pinned under an item's page: Open original and, while it's queued, Mark as done on the right. The two most-used
 * actions stay in one place on every kind of item, however far the page is scrolled.
 */
export function ItemBar({ source, onFinish }: { source: SourceRow; onFinish: () => void }) {
  const theme = useTheme();
  const original = originalUrl(source.url);

  return (
    <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
      {original ? (
        <View style={{ flex: 1 }}>
          <Button
            testID="item-open-original"
            variant="secondary"
            label="Open original ↗"
            numberOfLines={1}
            onPress={() => void Linking.openURL(original)}
          />
        </View>
      ) : null}
      {source.state === "queued" ? (
        <View style={{ flex: 1 }}>
          <Button testID="item-finish" label="Mark as done" numberOfLines={1} onPress={onFinish} />
        </View>
      ) : null}
    </View>
  );
}
