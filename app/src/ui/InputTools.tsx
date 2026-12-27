import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, type PressableProps } from "react-native";

import type { RecorderStatus } from "@/review/useRecorder";
import { useTheme } from "@/theme/useTheme";

export const INPUT_TOOL_SIZE = 48;
const MIC_ICON_SIZE = 26;
const SEND_ICON_SIZE = 24;
const CANCEL_ICON_SIZE = 24;

type MicButtonProps = {
  testID: string;
  accessibilityLabel: string;
  status: RecorderStatus;
  onPress: () => void;
  // The dark button while the box is empty; quiet once there is something to send, so only one button is ever dark.
  primary: boolean;
  // The answer is already on its way: the mic steps back and leaves the spinner to send.
  dimmed?: boolean;
  hitSlop?: PressableProps["hitSlop"];
};

/** The round mic inside a text box: tap to dictate, tap again (red, with a stop square) to finish. */
export function MicButton({ testID, accessibilityLabel, status, onPress, primary, dimmed = false, hitSlop }: MicButtonProps) {
  const theme = useTheme();
  const recording = status === "recording";
  const dark = primary && status === "idle";

  return (
    <RoundButton
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      disabled={status === "transcribing"}
      hitSlop={hitSlop}
      color={recording ? theme.signals.missed : dark ? theme.colors.chrome : theme.colors.press}
      dimmed={dimmed}
    >
      {status === "transcribing" && !dimmed ? (
        <ActivityIndicator color={theme.colors.ink2} />
      ) : (
        <Ionicons
          name={recording ? "stop" : "mic-outline"}
          size={MIC_ICON_SIZE}
          color={recording ? "#FFFFFF" : dark ? theme.colors.onChrome : theme.colors.ink}
        />
      )}
    </RoundButton>
  );
}

type CancelDictationButtonProps = {
  testID: string;
  onPress: () => void;
  hitSlop?: PressableProps["hitSlop"];
};

/** The quiet round ✕ shown while dictating: throws the recording away and leaves the box as it was. */
export function CancelDictationButton({ testID, onPress, hitSlop }: CancelDictationButtonProps) {
  const theme = useTheme();

  return (
    <RoundButton
      testID={testID}
      accessibilityLabel="Cancel dictation"
      onPress={onPress}
      disabled={false}
      hitSlop={hitSlop}
      color={theme.colors.press}
      dimmed={false}
    >
      <Ionicons name="close" size={CANCEL_ICON_SIZE} color={theme.colors.ink} />
    </RoundButton>
  );
}

type SendButtonProps = {
  testID: string;
  accessibilityLabel: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  hitSlop?: PressableProps["hitSlop"];
};

/** The dark round ↑ inside a text box. */
export function SendButton({ testID, accessibilityLabel, onPress, disabled = false, busy = false, hitSlop }: SendButtonProps) {
  const theme = useTheme();

  return (
    <RoundButton
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      disabled={disabled}
      hitSlop={hitSlop}
      color={theme.colors.chrome}
      dimmed={disabled}
    >
      {busy ? (
        <ActivityIndicator color={theme.colors.onChrome} />
      ) : (
        <Ionicons name="arrow-up" size={SEND_ICON_SIZE} color={theme.colors.onChrome} />
      )}
    </RoundButton>
  );
}

type RoundButtonProps = {
  testID: string;
  accessibilityLabel: string;
  onPress: () => void;
  disabled: boolean;
  hitSlop: PressableProps["hitSlop"];
  color: string;
  dimmed: boolean;
  children: ReactNode;
};

function RoundButton({ color, dimmed, children, ...rest }: RoundButtonProps) {
  return (
    <Pressable
      {...rest}
      accessibilityRole="button"
      style={({ pressed }) => [styles.round, { backgroundColor: color, opacity: dimmed ? 0.4 : pressed ? 0.6 : 1 }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  round: {
    width: INPUT_TOOL_SIZE,
    height: INPUT_TOOL_SIZE,
    borderRadius: INPUT_TOOL_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
