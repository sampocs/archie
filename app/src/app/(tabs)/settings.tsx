import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { View } from "react-native";

import { newsletterAddressFrom } from "@/account/newsletterAddress";
import { apiFetch } from "@/api/client";
import { useSession } from "@/auth/session";
import { useSignOut } from "@/context/SignOutContext";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { GroupedList } from "@/ui/GroupedList";
import { RowPressable } from "@/ui/RowPressable";

/** The Settings tab: the newsletter address, review settings, topics, removed topics and sign-out. */
export default function SettingsScreen() {
  const router = useRouter();
  const signOut = useSignOut();
  const newsletterAddress = useNewsletterAddress();

  return (
    <Screen title="Settings">
      {newsletterAddress ? (
        <GroupedList title="Newsletter address">
          <SettingsRow
            testID="newsletter-address-copy"
            label={newsletterAddress}
            labelTestID="newsletter-address"
            trailing="Copy"
            onPress={() => {
              void Clipboard.setStringAsync(newsletterAddress);
            }}
          />
        </GroupedList>
      ) : null}
      <GroupedList>
        <SettingsRow
          testID="review-settings-link"
          label="Review"
          trailing="›"
          onPress={() => router.push("/settings/review")}
        />
        <SettingsRow
          testID="topics-link"
          label="Topics"
          trailing="›"
          onPress={() => router.push("/settings/topics")}
        />
        <SettingsRow
          testID="removed-topics-link"
          label="Removed topics"
          trailing="›"
          onPress={() => router.push("/settings/removed-topics")}
        />
        <SettingsRow
          testID="blocked-senders-link"
          label="Blocked senders"
          trailing="›"
          onPress={() => router.push("/settings/newsletters")}
        />
      </GroupedList>
      <GroupedList title="Account">
        <SettingsRow testID="sign-out" label="Sign out" onPress={signOut} />
      </GroupedList>
    </Screen>
  );
}

type SettingsRowProps = {
  testID: string;
  label: string;
  labelTestID?: string;
  trailing?: string;
  onPress: () => void;
};

function SettingsRow({ testID, label, labelTestID, trailing, onPress }: SettingsRowProps) {
  const theme = useTheme();

  return (
    <RowPressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: theme.spacing.md,
        paddingVertical: theme.spacing.md,
      }}
    >
      <View style={{ flexShrink: 1 }}>
        <Text testID={labelTestID} numberOfLines={1} selectable={labelTestID !== undefined}>
          {label}
        </Text>
      </View>
      {trailing ? <Text tone="ink3">{trailing}</Text> : null}
    </RowPressable>
  );
}

// Fetched each time the tab comes into view; any failure just hides the newsletter row.
function useNewsletterAddress(): string | null {
  const session = useSession();
  const [address, setAddress] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (session.status !== "signedIn") return;

      let cancelled = false;
      apiFetch("/me", { sessionKey: session.sessionKey })
        .then((me) => {
          if (!cancelled) setAddress(newsletterAddressFrom(me));
        })
        .catch(() => {
          if (!cancelled) setAddress(null);
        });
      return () => {
        cancelled = true;
      };
    }, [session.status, session.sessionKey]),
  );

  return address;
}
