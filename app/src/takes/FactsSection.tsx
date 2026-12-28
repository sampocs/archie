import { Linking, View } from "react-native";

import { retryTakeFacts } from "@/db/actions";
import { db } from "@/db/client";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";
import { Tappable } from "@/ui/Tappable";

import { factsView, type TakeFact } from "./facts";
import type { TakeRow } from "./takes";

/** "Facts for and against": what Archie found on the web about a take, each with a link to where it was found. */
export function FactsSection({ take }: { take: TakeRow }) {
  const theme = useTheme();
  const view = factsView(take);
  if (view === null) return null;

  return (
    <View testID="take-facts" style={{ gap: theme.spacing.md }}>
      <Text variant="headline">Facts for and against</Text>
      {view.facts.map((fact, index) => (
        <FactRow key={`${index}-${fact.url}`} fact={fact} index={index} />
      ))}
      {view.note === "checking" ? (
        <Text testID="take-facts-checking" variant="secondary" tone="ink3">
          Checking the facts…
        </Text>
      ) : null}
      {view.note === "none" ? (
        <Text testID="take-facts-none" variant="secondary" tone="ink3">
          No facts found that settle this either way.
        </Text>
      ) : null}
      {view.note === "failed" ? (
        <Text testID="take-facts-failed" variant="secondary" tone="ink3">
          Couldn't check the facts ·{" "}
          <Text
            testID="take-facts-retry"
            variant="secondary"
            tone="ink2"
            style={{ fontWeight: "600" }}
            onPress={() => {
              retryTakeFacts(db, take.id);
              haptic("light");
            }}
          >
            Try again ›
          </Text>
        </Text>
      ) : null}
    </View>
  );
}

function FactRow({ fact, index }: { fact: TakeFact; index: number }) {
  const theme = useTheme();
  const supports = fact.side === "for";

  return (
    <Tappable
      testID={`take-fact-${index}`}
      accessibilityRole="link"
      accessibilityLabel={`${supports ? "For" : "Against"}: ${fact.fact} ${fact.source}`}
      onPress={() => void Linking.openURL(fact.url)}
      style={{ flexDirection: "row", gap: theme.spacing.sm }}
    >
      <Text
        style={{
          width: 16,
          textAlign: "center",
          fontFamily: fontFamily.semibold,
          color: supports ? theme.signals.gotIt : theme.signals.missed,
        }}
      >
        {supports ? "+" : "–"}
      </Text>
      <View style={{ flex: 1, gap: 2 }}>
        <Text>{fact.fact}</Text>
        <Text variant="secondary" tone="ink3">
          {`${fact.source} ↗`}
        </Text>
      </View>
    </Tappable>
  );
}
