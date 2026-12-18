import { useRouter } from "expo-router";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { allCorrectLine } from "@/review/goOver";
import { nextReviewSentence } from "@/review/sessionFlow";
import { type Tally } from "@/review/tally";
import { TallyBar } from "@/review/ui/TallyBar";
import { Button } from "@/theme/components/Button";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";

const CIRCLE_SIZE = 96;
const DOT_COUNT = 12;
const DOT_SIZE = 7;
// How far past the circle's edge the dots travel before they fade.
const BURST_REACH = 44;
const BURST_DELAY_MS = 120;
const BURST_MS = 650;

type AllCorrectViewProps = {
  tally: Tally;
  passes: number;
  next: { at: Date; count: number } | null;
  now: Date;
};

/** The end of a go-over run with nothing left missed or partly: a check that pops in, then only Back to Today. */
export function AllCorrectView({ tally, passes, next, now }: AllCorrectViewProps) {
  const theme = useTheme();
  const router = useRouter();
  const cards = allCorrectLine(tally.gotIt, passes);
  const line = next === null ? cards : `${cards} ${nextReviewSentence(next, now)}`;

  useEffect(() => haptic("success"), []);

  return (
    <View testID="review-all-correct" style={styles.root}>
      <View style={[styles.center, { gap: theme.spacing.lg }]}>
        <Burst />
        <Text variant="largeTitle">All correct.</Text>
        <Text testID="all-correct-summary" tone="ink2" style={{ textAlign: "center" }}>
          {line}
        </Text>
        <View style={{ alignSelf: "stretch" }}>
          <TallyBar tally={tally} />
        </View>
      </View>
      <Button testID="done-back-today" label="Back to Today" onPress={() => router.dismissTo("/(tabs)/today")} />
    </View>
  );
}

/** The green check: the circle springs in while a ring of small dots bursts outward and fades. */
function Burst() {
  const theme = useTheme();
  const scale = useSharedValue(0);
  const burst = useSharedValue(0);

  useEffect(() => {
    scale.value = withSpring(1, { damping: 9, stiffness: 160 });
    burst.value = withDelay(BURST_DELAY_MS, withTiming(1, { duration: BURST_MS, easing: Easing.out(Easing.cubic) }));
  }, [scale, burst]);

  const circleStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const colors = [theme.signals.gotIt, theme.signals.partly];
  const box = CIRCLE_SIZE + 2 * (BURST_REACH + DOT_SIZE);

  return (
    <View style={{ width: box, height: box, alignItems: "center", justifyContent: "center" }}>
      {Array.from({ length: DOT_COUNT }, (_, index) => (
        <BurstDot key={index} index={index} progress={burst} color={colors[index % colors.length]} />
      ))}
      <Animated.View
        style={[
          circleStyle,
          {
            width: CIRCLE_SIZE,
            height: CIRCLE_SIZE,
            borderRadius: CIRCLE_SIZE / 2,
            backgroundColor: theme.signals.gotIt,
            alignItems: "center",
            justifyContent: "center",
          },
        ]}
      >
        <Text variant="largeTitle" style={{ color: "#FFFFFF", fontSize: 46 }}>
          ✓
        </Text>
      </Animated.View>
    </View>
  );
}

function BurstDot({
  index,
  progress,
  color,
}: {
  index: number;
  progress: SharedValue<number>;
  color: string;
}) {
  const angle = (index / DOT_COUNT) * 2 * Math.PI;
  const start = CIRCLE_SIZE / 2 - DOT_SIZE;
  const style = useAnimatedStyle(() => {
    const distance = start + progress.value * BURST_REACH;
    return {
      opacity: progress.value === 0 ? 0 : 1 - progress.value,
      transform: [{ translateX: Math.cos(angle) * distance }, { translateY: Math.sin(angle) * distance }],
    };
  });

  return (
    <Animated.View
      style={[
        style,
        { position: "absolute", width: DOT_SIZE, height: DOT_SIZE, borderRadius: DOT_SIZE / 2, backgroundColor: color },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "space-between" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
