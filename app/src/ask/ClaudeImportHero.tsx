import { View, type ViewStyle } from "react-native";

import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

// The colour Ask's activity is shown in: the brand's "AI" signal.
const AI_DOMAIN = "AI";
// The domain colour at about 10% and 25%, for the tinted card behind and the arrow's ring.
const TINT = "1A";
const RING = "40";

const STEPS = [
  { glyph: "◆", text: "Saved as a chat in Ask" },
  { glyph: "▤", text: "Make cards from it in one tap" },
  { glyph: "↗", text: "Keep the conversation going" },
] as const;

/**
 * The picture of a Claude import: a chat turning into review cards, drawn from plain shapes so it reads at a glance and
 * follows light and dark mode. Shared by the share sheet and the import screen so both look like one step.
 */
export function ClaudeImportIllustration() {
  const theme = useTheme();
  const ai = theme.domains[AI_DOMAIN];
  const card: ViewStyle = {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.cardEdge,
    borderWidth: 1,
    borderRadius: 18,
    padding: theme.spacing.lg,
    ...(theme.scheme === "light"
      ? { shadowColor: "#0E0E0C", shadowOpacity: 0.07, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } }
      : {}),
  };

  return (
    <View accessible accessibilityLabel="A chat from Claude becoming review cards" style={{ alignItems: "center" }}>
      <View style={[card, { width: "100%", gap: theme.spacing.md }]}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text variant="kicker" domain={AI_DOMAIN}>
            Claude chat
          </Text>
          <Text variant="monoLabel" tone="ink3" style={{ textTransform: "none" }}>
            claude.ai/share
          </Text>
        </View>
        {/* Your question on the right, Claude's answer on the left, as the chat reads. */}
        <View
          style={{
            alignSelf: "flex-end",
            width: "62%",
            backgroundColor: theme.colors.bubble,
            borderRadius: 14,
            borderBottomRightRadius: 4,
            padding: theme.spacing.md,
            gap: 6,
          }}
        >
          <Bar width="100%" muted />
          <Bar width="55%" muted />
        </View>
        <View style={{ gap: 7, paddingRight: theme.spacing.xl }}>
          <Bar width="96%" />
          <Bar width="88%" />
          <Bar width="70%" />
        </View>
      </View>

      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: 16,
          marginVertical: -6,
          zIndex: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.colors.bg,
          borderWidth: 1.5,
          borderColor: `${ai}${RING}`,
        }}
      >
        <Text variant="headline" domain={AI_DOMAIN}>
          ↓
        </Text>
      </View>

      {/* A small stack of cards: one tinted card tilted behind the front one. */}
      <View style={{ width: "78%", marginTop: theme.spacing.sm }}>
        <View
          style={[
            card,
            {
              position: "absolute",
              top: -6,
              left: 10,
              right: -10,
              bottom: 6,
              backgroundColor: `${ai}${TINT}`,
              borderColor: `${ai}${RING}`,
              shadowOpacity: 0,
              transform: [{ rotate: "3deg" }],
            },
          ]}
        />
        <View style={[card, { gap: theme.spacing.sm }]}>
          <Text variant="kicker" domain={AI_DOMAIN}>
            Card 1
          </Text>
          <Bar width="80%" strong />
          <View style={{ borderTopWidth: 1, borderStyle: "dashed", borderColor: theme.colors.line, marginVertical: 2 }} />
          <Bar width="60%" />
        </View>
      </View>
    </View>
  );
}

/** What importing gives the owner, one line each with a glyph in the AI colour. */
export function ClaudeImportSteps() {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.spacing.sm, alignSelf: "center" }}>
      {STEPS.map((step) => (
        <View key={step.text} style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}>
          <View
            style={{
              width: 26,
              height: 26,
              borderRadius: 8,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: `${theme.domains[AI_DOMAIN]}${TINT}`,
            }}
          >
            <Text variant="secondary" domain={AI_DOMAIN}>
              {step.glyph}
            </Text>
          </View>
          <Text tone="ink2">{step.text}</Text>
        </View>
      ))}
    </View>
  );
}

/** A line of text, drawn as a rounded bar: `muted` on a question bubble, `strong` for a card's question. */
function Bar({ width, muted, strong }: { width: `${number}%`; muted?: boolean; strong?: boolean }) {
  const theme = useTheme();
  const color = strong ? theme.colors.ink3 : muted ? theme.colors.ink3 : theme.colors.line;
  return (
    <View style={{ width, height: 7, borderRadius: 4, backgroundColor: color, opacity: muted ? 0.35 : strong ? 0.6 : 1 }} />
  );
}
