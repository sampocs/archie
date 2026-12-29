import { ReactNode } from "react";
import { View } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import { ArtworkTile, type ArtworkTileProps } from "./ArtworkTile";
import { Kicker } from "./Kicker";
import { RowPressable } from "./RowPressable";

type ItemRowProps = {
  artwork: Omit<ArtworkTileProps, "size" | "testID">;
  kicker: React.ComponentProps<typeof Kicker>;
  title: string;
  meta: string;
  end?: ReactNode;
  onPress: () => void;
  testID?: string;
};

const ARTWORK_SIZE = 44;

/** Lines under an `ItemRow` that belong to it (a failure and its Retry), lined up with the row's text. */
export function ItemRowNotes({ children }: { children: ReactNode }) {
  const theme = useTheme();

  return (
    <View
      style={{
        gap: theme.spacing.xs,
        paddingLeft: ARTWORK_SIZE + theme.spacing.md,
        paddingBottom: theme.spacing.md,
        // The row above ends with its own padding, which would set these lines apart from it.
        marginTop: -theme.spacing.sm,
      }}
    >
      {children}
    </View>
  );
}

/** The shared row: artwork, kicker, two-line title, one-line meta and an optional trailing view. */
export function ItemRow({ artwork, kicker, title, meta, end, onPress, testID }: ItemRowProps) {
  const theme = useTheme();

  return (
    <RowPressable
      testID={testID}
      onPress={onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md, paddingVertical: theme.spacing.md }}
    >
      <ArtworkTile {...artwork} size={ARTWORK_SIZE} testID={testID ? `${testID}-art` : undefined} />
      <View style={{ flex: 1, gap: 2 }}>
        <Kicker {...kicker} />
        <Text variant="headline" numberOfLines={2}>
          {title}
        </Text>
        <Text variant="secondary" tone="ink3" numberOfLines={1}>
          {meta}
        </Text>
      </View>
      {end}
    </RowPressable>
  );
}
