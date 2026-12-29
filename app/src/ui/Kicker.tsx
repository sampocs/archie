import { View } from "react-native";

import { useTheme } from "@/theme/useTheme";
import { Text } from "@/theme/components/Text";
import { asDomain, domainLabel } from "@/topics/domains";

type KickerProps = { domain: string | null; suffix?: string; label?: string; starred?: boolean; testID?: string };

/** "MACRO · 2 h ago": the domain-colored line above a row's title. `label` replaces the domain name. */
export function Kicker({ domain, suffix, label, starred, testID }: KickerProps) {
  const theme = useTheme();
  const name = label ?? domainLabel(asDomain(domain));
  const line = (
    <Text testID={testID} variant="kicker" domain={asDomain(domain)} numberOfLines={1} style={{ flexShrink: 1 }}>
      {suffix ? `${name} · ${suffix}` : name}
    </Text>
  );
  if (!starred) return line;

  // Beside the text rather than in it, so a long topic is cut short before the star is.
  return (
    <View style={{ flexDirection: "row", gap: theme.spacing.xs }}>
      {line}
      <Text variant="kicker" style={{ color: theme.signals.favorite }}>
        ★
      </Text>
    </View>
  );
}
