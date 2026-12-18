import { Fragment } from "react";
import { View } from "react-native";

import { type Tally } from "@/review/tally";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";

const BAR_HEIGHT = 8;
const SEGMENT_GAP = 2;

/**
 * How a session went in one line: a thin bar split by correct, partly and missed, and under it
 * "7 correct · 2 partly · 3 missed" (with " · 1 dropped" when any were), leaving out the zero parts.
 */
export function TallyBar({ tally }: { tally: Tally }) {
  const theme = useTheme();
  const parts = [
    { key: "correct", label: "correct", count: tally.gotIt, color: theme.signals.gotIt },
    { key: "partly", label: "partly", count: tally.partly, color: theme.signals.partly },
    { key: "missed", label: "missed", count: tally.missed, color: theme.signals.missed },
  ].filter((part) => part.count > 0);
  const dot = (
    <Text variant="secondary" tone="ink3">
      {" · "}
    </Text>
  );

  return (
    <View testID="done-tally" style={{ gap: theme.spacing.sm }}>
      {parts.length > 0 ? (
        <View style={{ flexDirection: "row", gap: SEGMENT_GAP, height: BAR_HEIGHT }}>
          {parts.map((part) => (
            <View
              key={part.key}
              style={{ flex: part.count, backgroundColor: part.color, borderRadius: BAR_HEIGHT / 2 }}
            />
          ))}
        </View>
      ) : null}
      <Text testID="done-tally-line" variant="secondary">
        {parts.map((part, index) => (
          <Fragment key={part.key}>
            {index > 0 ? dot : null}
            <Text variant="secondary" style={{ color: part.color, fontFamily: fontFamily.semibold }}>
              {`${part.count} ${part.label}`}
            </Text>
          </Fragment>
        ))}
        {tally.dropped > 0 ? (
          <Text variant="secondary" tone="ink3">
            {`${parts.length > 0 ? " · " : ""}${tally.dropped} dropped`}
          </Text>
        ) : null}
      </Text>
    </View>
  );
}
