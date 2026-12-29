import { domainLabel } from "@/topics/domains";
import { slugify } from "@/topics/topicName";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";
import { DropdownMenu, type MenuItem } from "@/ui/NativeMenu";

import type { LibraryData } from "./join";
import {
  domainCounts,
  filterCounts,
  isLibraryStatus,
  LIBRARY_STATUSES,
  type LibraryStatus,
  type Narrowing,
} from "./sections";

const STATUS_LABELS: Record<LibraryStatus, string> = {
  reading: "Reading",
  done: "Done",
  inbox: "Inbox",
  primers: "Primers",
};

type NarrowMenuProps = {
  data: LibraryData;
  now: Date;
  narrowing: Narrowing | null;
  onChange: (narrowing: Narrowing | null) => void;
};

/** Everything's dropdown: narrow the list to one status or one domain. */
export function NarrowMenu({ data, now, narrowing, onChange }: NarrowMenuProps) {
  const theme = useTheme();
  const counts = filterCounts(data, now);
  const label = narrowing === null ? "All" : narrowingLabel(narrowing);
  const color = narrowing === null || isLibraryStatus(narrowing) ? theme.colors.ink2 : theme.domains[narrowing];

  const choice = (value: Narrowing | null, text: string): MenuItem => ({
    testID: `narrow-${value === null ? "all" : slugify(value)}`,
    label: text,
    icon: value === narrowing ? "checkmark" : undefined,
    onPress: () => {
      haptic("selection");
      onChange(value);
    },
  });
  // Titles and the divider come from the first item of each group.
  const group = (title: string, items: MenuItem[]): MenuItem[] =>
    items.map((item, index) => (index === 0 ? { ...item, startsGroup: true, groupTitle: title } : item));

  const items: MenuItem[] = [
    choice(null, `All · ${counts.all}`),
    ...group(
      "Status",
      LIBRARY_STATUSES.map((status) => choice(status, `${STATUS_LABELS[status]} · ${counts[status]}`)),
    ),
    ...group(
      "Domain",
      domainCounts(data, now).map(({ domain, count }) => choice(domain, `${domainLabel(domain)} · ${count}`)),
    ),
  ];

  return (
    <DropdownMenu
      testID="library-narrow"
      label={label}
      color={color}
      items={items}
      accessibilityLabel={`Showing ${label}. Narrow the list`}
    />
  );
}

function narrowingLabel(narrowing: Narrowing): string {
  return isLibraryStatus(narrowing) ? STATUS_LABELS[narrowing] : domainLabel(narrowing);
}
