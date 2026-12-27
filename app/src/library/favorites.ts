import { MONTHS } from "@/today/todayLabels";
import { kindLabel } from "@/ui/sourceLabels";

import type { LibrarySource } from "./join";

export type StarredSource = LibrarySource & { favoritedAt: string };

/** The starred sources, newest star first. */
export function starredSources(sources: LibrarySource[]): StarredSource[] {
  return sources
    .filter((source): source is StarredSource => source.favoritedAt !== null)
    .sort((first, second) => second.favoritedAt.localeCompare(first.favoritedAt));
}

/** A favorite row's meta: "X post · starred Nov 3". */
export function favoriteMeta(source: { kind: string; favoritedAt: string }): string {
  const starred = new Date(source.favoritedAt);
  return `${kindLabel(source.kind)} · starred ${MONTHS[starred.getMonth()]} ${starred.getDate()}`;
}
