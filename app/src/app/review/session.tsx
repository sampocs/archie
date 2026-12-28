import { inArray } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import * as Network from "expo-network";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { CardPick } from "@/ask/cardPick";
import { openChat } from "@/ask/openChat";
import { useSession } from "@/auth/session";
import { db } from "@/db/client";
import { getReviewSettings } from "@/db/reviewSettings";
import * as schema from "@/db/schema";
import { cardSetOf } from "@/review/cardSet";
import type { ReviewData } from "@/review/eligibility";
import { scheduleReminders } from "@/review/reminderScheduler";
import { stillWrong, turnedCorrect } from "@/review/goOver";
import { buildSession, type SessionCard } from "@/review/session";
import { AllCorrectView } from "@/review/session/AllCorrectView";
import { AnswerBox } from "@/review/session/AnswerBox";
import { CardSetSheet } from "@/review/session/CardSetSheet";
import { DoneView } from "@/review/session/DoneView";
import { GradedCard, GradingCard, ResultChip } from "@/review/session/GradedCard";
import { QuestionCard } from "@/review/session/QuestionCard";
import { SelfGradeCard } from "@/review/session/SelfGradeCard";
import { isOffline, micVisible, nextLiveIndex, sessionModeOf } from "@/review/sessionFlow";
import { gradedCount, tallyOf, type TallyEntry } from "@/review/tally";
import type { CardRow, ReviewGrade } from "@/review/types";
import { useAnswerDraft } from "@/review/useAnswerDraft";
import { useGrader } from "@/review/useGrader";
import { readReviewData, useReviewData } from "@/review/useReviewData";
import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { haptic } from "@/ui/haptics";
import { MoreMenu } from "@/ui/NativeMenu";
import { Toast } from "@/ui/Toast";

const PROGRESS_BAR_HEIGHT = 3;

/**
 * A review session. `mode`: due | more | ahead | topic | source | take | card | shuffle | missed (unknown → due);
 * `id`: the topic, source, take or card.
 */
