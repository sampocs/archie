import { Children, createContext, ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

type GroupedListProps = {
  title?: string;
  // A section title (Today's "Up next") rather than the small label most lists use.
  prominentTitle?: boolean;
  right?: ReactNode;
  children: ReactNode;
  testID?: string;
};

// `roundTop` / `roundBottom`: the row sits at the card's top or bottom, so what it slides out is clipped to the card's
// rounded corners there.
export type RowBleed = { left: number; right: number; roundTop: boolean; roundBottom: boolean };

/**
 * How far a row's own background may reach past its padding to the card's edges. A swipe row bleeds by this much so
 * its actions run to the card's rounded edge instead of stopping at the padding.
 */
export const NO_BLEED: RowBleed = { left: 0, right: 0, roundTop: false, roundBottom: false };
export const RowBleedContext = createContext<RowBleed>(NO_BLEED);

/** The same reach for a row's press tint. Unlike the bleed, it still holds inside a swipe row, which clips to it. */
export const RowInsetContext = createContext<RowBleed>(NO_BLEED);

/** A section label row above a card of children separated by hairlines. */
export function GroupedList({ title, prominentTitle, right, children, testID }: GroupedListProps) {
  const theme = useTheme();
  const items = Children.toArray(children);
  const inset = theme.spacing.lg;

  return (
    <View testID={testID} style={{ gap: theme.spacing.sm }}>
      {title || right ? (
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          {prominentTitle ? (
            <Text variant="articleTitle" style={{ fontSize: 20, letterSpacing: -0.03 * 20 }}>
              {title}
            </Text>
          ) : (
            <Text variant="kicker" tone="ink2">
              {title}
            </Text>
          )}
          {right}
        </View>
      ) : null}
      <Card style={{ padding: 0 }}>
        {items.map((child, index) => (
          <View key={index} style={{ paddingHorizontal: inset }}>
            {index > 0 ? (
              <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.line }} />
            ) : null}
            <RowReach reach={{ left: inset, right: inset, roundTop: index === 0, roundBottom: index === items.length - 1 }}>
              {child}
            </RowReach>
          </View>
        ))}
      </Card>
    </View>
  );
}

/** Tells the rows inside how far their swipe actions and press tint may reach past their own edges. */
export function RowReach({ reach, children }: { reach: RowBleed; children: ReactNode }) {
  return (
    <RowBleedContext.Provider value={reach}>
      <RowInsetContext.Provider value={reach}>{children}</RowInsetContext.Provider>
    </RowBleedContext.Provider>
  );
}
