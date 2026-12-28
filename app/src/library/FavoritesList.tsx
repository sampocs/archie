import { setFavorite } from "@/db/actions";
import { db } from "@/db/client";
import { Text } from "@/theme/components/Text";
import { GroupedList } from "@/ui/GroupedList";
import { SourceRow } from "@/ui/SourceRow";

import { favoriteMeta, starredSources } from "./favorites";
import { HoldRow } from "./HoldRow";
import type { LibraryData } from "./join";
import type { RowActions } from "./rowActions";
import { sourceMenuItems } from "./rowMenus";
import { SwipeRow, type SwipeAction } from "./SwipeRow";

type FavoritesListProps = { data: LibraryData; loaded: boolean; limit: number; rowActions: RowActions };

/** Library's Favorites filter: the starred items, newest star first; swipe to unstar. */
export function FavoritesList({ data, loaded, limit, rowActions }: FavoritesListProps) {
  const favorites = starredSources(data.sources);

  if (favorites.length === 0) {
    if (!loaded) return null;
    return (
      <Text testID="favorites-empty" tone="ink2">
        Star an item from its page to keep it here.
      </Text>
    );
  }

  return (
    <GroupedList testID="favorites-list">
      {favorites.slice(0, limit).map((source) => {
        const unstar: SwipeAction = {
          key: "unstar",
          label: "Unstar",
          tone: "neutral",
          testID: `favorite-unstar-${source.id}`,
          onPress: () => {
            setFavorite(db, source.id, false);
          },
        };

        return (
          <SwipeRow key={source.id} actions={[unstar]}>
            <HoldRow items={sourceMenuItems(source, rowActions)}>
              <SourceRow
                source={source}
                testID={`favorite-row-${source.id}`}
                kickerSuffix={source.topic?.name}
                meta={favoriteMeta({ kind: source.kind, favoritedAt: source.favoritedAt })}
              />
            </HoldRow>
          </SwipeRow>
        );
      })}
    </GroupedList>
  );
}
