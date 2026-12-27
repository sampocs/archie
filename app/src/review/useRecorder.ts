import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { File } from "expo-file-system";
import { useEffect, useRef, useState } from "react";

import { apiUpload } from "@/api/client";

import { MAX_RECORDING_MS, TRANSCRIBE_TIMEOUT_MS } from "./constants";
import { uploadDurationMs } from "./sessionFlow";

export type RecorderStatus = "idle" | "recording" | "transcribing";

export const MIC_OFF_MESSAGE = "Microphone access is off in Settings.";
export const TRANSCRIBE_FAILED_MESSAGE = "Couldn't transcribe. Type it instead.";

type RecorderArgs = {
  // The card a review answer is for, which primes the transcription; null for a chat dictation.
  cardId: string | null;
  sessionKey: string | null;
  onText: (text: string) => void;
  onError: (message: string) => void;
};

/** The mic button: the first tap records, the next (or the 2-minute limit) stops and transcribes what was said. */
export function useRecorder({ cardId, sessionKey, onText, onError }: RecorderArgs) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [status, setStatus] = useState<RecorderStatus>("idle");

  // Refs so the auto-stop timer and the upload's late reply see current values; `mounted` drops a transcript that
  // arrives after the screen was left.
  const callbacks = useRef({ onText, onError });
  callbacks.current = { onText, onError };
  const statusRef = useRef<RecorderStatus>("idle");
  const startedAt = useRef(0);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const starting = useRef(false);
  // Bumped by `cancel`, so a recording it threw away can't still start or deliver a transcript.
  const take = useRef(0);
  const uploading = useRef<AbortController | null>(null);
  // The last recording being let go. A new one waits for it, or the old one's cleanup would switch recording off under it.
  const releasing = useRef<Promise<void>>(Promise.resolve());

  function moveTo(next: RecorderStatus): void {
    statusRef.current = next;
    if (mounted.current) setStatus(next);
  }

  // Leaving the screen mid-recording stops it; the recording is thrown away.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(stopTimer.current);
      if (statusRef.current === "recording") void recorder.stop().catch(() => {});
      void leaveRecordingMode();
    };
  }, [recorder]);

  // Back to playback routing, so other sounds don't come out of the earpiece. Best effort: nothing to tell the user.
  function leaveRecordingMode(): Promise<void> {
    return setAudioModeAsync({ allowsRecording: false }).catch(() => {});
  }

  // Settles once the microphone is free. Rejects if the recorder wouldn't stop.
  function release(): Promise<void> {
    const released = recorder.stop().finally(leaveRecordingMode);
    releasing.current = released.catch(() => {});
    return released;
  }

  async function start(): Promise<void> {
    // Read before the first wait, so a cancel at any point while starting up is seen.
    const startedTake = take.current;
    const permission = await AudioModule.requestRecordingPermissionsAsync();
    if (!permission.granted) {
      callbacks.current.onError(MIC_OFF_MESSAGE);
      return;
    }

    await releasing.current;
    if (take.current !== startedTake) return;
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    if (!mounted.current || take.current !== startedTake) {
      await leaveRecordingMode();
      return;
    }
    recorder.record();
    startedAt.current = Date.now();
    moveTo("recording");
    stopTimer.current = setTimeout(() => runStop(), MAX_RECORDING_MS);
  }

  async function stop(): Promise<void> {
    if (statusRef.current !== "recording") return;
    clearTimeout(stopTimer.current);
    moveTo("transcribing");
    const stoppedTake = take.current;

    await release();
    if (take.current !== stoppedTake) return;
    const text = await transcribe(recorder.uri, uploadDurationMs(Date.now() - startedAt.current));

    if (!mounted.current || take.current !== stoppedTake) return;
    moveTo("idle");
    if (text === null) callbacks.current.onError(TRANSCRIBE_FAILED_MESSAGE);
    else callbacks.current.onText(text);
  }

  async function transcribe(uri: string | null, durationMs: number): Promise<string | null> {
    if (uri === null) return null;
    const form = new FormData();
    if (cardId !== null) form.append("card_id", cardId);
    form.append("duration_ms", String(durationMs));
    // Expo's fetch only sends file parts it can read bytes from: a File, not React Native's { uri, name, type }.
    form.append("audio", new File(uri) as unknown as Blob);

    // An answer sent mid-dictation waits on this, so a stalled upload must end.
    const controller = new AbortController();
    uploading.current = controller;
    const timer = setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS);
    // Any failure (offline, a timeout, 413, 503, the provider) reads the same to the user: type it instead.
    const body = await apiUpload("/review/transcribe", { form, sessionKey, signal: controller.signal }).catch(
      () => null,
    );
    clearTimeout(timer);
    const text = (body as { text?: unknown } | null)?.text;
    return typeof text === "string" ? text : null;
  }

  // The auto-stop timer and the tap share this boundary: a recorder that fails to stop must not strand "transcribing".
  function runStop(): Promise<void> {
    const stoppedTake = take.current;
    return stop().catch(() => {
      if (take.current !== stoppedTake) return;
      moveTo("idle");
      if (mounted.current) callbacks.current.onError(TRANSCRIBE_FAILED_MESSAGE);
    });
  }

  function toggle(): void {
    if (statusRef.current === "transcribing" || starting.current) return;
    const recording = statusRef.current === "recording";
    // A second tap while the permission prompt is up must not start a second recording.
    starting.current = !recording;
    // A recorder that fails to start or stop leaves the box as it was; the user can still type.
    const action = recording
      ? runStop()
      : start()
          .catch(() => {
            moveTo("idle");
            if (mounted.current) callbacks.current.onError(TRANSCRIBE_FAILED_MESSAGE);
          })
          .finally(() => {
            starting.current = false;
          });
    void action;
  }

  /**
   * Stop a recording so its words can be used. True when a transcript is on its way: `onText` or `onError` follows.
   * False when there is none to wait for; a recording still starting up is called off.
   */
  function finish(): boolean {
    if (statusRef.current === "idle") {
      cancel();
      return false;
    }
    if (statusRef.current === "recording") void runStop();
    return true;
  }

  /** Stop and throw away whatever is under way: a recording, or a transcript still on its way. */
  function cancel(): void {
    take.current += 1;
    uploading.current?.abort();
    clearTimeout(stopTimer.current);
    if (statusRef.current === "recording") void release().catch(() => {});
    moveTo("idle");
  }

  return { status, toggle, finish, cancel };
}
