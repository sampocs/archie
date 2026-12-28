import { Ionicons } from "@expo/vector-icons";
import { and, asc, eq, isNull } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";

import { MAKE_CARDS_MESSAGE } from "@/ask/cardSets";
import { openChat } from "@/ask/openChat";
import { useAskAvailable } from "@/ask/useAskAvailable";
import { db } from "@/db/client";
import { readLater, refreshNote, refreshNoteForLater, returnToInbox, setFavorite } from "@/db/actions";
import * as schema from "@/db/schema";
import { useTargetVersions } from "@/edits/useTargetVersions";
import { VersionsSheet } from "@/edits/VersionsSheet";
import { BookBody } from "@/item/BookBody";
import { CardsSection } from "@/item/CardsSection";
import { ChatItemBody } from "@/item/ChatItemBody";
import { confirmExplanation, confirmPrompt } from "@/library/confirmations";
import { confirmSignup, dismissSignup } from "@/library/confirmActions";
import { ConfirmPills, SenderPills } from "@/library/ConfirmCard";
import { judgeNewsletterSender } from "@/library/senderActions";
import { SENDER_EXPLANATION, SENDER_KICKER_SUFFIX, senderPrompt } from "@/library/senders";
import { FullEmailSheet } from "@/item/FullEmailSheet";
import { EndOfReadingDone } from "@/item/EndOfReadingDone";
import { ItemActions, originalInActions } from "@/item/ItemActions";
import { ItemStatus } from "@/item/ItemBadgeLine";
import { ItemHeader, REACTION_LABELS } from "@/item/ItemHeader";
import { ItemMenu } from "@/item/ItemMenu";
import { originalUrl } from "@/item/originalUrl";
import { SectionTitle, SummarySections } from "@/item/SummarySections";
import { useLibraryData } from "@/library/useLibraryData";
import { NoteSources } from "@/notes/NoteSources";
import { OriginalNoteSheet } from "@/notes/OriginalNoteSheet";
import { setPendingRefreshToast } from "@/notes/pendingToast";
import {
  CARDS_LATER_MESSAGE,
  noteDoneFooter,
  NOTE_DONE_MESSAGE,
  todayRefresher,
  type MakeCardsPath,
  type NoteDoneFooter,
} from "@/notes/refresher";
import { Markdown } from "@/ui/Markdown";
import { asDomain } from "@/topics/domains";
import { Button } from "@/theme/components/Button";
import { Card } from "@/theme/components/Card";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { sourceCardsPath } from "@/item/sourceCards";
import { startSourceCards } from "@/item/startSourceCards";
import { FinishSheet } from "@/ui/FinishSheet";
import { haptic } from "@/ui/haptics";
import { useOnline } from "@/ui/useOnline";
import { primerMarkdown, wordCount } from "@/library/primer";
import { BOOK_KIND, CHAT_KIND, kindLabel } from "@/ui/sourceLabels";
import { parseSummary } from "@/ui/summaryContent";
import { showToast } from "@/ui/toasts";
import { useLocalSearchParams, useRouter } from "expo-router";

type SourceRow = typeof schema.sources.$inferSelect;

