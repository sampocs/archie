import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Pressable, View, type TextInputInstance } from "react-native";

import { useSession } from "@/auth/session";
import { appendTranscript } from "@/review/sessionFlow";
import { useRecorder } from "@/review/useRecorder";
import { Text } from "@/theme/components/Text";
import { TextField } from "@/theme/components/TextField";
import { useTheme } from "@/theme/useTheme";

type ComposerProps = {
  placeholder: string;
  disabled: boolean;
  disabledLabel?: string;
  /** Keeps the field editable but blocks sending (an answer is still streaming). */
  sendDisabled?: boolean;
  onSend: (text: string, web: boolean) => void;
  initialWeb?: boolean;
  // "bar": a one-line field beside its buttons, under a chat. "hero": the Ask tab's large box, buttons inside it.
  variant?: "bar" | "hero";
};

const ICON_SIZE = 30;
// About four lines of body text before the hero box grows, and where it stops growing and scrolls (short enough to leave the heading and buttons above the keyboard on a 4.7" iPhone).
const HERO_MIN_HEIGHT = 96;
const HERO_MAX_HEIGHT = 160;

/** The question box: a field, the mic, the globe that forces a web search, and send. Offline it says why it is gone. */
export function Composer({
  placeholder,
  disabled,
  disabledLabel,
  sendDisabled = false,
  onSend,
  initialWeb = false,
  variant = "bar",
}: ComposerProps) {
  const theme = useTheme();
  const input = useRef<TextInputInstance>(null);
  const [text, setText] = useState("");
  const [web, setWeb] = useState(initialWeb);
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
    onSend(text.trim(), web);
    setText("");
    setMicError(null);
    setWeb(false);
    // The keyboard goes away so the answer arriving above has the whole screen.
    Keyboard.dismiss();
  }

  function toggleMic(): void {
    setMicError(null);
    recorder.toggle();
  }

  const recording = recorder.status === "recording";
  const buttons = (
    <>
      <Pressable
        testID="ask-mic"
        accessibilityLabel={recording ? "Stop dictating" : "Dictate"}
        accessibilityRole="button"
        onPress={toggleMic}
        disabled={recorder.status === "transcribing"}
        hitSlop={8}
        style={variant === "bar" ? { paddingBottom: 10 } : null}
      >
        {recorder.status === "transcribing" ? (
          <View style={{ width: ICON_SIZE, height: ICON_SIZE, alignItems: "center", justifyContent: "center" }}>
            <ActivityIndicator color={theme.colors.ink3} />
          </View>
        ) : (
          <Ionicons
            name={recording ? "stop-circle" : "mic-outline"}
            size={ICON_SIZE}
            color={recording ? theme.signals.missed : theme.colors.ink3}
          />
        )}
      </Pressable>
      <Pressable
        testID="ask-web-toggle"
        accessibilityLabel="Search the web"
        accessibilityRole="button"
        accessibilityState={{ selected: web }}
        onPress={() => setWeb((current) => !current)}
        hitSlop={8}
        style={variant === "bar" ? { paddingBottom: 10 } : null}
      >
        <Ionicons
          name={web ? "globe" : "globe-outline"}
          size={ICON_SIZE}
          color={web ? theme.colors.chrome : theme.colors.ink3}
        />
      </Pressable>
      <Pressable
        testID="ask-send"
        onPress={send}
        disabled={cantSend}
        hitSlop={8}
        style={variant === "bar" ? { paddingBottom: 10 } : null}
      >
        <Ionicons name="arrow-up-circle" size={ICON_SIZE} color={cantSend ? theme.colors.ink3 : theme.colors.chrome} />
      </Pressable>
    </>
  );
  const micNotice = micError ? (
    <Text testID="ask-mic-error" variant="secondary" tone="ink2">
      {micError}
    </Text>
  ) : null;

  if (variant === "hero") {
    return (
      <View style={{ gap: theme.spacing.sm }}>
        {/* A tap anywhere in the box (around the text, beside the buttons) types into it rather than closing the keyboard. */}
        <Pressable
          accessible={false}
          onPress={() => input.current?.focus()}
          style={{
            backgroundColor: theme.colors.press,
            borderRadius: theme.radii.card,
            paddingBottom: theme.spacing.md,
          }}
        >
          <TextField
            ref={input}
            testID="ask-composer-input"
            value={text}
            onChangeText={setText}
            placeholder={placeholder}
            multiline
            style={{ minHeight: HERO_MIN_HEIGHT, maxHeight: HERO_MAX_HEIGHT, backgroundColor: "transparent" }}
          />
          <View
            style={{
              flexDirection: "row",
              justifyContent: "flex-end",
              gap: theme.spacing.md,
              paddingHorizontal: theme.spacing.md,
            }}
          >
            {buttons}
          </View>
        </Pressable>
        {micNotice}
      </View>
    );
  }

  return (
    <View style={{ gap: theme.spacing.xs }}>
      {micNotice}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: theme.spacing.sm }}>
        <TextField
          testID="ask-composer-input"
          value={text}
          onChangeText={setText}
          placeholder={placeholder}
          multiline
          style={{ flex: 1, maxHeight: 140 }}
        />
        {buttons}
      </View>
    </View>
  );
}
