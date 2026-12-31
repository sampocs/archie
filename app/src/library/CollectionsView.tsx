import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
  byName,
  mosaicColumns,
  savedCountLabel,
  searchPosts,
  thumbnailImages,
  type CollectionWithItems,
} from "@/collections/collections";
import { PostCard } from "@/collections/PostCard";
import { postMenuItems } from "@/collections/PostMenus";
import { confirmDeleteCollection, promptCollectionName } from "@/collections/prompts";
import { useCollectionsState } from "@/collections/useCollectionsData";
import { createCollection, deleteCollection, renameCollection } from "@/db/actions";
import { db } from "@/db/client";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";
import { GroupedList } from "@/ui/GroupedList";
import { haptic } from "@/ui/haptics";
import { LongPressMenu, type MenuItem } from "@/ui/NativeMenu";
import { RowPressable } from "@/ui/RowPressable";

const MOSAIC_SIDE = 42;
const MOSAIC_GAP = 1;
// Enough to look through; past this, another word finds the post faster than scrolling.
const MAX_RESULTS = 50;

/** Library's Collections side: every collection in one compact list, and a search across all their posts. */
export function CollectionsView({ query, onQueryChange }: { query: string; onQueryChange: (query: string) => void }) {
  const theme = useTheme();
  const { collections, loaded } = useCollectionsState();

  return (
    <View testID="collections-view" style={{ gap: theme.spacing.lg }}>
      <TextField
        testID="collections-search"
        placeholder="Search everything you saved"
        value={query}
        onChangeText={onQueryChange}
        clearButtonMode="while-editing"
      />
      {query.trim() === "" ? (
        <CollectionList collections={collections} loaded={loaded} />
      ) : (
        <PostResults collections={collections} query={query} />
      )}
    </View>
  );
}

function CollectionList({ collections, loaded }: { collections: CollectionWithItems[]; loaded: boolean }) {
  const theme = useTheme();
  const router = useRouter();

  const startNewCollection = () =>
    promptCollectionName({
      title: "New collection",
      submitLabel: "Create",
      onSubmit: (name) => {
        createCollection(db, name);
        haptic("success");
      },
    });

  if (!loaded) return null;

  return (
    <View style={{ gap: theme.spacing.md }}>
      {collections.length === 0 ? (
        <Text testID="collections-empty" tone="ink2">
          Save something just for fun to a collection, and find it here.
        </Text>
      ) : null}
      <GroupedList testID="collections-list">
        {byName(collections).map((collection) => (
          <LongPressMenu key={collection.id} items={collectionMenuItems(collection)}>
            <CollectionListRow
              collection={collection}
              onPress={() => router.push({ pathname: "/collection/[id]", params: { id: collection.id } })}
            />
          </LongPressMenu>
        ))}
        <Pressable testID="collection-new" onPress={startNewCollection} style={{ paddingVertical: theme.spacing.lg }}>
          <Text variant="headline" tone="ink2">
            ＋ New collection
          </Text>
        </Pressable>
      </GroupedList>
    </View>
  );
}

/** The collection's thumbnail, its name and how many posts it holds. */
function CollectionListRow({ collection, onPress }: { collection: CollectionWithItems; onPress: () => void }) {
  const theme = useTheme();
  const count = collection.items.length;

  return (
    <RowPressable
      testID={`collection-row-${collection.id}`}
      accessibilityLabel={`${collection.name}, ${savedCountLabel(count)}`}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.md,
        paddingVertical: theme.spacing.sm,
        // The long-press menu lifts the row off its card, so it carries the card's color with it.
        backgroundColor: theme.colors.surface,
      }}
    >
      <CollectionThumbnail collection={collection} />
      <Text variant="headline" numberOfLines={1} style={{ flex: 1 }}>
        {collection.name}
      </Text>
      <Text tone="ink3">{count}</Text>
    </RowPressable>
  );
}

/** The newest pictures, laid out to fill the square however many there are; with none, the collection's first letter. */
function CollectionThumbnail({ collection }: { collection: CollectionWithItems }) {
  const theme = useTheme();
  // A site can take a picture down after it was saved; the next one takes its place.
  const [failed, setFailed] = useState<string[]>([]);
  const columns = mosaicColumns(thumbnailImages(collection, failed));

  if (columns.length === 0) {
    const [letter = ""] = collection.name.trim();
    return (
      <View style={[styles.mosaic, styles.letterTile, { backgroundColor: theme.colors.press }]}>
        <Text variant="headline" tone="ink2" allowFontScaling={false}>
          {letter.toUpperCase()}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.mosaic}>
      {columns.map((column, columnIndex) => (
        <View key={columnIndex} style={styles.mosaicColumn}>
          {column.map((uri, index) => (
            <Image
              key={index}
              source={{ uri }}
              contentFit="cover"
              onError={() => setFailed((urls) => [...urls, uri])}
              style={{ flex: 1, backgroundColor: theme.colors.press }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function PostResults({ collections, query }: { collections: CollectionWithItems[]; query: string }) {
  const matches = searchPosts(collections, query);

  if (matches.length === 0) {
    return (
      <Text testID="collections-search-empty" tone="ink2">
        No matches for “{query.trim()}”
      </Text>
    );
  }

  const total = matches.length === 1 ? "1 post" : `${matches.length} posts`;
  return (
    <View testID="collections-results" style={{ gap: 10 }}>
      <Text variant="kicker" tone="ink2">
        {matches.length > MAX_RESULTS ? `Newest ${MAX_RESULTS} of ${total}` : total}
      </Text>
      {matches.slice(0, MAX_RESULTS).map(({ item, collectionName }) => (
        <LongPressMenu key={item.id} items={postMenuItems(item, collections)}>
          <PostCard item={item} collectionName={collectionName} />
        </LongPressMenu>
      ))}
    </View>
  );
}

/** A collection's long-press menu: Rename, then Delete collection, which asks first. */
function collectionMenuItems(collection: CollectionWithItems): MenuItem[] {
  return [
    {
      label: "Rename",
      testID: "collection-menu-rename",
      icon: "pencil",
      onPress: () =>
        promptCollectionName({
          title: "Rename collection",
          submitLabel: "Save",
          initialName: collection.name,
          onSubmit: (name) => {
            renameCollection(db, collection.id, name);
          },
        }),
    },
    {
      label: "Delete collection",
      testID: "collection-menu-delete",
      icon: "trash",
      destructive: true,
      onPress: () =>
        confirmDeleteCollection({
          name: collection.name,
          count: collection.items.length,
          onConfirm: () => {
            deleteCollection(db, collection.id);
            haptic("success");
          },
        }),
    },
  ];
}

const styles = StyleSheet.create({
  mosaic: {
    flexDirection: "row",
    width: MOSAIC_SIDE,
    height: MOSAIC_SIDE,
    borderRadius: 10,
    overflow: "hidden",
    gap: MOSAIC_GAP,
  },
  mosaicColumn: { flex: 1, gap: MOSAIC_GAP },
  letterTile: { alignItems: "center", justifyContent: "center" },
});
