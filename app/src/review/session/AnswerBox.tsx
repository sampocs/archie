import { Pressable, StyleSheet, TextInput, View } from "react-native";

import type { RecorderStatus } from "@/review/useRecorder";
import { Card } from "@/theme/components/Card";
import { useAllowFontScaling } from "@/theme/fontScaling";
import { Text } from "@/theme/components/Text";
import { textStyles } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { CancelDictationButton, INPUT_TOOL_SIZE, MicButton, SendButton } from "@/ui/InputTools";

// The grade endpoint takes up to 4000 characters.
const MAX_ANSWER_LENGTH = 4000;
const MIN_BOX_HEIGHT = 210;
// About seven lines: past this the answer scrolls inside the box, so a long transcript can't push the box and its
// ↑ under the keyboard, where neither can be reached.
const MAX_INPUT_HEIGHT = 148;

type AnswerBoxProps = {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  // ↑ was pressed mid-dictation: the answer goes once its transcript lands.
  sending: boolean;
  // Hidden offline: transcription needs the server.
  showMic: boolean;
  micStatus: RecorderStatus;
  onMic: () => void;
  onCancelMic: () => void;
};

/**
 * The white answer card: type or dictate, then ↑. With nothing typed or being said the mic is the dark button and
 * "Show answer" sits quietly bottom-left; an answer swaps both for ↑.
 */
export function AnswerBox({ value, onChangeText, onSubmit, sending, showMic, micStatus, onMic, onCancelMic }: AnswerBoxProps) {
  const theme = useTheme();
  const allowFontScaling = useAllowFontScaling();
  // Words being dictated count as an answer, so ↑ sends them rather than offering "Show answer".
  const untyped = value.trim() === "";
  const empty = untyped && micStatus === "idle";
  // With the keyboard up, a tap that lands on no control only closes it, so a near miss on ↑ would need a second press.
  // The tools' hit areas therefore meet between the buttons and reach the text above and the card's edges.
  const betweenTools = theme.spacing.md / 2;
  const toolSlop = { top: theme.spacing.md, bottom: theme.spacing.lg, left: betweenTools, right: betweenTools };
  const lastToolSlop = { ...toolSlop, right: theme.spacing.lg };

  return (
    <Card style={[styles.box, { borderRadius: theme.radii.textBox, gap: theme.spacing.md }]}>
      <TextInput
        testID="review-answer-input"
        multiline
        allowFontScaling={allowFontScaling}
        value={value}
        onChangeText={onChangeText}
        maxLength={MAX_ANSWER_LENGTH}
        placeholder="Type or say your answer"
        placeholderTextColor={theme.colors.ink3}
        style={[styles.input, { color: theme.colors.ink }]}
      />
      <View style={styles.toolbar}>
        {empty ? (
          <Pressable
            testID="review-submit"
            accessibilityRole="button"
            onPress={onSubmit}
            hitSlop={{ ...toolSlop, left: theme.spacing.lg, right: theme.spacing.lg }}
            style={({ pressed }) => [styles.showAnswer, { opacity: pressed ? 0.4 : 1 }]}
          >
            <Text variant="headline" tone="ink2" style={{ fontSize: 15 }}>
              Show answer
            </Text>
          </Pressable>
        ) : null}
        <View style={[styles.tools, { gap: theme.spacing.md }]}>
          {micStatus === "idle" ? null : (
            <CancelDictationButton testID="review-mic-cancel" onPress={onCancelMic} hitSlop={toolSlop} />
          )}
          {/* A dictation started from an empty box keeps the mic at the right edge, with ↑ to its left: ↑ in the mic's
              place would turn the tap meant to stop recording into a send. */}
          <View style={[styles.pair, { flexDirection: untyped ? "row-reverse" : "row", gap: theme.spacing.md }]}>
            {showMic ? (
              <MicButton
                testID="review-mic"
                accessibilityLabel={micStatus === "recording" ? "Stop recording" : "Record your answer"}
                status={micStatus}
                onPress={onMic}
                primary={empty}
                dimmed={sending}
                hitSlop={untyped ? lastToolSlop : toolSlop}
              />
            ) : null}
            {empty ? null : (
              <SendButton
                testID="review-submit"
                accessibilityLabel="Submit answer"
                onPress={onSubmit}
                busy={sending}
                hitSlop={untyped ? toolSlop : lastToolSlop}
              />
            )}
          </View>
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  box: { minHeight: MIN_BOX_HEIGHT, justifyContent: "space-between" },
  input: {
    // No lineHeight: iOS sets the text at the bottom of a taller line but draws the cursor from its top, so the cursor
    // would sit higher than the words.
    fontFamily: textStyles.readingBody.fontFamily,
    fontSize: textStyles.readingBody.fontSize,
    flexGrow: 1,
    minHeight: 108,
    maxHeight: MAX_INPUT_HEIGHT,
    textAlignVertical: "top",
    padding: 0,
  },
  toolbar: { flexDirection: "row", alignItems: "center" },
  tools: { flexDirection: "row", alignItems: "center", marginLeft: "auto" },
  pair: { alignItems: "center" },
  showAnswer: { height: INPUT_TOOL_SIZE, justifyContent: "center" },
});