export default function ReviewSessionScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string; id?: string }>();
  const { sessionKey } = useSession();
  const data = useReviewData();
  const online = !isOffline(Network.useNetworkState());

  // The card list is fixed when the session opens, from one synchronous read: the live queries arrive one table at a
  // time, and a list built from a half-loaded snapshot (cards without their sources) would come out empty.
  const [startedAt] = useState(() => new Date());
  const [dailyLimit] = useState(() => getReviewSettings(db).dailyLimit);
  // The run's passes: the session itself, then each "Go over these" pass of the cards still missed or partly. Every
  // pass is a subset of the first, so the live query over the first's cards covers them all.
  const [passes, setPasses] = useState<SessionCard[][]>(() => [
    buildSession(readReviewData(db), sessionModeOf(params.mode), params.id ?? null, startedAt, dailyLimit),
  ]);
  const [passStartedAt, setPassStartedAt] = useState(startedAt);
  const [passEntriesFrom, setPassEntriesFrom] = useState(0);
  const session = passes[passes.length - 1];
  const ids = useMemo(() => session.map(({ card }) => card.id), [session]);
  const runIds = useMemo(() => passes[0].map(({ card }) => card.id), [passes]);

  // Each card's live row (deleted ones included), so a care rewrite shows and a card deleted meanwhile is skipped.
  const { data: liveRows, updatedAt } = useLiveQuery(
    db.select().from(schema.cards).where(inArray(schema.cards.id, runIds)),
  );
  const liveById = useMemo(() => new Map(liveRows.map((row) => [row.id, row])), [liveRows]);
  const isLive = useCallback(
    (id: string) => {
      // Until the first read lands, the session's own fresh copy stands in.
      if (updatedAt === undefined) return true;
      const row = liveById.get(id);
      return row !== undefined && row.deletedAt === null;
    },
    [liveById, updatedAt],
  );

  const [index, setIndex] = useState(0);
  const [entries, setEntries] = useState<TallyEntry[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const hideToast = useCallback(() => setToast(null), []);
  const tally = useMemo(() => tallyOf(entries), [entries]);
  const done = ids.length > 0 && index >= ids.length;
  const scrollRef = useRef<ScrollViewInstance>(null);

  // Done's "Worth another look": every card whose latest grade in the run is missed or partly, as its live row.
  const worth = useMemo(
    () =>
      stillWrong(entries, runIds).flatMap((entry) => {
        const row = liveById.get(entry.cardId) ?? passes[0].find(({ card }) => card.id === entry.cardId)?.card;
        return row && row.deletedAt === null ? [{ ...entry, card: row }] : [];
      }),
    [entries, runIds, liveById, passes],
  );
  const finishedPass =
    passes.length > 1 ? { wentOver: ids.length, turned: turnedCorrect(ids, entries), startedAt: passStartedAt } : null;

  const current = session[index];
  const currentId = current?.card.id;
  // Only this pass's entries count: in a go-over pass every card already has one from an earlier pass.
  const handled = entries.slice(passEntriesFrom).some((entry) => entry.cardId === currentId);
  // A row deleted mid-review still renders from the session's copy, so a graded card doesn't vanish under the user.
  const live = currentId ? liveById.get(currentId) : undefined;
  const card = live && live.deletedAt === null ? live : current?.card;
  const cardGone = live !== undefined && live.deletedAt !== null;
  const cardSet = useMemo(() => (card ? cardSetOf(card, data) : null), [card, data]);

  // The card set sheet closes before it opens a card or a chat (a Modal would sit over the pushed screen): the push
  // waits in a ref until the Modal reports it has fully dismissed. The sheet opens again when the session is back in
  // focus; refs, so setting them doesn't reopen the sheet before the push lands.
  const [cardSetOpen, setCardSetOpen] = useState(false);
  const reopenCardSet = useRef(false);
  const pendingNavigation = useRef<(() => void) | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!reopenCardSet.current) return;
      reopenCardSet.current = false;
      setCardSetOpen(true);
    }, []),
  );

  // A different card has its own set: never carry an open (or reopening) sheet over to the next card.
  useEffect(() => {
    setCardSetOpen(false);
    reopenCardSet.current = false;
    pendingNavigation.current = null;
  }, [currentId]);

  // Reminders are replanned once per session, when it ends with something reviewed (Done, or ✕ after a review).
  const remindersPlanned = useRef(false);
  const planReminders = useCallback(() => {
    if (remindersPlanned.current) return;
    remindersPlanned.current = true;
    void scheduleReminders(db, { askPermission: true });
  }, []);
  useEffect(() => {
    if (done) planReminders();
  }, [done, planReminders]);

  // An undone drop steps back only once the card reads as live again: any sooner and the effect below would skip it.
  const [returnTo, setReturnTo] = useState<{ cardId: string; index: number } | null>(null);
  useEffect(() => {
    if (!returnTo || !isLive(returnTo.cardId)) return;
    setIndex(returnTo.index);
    setReturnTo(null);
  }, [returnTo, isLive]);

  // A card deleted elsewhere (a sync, the item page) before it was answered is skipped.
  useEffect(() => {
    if (currentId && !handled && !isLive(currentId)) setIndex(nextLiveIndex(ids, index, isLive));
  }, [currentId, handled, ids, index, isLive]);

  const onGraded = useCallback((cardId: string, grade: ReviewGrade) => {
    setEntries((previous) => [...previous, { cardId, outcome: grade }]);
  }, []);

  // Another pass over the cards still missed or partly, in the same review UI. They aren't due, so like Review ahead
  // each is recorded with wasDue false: a correct leaves its schedule alone, a miss can only bring it sooner.
  function goOver(): void {
    haptic("light");
    setPasses((previous) => [...previous, worth.map(({ card }) => ({ card, wasDue: false }))]);
    setPassStartedAt(new Date());
    setPassEntriesFrom(entries.length);
    setIndex(0);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }

  function next(): void {
    haptic("light");
    setIndex(nextLiveIndex(ids, index + 1, isLive));
  }

  function drop(cardId: string): void {
    // Undo takes the drop off the tally and, for a card not yet answered, comes back to it.
    const undone = () => {
      setEntries((previous) => previous.filter((entry) => entry.cardId !== cardId || entry.outcome !== "dropped"));
      if (!handled) setReturnTo({ cardId, index });
    };
    deleteWithUndo("card", cardId, undone);
    setEntries((previous) => [...previous, { cardId, outcome: "dropped" }]);
    setIndex(nextLiveIndex(ids, index + 1, isLive));
  }

  function leaveCardSet(navigate: () => void): void {
    pendingNavigation.current = navigate;
    reopenCardSet.current = cardSet !== null;
    setCardSetOpen(false);
  }

  // Runs once the sheet's Modal is fully gone, so the push never lands under a presented Modal.
  function onCardSetDismissed(): void {
    const navigate = pendingNavigation.current;
    pendingNavigation.current = null;
    navigate?.();
  }

  function openCardFromSet(cardId: string): void {
    leaveCardSet(() =>
      router.push({ pathname: "/card/[id]", params: { id: cardId, from: "Cards", returnOnEdit: "1" } }),
    );
  }

  // The chat asks `text` as it opens, listing the ticked cards above it: a new chat about the item, or the chat the
  // cards came from.
  function askFromSet(text: string, pick: CardPick): void {
    const chat = cardSet?.chat;
    if (!chat) return;
    const asked = { q: text, pick: JSON.stringify(pick) };
    leaveCardSet(() =>
      chat.kind === "about"
        ? openChat(router, chat.about, asked)
        : router.push({ pathname: "/ask/[id]", params: { id: chat.id, ...asked } }),
    );
  }

  // If the card under review was removed (in the sheet, or elsewhere such as its page or a sync) and the sheet then
  // closes, that counts as Drop card.
  function closeCardSet(): void {
    setCardSetOpen(false);
    if (!cardGone || !currentId) return;
    if (entries.some((entry) => entry.cardId === currentId && entry.outcome === "dropped")) return;
    setEntries((previous) => [...previous, { cardId: currentId, outcome: "dropped" }]);
    setIndex(nextLiveIndex(ids, index + 1, isLive));
  }

  // ✕ keeps whatever was graded: every grade was written when it was made.
  function close(): void {
    // A card graded and then dropped still wrote its review, so it counts here though the tally shows it dropped.
    if (gradedCount(tally) > 0 || entries.some((entry) => entry.outcome !== "dropped")) planReminders();
    router.back();
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.bg }]}>
      <View style={{ paddingTop: insets.top }}>
        <View style={[styles.header, { paddingHorizontal: theme.spacing.gutterText }]}>
          <Pressable
            testID="review-close"
            accessibilityRole="button"
            accessibilityLabel="End review"
            onPress={close}
            hitSlop={8}
            // A full 44 pt box (hitSlop alone on a 15 pt glyph missed real taps by the screen's corner); the negative
            // margins keep the ✕ where it was and the header its height.
            style={({ pressed }) => [styles.close, { opacity: pressed ? 0.4 : 1 }]}
          >
            <Text variant="headline" tone="ink2" style={{ fontSize: 20 }}>
              ✕
            </Text>
          </Pressable>
          {ids.length > 0 && !done ? (
            <View style={[styles.headerRight, { gap: theme.spacing.md }]}>
              <Text testID="review-progress" variant="monoLabel" tone="ink3">
                {`${index + 1} of ${ids.length}`}
              </Text>
              {currentId && !cardGone ? (
                <MoreMenu
                  testID="review-menu"
                  accessibilityLabel="Card options"
                  items={[
                    {
                      label: "Drop card",
                      testID: "review-drop",
                      icon: "trash",
                      destructive: true,
                      onPress: () => drop(currentId),
                    },
                  ]}
                />
              ) : null}
            </View>
          ) : null}
        </View>
        {ids.length > 0 && !done ? (
          <View
            style={[
              styles.bar,
              { backgroundColor: theme.colors.line, marginHorizontal: theme.spacing.gutterText },
            ]}
          >
            <View
              style={{ height: "100%", width: `${(index / ids.length) * 100}%`, backgroundColor: theme.colors.chrome }}
            />
          </View>
        ) : null}
      </View>
      {/* Keeps the answer box above the keyboard as it grows. */}
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{
          flexGrow: 1,
          padding: theme.spacing.gutterCards,
          paddingBottom: insets.bottom + theme.spacing.gutterCards,
          gap: theme.spacing.lg,
        }}
      >
        {ids.length === 0 ? (
          <Empty onBack={router.back} />
        ) : done && finishedPass !== null && worth.length === 0 && tally.gotIt > 0 ? (
          <AllCorrectView tally={tally} passes={passes.length} />
        ) : done ? (
          <DoneView
            // A fresh Done per pass, so its finish time is the pass's own.
            key={passes.length}
            tally={tally}
            startedAt={startedAt}
            data={data}
            dailyLimit={dailyLimit}
            worth={worth}
            pass={finishedPass}
            onGoOver={goOver}
          />
        ) : card && current ? (
          <CardStep
            key={card.id}
            card={card}
            wasDue={current.wasDue}
            data={data}
            sessionKey={sessionKey}
            online={online}
            onGraded={onGraded}
            onNext={next}
            onDrop={() => drop(card.id)}
            canDrop={!cardGone}
            cardSetSize={cardSet?.cards.length ?? 0}
            onCardSet={() => setCardSetOpen(true)}
            onToast={setToast}
          />
        ) : null}
      </ScrollView>
      {cardSet && currentId && !done ? (
        <CardSetSheet
          set={cardSet}
          data={data}
          currentId={currentId}
          visible={cardSetOpen}
          online={online}
          onClose={closeCardSet}
          onDismiss={onCardSetDismissed}
          onOpenCard={openCardFromSet}
          onAsk={askFromSet}
        />
      ) : null}
      {toast ? <Toast message={toast} onHide={hideToast} /> : null}
    </View>
  );
}

