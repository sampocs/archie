import { act, createElement } from "react";
import { createRoot } from "test-renderer";

import { apiUpload } from "@/api/client";

import { TRANSCRIBE_TIMEOUT_MS } from "./constants";
import { NOTHING_HEARD_MESSAGE, useAnswerDraft } from "./useAnswerDraft";
import { TRANSCRIBE_FAILED_MESSAGE } from "./useRecorder";

jest.mock("@/api/client", () => ({ apiUpload: jest.fn() }));
jest.mock("expo-file-system", () => ({ File: class {} }));
const mockRecord = jest.fn();
const mockStop = jest.fn(async () => {});
const mockAudioMode = jest.fn(async (_mode: { allowsRecording: boolean }) => {});
const mockPermission = jest.fn(async () => ({ granted: true }));
jest.mock("expo-audio", () => {
  const recorder = {
    uri: "file:///answer.m4a",
    prepareToRecordAsync: async () => {},
    record: () => mockRecord(),
    stop: () => mockStop(),
  };
  return {
    AudioModule: { requestRecordingPermissionsAsync: () => mockPermission() },
    RecordingPresets: {},
    setAudioModeAsync: (mode: { allowsRecording: boolean }) => mockAudioMode(mode),
    useAudioRecorder: () => recorder,
  };
});

const upload = jest.mocked(apiUpload);

async function openDraft() {
  const submitted: string[] = [];
  const errors: string[] = [];
  const latest = {} as { draft: ReturnType<typeof useAnswerDraft> };
  function Harness() {
    latest.draft = useAnswerDraft({
      cardId: "card",
      sessionKey: null,
      onSubmit: (answer) => submitted.push(answer),
      onError: (message) => errors.push(message),
    });
    return null;
  }

  const root = createRoot();
  await act(async () => root.render(createElement(Harness)));
  const press = (action: (draft: ReturnType<typeof useAnswerDraft>) => void) => act(async () => action(latest.draft));
  return { latest, submitted, errors, press, close: () => act(async () => root.unmount()) };
}

// Holds the transcript back until the test lets it land.
function pendingTranscript() {
  let land: (body: unknown) => void = () => {};
  upload.mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
  return (text: string) => act(async () => land({ text }));
}

describe("sending an answer", () => {
  it("while recording, stops and sends the typed and spoken words together", async () => {
    const land = pendingTranscript();
    const { latest, submitted, press, close } = await openDraft();
    await press((draft) => draft.changeAnswer("inflation"));
    await press((draft) => draft.toggleMic());
    expect(latest.draft.micStatus).toBe("recording");

    await press((draft) => draft.send());
    expect(submitted).toEqual([]);
    expect(latest.draft.sending).toBe(true);

    await land("it spirals");
    expect(submitted).toEqual(["inflation it spirals"]);
    await close();
  });

  it("while transcribing, waits for the words; pressed twice, it still sends once", async () => {
    const land = pendingTranscript();
    const { latest, submitted, press, close } = await openDraft();
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.toggleMic());
    expect(latest.draft.micStatus).toBe("transcribing");

    await press((draft) => draft.send());
    await press((draft) => draft.send());
    expect(submitted).toEqual([]);

    await land("it spirals");
    expect(submitted).toEqual(["it spirals"]);
    await close();
  });

  it("sends nothing when the transcript fails, and keeps what was typed", async () => {
    upload.mockRejectedValueOnce(new Error("offline"));
    const { latest, submitted, errors, press, close } = await openDraft();
    await press((draft) => draft.changeAnswer("inflation"));
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.send());

    expect(submitted).toEqual([]);
    expect(errors).toEqual([TRANSCRIBE_FAILED_MESSAGE]);
    expect(latest.draft).toMatchObject({ answer: "inflation", sending: false, micStatus: "idle" });

    await press((draft) => draft.send());
    expect(submitted).toEqual(["inflation"]);
    await close();
  });

  it("doesn't reveal the card's answer when a silent recording is sent", async () => {
    upload.mockResolvedValueOnce({ text: " " });
    const { submitted, errors, press, close } = await openDraft();
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.send());

    expect(submitted).toEqual([]);
    expect(errors).toEqual([NOTHING_HEARD_MESSAGE]);
    await close();
  });

  it("gives up on a stalled upload, so the answer can be sent as typed", async () => {
    jest.useFakeTimers();
    upload.mockImplementationOnce(
      (_path, { signal }) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error()))),
    );
    const { latest, submitted, errors, press, close } = await openDraft();
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.send());
    expect(latest.draft.sending).toBe(true);

    await act(async () => jest.advanceTimersByTime(TRANSCRIBE_TIMEOUT_MS));
    expect(latest.draft.sending).toBe(false);
    expect(errors).toEqual([TRANSCRIBE_FAILED_MESSAGE]);
    expect(submitted).toEqual([]);
    await close();
    jest.useRealTimers();
  });

  it("while the mic is still starting, sends at once and never starts recording", async () => {
    mockRecord.mockClear();
    let allow: (permission: { granted: boolean }) => void = () => {};
    mockPermission.mockReturnValueOnce(new Promise((resolve) => (allow = resolve)));
    const { latest, submitted, press, close } = await openDraft();
    await press((draft) => draft.changeAnswer("inflation"));
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.send());
    expect(submitted).toEqual(["inflation"]);

    await act(async () => allow({ granted: true }));
    expect(mockRecord).not.toHaveBeenCalled();
    expect(latest.draft.micStatus).toBe("idle");
    await close();
  });

  it("a transcript nobody sent only fills the box", async () => {
    upload.mockResolvedValueOnce({ text: "it spirals" });
    const { latest, submitted, press, close } = await openDraft();
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.toggleMic());

    expect(latest.draft.answer).toBe("it spirals");
    expect(submitted).toEqual([]);
    await close();
  });
});

describe("cancelling a dictation", () => {
  it("while recording, uploads nothing and keeps what was typed", async () => {
    upload.mockClear();
    const { latest, submitted, errors, press, close } = await openDraft();
    await press((draft) => draft.changeAnswer("inflation"));
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.cancelMic());

    expect(latest.draft).toMatchObject({ answer: "inflation", micStatus: "idle" });
    expect(upload).not.toHaveBeenCalled();
    expect(submitted).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });

  it("while a send waits for the transcript, calls off the send and drops the words", async () => {
    const land = pendingTranscript();
    const { latest, submitted, press, close } = await openDraft();
    await press((draft) => draft.changeAnswer("inflation"));
    await press((draft) => draft.toggleMic());
    await press((draft) => draft.send());
    await press((draft) => draft.cancelMic());
    expect(latest.draft).toMatchObject({ sending: false, micStatus: "idle" });
    expect(upload.mock.lastCall?.[1].signal?.aborted).toBe(true);

    await land("it spirals");
    expect(latest.draft.answer).toBe("inflation");
    expect(submitted).toEqual([]);
    await close();
  });

  it("then dictating again at once waits for the first recording to let go of the microphone", async () => {
    let stopped: () => void = () => {};
    mockStop.mockReturnValueOnce(new Promise<void>((resolve) => (stopped = resolve)));
    const { latest, press, close } = await openDraft();
    await press((draft) => draft.toggleMic());
    mockRecord.mockClear();
    await press((draft) => draft.cancelMic());
    await press((draft) => draft.toggleMic());
    expect(mockRecord).not.toHaveBeenCalled();

    await act(async () => stopped());
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockAudioMode.mock.lastCall?.[0].allowsRecording).toBe(true);
    expect(latest.draft.micStatus).toBe("recording");
    await close();
  });
});
