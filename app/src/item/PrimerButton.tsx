import { useRouter } from "expo-router";

import { requestPrimer } from "@/db/actions";
import { db } from "@/db/client";
import type * as schema from "@/db/schema";
import { readingMinutes } from "@/library/primer";
import { Button } from "@/theme/components/Button";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";

import { primerButtonKind, type PrimerButtonKind } from "./primerButtonKind";

type SourceRow = typeof schema.sources.$inferSelect;

/** An item's or a book's primer button. */
export function PrimerButton({ source, primerWords }: { source: SourceRow; primerWords: number | null }) {
  const router = useRouter();

  return (
    <PrimerResource
      testID="item-primer"
      kind={primerButtonKind(source, primerWords)}
      words={primerWords}
      opened={source.primerOpenedAt !== null}
      onOpen={() => router.push({ pathname: "/primer/[id]", params: { id: source.id } })}
      onCreate={() => requestPrimer(db, source.id)}
    />
  );
}

type PrimerResourceProps = {
  testID: string;
  kind: PrimerButtonKind;
  words: number | null;
  opened: boolean;
  onOpen: () => void;
  onCreate: () => void;
};

/** A primer as a resource: "◆ Primer · N min" opens its page, "✓ Primed" once opened (still tappable). */
export function PrimerResource({ testID, kind, words, opened, onOpen, onCreate }: PrimerResourceProps) {
  const theme = useTheme();

  if (kind === "open" && words !== null) {
    return (
      <Button
        testID={testID}
        variant="secondary"
        label={opened ? "✓ Primed" : `◆ Primer · ${readingMinutes(words)} min`}
        labelColor={opened ? theme.signals.gotIt : undefined}
        onPress={onOpen}
      />
    );
  }

  if (kind === "create") {
    return (
      <Button
        testID={testID}
        variant="secondary"
        label="Create primer"
        onPress={() => {
          onCreate();
          haptic("success");
        }}
      />
    );
  }
  if (kind === "writing") return <Button testID={testID} variant="secondary" label="Writing primer…" disabled />;
  return null;
}
