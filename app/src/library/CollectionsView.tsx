import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
  byLastSaved,
  mosaicImages,
  savedCountLabel,
  searchPosts,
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

const MOSAIC_SIDE = 42;
const MOSAIC_GAP = 1;
// Enough to look through; past this, another word finds the post faster than scrolling.
const MAX_RESULTS = 50;

/** Library's Collections side: every collection in one compact list, and a search across all their posts. */
export function CollectionsView() {
  const theme = useTheme();
  const { collections, loaded } = useCollectionsState();
  const [query, setQuery] = useState("");

  return (
    <View testID="collections-view" style={{ gap: theme.spacing.lg }}>
      <TextField
        testID="collections-search"
        placeholder="Search everything you saved"
        value={query}
        onChangeText={setQuery}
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

  return (
    <View style={{ gap: theme.spacing.md }}>
      {loaded && collections.length === 0 ? (
        <Text testID="collections-empty" tone="ink2">
          Save something just for fun to a collection, and find it here.
        </Text>
      ) : null}
      <GroupedList testID="collections-list">
        {byLastSaved(collections).map((collection) => (
          <LongPressMenu key={collection.id} items={collectionMenuItems(collection)}>
            <CollectionListRow
              collection={collection}
              onPress={() => {
                haptic("light");
                router.push({ pathname: "/collection/[id]", params: { id: collection.id } });
              }}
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

/** A small mosaic of the collection's newest pictures, its name and how many posts it holds. */
function CollectionListRow({ collection, onPress }: { collection: CollectionWithItems; onPress: () => void }) {
  const theme = useTheme();
  const images = mosaicImages(collection);
  const count = collection.items.length;

  return (
    <Pressable
      testID={`collection-row-${collection.id}`}
      accessibilityLabel={`${collection.name}, ${savedCountLabel(count)}`}
      onPress={onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md, paddingVertical: theme.spacing.sm }}
    >
      <View style={styles.mosaic}>
        {[images.slice(0, 2), images.slice(2, 4)].map((row, rowIndex) => (
          <View key={rowIndex} style={styles.mosaicRow}>
            {row.map((uri, index) => (
              <View key={index} style={{ flex: 1, backgroundColor: theme.colors.press }}>
                {uri ? <Image source={{ uri }} contentFit="cover" style={StyleSheet.absoluteFill} /> : null}
              </View>
            ))}
          </View>
        ))}
      </View>
      <Text variant="headline" numberOfLines={1} style={{ flex: 1 }}>
        {collection.name}
      </Text>
      <Text tone="ink3">{`${count} ›`}</Text>
    </Pressable>
  );
}

function PostResults({ collections, query }: { collections: CollectionWithItems[]; query: string }) {
  const matches = searchPosts(collections, query);

  if (matches.length === 0) {
    return (
      <Text testID="collections-search-empty" tone="ink2">
        No posts match “{query.trim()}”
      </Text>
    );
  }

  const total = matches.length === 1 ? "1 post" : `${matches.length} posts`;
  return (
    <View testID="collections-results" style={{ gap: 10 }}>
      <Text variant="monoLabel" tone="ink3">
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
  mosaic: { width: MOSAIC_SIDE, height: MOSAIC_SIDE, borderRadius: 10, overflow: "hidden", gap: MOSAIC_GAP },
  mosaicRow: { flex: 1, flexDirection: "row", gap: MOSAIC_GAP },
});
