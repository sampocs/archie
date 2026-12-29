import { type ReactNode, useEffect, useRef } from "react";
import { Animated, Pressable, StyleSheet, View } from "react-native";

import { detailLines } from "@/review/detail";
import type { ReviewGrade } from "@/review/types";
import { DetailBullets } from "@/review/ui/DetailBullets";
import { GRADE_SIGNALS, VerdictPill } from "@/review/ui/VerdictPill";
import { Card } from "@/theme/components/Card";
import { SelectableText } from "@/theme/components/SelectableText";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";

const PULSE_MS = 600;

type GradedCardProps = {
  answer: string;
  grade: ReviewGrade;
  missing: string;
  acceptedAnswer: string;
  acceptedDetail: string;
  // "I actually knew it" shows under Partly and Missed until it is used.
  canKnewIt: boolean;
  onKnewIt: () => void;
};

/** The answer box turned into the graded card (mock 01), with "I actually knew it" under it while it applies. */
export function GradedCard(props: GradedCardProps) {
  const theme = useTheme();
  const color = theme.signals[GRADE_SIGNALS[props.grade]];

  return (
    <View style={{ gap: theme.spacing.md }}>
      <ResultCard>
        <Labelled label="You said">
          <SelectableText testID="review-you-said" tone="ink2">
            {props.answer.trim()}
          </SelectableText>
        </Labelled>
        <VerdictPill grade={props.grade} />
        {props.grade !== "got_it" && props.missing !== "" ? (
          <View
            style={{
              backgroundColor: `${color}1A`,
              borderRadius: theme.radii.chip,
              paddingHorizontal: theme.spacing.md,
              paddingVertical: 10,
            }}
          >
            <SelectableText testID="review-missing">{props.missing}</SelectableText>
          </View>
        ) : null}
        <AcceptedAnswer answer={props.acceptedAnswer} detail={props.acceptedDetail} />
      </ResultCard>
      {props.canKnewIt ? (
        <View style={{ flexDirection: "row" }}>
          <ResultChip testID="review-knew-it" label="I actually knew it" onPress={props.onKnewIt} />
        </View>
      ) : null}
    </View>
  );
}

/** While the grader thinks: what you said, the answer, and a pulsing "Grading…". */
export function GradingCard({
  answer,
  acceptedAnswer,
  acceptedDetail,
}: {
  answer: string;
  acceptedAnswer: string;
  acceptedDetail: string;
}) {
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.35, duration: PULSE_MS, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: PULSE_MS, useNativeDriver: true }),
      ]),
    );
    pulse.start();
    return () => pulse.stop();
  }, [opacity]);

  return (
    <ResultCard>
      <Labelled label="You said">
        <SelectableText testID="review-you-said" tone="ink2">
          {answer.trim()}
        </SelectableText>
      </Labelled>
      <Animated.View style={{ opacity }}>
        <Text testID="review-grading" variant="monoLabel" tone="ink3">
          Grading…
        </Text>
      </Animated.View>
      <AcceptedAnswer answer={acceptedAnswer} detail={acceptedDetail} />
    </ResultCard>
  );
}

/** The white card a result sits in (the answer box's shape). */
export function ResultCard({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return <Card style={{ borderRadius: theme.radii.textBox, gap: theme.spacing.md }}>{children}</Card>;
}

/** A section label over its content ("YOU SAID", "ANSWER"). */
export function Labelled({ label, children }: { label: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.spacing.xs }}>
      <Text variant="kicker" tone="ink2">
        {label}
      </Text>
      {children}
    </View>
  );
}

/** The card's own answer; with detail it is set semibold and the detail lines follow under a hairline. */
export function AcceptedAnswer({ answer, detail }: { answer: string; detail: string }) {
  const theme = useTheme();
  const lines = detailLines(detail);
  if (lines.length === 0) {
    return (
      <Labelled label="Answer">
        <SelectableText testID="review-accepted-answer" variant="readingBody">
          {answer}
        </SelectableText>
      </Labelled>
    );
  }
  return (
    <Labelled label="Answer">
      <SelectableText testID="review-accepted-answer" variant="readingBody" style={{ fontFamily: fontFamily.semibold }}>
        {answer}
      </SelectableText>
      <View
        style={{
          height: StyleSheet.hairlineWidth,
          backgroundColor: theme.colors.line,
          marginVertical: theme.spacing.xs,
        }}
      />
      <DetailBullets testID="review-accepted-detail" lines={lines} tone="ink2" selectable />
    </Labelled>
  );
}

type ChipProps = { testID: string; label: string; onPress: () => void; disabled?: boolean; children?: ReactNode };

/** A small outlined follow-up under a result ("I actually knew it", "Edit card"). */
export function ResultChip({ testID, label, onPress, disabled = false, children }: ChipProps) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.sm,
        backgroundColor: pressed ? theme.colors.press : theme.colors.surface,
        borderColor: theme.colors.cardEdge,
        borderWidth: 1,
        borderRadius: theme.radii.chipSmall,
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.sm,
      })}
    >
      <Text variant="secondary" tone={disabled ? "ink3" : "ink2"}>
        {label}
      </Text>
      {children}
    </Pressable>
  );
}
