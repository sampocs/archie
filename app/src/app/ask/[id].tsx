import { useLocalSearchParams, useRouter } from "expo-router";
import * as Network from "expo-network";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { Pressable, View } from "react-native";

import { aboutTitleOf } from "@/ask/aboutTitle";
import { pickParam } from "@/ask/cardPick";
import { CardChangesBar } from "@/ask/CardChangesBar";
import { backLabelOf } from "@/ask/chatChrome";
import { ChatThread, useChatThread } from "@/ask/ChatThread";
import { confirmDeleteChat, promptChatName } from "@/ask/chatPrompts";
import { Composer } from "@/ask/Composer";
import { ItemSheet } from "@/ask/ItemSheet";
import { SourceCardsBlock } from "@/ask/SourceCardsBlock";
import type { AboutKind } from "@/ask/types";
import { useAskAvailable } from "@/ask/useAskAvailable";
import { ChangesBarContext, useChangesBar } from "@/ask/useChangesBar";
import { useChat } from "@/ask/useChats";
import { deleteConversation, renameConversation } from "@/db/actions";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { requestSync } from "@/sync/useSync";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";
import { MoreMenu } from "@/ui/NativeMenu";
import { Toast } from "@/ui/Toast";

type Params = {
  id: string;
  q?: string;
  aboutKind?: AboutKind;
  aboutId?: string;
  aboutTitle?: string;
  fromNote?: string;
  // The cards review's card sheet showed and ticked (JSON), which the opening question `q` is about.
  pick?: string;
  // Set by an item's Edit cards: the chat opens on that item's current cards.
  editCards?: string;
};