export default function SourceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const theme = useTheme();
  const libraryData = useLibraryData();
  const askAvailable = useAskAvailable();
  const online = useOnline();
  const { data: sources, updatedAt: sourcesRead } = useLiveQuery(
    db.select().from(schema.sources).where(eq(schema.sources.id, id)),
    [id],
  );
  const { data: artifacts } = useLiveQuery(
    db
      .select()
      .from(schema.artifacts)
      .where(and(eq(schema.artifacts.sourceId, id), eq(schema.artifacts.isCurrent, 1))),
    [id],
  );
  const { data: cards } = useLiveQuery(
    db
      .select()
      .from(schema.cards)
      .where(and(eq(schema.cards.sourceId, id), isNull(schema.cards.deletedAt)))
      .orderBy(asc(schema.cards.createdAt)),
    [id],
  );

  const { data: topics } = useLiveQuery(
    db.select().from(schema.topics).where(eq(schema.topics.id, sources[0]?.topicId ?? "")),
    [sources[0]?.topicId],
  );
  const [finishOpen, setFinishOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [originalOpen, setOriginalOpen] = useState(false);
  // The item as it was when deleted from this page, which keeps showing it while it slides away.
  const [leaving, setLeaving] = useState<SourceRow | null>(null);
  // The ref blocks a second tap within the same render; the state disables the button once it re-renders.
  const refreshStarted = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const summaryVersions = useTargetVersions("summary", id).entries.length;
  const primerVersions = useTargetVersions("primer", id).entries.length;
  const [versionsOf, setVersionsOf] = useState<"summary" | "primer" | null>(null);

  const source = leaving ?? sources[0];
  const mergedIntoId = source?.deletedAt ? source.mergedIntoId : null;

  // A duplicate share is tombstoned and points at the source that won; follow it instead of showing the dead row.
  useEffect(() => {
    if (mergedIntoId) router.replace(`/source/${mergedIntoId}`);
  }, [mergedIntoId, router]);

  if (!source || source.deletedAt) {
    // A merged item is on its way to the one that won; the first read hasn't said anything yet.
    const gone = sourcesRead !== undefined && !mergedIntoId;
    return (
      <Screen title="" onBack={router.back}>
        {gone ? (
          <Text testID="item-gone" tone="ink2">
            This item was removed.
          </Text>
        ) : null}
      </Screen>
    );
  }

  const starred = source.favoritedAt !== null;
  const isConfirmation = source.confirmUrl !== null;
  const isNote = source.kind === "note";
  const isChat = source.kind === CHAT_KIND;
  const isBook = source.kind === BOOK_KIND;
  const isPendingSender = source.senderPending && !isConfirmation;
  // Both kinds of notice page are bare: no star, menu, badges, actions, summary, note or cards.
  const isNotice = isConfirmation || isPendingSender;
  // Notices, notes, chats and books have bodies of their own; everything else shows its status beside the topic chip.
  const showsStatus = !isNotice && !isNote && !isChat && !isBook;
  const summary = artifacts.find((artifact) => artifact.kind === "summary");
  const primer = artifacts.find((artifact) => artifact.kind === "primer");
  const summaryContent = summary ? parseSummary(summary.content) : null;
  const primerWords = primer ? wordCount(primerMarkdown(primer.content)) : null;

  // Done and Make cards show while the note waits for its refresh: cards on, not refreshed, write-up written.
  const canRefresh = isNote && source.cardsOff === 0 && source.refreshedAt === null && summaryContent !== null;
  const footerModel = noteDoneFooter(askAvailable, online);
  // Any other item's cards are made once it's done, in a chat (or waiting on Today while offline).
  const cardsPath = sourceCardsPath(askAvailable, online);

  // `path` is where Make cards goes; plain Done passes null (no cards).
  function finishNote(path: MakeCardsPath | null): void {
    // One tap per visit: a double tap (on either button) must not refresh twice (the second could reset the queue count).
    if (refreshStarted.current) return;
    refreshStarted.current = true;
    setRefreshing(true);

    const today = todayRefresher(libraryData.sources, new Date());
    const counted = today?.kind === "pick" && today.note.id === source.id;
    const title = source.title ?? "your note";

    // Only the worker path asks the server for cards: in a chat the owner shapes them with Ask, which asks for them at
    // once, and a later one waits on Today's banner until the owner opens that chat.
    if (path === "later") refreshNoteForLater(db, source.id, counted);
    else refreshNote(db, source.id, counted, path === "worker");
    haptic("success");
    if (path === "chat") {
      openChat(router, { kind: "source", id: source.id, title: source.title ?? source.url }, MAKE_CARDS_MESSAGE, true);
      return;
    }

    // The worker path's toast says when the cards land; the others have nothing to wait for.
    const message = path === "later" ? CARDS_LATER_MESSAGE : path === null ? NOTE_DONE_MESSAGE : undefined;
    setPendingRefreshToast({ sourceId: source.id, title, message });
    router.back();
  }

  function addToQueue(): void {
    readLater(db, source.id);
    haptic("success");
    // Undo sends the reverse action rather than cancelling the first, which may already have synced.
    showToast({
      message: "Added to your queue",
      actionLabel: "Undo",
      onAction: () => {
        returnToInbox(db, source.id);
        haptic("light");
      },
    });
  }

  return (
    <View style={{ flex: 1 }}>
      <Screen
        title=""
        onBack={router.back}
        footer={
          canRefresh ? (
            <NoteFooter
              model={footerModel}
              disabled={refreshing}
              onDone={() => finishNote(null)}
              onMakeCards={() => finishNote(footerModel.makeCards)}
            />
          ) : undefined
        }
        headerRight={
          isNotice ? undefined : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.lg }}>
              <Pressable
                testID="item-favorite"
                accessibilityLabel={starred ? "Remove from favorites" : "Add to favorites"}
                onPress={() => {
                  haptic("selection");
                  setFavorite(db, source.id, !starred);
                }}
                hitSlop={12}
              >
                <Ionicons
                  name={starred ? "star" : "star-outline"}
                  size={24}
                  color={starred ? theme.signals.favorite : theme.colors.ink}
                />
              </Pressable>
              <ItemMenu
                source={source}
                cardCount={cards.length}
                cardsPath={cardsPath}
                primerWords={primerWords}
                summaryVersions={summaryVersions}
                primerVersions={primerVersions}
                onOpenVersions={setVersionsOf}
                onDelete={() => setLeaving(source)}
              />
            </View>
          )
        }
      >
        <ItemHeader
          source={source}
          topicName={topics[0]?.name ?? null}
          status={showsStatus ? <ItemStatus source={source} onAddToQueue={addToQueue} /> : undefined}
          kicker={
            isConfirmation
              ? { label: "Newsletter", suffix: "Signup confirmation" }
              : isPendingSender
                ? { label: "Newsletter", suffix: SENDER_KICKER_SUFFIX }
                : isNote
                  ? { label: "Notes", suffix: source.domain ? asDomain(source.domain) : undefined }
                  : isChat
                    ? { label: kindLabel(CHAT_KIND) }
                    : isBook
                      ? // A book's kicker is its domain once it's filed; its kind is in the byline.
                        { label: source.domain ? asDomain(source.domain) : kindLabel(BOOK_KIND) }
                      : undefined
          }
        />
        <Text testID="item-title" variant="articleTitle">
          {source.title ?? source.url}
        </Text>
        {isConfirmation ? (
          <ConfirmationPrompt source={source} onDone={router.back} />
        ) : isPendingSender ? (
          <SenderPrompt source={source} onBlocked={router.back} />
        ) : isChat ? (
          <ChatItemBody source={source} primer={primer} />
        ) : isBook ? (
          <BookBody
            source={source}
            summary={summaryContent}
            primerWords={primerWords}
            onFinish={() => setFinishOpen(true)}
            onOpenNotes={() => setOriginalOpen(true)}
          />
        ) : isNote ? (
          <>
            {summaryContent ? (
              <>
                <SummarySections summary={summaryContent} source={source} />
                <NoteSources sources={summaryContent.sources ?? []} />
              </>
            ) : (
              <>
                <Text testID="note-write-up-pending" tone="ink2">
                  Archie's write-up is on its way
                </Text>
                <Markdown text={source.noteMarkdown ?? ""} />
              </>
            )}
            {source.noteMarkdown ? (
              <Pressable testID="item-original-note" onPress={() => setOriginalOpen(true)} hitSlop={8}>
                <Text variant="headline">See original note ›</Text>
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            <ItemActions
              source={source}
              primerWords={primerWords}
              hasSummary={summaryContent !== null}
              onFinish={() => setFinishOpen(true)}
            />
            {summaryContent ? <SummarySections summary={summaryContent} source={source} /> : null}
            {summaryContent && source.state === "queued" ? (
              <EndOfReadingDone testID="item-finish-end" onPress={() => setFinishOpen(true)} />
            ) : null}
          </>
        )}
        {source.kind === "newsletter" ? (
          <EmailLinks url={source.url} onOpenEmail={() => setEmailOpen(true)} />
        ) : !isNotice && originalUrl(source.url) && !originalInActions(source, primerWords, summaryContent !== null) ? (
          <OpenOriginal url={source.url} />
        ) : null}
        {isNotice ? null : (
          <>
            {/* A book shows its thoughts itself, above its background and notes. */}
            {isNote || isChat || isBook ? null : <NoteSection reaction={source.reaction} note={source.note} />}
            <CardsSection of={{ kind: "source", id: source.id }} backLabel={source.title ?? undefined} />
          </>
        )}
        {isNotice ? null : (
          <>
            {isNote ? null : (
              <FinishSheet
                sourceId={source.id}
                primerWords={primerWords}
                cardsOff={source.cardsOff === 1}
                cardsPath={cardsPath}
                onMakeCards={() => {
                  if (cardsPath !== null) startSourceCards(router, source, cardsPath);
                  // The chat closes this page itself once its cards are saved.
                  if (cardsPath !== "chat") router.back();
                }}
                onFinished={router.back}
                book={isBook ? { title: source.title ?? kindLabel(BOOK_KIND) } : undefined}
                visible={finishOpen}
                onClose={() => setFinishOpen(false)}
              />
            )}
            <VersionsSheet
              target={versionsOf ? { kind: versionsOf, id: source.id } : null}
              visible={versionsOf !== null}
              onClose={() => setVersionsOf(null)}
              onRestored={(version) => showToast({ message: `Restored version ${version}` })}
            />
          </>
        )}
        {(isNote || isBook) && source.noteMarkdown ? (
          <OriginalNoteSheet
            markdown={source.noteMarkdown}
            // A book's notes were imported once, not from Bear.
            editedAt={isBook ? null : (source.noteEditedAt ?? source.createdAt)}
            title={isBook ? "Your notes" : undefined}
            visible={originalOpen}
            onClose={() => setOriginalOpen(false)}
          />
        ) : null}
        <FullEmailSheet sourceId={source.id} visible={emailOpen} onClose={() => setEmailOpen(false)} />
      </Screen>
    </View>
  );
}

