import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { ChatRow } from "@/ask/ChatRow";
import { promptChatName } from "@/ask/chatPrompts";
import { historyGroups, matchesChatQuery } from "@/ask/sections";
import { useChats, type ChatListItem } from "@/ask/useChats";
import { renameConversation } from "@/db/actions";
import { db } from "@/db/client";
import { SwipeRow } from "@/library/SwipeRow";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { NO_BLEED, RowReach } from "@/ui/GroupedList";
import { LongPressMenu, type MenuItem } from "@/ui/NativeMenu";
import { useNow } from "@/ui/useNow";

/** Past chats, searchable, grouped Today / This week / Earlier. */
export default function HistoryScreen() {
  const theme = useTheme();
  const router = useRouter();
  const chats = useChats();
  const now = useNow();
  const [query, setQuery] = useState("");
  const groups = historyGroups(
    chats.filter((chat) => matchesChatQuery(chat, query)),
    now,
  );

  return (
    <Screen title="History" onBack={router.back}>
      <TextField
        testID="history-search"
        placeholder="Search chats"
        value={query}
        onChangeText={setQuery}
        autoCorrect={false}
        clearButtonMode="while-editing"
      />
      {chats.length === 0 ? (
        <Text testID="history-empty" tone="ink2">
          No chats yet.
        </Text>
      ) : groups.length === 0 ? (
        <Text testID="history-no-match" tone="ink2">
          No matches for “{query.trim()}”
        </Text>
      ) : (
        groups.map((group) => (
          <View key={group.key} testID={`history-group-${group.key}`}>
            <Text variant="kicker" tone="ink2" style={{ paddingBottom: theme.spacing.xs }}>
              {group.label}
            </Text>
            {group.items.map((chat, index) => (
              <View key={chat.conversation.id}>
                {index > 0 ? (
                  <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.line }} />
                ) : null}
                {/* The list has no card, so a row slides and tints out to the screen's edges. */}
                <RowReach reach={{ ...NO_BLEED, left: theme.spacing.gutterCards, right: theme.spacing.gutterCards }}>
                  <HistoryRow chat={chat} now={now} />
                </RowReach>
              </View>
            ))}
          </View>
        ))
      )}
    </Screen>
  );
}

function HistoryRow({ chat: { conversation, lastAnswer }, now }: { chat: ChatListItem; now: Date }) {
  const theme = useTheme();

  return (
    <SwipeRow
      background={theme.colors.bg}
      actions={[
        {
          key: "delete",
          label: "Delete",
          tone: "missed",
          testID: `swipe-delete-chat-${conversation.id}`,
          onPress: () => deleteWithUndo("chat", conversation.id),
        },
      ]}
    >
      <LongPressMenu items={chatMenuItems(conversation)}>
        <ChatRow conversation={conversation} lastAnswer={lastAnswer} now={now} />
      </LongPressMenu>
    </SwipeRow>
  );
}

/** A History row's long-press menu: Rename, then Delete in red. */
function chatMenuItems(conversation: { id: string; title: string }): MenuItem[] {
  return [
    {
      label: "Rename",
      testID: "ask-menu-rename",
      icon: "pencil",
      onPress: () =>
        promptChatName({
          currentTitle: conversation.title,
          onSubmit: (title) => {
            renameConversation(db, conversation.id, title);
          },
        }),
    },
    {
      label: "Delete",
      testID: "ask-menu-delete",
      icon: "trash",
      destructive: true,
      onPress: () => deleteWithUndo("chat", conversation.id),
    },
  ];
}
