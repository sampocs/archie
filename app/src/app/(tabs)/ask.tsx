import { Ionicons } from "@expo/vector-icons";
import { randomUUID } from "expo-crypto";
import * as Network from "expo-network";
import { useRouter } from "expo-router";
import { useContext } from "react";
import { Keyboard, KeyboardAvoidingView, Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Composer } from "@/ask/Composer";
import { useAskAvailable } from "@/ask/useAskAvailable";
import { Card } from "@/theme/components/Card";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { TabBarInsetContext } from "@/theme/tabBarInset";
import { useTheme } from "@/theme/useTheme";

const HISTORY_ICON_SIZE = 16;
const HISTORY_PILL_HEIGHT = 34;
// The gap above the heading, as a share of the window: as low as it can rest with the keyboard down while the box, until
// a question nearly fills it, still clears the keyboard without moving.
const TOP_GAP_RATIO = 0.133;

/** The Ask tab only starts chats: History in the corner, then one big question box. */
export default function AskScreen() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const tabBarInset = useContext(TabBarInsetContext);
  const available = useAskAvailable();
  const network = Network.useNetworkState();
  const online = network.isConnected !== false && network.isInternetReachable !== false;

  if (available === false) {
    return (
      <Screen title="Ask">
        <Text testID="ask-unavailable" tone="ink2">
          Ask isn't available on this account
        </Text>
      </Screen>
    );
  }

  // The keyboard's height already includes the floating tab bar's, so the offset takes it back off: the page ends at the
  // keyboard when it's up, and at the tab bar when it's down.
  return (
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={-tabBarInset}
      style={{ flex: 1, backgroundColor: theme.colors.bg, paddingTop: insets.top }}
    >
      <Pressable
        accessible={false}
        onPress={Keyboard.dismiss}
        style={{ flex: 1, paddingHorizontal: theme.spacing.gutterText, paddingBottom: tabBarInset }}
      >
        {/* On the right, where a right thumb reaches it. */}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingVertical: 12 }}>
          <Pressable
            testID="ask-history"
            accessibilityRole="button"
            onPress={() => {
              Keyboard.dismiss();
              router.push("/ask/history");
            }}
            hitSlop={8}
          >
            <Card
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: theme.spacing.sm,
                height: HISTORY_PILL_HEIGHT,
                paddingVertical: 0,
                paddingHorizontal: theme.spacing.md,
                borderRadius: HISTORY_PILL_HEIGHT / 2,
              }}
            >
              <Ionicons name="time-outline" size={HISTORY_ICON_SIZE} color={theme.colors.ink} />
              <Text variant="secondary">History</Text>
            </Card>
          </Pressable>
        </View>
        {/* The keyboard takes the room below the box first, so the question stays put. This gap only gives way once the
            box would touch the keyboard: a long question, or a small phone. */}
        <View style={{ flexBasis: windowHeight * TOP_GAP_RATIO, flexShrink: 1 }} />
        <View style={{ gap: theme.spacing.lg }}>
          <Text variant="articleTitle">What do you want to understand?</Text>
          {/* Out to the card gutter, so the box's edges line up with cards on the other tabs. */}
          <View style={{ marginHorizontal: theme.spacing.gutterCards - theme.spacing.gutterText }}>
            <Composer
              variant="hero"
              placeholder="Ask about anything"
              disabled={!online}
              disabledLabel="Ask needs a connection"
              onSend={(text) => router.push({ pathname: "/ask/[id]", params: { id: randomUUID(), q: text } })}
            />
          </View>
        </View>
        <View style={{ flexGrow: 1, minHeight: theme.spacing.md }} />
      </Pressable>
    </KeyboardAvoidingView>
  );
}
