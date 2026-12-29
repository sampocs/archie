import { Pressable } from "react-native";

import { db } from "@/db/client";
import { retryFailedSource, useReaderState } from "@/reader/readerState";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

type ProcessingLineProps = {
  source: {
    id: string;
    kind: string;
    processing: string;
    processingError: string | null;
    deletedAt: string | null;
  };
};

/** The pipeline status under a source's title; shared by the Library row and the source page. */
export function ProcessingLine({ source }: ProcessingLineProps) {
  const theme = useTheme();
  const { readingId } = useReaderState();

  if (source.processing === "pending" || source.processing === "processing") {
    return (
      <Text testID={`source-processing-${source.id}`} variant="secondary" tone="ink3">
        Processing…
      </Text>
    );
  }
  if (source.processing === "unsupported") {
    return (
      <Text variant="secondary" tone="ink3">
        {source.processingError ?? "Not processed yet"}
      </Text>
    );
  }
  if (source.processing !== "failed") return null;

  // The server was turned away and this phone is reading the page instead.
  if (readingId === source.id) {
    return (
      <Text testID={`source-reading-${source.id}`} variant="secondary" tone="ink3">
        Reading the page on this phone…
      </Text>
    );
  }

  return (
    <>
      <Text variant="secondary" style={{ color: theme.signals.missed }}>
        {source.processingError ?? "Processing failed"}
      </Text>
      <Pressable testID={`source-retry-${source.id}`} onPress={() => retryFailedSource(db, source.id)} hitSlop={8}>
        <Text variant="secondary" style={{ textDecorationLine: "underline" }}>
          Retry
        </Text>
      </Pressable>
    </>
  );
}