/** A note's footer: Done and Make cards side by side, with the offline note above them when cards will wait. */
function NoteFooter(props: { model: NoteDoneFooter; disabled: boolean; onDone: () => void; onMakeCards: () => void }) {
  const theme = useTheme();

  return (
    <View style={{ gap: theme.spacing.sm }}>
      {props.model.offlineNote ? (
        <Text testID="note-offline" variant="secondary" tone="ink2" style={{ textAlign: "center" }}>
          {props.model.offlineNote}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", gap: theme.spacing.md }}>
        <View style={{ flex: 1 }}>
          <Button testID="note-done" variant="secondary" label="Done" numberOfLines={1} disabled={props.disabled} onPress={props.onDone} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            testID="note-make-cards"
            label={props.model.makeCardsLabel}
            numberOfLines={1}
            disabled={props.disabled}
            onPress={props.onMakeCards}
          />
        </View>
      </View>
    </View>
  );
}

/** A signup confirmation's page: what the email asks, and Confirm / Dismiss; either one deletes it and goes back. */
function ConfirmationPrompt({ source, onDone }: { source: SourceRow; onDone: () => void }) {
  const theme = useTheme();

  async function confirm(): Promise<void> {
    if (await confirmSignup(source)) onDone();
  }

  return (
    <Card style={{ gap: theme.spacing.md }}>
      <Text testID="item-confirm-prompt" variant="headline">
        {confirmPrompt(source)}
      </Text>
      <Text tone="ink2">{confirmExplanation(source)}</Text>
      <ConfirmPills
        confirmTestID="item-confirm"
        dismissTestID="item-dismiss"
        onConfirm={() => void confirm()}
        onDismiss={() => {
          dismissSignup(source.id);
          onDone();
        }}
      />
    </Card>
  );
}

/**
 * A newsletter from a sender nobody has decided on: what the email is, and Allow / Block. Allow leaves the page
 * (it becomes the normal processing page); Block deletes the email and goes back.
 */
function SenderPrompt(props: { source: SourceRow; onBlocked: () => void }) {
  const theme = useTheme();

  return (
    <Card style={{ gap: theme.spacing.md }}>
      <Text testID="item-sender-prompt" variant="headline">
        {senderPrompt(props.source)}
      </Text>
      <Text tone="ink2">{SENDER_EXPLANATION}</Text>
      <SenderPills
        allowTestID="item-allow"
        blockTestID="item-block"
        onAllow={() => {
          judgeNewsletterSender(props.source.id, "allowed");
        }}
        onBlock={() => {
          judgeNewsletterSender(props.source.id, "blocked");
          props.onBlocked();
        }}
      />
    </Card>
  );
}

function EmailLinks({ url, onOpenEmail }: { url: string; onOpenEmail: () => void }) {
  const theme = useTheme();

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.lg }}>
      <Pressable testID="item-full-email" onPress={onOpenEmail} hitSlop={8}>
        <Text variant="headline">Open the full email ›</Text>
      </Pressable>
      {/* A newsletter whose web version the parser found keeps its real url; the rest have a placeholder. */}
      {originalUrl(url) ? <OpenOriginal url={url} /> : null}
    </View>
  );
}

/** Opens the page the item came from in the browser. */
function OpenOriginal({ url }: { url: string }) {
  return (
    <Pressable
      testID="item-open-original"
      onPress={() => void Linking.openURL(url)}
      hitSlop={8}
      style={{ alignSelf: "flex-start" }}
    >
      <Text variant="headline">Open original ›</Text>
    </Pressable>
  );
}

function NoteSection({ reaction, note }: { reaction: string | null; note: string | null }) {
  const theme = useTheme();
  if (!reaction && !note) return null;

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <SectionTitle>Your note</SectionTitle>
      {reaction ? <Text>{REACTION_LABELS[reaction] ?? reaction}</Text> : null}
      {note ? <Text tone="ink2">{note}</Text> : null}
    </View>
  );
}
