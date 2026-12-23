import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "expo-router";
import { Pressable, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import Animated, { FadeIn, FadeOut, FadeOutUp, LinearTransition, useReducedMotion } from "react-native-reanimated";

import { storyCountLabel } from "@/brief/brief";
import { BriefPreviewCard } from "@/brief/BriefPreviewCard";
import { MAKE_CARDS_MESSAGE } from "@/ask/cardSets";
import { openChat } from "@/ask/openChat";
import { useAskAvailable } from "@/ask/useAskAvailable";
import { db } from "@/db/client";
import { clearNoteCardsWaiting, skipNote } from "@/db/actions";
import { ProblemsBanner } from "@/problems/ProblemsBanner";
import { ProblemsSheet } from "@/problems/ProblemsSheet";
import { useProblems } from "@/problems/useProblems";
import { RefresherCard } from "@/notes/RefresherCard";
import { useWaitingBanner } from "@/notes/useWaitingBanner";
import { type WaitingBanner, waitingSubject } from "@/notes/waiting";
import { upNext } from "@/library/visibility";
import { useLibraryData } from "@/library/useLibraryData";
import { QueueList } from "@/library/QueueList";
import { useRowActions } from "@/library/rowActions";
import { cardsWord } from "@/review/labels";
import { ReviewStartCard } from "@/review/ui/ReviewStartCard";
import { useDailyLimit } from "@/review/useDailyLimit";
import { useReviewData } from "@/review/useReviewData";
import { requestSync, useFirstSyncPending } from "@/sync/useSync";
import { Card } from "@/theme/components/Card";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { DayDoneCard } from "@/today/DayDoneCard";
import { DoneRow } from "@/today/DoneRow";
import { localDate, todayDate } from "@/today/todayLabels";
import { notesWord, type TaskKind } from "@/today/todayTasks";
import { useTodayCelebration } from "@/today/useTodayCelebration";
import { useTodayTasks } from "@/today/useTodayTasks";
import { GroupedList } from "@/ui/GroupedList";
import { QueuedPrimerRow } from "@/ui/QueuedPrimerRow";
import { SourceRow } from "@/ui/SourceRow";
import { Tappable } from "@/ui/Tappable";
import { haptic } from "@/ui/haptics";
import { useOnline } from "@/ui/useOnline";
import { publishWidgetSnapshot } from "@/widget/publish";
import { widgetSnapshot } from "@/widget/widgetSnapshot";
import { useNow } from "@/ui/useNow";

// Up next shows the queue a page at a time: the next page loads on scrolling near the end, or with Show more.
const UP_NEXT_PAGE = 10;
const LOAD_MORE_DISTANCE = 400;
const WIDGET_SETTLE_MS = 500;
// A finished task's card eases into its done row while the cards below close up.
const SLOT_LAYOUT_MS = 450;
const CARD_OUT_MS = 200;
const ROW_IN_MS = 250;
const ROW_IN_DELAY_MS = 150;
const ROWS_OUT_MS = 350;

export default function TodayScreen() {
  const theme = useTheme();
  const router = useRouter();
  const now = useNow();
  const data = useLibraryData();
  const reviewData = useReviewData();
  const dailyLimit = useDailyLimit();
  const problems = useProblems();
  const waiting = useWaitingBanner();
  const online = useOnline();
  const askAvailable = useAskAvailable();
  // Offline there's no chat to open, and an account where Ask is unavailable (or not yet known) can't finish them.
  const offeredCards = online && askAvailable === true ? waiting : null;
  const [problemsOpen, setProblemsOpen] = useState(false);
  // Up next is the combined queue: queued sources and queued primers.
  const queued = upNext(data.sources, now);
  const [upNextLimit, setUpNextLimit] = useState(UP_NEXT_PAGE);
  const moreQueued = Math.max(queued.length - upNextLimit, 0);
  const { rowActions, sheets } = useRowActions(data.sources);
  // Scroll events keep coming while the next page renders; one page per content height, so a fling adds one.
  const loadedAtHeight = useRef(0);

  function showMore(): void {
    setUpNextLimit((limit) => limit + UP_NEXT_PAGE);
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void {
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    if (moreQueued === 0 || contentSize.height === loadedAtHeight.current) return;
    if (contentOffset.y + layoutMeasurement.height < contentSize.height - LOAD_MORE_DISTANCE) return;
    loadedAtHeight.current = contentSize.height;
    showMore();
  }
  const view = useTodayTasks(data.sources, reviewData, dailyLimit, now);
  const celebration = useTodayCelebration(view.tasks, localDate(now));

  // The lock-screen widget can't read the database, so Today publishes what it shows; keyed on the JSON so a
  // re-render with nothing changed doesn't reload the widget. The live queries start empty, so a snapshot is
  // published only once it has held for a moment: the empty first render never reaches the lock screen.
  const snapshotJson = JSON.stringify(widgetSnapshot(view.tasks, view.tomorrow, now));
  useEffect(() => {
    const timer = setTimeout(() => publishWidgetSnapshot(snapshotJson), WIDGET_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [snapshotJson]);

  // The sheet closes with the last problem, so it doesn't pop open by itself when problems return.
  useEffect(() => {
    if (problems.length === 0) setProblemsOpen(false);
  }, [problems.length]);

  const { tasks } = celebration;
  const reduceMotion = useReducedMotion();
  const motion = celebration.settled && !reduceMotion;
  const firstSyncPending = useFirstSyncPending();
  const isEmpty =
    queued.length === 0 && tasks.review === null && tasks.notes === null && tasks.brief === null;

  const dateLabel = (
    <Text testID="today-date" variant="body" tone="ink3" style={{ fontFamily: fontFamily.medium }}>
      {todayDate(now)}
    </Text>
  );

  // Each task sits in its own animated slot; swapping a card for its done row (or the rows for the day card) eases.
  const slot = (key: string, kind: TaskKind | null, content: ReactNode) => {
    const isRow = key.endsWith("-done");
    const freshRow = isRow && kind !== null && celebration.isFresh(kind);
    return (
      <Animated.View
        key={key}
        layout={motion ? LinearTransition.duration(SLOT_LAYOUT_MS) : undefined}
        entering={motion && freshRow ? FadeIn.duration(ROW_IN_MS).delay(ROW_IN_DELAY_MS) : undefined}
        exiting={motion ? (isRow ? FadeOutUp.duration(ROWS_OUT_MS) : FadeOut.duration(CARD_OUT_MS)) : undefined}
      >
        {content}
      </Animated.View>
    );
  };

  const taskSlots = celebration.showDayCard
    ? [
        slot(
          "day-card",
          null,
          <DayDoneCard backTomorrow={view.backTomorrow} chips={view.chips} celebrate={celebration.celebrateDay} />,
        ),
      ]
    : [reviewSlot(), notesSlot(), briefSlot()].filter((entry) => entry !== null);

  function reviewSlot() {
    const review = tasks.review;
    if (review === null) return null;
    if (review.status === "done") {
      // With cards the daily cap held back, the row offers them; otherwise it says when cards next come due.
      const waiting = review.waiting > 0;
      const nextLine = review.next ? `next ${review.next}` : null;
      return slot(
        "review-done",
        "review",
        <DoneRow
          testID="today-review-done"
          title={`${cardsWord(review.reviewed)} reviewed`}
          detail={waiting ? `${review.waiting} more waiting` : nextLine}
          link={waiting ? "Keep going ›" : "More ›"}
          onPress={() =>
            waiting
              ? router.push({ pathname: "/review/session", params: { mode: "more" } })
              : router.push("/(tabs)/review")
          }
          celebrate={celebration.isFresh("review")}
        />,
      );
    }
    return slot(
      "review-card",
      "review",
      <ReviewStartCard
        testID="today-review"
        count={review.due}
        headerDetail={review.status === "pending" ? `about ${review.minutes} min` : `${review.reviewed} of ${review.total} done`}
        progress={review.status === "inProgress" ? { reviewed: review.reviewed, total: review.total } : undefined}
        onPress={() => router.push({ pathname: "/review/session", params: { mode: "due" } })}
      />,
    );
  }

  function notesSlot() {
    const notes = tasks.notes;
    if (notes === null) return null;
    if (notes.status === "done") {
      const next = notes.next;
      return slot(
        "notes-done",
        "notes",
        <DoneRow
          testID="today-refresher-done"
          title={`${notesWord(notes.refreshed)} refreshed`}
          detail={next ? `next: ${next.title ?? next.url}` : null}
          onPress={next ? () => router.push({ pathname: "/source/[id]", params: { id: next.id } }) : undefined}
          celebrate={celebration.isFresh("notes")}
        />,
      );
    }
    return slot(
      "notes-card",
      "notes",
      <RefresherCard
        state={notes.refresher}
        onOpen={(id) => router.push({ pathname: "/source/[id]", params: { id } })}
        onSkip={(id) => {
          skipNote(db, id);
          haptic("light");
          requestSync();
        }}
      />,
    );
  }

  function briefSlot() {
    const brief = tasks.brief;
    if (brief === null) return null;
    if (brief.status === "done") {
      return slot(
        "brief-done",
        "brief",
        <DoneRow
          testID="today-brief-done"
          title="Brief read"
          detail={storyCountLabel(brief.stories)}
          link="Open ›"
          onPress={() => router.push("/brief")}
          celebrate={celebration.isFresh("brief")}
        />,
      );
    }
    return slot("brief-card", "brief", <BriefPreviewCard state={brief.brief} />);
  }

  return (
    <Screen title="Today" headerRight={dateLabel} onScroll={onScroll}>
      {problems.length > 0 ? <ProblemsBanner count={problems.length} onPress={() => setProblemsOpen(true)} /> : null}
      {offeredCards ? (
        <CardsWaitingBanner
          banner={offeredCards}
          onPress={() => {
            // Cleared at once, so a chat the owner abandons doesn't bring the banner back for that note.
            clearNoteCardsWaiting(db, offeredCards.sourceId);
            openChat(router, { kind: "source", id: offeredCards.sourceId, title: offeredCards.title }, MAKE_CARDS_MESSAGE, true);
          }}
        />
      ) : null}
      {sheets}
      <ProblemsSheet problems={problems} now={now} visible={problemsOpen && problems.length > 0} onClose={() => setProblemsOpen(false)} />

      {taskSlots.length > 0 ? <View style={{ gap: theme.spacing.lg }}>{taskSlots}</View> : null}

      {queued.length > 0 ? (
        <Animated.View layout={motion ? LinearTransition.duration(SLOT_LAYOUT_MS) : undefined}>
          <GroupedList
            title="Up next"
            prominentTitle
            right={
              <Pressable
                testID="today-see-all"
                onPress={() => router.push({
                    pathname: "/(tabs)/library",
                    params: { filter: "queued", at: String(Date.now()) },
                  })}
                hitSlop={8}
              >
                <Text variant="secondary" tone="ink2">
                  {`See all ${queued.length} ›`}
                </Text>
              </Pressable>
            }
          >
            <QueueList
              entries={queued}
              limit={upNextLimit}
              rowActions={rowActions}
              testIDPrefix="up-next-row"
              renderRow={(entry, index) =>
                entry.kind === "source" ? (
                  <SourceRow source={entry.source} testID={`up-next-${index}`} />
                ) : (
                  <QueuedPrimerRow source={entry.source} testID={`up-next-${index}`} />
                )
              }
            />
            {moreQueued > 0 ? (
              <Pressable
                testID="today-show-more"
                accessibilityRole="button"
                onPress={showMore}
                style={{ paddingVertical: theme.spacing.md, alignItems: "center" }}
              >
                <Text variant="secondary" tone="ink2">
                  {`Show ${Math.min(moreQueued, UP_NEXT_PAGE)} more`}
                </Text>
              </Pressable>
            ) : null}
          </GroupedList>
        </Animated.View>
      ) : null}

      {isEmpty && firstSyncPending ? (
        <Text testID="today-syncing" tone="ink2">
          Syncing your library…
        </Text>
      ) : null}
      {isEmpty && !offeredCards && !firstSyncPending ? (
        <Text testID="today-empty" tone="ink2">
          Nothing waiting. Add a link with ＋ in Library, or share one to Archie.
        </Text>
      ) : null}
    </Screen>
  );
}

/** A slim banner at the top of Today for items whose cards were saved for later; tapping it opens the oldest one's chat. */
function CardsWaitingBanner({ banner, onPress }: { banner: WaitingBanner; onPress: () => void }) {
  const theme = useTheme();
  const subject = waitingSubject(banner);

  return (
    <Tappable testID="today-cards-waiting" accessibilityRole="button" onPress={onPress}>
      <Card style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md, paddingVertical: theme.spacing.md }}>
        <Text style={{ flex: 1 }} numberOfLines={1}>
          Cards waiting for <Text variant="headline">{subject}</Text>
        </Text>
        <Text variant="headline">Finish ›</Text>
      </Card>
    </Tappable>
  );
}
