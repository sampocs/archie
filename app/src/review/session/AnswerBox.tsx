import { Ionicons } from "@expo/vector-icons";
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from "react-native";

import type { RecorderStatus } from "@/review/useRecorder";
import { Card } from "@/theme/components/Card";
import { useAllowFontScaling } from "@/theme/fontScaling";
import { Text } from "@/theme/components/Text";
import { textStyles } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";

// The grade endpoint takes up to 4000 characters.
const MAX_ANSWER_LENGTH = 4000;
const ROUND_BUTTON = 48;
const MIC_ICON_SIZE = 26;
const MIN_BOX_HEIGHT = 210;
// About six lines: past this the answer scrolls inside the box, so a long transcript can't push the box and its
// ↑ under the keyboard, where neither can be reached.
const MAX_INPUT_HEIGHT = 148;

type AnswerBoxProps = {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  // ↑ was pressed mid-dictation: the answer goes once its transcript lands.
  sending: boolean;
  onDrop: () => void;
  // Hidden offline: transcription needs the server.
  showMic: boolean;
  micStatus: RecorderStatus;
  onMic: () => void;
};

/** The white answer card: type or dictate, then ↑ (or "Show answer" with nothing typed or being said); Drop sits bottom-left. */
export function AnswerBox({ value, onChangeText, onSubmit, sending, onDrop, showMic, micStatus, onMic }: AnswerBoxProps) {
  const theme = useTheme();
  const allowFontScaling = useAllowFontScaling();
  // Words being dictated count as an answer, so ↑ sends them rather than offering "Show answer".
  const empty = value.trim() === "" && micStatus === "idle";
  // With the keyboard up, a tap that lands on no control only closes it, so a near miss on ↑ would need a second press.
  // The tools' hit areas therefore meet between the buttons and reach the text above and the card's edges.
  const betweenTools = theme.spacing.md / 2;
  const toolSlop = { top: theme.spacing.md, bottom: theme.spacing.lg, left: betweenTools, right: betweenTools };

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
        style={[textStyles.readingBody, styles.input, { color: theme.colors.ink }]}
      />
      <View style={styles.toolbar}>
        <Pressable
          testID="review-drop"
          accessibilityRole="button"
          onPress={onDrop}
          hitSlop={8}
          style={{
            backgroundColor: theme.colors.press,
            borderRadius: theme.radii.chipSmall,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: 7,
          }}
        >
          <Text variant="secondary" tone="ink2" style={{ fontFamily: textStyles.headline.fontFamily }}>
            Drop
          </Text>
        </Pressable>
        <View style={[styles.tools, { gap: theme.spacing.md }]}>
          {showMic ? (
            <Pressable
              testID="review-mic"
              accessibilityRole="button"
              accessibilityLabel={micStatus === "recording" ? "Stop recording" : "Record your answer"}
              onPress={onMic}
              disabled={micStatus === "transcribing"}
              hitSlop={toolSlop}
              style={({ pressed }) => [
                styles.round,
                {
                  backgroundColor: micStatus === "recording" ? theme.signals.missed : theme.colors.press,
                  opacity: sending ? 0.4 : pressed ? 0.6 : 1,
                },
              ]}
            >
              {micStatus === "transcribing" && !sending ? (
                <ActivityIndicator color={theme.colors.ink2} />
              ) : (
                <Ionicons
                  name={micStatus === "recording" ? "stop" : "mic-outline"}
                  size={MIC_ICON_SIZE}
                  color={micStatus === "recording" ? "#FFFFFF" : theme.colors.ink}
                />
              )}
            </Pressable>
          ) : null}
          <Pressable
            testID="review-submit"
            accessibilityRole="button"
            accessibilityLabel={empty ? "Show answer" : "Submit answer"}
            onPress={onSubmit}
            hitSlop={{ ...toolSlop, right: theme.spacing.lg }}
            style={({ pressed }) => [
              empty ? styles.pill : styles.round,
              {
                backgroundColor: theme.colors.chrome,
                paddingHorizontal: empty ? theme.spacing.lg : 0,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            {sending ? (
              <ActivityIndicator color={theme.colors.onChrome} />
            ) : (
              <Text variant="headline" tone="onChrome" style={{ fontSize: empty ? 15 : 22 }}>
                {empty ? "Show answer" : "↑"}
              </Text>
            )}
          </Pressable>
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  box: { minHeight: MIN_BOX_HEIGHT, justifyContent: "space-between" },
  input: { flexGrow: 1, minHeight: 108, maxHeight: MAX_INPUT_HEIGHT, textAlignVertical: "top", padding: 0 },
  toolbar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  tools: { flexDirection: "row", alignItems: "center" },
  round: {
    width: ROUND_BUTTON,
    height: ROUND_BUTTON,
    borderRadius: ROUND_BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  pill: { height: ROUND_BUTTON, borderRadius: ROUND_BUTTON / 2, alignItems: "center", justifyContent: "center" },
});