type CardStepProps = {
  card: CardRow;
  wasDue: boolean;
  data: ReviewData;
  sessionKey: string | null;
  online: boolean;
  onGraded: (cardId: string, grade: ReviewGrade) => void;
  onNext: () => void;
  onDrop: () => void;
  // False once the card was removed elsewhere (its page, a sync, the card set sheet) while it's on screen.
  canDrop: boolean;
  // How many live cards share this card's item (0 when its origin is unknown); "All N cards" shows for more than one.
  cardSetSize: number;
  onCardSet: () => void;
  onToast: (message: string) => void;
};

// One card, from question to Next; remounted per card (its `key`), so the answer, grade and recorder start fresh.
function CardStep({
  card,
  wasDue,
  data,
  sessionKey,
  online,
  onGraded,
  onNext,
  onDrop,
  canDrop,
  cardSetSize,
  onCardSet,
  onToast,
}: CardStepProps) {
  const theme = useTheme();
  const router = useRouter();
  const { phase, submit, selfGrade, knewIt } = useGrader({ card, wasDue, sessionKey, onGraded });
  const { answer, changeAnswer, send, sending, micStatus, toggleMic, cancelMic } = useAnswerDraft({
    cardId: card.id,
    sessionKey,
    onSubmit: (text) => void submit(text),
    onError: onToast,
  });
  const showNext = phase.kind === "graded" || (phase.kind === "selfGrade" && phase.chosen !== null);

  return (
    <View style={{ gap: theme.spacing.lg }}>
      <QuestionCard card={card} data={data} />
      {phase.kind === "answering" ? (
        <AnswerBox
          value={answer}
          onChangeText={changeAnswer}
          onSubmit={send}
          sending={sending}
          showMic={micVisible(online, micStatus)}
          micStatus={micStatus}
          onMic={toggleMic}
          onCancelMic={cancelMic}
        />
      ) : null}
      {phase.kind === "grading" ? <GradingCard answer={phase.answer} acceptedAnswer={card.answer} acceptedDetail={card.detail} /> : null}
      {phase.kind === "graded" ? (
        <GradedCard
          answer={phase.answer}
          grade={phase.grade}
          missing={phase.missing}
          acceptedAnswer={card.answer}
          acceptedDetail={card.detail}
          canKnewIt={phase.replaced !== null}
          onKnewIt={knewIt}
        />
      ) : null}
      {phase.kind === "selfGrade" ? (
        <SelfGradeCard
          answer={phase.answer}
          acceptedAnswer={card.answer}
          acceptedDetail={card.detail}
          reason={phase.reason}
          chosen={phase.chosen}
          onGrade={selfGrade}
        />
      ) : null}
      {showNext ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.sm }}>
          {/* The card's own page, with its chat; saving an edit there comes straight back to this card. */}
          <ResultChip
            testID="review-edit"
            label="Edit card"
            disabled={!online}
            onPress={() =>
              router.push({ pathname: "/card/[id]", params: { id: card.id, from: "Review", returnOnEdit: "1" } })
            }
          >
            {online ? null : (
              <Text variant="secondary" tone="ink3">
                Needs a connection
              </Text>
            )}
          </ResultChip>
          {canDrop ? <ResultChip testID="review-drop-graded" label="Drop card" onPress={onDrop} /> : null}
          {/* Every card from this card's item, in a sheet over the session; it works offline. */}
          {cardSetSize > 1 ? (
            <ResultChip testID="review-card-set" label={`All ${cardSetSize} cards ›`} onPress={onCardSet} />
          ) : null}
        </View>
      ) : null}
      {showNext ? <Button testID="review-next" label="Next →" onPress={onNext} /> : null}
    </View>
  );
}

function Empty({ onBack }: { onBack: () => void }) {
  const theme = useTheme();
  return (
    <View testID="review-empty" style={[styles.empty, { gap: theme.spacing.lg }]}>
      <Text variant="headline">Nothing to review.</Text>
      <View style={{ alignSelf: "stretch" }}>
        <Button testID="review-empty-back" label="Back" variant="secondary" onPress={onBack} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 12 },
  headerRight: { flexDirection: "row", alignItems: "center" },
  close: { width: 44, height: 44, marginVertical: -12, marginLeft: -15, alignItems: "center", justifyContent: "center" },
  bar: { height: PROGRESS_BAR_HEIGHT, borderRadius: 2, overflow: "hidden" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center" },
});
