import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  View,
  type TextInputInstance,
} from "react-native";

import { useSession } from "@/auth/session";
import { appendTranscript } from "@/review/sessionFlow";
import { useRecorder } from "@/review/useRecorder";
import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";
import { CancelDictationButton, MicButton, SendButton } from "@/ui/InputTools";

type ComposerProps = {
  placeholder: string;
  disabled: boolean;
  disabledLabel?: string;
  /** Keeps the field editable but blocks sending (an answer is still streaming). */
  sendDisabled?: boolean;
  onSend: (text: string) => void;
  // "bar": a one-line field beside its buttons, under a chat. "hero": the Ask tab's large white card, buttons inside it.
  variant?: "bar" | "hero";
};

// About four lines of body text before the hero box grows, and where it stops growing and scrolls (short enough to leave the heading and buttons above the keyboard on a 4.7" iPhone).
const HERO_MIN_HEIGHT = 72;
const HERO_MAX_HEIGHT = 120;

/** The question box: a field, the mic that dictates into it, and send. Offline it says why it is gone. */
export function Composer({
  placeholder,
  disabled,
  disabledLabel,
  sendDisabled = false,
  onSend,
  variant = "bar",
}: ComposerProps) {
  const theme = useTheme();
  const input = useRef<TextInputInstance>(null);
  const [text, setText] = useState("");
  // The field's key: each send swaps in a fresh, empty field instead of emptying the old one. iOS first lays out an
  // emptied field at its old height, and since the keyboard closes at that same moment, the page kept that layout and
  // brought it back when the keyboard next opened: a blank band, as tall as the lines sent, beside the one-line box.
  const [sends, setSends] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const { sessionKey } = useSession();
  const recorder = useRecorder({
    cardId: null,
    sessionKey,
    onText: (spoken) => setText((typed) => appendTranscript(typed, spoken)),
    onError: setMicError,
  });
  // Tab screens stay mounted, so leaving the screen (or losing the connection, which hides the mic) is what ends a
  // dictation; otherwise it would keep recording out of sight. A ref, so the effects don't re-run every render.
  const cancelDictation = useRef(recorder.cancel);
  cancelDictation.current = recorder.cancel;
  useFocusEffect(useCallback(() => () => cancelDictation.current(), []));
  useEffect(() => {
    if (disabled) cancelDictation.current();
  }, [disabled]);
  const empty = text.trim() === "";
  // A message sent mid-recording would leave the transcript to land, unsent, in an empty box.
  const cantSend = empty || sendDisabled || recorder.status !== "idle";

  if (disabled) {
    return (
      <Text testID="ask-offline" tone="ink3">
        {disabledLabel}
      </Text>
    );
  }

  function send(): void {
    if (cantSend) return;
    onSend(text.trim());
    setText("");
    setSends((count) => count + 1);
    setMicError(null);
    // The keyboard goes away so the answer arriving above has the whole screen.
    Keyboard.dismiss();
  }

  function toggleMic(): void {
    setMicError(null);
    recorder.toggle();
  }

  const recording = recorder.status === "recording";
  const dictating = recorder.status !== "idle";
  const micNotice = micError ? (
    <Text testID="ask-mic-error" variant="secondary" tone="ink2">
      {micError}
    </Text>
  ) : null;

  if (variant === "hero") {
    // Half the gap between the buttons, so their hit areas meet without overlapping.
    const toolSlop = theme.spacing.md / 2;
    return (
      <View style={{ gap: theme.spacing.sm }}>
        {/* A tap anywhere in the box (around the text, beside the buttons) types into it rather than closing the keyboard. */}
        <Pressable accessible={false} onPress={() => input.current?.focus()}>
          <Card style={{ borderRadius: theme.radii.textBox, gap: theme.spacing.sm }}>
            <TextField
              key={sends}
              ref={input}
              testID="ask-composer-input"
              value={text}
              onChangeText={setText}
              placeholder={placeholder}
              multiline
              style={{
                minHeight: HERO_MIN_HEIGHT,
                maxHeight: HERO_MAX_HEIGHT,
                backgroundColor: "transparent",
                paddingHorizontal: 0,
                paddingTop: 0,
                paddingBottom: 0,
              }}
            />
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                gap: theme.spacing.md,
              }}
            >
              {/* At the far left, clear of the mic: the mic moves over when ↑ appears, and must not land under a tap
                  meant for ✕. */}
              {dictating ? (
                <View style={{ marginRight: "auto" }}>
                  <CancelDictationButton testID="ask-mic-cancel" onPress={recorder.cancel} hitSlop={toolSlop} />
                </View>
              ) : null}
              <MicButton
                testID="ask-mic"
                accessibilityLabel={recording ? "Stop dictating" : "Dictate"}
                status={recorder.status}
                onPress={toggleMic}
                primary={empty}
                hitSlop={toolSlop}
              />
              {empty ? null : (
                <SendButton
                  testID="ask-send"
                  accessibilityLabel="Send"
                  onPress={send}
                  disabled={cantSend}
                  hitSlop={toolSlop}
                />
              )}
            </View>
          </Card>
        </Pressable>
        {micNotice}
      </View>
    );
  }

  // Half the gap beside each button, so neighbouring hit areas meet without overlapping.
  const barToolSlop = { top: theme.spacing.sm, bottom: theme.spacing.md, left: theme.spacing.sm / 2, right: theme.spacing.sm / 2 };

  return (
    <View style={{ gap: theme.spacing.xs }}>
      {micNotice}
      <View
        style={{
          flexDirection: "row",
          alignItems: "flex-end",
          gap: theme.spacing.sm,
        }}
      >
        <TextField
          key={sends}
          testID="ask-composer-input"
          value={text}
          onChangeText={setText}
          placeholder={placeholder}
          multiline
          style={{ flex: 1, maxHeight: 140 }}
        />
        {dictating ? (
          <CancelDictationButton testID="ask-mic-cancel" onPress={recorder.cancel} hitSlop={barToolSlop} />
        ) : null}
        <MicButton
          testID="ask-mic"
          accessibilityLabel={recording ? "Stop dictating" : "Dictate"}
          status={recorder.status}
          onPress={toggleMic}
          primary={false}
          hitSlop={barToolSlop}
        />
        <SendButton
          testID="ask-send"
          accessibilityLabel="Send"
          onPress={send}
          disabled={cantSend}
          hitSlop={barToolSlop}
        />
      </View>
    </View>
  );
}
