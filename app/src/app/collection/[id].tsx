import { useRouter, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";

import { deleteCollection, renameCollection } from "@/db/actions";
import { db } from "@/db/client";
import { savedCountLabel } from "@/collections/collections";
import { PostCard } from "@/collections/PostCard";
import { postMenuItems } from "@/collections/PostMenus";
import { confirmDeleteCollection, promptCollectionName } from "@/collections/prompts";
import { useCollectionsState } from "@/collections/useCollectionsData";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { AddButton } from "@/ui/AddButton";
import { haptic } from "@/ui/haptics";
import { LongPressMenu, MoreMenu, type MenuItem } from "@/ui/NativeMenu";

export default function CollectionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const theme = useTheme();
  const { collections, loaded } = useCollectionsState();

  const collection = collections.find((candidate) => candidate.id === id);

  // Deleted here or on another device: nothing left to show.
  useEffect(() => {
    if (loaded && !collection) router.back();
  }, [loaded, collection, router]);

  if (!loaded || !collection) return null;

  const menuItems: MenuItem[] = [
    {
      testID: "collection-menu-rename",
      label: "Rename",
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
      testID: "collection-menu-delete",
      label: "Delete collection",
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

  return (
    <Screen
      title=""
      onBack={router.back}
      headerRight={
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.lg }}>
          <AddButton
            testID="collection-add"
            onPress={() => router.push({ pathname: "/add", params: { collection: collection.id } })}
          />
          <MoreMenu testID="collection-more" items={menuItems} />
        </View>
      }
    >
      <View testID="collection-page" style={{ gap: theme.spacing.md }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: theme.spacing.md }}>
          <Text variant="articleTitle" style={{ flex: 1 }}>
            {collection.name}
          </Text>
          <Text testID="collection-count" tone="ink3" accessibilityLabel={savedCountLabel(collection.items.length)}>
            {collection.items.length}
          </Text>
        </View>
        <View style={{ gap: 10 }}>
          {collection.items.length === 0 ? (
            <Text tone="ink2" testID="collection-empty">
              Nothing saved here yet.
            </Text>
          ) : (
            collection.items.map((item) => (
              <LongPressMenu key={item.id} items={postMenuItems(item, collections)}>
                <PostCard item={item} />
              </LongPressMenu>
            ))
          )}
        </View>
      </View>
    </Screen>
  );
}
