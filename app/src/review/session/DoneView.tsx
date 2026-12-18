import { useRouter } from "expo-router";
import { useMemo } from "react";
import { View } from "react-native";

import { type ReviewData } from "@/review/eligibility";
import { goOverSummaryLine, goOverTitle, type StillWrong } from "@/review/goOver";
import { doneSummaryLine, elapsedMinutes } from "@/review/sessionFlow";
import { aheadSummary, minutesFor, moreWaiting, nextReview } from "@/review/summary";
import { gradedCount, type Tally } from "@/review/tally";
import type { CardRow } from "@/review/types";
import { CountTag } from "@/review/ui/CountTag";
import { KeepGoing } from "@/review/ui/KeepGoing";
import { TallyBar } from "@/review/ui/TallyBar";
import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { GroupedList } from "@/ui/GroupedList";

const DOT_SIZE = 8;

export type WorthAnotherLook = StillWrong & { card: CardRow };
// The go-over pass that just ended: how many cards it showed, how many it turned correct, and when it began.
export type FinishedPass = { wentOver: number; turned: number; startedAt: Date };

type DoneViewProps = {
  tally: Tally;
  startedAt: Date;
  data: ReviewData;
  dailyLimit: number | null;
  worth: WorthAnotherLook[];
  pass: FinishedPass | null;
  onGoOver: () => void;
};

/**
 * The end of a session (mock 03): how it went in one bar, the cards still missed or partly with Go over these, then
 * back to Today or more practice. After a go-over pass it says what that pass turned correct.
 */
export function DoneView({ tally, startedAt, data, dailyLimit, worth, pass, onGoOver }: DoneViewProps) {
  const theme = useTheme();
  const router = useRouter();
  // Fixed when the view first shows, so the minutes don't tick up while it stays open.
  const finishedAt = useMemo(() => new Date(), []);
  const summary =
    pass === null
      ? doneSummaryLine(
          gradedCount(tally),
          elapsedMinutes(startedAt, finishedAt),
          nextReview(data, finishedAt),
          finishedAt,
        )
      : goOverSummaryLine(pass.wentOver, elapsedMinutes(pass.startedAt, finishedAt), worth.length);
  const ahead = aheadSummary(data, finishedAt);
  const waiting = moreWaiting(data, finishedAt, dailyLimit);
  // A Keep going session takes up to a day's limit of the waiting cards.
  const moreMinutes = minutesFor(Math.min(waiting, dailyLimit ?? waiting));

  return (
    <View testID="review-done" style={{ gap: theme.spacing.section }}>
      <View style={{ gap: theme.spacing.lg, paddingHorizontal: theme.spacing.gutterText - theme.spacing.gutterCards }}>
        <View style={{ gap: theme.spacing.sm }}>
          <Text testID="done-title" variant="largeTitle">
            {pass === null ? "Done." : goOverTitle(pass.turned)}
          </Text>
          <Text testID="done-summary" tone="ink2">
            {summary}
          </Text>
        </View>
        <TallyBar tally={tally} />
      </View>
      {worth.length > 0 ? <WorthList worth={worth} /> : null}
      <View style={{ gap: theme.spacing.sm }}>
        {worth.length > 0 ? (
          <Button testID="done-go-over" label={`Go over these ${worth.length}`} onPress={onGoOver} />
        ) : null}
        <Button
          testID="done-back-today"
          label="Back to Today"
          variant={worth.length > 0 ? "secondary" : "primary"}
          onPress={() => router.dismissTo("/(tabs)/today")}
        />
      </View>
      <KeepGoing
        waiting={waiting}
        moreMinutes={moreMinutes}
        onMore={() => router.replace({ pathname: "/review/session", params: { mode: "more" } })}
        aheadCount={ahead.count}
        aheadBy={ahead.by}
        onAhead={() => router.replace({ pathname: "/review/session", params: { mode: "ahead" } })}
        // Topics now live on the Review tab's browse list.
        onTopic={() =>
          router.dismissTo({ pathname: "/(tabs)/review", params: { browse: "topics", at: String(Date.now()) } })
        }
      />
    </View>
  );
}

/** "Worth another look": each card still missed or partly, with a dot and a tag in its grade's colour. */
function WorthList({ worth }: { worth: WorthAnotherLook[] }) {
  const theme = useTheme();
  return (
    <GroupedList testID="done-worth" title="Worth another look">
      {worth.map((entry, index) => {
        const color = theme.signals[entry.grade];
        return (
          <View
            key={entry.cardId}
            testID={`done-worth-row-${index}`}
            style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md, paddingVertical: theme.spacing.md }}
          >
            <View style={{ width: DOT_SIZE, height: DOT_SIZE, borderRadius: DOT_SIZE / 2, backgroundColor: color }} />
            <Text style={{ flex: 1, fontSize: 14 }}>{entry.card.question}</Text>
            <CountTag label={entry.grade} signal={entry.grade} />
          </View>
        );
      })}
    </GroupedList>
  );
}