export default function ChatScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<Params>();
  const { conversation, messages, loaded, conversationLoaded } = useChat(params.id);
  const available = useAskAvailable();
  const network = Network.useNetworkState();
  const online = network.isConnected !== false && network.isInternetReachable !== false;
  const about = useMemo(
    () => (params.aboutKind && params.aboutId ? { kind: params.aboutKind, id: params.aboutId } : null),
    [params.aboutKind, params.aboutId],
  );
  const thread = useChatThread({
    conversationId: params.id,
    messages,
    about,
    aboutKind: conversation?.aboutKind,
    aboutKnown: conversationLoaded || about !== null,
  });
  const { pending, send, unanswered, openCardSet, openChanges } = thread;
  const bar = useChangesBar();
  const [toast, setToast] = useState<string | null>(null);
  const [itemOpen, setItemOpen] = useState(false);
  // Stable, so a re-render (a pull landing) doesn't restart the toast's timer.
  const hideToast = useCallback(() => setToast(null), []);

  // A question typed on the Ask tab, or in review's card sheet, is sent once, when the screen opens. One from the card
  // sheet may go into a chat that already has messages (the chat its cards came from).
  const sentFirst = useRef(false);
  const pick = useMemo(() => pickParam(params.pick), [params.pick]);
  useEffect(() => {
    if (sentFirst.current || !params.q) return;
    if (messages.length > 0 && !pick) return;
    // Wait for the chat's messages, so a question into an existing chat lands after them.
    if (pick && !loaded) return;
    sentFirst.current = true;
    send(params.q, false, pick);
  }, [params.q, messages.length, pick, loaded, send]);

  // The opening screen passes the title along; reopening a chat later derives it from the item the chat is about.
  const aboutTitle = useMemo(
    () => params.aboutTitle ?? aboutTitleOf(conversation),
    [params.aboutTitle, conversation],
  );
  // The About chip opens the item only while it is still in the Library; a topic, a take or a gone source stays text.
  const { data: aboutSources } = useLiveQuery(
    db.select().from(schema.sources).where(eq(schema.sources.id, conversation?.aboutSourceId ?? "")),
    [conversation?.aboutSourceId],
  );
  const liveAboutSource = aboutSources[0]?.deletedAt === null ? aboutSources[0] : null;

  const editingCards = params.editCards !== undefined && messages.length === 0;
  const composerPlaceholder = openCardSet ? "Change something…" : editingCards ? "What should change?" : "Ask a follow-up";

  return (
    <View style={{ flex: 1 }}>
      <Screen
        composer
        title="Ask"
        nav={{ title: conversation?.title ?? "", backLabel: backLabelOf(params.fromNote, aboutTitle) }}
        onBack={router.back}
        {...bar.screen}
        headerRight={
          conversation && conversation.deletedAt === null ? (
            <MoreMenu
              testID="chat-more"
              items={[
                {
                  testID: "chat-menu-rename",
                  label: "Rename",
                  icon: "pencil",
                  onPress: () =>
                    promptChatName({
                      currentTitle: conversation.title,
                      onSubmit: (title) => {
                        renameConversation(db, params.id, title);
                        requestSync();
                      },
                    }),
                },
                {
                  testID: "chat-menu-delete",
                  startsGroup: true,
                  label: "Delete chat",
                  icon: "trash",
                  destructive: true,
                  onPress: () =>
                    confirmDeleteChat(() => {
                      deleteConversation(db, params.id);
                      haptic("success");
                      requestSync();
                      router.back();
                    }),
                },
              ]}
            />
          ) : null
        }
        footer={
          <View style={{ gap: theme.spacing.sm }}>
            {openChanges && bar.offScreen ? (
              <CardChangesBar
                changes={openChanges}
                kept={thread.changeTicksFor({ id: openChanges.id, cards: openChanges.changes })}
                online={online}
                onView={bar.scrollToProposal}
                onToast={setToast}
              />
            ) : null}
            {aboutTitle && liveAboutSource ? (
              <Pressable
                testID="chat-about"
                accessibilityRole="button"
                onPress={() => setItemOpen(true)}
                style={{
                  alignSelf: "flex-start",
                  maxWidth: "100%",
                  backgroundColor: theme.colors.surface,
                  borderWidth: 1,
                  borderColor: theme.colors.cardEdge,
                  borderRadius: theme.radii.chipSmall,
                  paddingHorizontal: theme.spacing.md,
                  paddingVertical: theme.spacing.xs,
                }}
              >
                <Text variant="secondary" tone="ink2" numberOfLines={1}>
                  ▤ About: {aboutTitle} <Text variant="secondary" tone="ink3">›</Text>
                </Text>
              </Pressable>
            ) : aboutTitle ? (
              <Text testID="chat-about" variant="secondary" tone="ink2">
                About: {aboutTitle}
              </Text>
            ) : null}
            {available === false ? (
              <Text testID="ask-unavailable" tone="ink2">
                Ask isn't available on this account
              </Text>
            ) : (
              <Composer
                placeholder={composerPlaceholder}
                disabled={!online}
                disabledLabel="Ask needs a connection"
                sendDisabled={(pending !== null && !pending.live.failed) || unanswered === "waiting"}
                onSend={(text) => send(text, false)}
              />
            )}
          </View>
        }
      >
        <View ref={bar.rootRef} onLayout={bar.onRootLayout} testID="chat-screen" style={{ gap: theme.spacing.lg }}>
          <ChangesBarContext.Provider value={bar.register}>
            {params.editCards && params.aboutKind === "source" && params.aboutId ? (
              <SourceCardsBlock sourceId={params.aboutId} />
            ) : null}
            <ChatThread thread={thread} online={online} onToast={setToast} />
          </ChangesBarContext.Provider>
        </View>
      </Screen>
      {liveAboutSource ? (
        <ItemSheet sourceId={liveAboutSource.id} visible={itemOpen} onClose={() => setItemOpen(false)} />
      ) : null}
      {/* Outside the scroll view, so it pins to the screen's bottom rather than the end of the chat. */}
      {toast ? <Toast message={toast} onHide={hideToast} /> : null}
    </View>
  );
}
