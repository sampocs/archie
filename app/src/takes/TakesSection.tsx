import { GroupedList } from "@/ui/GroupedList";
import { useNow } from "@/ui/useNow";

import { takeSourceIds } from "./facts";
import { TakeRow } from "./TakeRow";
import { useTakesData } from "./useTakesData";

/** "Takes from this": the owner's takes an item fed, on the item's page. */
export function TakesSection({ sourceId }: { sourceId: string }) {
  const now = useNow();
  const takes = useTakesData().filter((take) => takeSourceIds(take).includes(sourceId));
  if (takes.length === 0) return null;

  return (
    <GroupedList testID="takes-section" title={`Takes from this · ${takes.length}`}>
      {takes.map((take) => (
        <TakeRow key={take.id} take={take} now={now} />
      ))}
    </GroupedList>
  );
}
