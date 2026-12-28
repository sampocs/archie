import { Pressable, View } from "react-native";

import { readingMinutes, wordCount } from "@/library/primer";
import { Button } from "@/theme/components/Button";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { ArtworkTile } from "@/ui/ArtworkTile";
import { Kicker } from "@/ui/Kicker";
import { Markdown } from "@/ui/Markdown";
import { PRIMER_MONOGRAM } from "@/ui/monogram";

import { EndOfReadingDone } from "./EndOfReadingDone";

type PrimerPageProps = {
  domain: string | null;
  // What the primer is for: an item's title or a topic's name.
  subject: string;
  // Null while the primer is still being written.
  markdown: string | null;
  onBack: () => void;
  onOpenSubject: () => void;
  // Set while the primer is queued: "Mark as done" shows at the top and the end.
  onDone?: () => void;
};

/** A primer on its own page, the same for an item's, a book's and a topic's: a link back to what it's for, then the text. */
export function PrimerPage({ domain, subject, markdown, onBack, onOpenSubject, onDone }: PrimerPageProps) {
  const theme = useTheme();

  return (
    <Screen title="" onBack={onBack}>
      <View style={{ flexDirection: "row", gap: theme.spacing.md, alignItems: "center" }}>
        <ArtworkTile imageUrl={null} domain={domain} monogram={PRIMER_MONOGRAM} size={92} />
        <View style={{ flex: 1, gap: theme.spacing.xs }}>
          <Kicker domain={domain} suffix="Primer" />
          <Text variant="secondary" tone="ink2">
            {markdown === null ? "Writing primer…" : `${readingMinutes(wordCount(markdown))} min read`}
          </Text>
        </View>
      </View>
      <Text testID="primer-title" variant="articleTitle">
        {`Primer: ${subject}`}
      </Text>
      <Pressable testID="primer-for" hitSlop={8} onPress={onOpenSubject}>
        <Text variant="secondary" style={{ textDecorationLine: "underline" }}>
          {`For: ${subject} ›`}
        </Text>
      </Pressable>
      {onDone ? <Button testID="primer-done" label="Mark as done" onPress={onDone} /> : null}
      {markdown === null ? null : (
        <View testID="primer-body" collapsable={false}>
          <Markdown text={markdown} />
        </View>
      )}
      {onDone && markdown !== null ? <EndOfReadingDone testID="primer-done-end" onPress={onDone} /> : null}
    </Screen>
  );
}
