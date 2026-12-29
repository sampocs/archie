import { eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import * as Network from "expo-network";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { CardChangesBar } from "@/ask/CardChangesBar";
import { ChatThread, useChatThread } from "@/ask/ChatThread";
import { ChangesBarContext, useChangesBar } from "@/ask/useChangesBar";
import { Composer } from "@/ask/Composer";
import { useAskAvailable } from "@/ask/useAskAvailable";
import { useCardChat } from "@/ask/useCardChat";
import { useChat } from "@/ask/useChats";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { VersionsSheet } from "@/edits/VersionsSheet";
import { type CardPill, cardPills, cardSourceLink } from "@/review/cardPage";
import { detailLines } from "@/review/detail";
import { isReviewable, type ReviewData } from "@/review/eligibility";
import { cardKicker } from "@/review/kicker";
import { KIND_LABELS } from "@/review/labels";
import { cardDueLabel } from "@/review/summary";
import type { CardRow } from "@/review/types";
import { DetailBullets } from "@/review/ui/DetailBullets";
import { GRADE_SIGNALS } from "@/review/ui/VerdictPill";
import { useReviewData } from "@/review/useReviewData";
import { Button } from "@/theme/components/Button";
import { Card } from "@/theme/components/Card";
import { Screen } from "@/theme/components/Screen";
import { SelectableText } from "@/theme/components/SelectableText";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { Kicker } from "@/ui/Kicker";
import { MoreMenu, type MenuItem } from "@/ui/NativeMenu";
import { Toast } from "@/ui/Toast";
import { useNow } from "@/ui/useNow";

// A card shows at most this many detail lines, as the review session does.
const MAX_DETAIL_LINES = 5;

/**
 * A card's own page: the card as a record (question, answer, detail), its pills, where it came from, Practice and
 * Remove card, and a chat about the card under it for changing it. The chat waits for the phone's chats to be read, so
 * reopening the card continues its latest chat instead of starting a new one.
 */
export default function CardScreen() {
  const theme = useTheme();
  // `returnOnEdit`: opened from a review session's Edit card, so an edit saved in the chat goes straight back to it.
  const { id, returnOnEdit } = useLocalSearchParams<{ id: string; returnOnEdit?: string }>();
  const chat = useCardChat(id);
  if (!chat.loaded) return <View style={{ flex: 1, backgroundColor: theme.colors.bg }} />;
  // A new chat id (the chat was deleted elsewhere, so the page mints a fresh one) starts the page's chat state over.
  return (
    <CardPage
      key={chat.conversationId}
      cardId={id}
      conversationId={chat.conversationId}
      returnOnEdit={returnOnEdit === "1"}
    />
  );
}

function CardPage({
  cardId,
  conversationId,
  returnOnEdit,
}: {
  cardId: string;
  conversationId: string;
  returnOnEdit: boolean;
}) {
  const theme = useTheme();
  const router = useRouter();
  const now = useNow();
  const data = useReviewData();
  const { data: cards, updatedAt: cardsRead } = useLiveQuery(
    db.select().from(schema.cards).where(eq(schema.cards.id, cardId)),
    [cardId],
  );
  const card = cards[0]?.deletedAt === null ? cards[0] : null;

  // The chat about this card: the first question creates it, about the card.
  const { messages, loaded: messagesLoaded } = useChat(conversationId);
  const about = useMemo(() => ({ kind: "card" as const, id: cardId }), [cardId]);
  const thread = useChatThread({ conversationId, messages, about });
  const bar = useChangesBar();
  const available = useAskAvailable();
  const network = Network.useNetworkState();
  const online = network.isConnected !== false && network.isInternetReachable !== false;

  const [expanded, setExpanded] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // Stable, so a re-render (a pull landing) doesn't restart the toast's timer.
  const hideToast = useCallback(() => setToast(null), []);

  // An edit applied in the chat (a new version landing) opens the card back up to show its new wording.
  const hasChat = thread.messages.length > 0 || thread.pending !== null;
  const shownVersion = useRef<number | null>(null);
  // Set when this page's own Versions restore raised the version, which keeps its "Restored version N" toast.
  const restoredHere = useRef(false);
  // Opened from a review: only an edit asked for on this visit sends it back, once (a sync can raise the version too).
  const askedHere = useRef(false);
  const returned = useRef(false);
  useEffect(() => {
    if (!card) return;
    const raised = shownVersion.current !== null && card.version > shownVersion.current;
    if (raised && restoredHere.current) {
      restoredHere.current = false;
    } else if (raised && returnOnEdit && askedHere.current) {
      if (!returned.current) router.back();
      returned.current = true;
    } else if (raised && hasChat) {
      setExpanded(true);
      setToast("Card updated");
    }
    shownVersion.current = card.version;
  }, [card, hasChat, returnOnEdit, router]);

  // Sending folds the card back to its question, so the exchange has the room.
  const threadSend = thread.send;
  const send = useCallback(
    (text: string, web: boolean) => {
      setExpanded(false);
      askedHere.current = true;
      threadSend(text, web);
    },
    [threadSend],
  );

  // Card changes applied in the chat (a split, an added card) may not raise this card's version, so their Apply sends
  // a page opened from a review back on its own, once, as an edit landing does.
  const backAfterCardChanges = useCallback(() => {
    if (!returnOnEdit || returned.current) return;
    returned.current = true;
    router.back();
  }, [returnOnEdit, router]);

  function remove(): void {
    deleteWithUndo("card", cardId);
    router.back();
  }

  if (cardsRead !== undefined && !card) {
    return (
      <Screen title="" onBack={router.back}>
        <Text testID="card-page-gone" tone="ink2">
          This card was removed.
        </Text>
      </Screen>
    );
  }
  // The card body waits for the chat's messages, so a card with a chat doesn't show expanded and then collapse.
  if (!card || !messagesLoaded) return <View style={{ flex: 1, backgroundColor: theme.colors.bg }} />;

  const collapsed = hasChat && !expanded;
  const edited = card.version > 1;
  const menuItems: MenuItem[] = [
    ...(edited
      ? [{ testID: "card-menu-versions", label: "Versions", icon: "clock.arrow.circlepath", onPress: () => setVersionsOpen(true) }]
      : []),
    { testID: "card-menu-remove", startsGroup: edited, label: "Remove card", icon: "trash", destructive: true, onPress: remove },
  ];

  return (
    <View style={{ flex: 1 }}>
      <Screen
        composer
        title=""
        onBack={router.back}
        {...bar.screen}
        headerRight={
          <MoreMenu testID="card-more" items={menuItems} />
        }
        footer={
          <View style={{ gap: theme.spacing.sm }}>
            {thread.openChanges && bar.offScreen ? (
              <CardChangesBar
                changes={thread.openChanges}
                kept={thread.changeTicksFor({ id: thread.openChanges.id, cards: thread.openChanges.changes })}
                online={online}
                onView={bar.scrollToProposal}
                onToast={setToast}
                onApplied={backAfterCardChanges}
              />
            ) : null}
            {available === false ? (
              <Text testID="ask-unavailable" tone="ink2">
                Ask isn't available on this account
              </Text>
            ) : (
              <Composer
                placeholder="Ask to change this card…"
                disabled={!online}
                disabledLabel="Needs a connection"
                sendDisabled={(thread.pending !== null && !thread.pending.live.failed) || thread.unanswered === "waiting"}
                onSend={(text) => send(text, false)}
              />
            )}
          </View>
        }
      >
        <View ref={bar.rootRef} onLayout={bar.onRootLayout} testID="card-page" style={{ gap: theme.spacing.lg }}>
          <Pressable
            testID="card-page-card"
            // One element only while it is a button; before the chat starts its text is there to select and copy.
            accessible={hasChat}
            accessibilityRole={hasChat ? "button" : undefined}
            disabled={!hasChat}
            onPress={() => setExpanded((current) => !current)}
          >
            <CardRecord card={card} data={data} now={now} collapsed={collapsed} selectable={!hasChat} />
          </Pressable>
          {collapsed ? null : (
            <CardFacts
              card={card}
              data={data}
              now={now}
              onPractice={() => router.push(`/review/session?mode=card&id=${card.id}`)}
              onRemove={remove}
            />
          )}
          <ChangesBarContext.Provider value={bar.register}>
            <ChatThread
              thread={{ ...thread, send }}
              online={online}
              onToast={setToast}
              onCardChangesApplied={backAfterCardChanges}
            />
          </ChangesBarContext.Provider>
        </View>
      </Screen>
      <VersionsSheet
        target={edited ? { kind: "card", id: card.id } : null}
        visible={versionsOpen}
        onClose={() => setVersionsOpen(false)}
        onRestored={(version) => {
          restoredHere.current = true;
          setToast(`Restored version ${version}`);
        }}
      />
      {/* Outside the scroll view, so it pins to the screen's bottom rather than the end of the chat. */}
      {toast ? <Toast message={toast} onHide={hideToast} /> : null}
    </View>
  );
}

type CardRecordProps = { card: CardRow; data: ReviewData; now: Date; collapsed: boolean; selectable: boolean };

/** The card: kicker (kind · due) and question, then (unless collapsed) a dashed rule, the answer and its detail. */
function CardRecord({ card, data, now, collapsed, selectable }: CardRecordProps) {
  const theme = useTheme();
  const CardText = selectable ? SelectableText : Text;
  const lines = detailLines(card.detail).slice(0, MAX_DETAIL_LINES);

  return (
    <Card style={{ gap: collapsed ? theme.spacing.xs : theme.spacing.md }}>
      <Kicker
        testID="card-page-kicker"
        domain={cardKicker(card, data).domain}
        label={KIND_LABELS[card.kind] ?? card.kind}
        suffix={cardDueLabel(card, data, now)}
      />
      <CardText
        testID="card-page-question"
        variant={collapsed ? "headline" : "reviewQuestion"}
        style={collapsed ? undefined : { fontSize: 22 }}
      >
        {card.question}
      </CardText>
      {collapsed ? null : (
        <>
          <View style={{ borderTopWidth: 1, borderStyle: "dashed", borderColor: theme.colors.line }} />
          <CardText testID="card-page-answer" variant="readingBody">
            {card.answer}
          </CardText>
          <DetailBullets testID="card-page-detail" lines={lines} tone="ink2" selectable={selectable} />
        </>
      )}
    </Card>
  );
}

type CardFactsProps = { card: CardRow; data: ReviewData; now: Date; onPractice: () => void; onRemove: () => void };

/** The pills, the "From <title> ›" row, and Practice / Remove card. */
function CardFacts({ card, data, now, onPractice, onRemove }: CardFactsProps) {
  const theme = useTheme();
  const router = useRouter();
  const source = cardSourceLink(card, data);

  return (
    <View style={{ gap: theme.spacing.md }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.sm }}>
        {cardPills(card, data, now).map((pill) => (
          <PillView key={pill.kind} pill={pill} />
        ))}
      </View>
      {source ? (
        <Pressable
          testID="card-page-source"
          accessibilityRole="button"
          onPress={() => router.push({ pathname: source.pathname, params: { id: source.id } })}
          style={{ flexDirection: "row", justifyContent: "space-between", gap: theme.spacing.md }}
        >
          <Text tone="ink2" numberOfLines={1} style={{ flex: 1 }}>
            From {source.title}
          </Text>
          <Text tone="ink3">›</Text>
        </Pressable>
      ) : null}
      <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
        <View style={{ flex: 1 }}>
          <Button
            testID="card-page-practice"
            variant="secondary"
            label="Practice"
            disabled={!isReviewable(card, data, now)}
            onPress={onPractice}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button testID="card-page-remove" variant="secondary" label="Remove card" numberOfLines={1} onPress={onRemove} />
        </View>
      </View>
    </View>
  );
}

/** One meta pill; the "Last:" pill takes its grade's colour. */
function PillView({ pill }: { pill: CardPill }) {
  const theme = useTheme();
  const color = pill.grade ? theme.signals[GRADE_SIGNALS[pill.grade]] : undefined;

  return (
    <View
      testID={`card-page-pill-${pill.kind}`}
      style={{
        backgroundColor: theme.colors.surface,
        borderWidth: 1,
        borderColor: theme.colors.cardEdge,
        borderRadius: theme.radii.chipSmall,
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.xs,
      }}
    >
      <Text variant="secondary" tone="ink2" style={color ? { color } : undefined}>
        {pill.label}
      </Text>
    </View>
  );
}
