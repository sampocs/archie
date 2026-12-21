import { Pressable, View } from "react-native";

import type * as schema from "@/db/schema";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { itemBadge } from "@/ui/sourceLabels";

type SourceRow = typeof schema.sources.$inferSelect;
// `label` replaces the badge's wording, e.g. a book's "Reading · since Nov 10".
type ItemBadgeLineProps = { source: SourceRow; label?: string };

/** One line under the title saying where the item is (a book's page). */
export function ItemBadgeLine({ source, label }: ItemBadgeLineProps) {
  return (
    <View style={{ flexDirection: "row" }}>
      <StatusPill label={label ?? itemBadge(source.state)} />
    </View>
  );
}

/**
 * Where the item is, as a pill that sits beside the topic chip; an inbox item also gets "Add to queue", and a fresh
 * inbox newsletter says it's in the next brief.
 */
export function ItemStatus({ source, onAddToQueue }: { source: SourceRow; onAddToQueue: () => void }) {
  const theme = useTheme();
  const badge = itemBadge(source.state);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.sm }}>
      <StatusPill label={badge} />
      {/* A briefed newsletter was already in a brief, so only a fresh inbox newsletter is promised the next one; an
          article taken off the queue waits in the inbox too, but briefs cover newsletters only. */}
      {source.state === "inbox" && source.kind === "newsletter" ? (
        <Text variant="secondary" tone="ink3">
          In your next brief
        </Text>
      ) : null}
      {badge === "Inbox" ? (
        <Pressable testID="item-add-to-queue" onPress={onAddToQueue} hitSlop={8}>
          <Text variant="secondary" style={{ textDecorationLine: "underline" }}>
            Add to queue
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function StatusPill({ label }: { label: string }) {
  const theme = useTheme();

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.chipSmall,
        paddingHorizontal: theme.spacing.sm,
        paddingVertical: 2,
      }}
    >
      <Text testID="item-badge" variant="monoLabel" tone="ink2">
        {label}
      </Text>
    </View>
  );
}
