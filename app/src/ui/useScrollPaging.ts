import { useRef, useState } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

type ScrollPagingArgs = {
  // How many rows there are in all.
  total: number;
  pageSize: number;
  // How far before the end of the content the next page starts rendering.
  loadMoreDistance: number;
  // Which list is showing; a different one starts again from its first page.
  listKey?: string;
};

/** Shows a long list a page at a time: `limit` rows at first, and another page as the scroll nears the end. */
export function useScrollPaging({ total, pageSize, loadMoreDistance, listKey = "" }: ScrollPagingArgs) {
  const [paged, setPaged] = useState({ listKey, limit: pageSize });
  // Scroll events keep coming while the next page renders; one page per content height, so a fling adds one.
  const loadedAtHeight = useRef(0);

  if (paged.listKey !== listKey) {
    loadedAtHeight.current = 0;
    setPaged({ listKey, limit: pageSize });
  }
  const limit = paged.listKey === listKey ? paged.limit : pageSize;
  const remaining = Math.max(total - limit, 0);

  function showMore(): void {
    setPaged({ listKey, limit: limit + pageSize });
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void {
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    if (remaining === 0 || contentSize.height === loadedAtHeight.current) return;
    if (contentOffset.y + layoutMeasurement.height < contentSize.height - loadMoreDistance) return;
    loadedAtHeight.current = contentSize.height;
    showMore();
  }

  return { limit, remaining, showMore, onScroll };
}
