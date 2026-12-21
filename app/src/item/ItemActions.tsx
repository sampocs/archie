import type { ReactNode } from "react";
import { Linking, View } from "react-native";

import type * as schema from "@/db/schema";
import { Button } from "@/theme/components/Button";
import { useTheme } from "@/theme/useTheme";

import { originalUrl } from "./originalUrl";
import { PrimerButton } from "./PrimerButton";
import { primerButtonKind } from "./primerButtonKind";

type SourceRow = typeof schema.sources.$inferSelect;
type ItemActionsProps = { source: SourceRow; primerWords: number | null; hasSummary: boolean; onFinish: () => void };

// Read in Archie or at the source, so the top offers ways in (primer, original) and "Mark as done" waits at the end of
// the summary. Podcasts and videos are consumed elsewhere, so theirs stays at the top.
const READ_KINDS = new Set(["article"]);

/**
 * The buttons under the title, at most two side by side. An article: its primer and its original, with "Mark as done"
 * up here only while there's no summary to end with. Anything else: queued items are marked done beside the primer
 * button; done items keep the primer button alone; inbox items have none (the status chip's link queues them).
 */
export function ItemActions({ source, primerWords, hasSummary, onFinish }: ItemActionsProps) {
  const theme = useTheme();

  const queued = source.state === "queued";
  const hasPrimerButton = primerButtonKind(source, primerWords) !== null;
  const original = originalUrl(source.url);

  const buttons: ReactNode[] = [];
  if (READ_KINDS.has(source.kind)) {
    if (queued && !hasSummary) buttons.push(<FinishButton key="finish" onPress={onFinish} />);
    if (hasPrimerButton && source.state !== "inbox") {
      buttons.push(<PrimerButton key="primer" source={source} primerWords={primerWords} />);
    }
    if (original && buttons.length < 2) buttons.push(<OriginalButton key="original" url={original} />);
  } else {
    if (queued) buttons.push(<FinishButton key="finish" onPress={onFinish} />);
    if (queued || source.state === "consumed") {
      if (hasPrimerButton) buttons.push(<PrimerButton key="primer" source={source} primerWords={primerWords} />);
    }
  }
  if (buttons.length === 0) return null;

  return (
    <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
      {buttons.map((button, index) => (
        <View key={index} style={{ flex: 1 }}>
          {button}
        </View>
      ))}
    </View>
  );
}

/** Whether the original's link is a button at the top, so the item page leaves it out lower down. */
export function originalInActions(source: SourceRow): boolean {
  return READ_KINDS.has(source.kind);
}

function FinishButton({ onPress }: { onPress: () => void }) {
  return <Button testID="item-finish" label="Mark as done" onPress={onPress} />;
}

function OriginalButton({ url }: { url: string }) {
  return (
    <Button
      testID="item-open-original"
      variant="secondary"
      label="Open original ↗"
      numberOfLines={1}
      onPress={() => void Linking.openURL(url)}
    />
  );
}
