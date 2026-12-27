import { useRef, useState } from "react";

import { appendTranscript } from "./sessionFlow";
import { useRecorder } from "./useRecorder";

export const NOTHING_HEARD_MESSAGE = "Didn't hear anything. Try again.";

type AnswerDraftArgs = {
  cardId: string;
  sessionKey: string | null;
  onSubmit: (answer: string) => void;
  onError: (message: string) => void;
};

/**
 * The answer being typed or dictated for one card. Sent mid-dictation, it waits for the transcript so the spoken
 * words go with it; `sending` is true meanwhile.
 */
export function useAnswerDraft({ cardId, sessionKey, onSubmit, onError }: AnswerDraftArgs) {
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  // Refs beside the state, because a transcript or a second press can land before the next render.
  const answerRef = useRef("");
  const sendingRef = useRef(false);

  const recorder = useRecorder({
    cardId,
    sessionKey,
    onText: (text) => {
      const heard = appendTranscript(answerRef.current, text);
      changeAnswer(heard);
      if (!sendingRef.current) return;
      moveToSending(false);
      // Submitting an empty answer reveals the card's, which isn't what sending a silent recording asked for.
      if (heard.trim() === "") onError(NOTHING_HEARD_MESSAGE);
      else onSubmit(heard);
    },
    // Nothing is sent without the spoken words: what was typed stays in the box to finish, or to send as it is.
    onError: (message) => {
      moveToSending(false);
      onError(message);
    },
  });

  function changeAnswer(text: string): void {
    answerRef.current = text;
    setAnswer(text);
  }

  function moveToSending(next: boolean): void {
    sendingRef.current = next;
    setSending(next);
  }

  function send(): void {
    if (recorder.finish()) moveToSending(true);
    else onSubmit(answerRef.current);
  }

  // Calls off a send that was waiting for the words, too: what was typed stays in the box.
  function cancelMic(): void {
    recorder.cancel();
    moveToSending(false);
  }

  return { answer, changeAnswer, send, sending, micStatus: recorder.status, toggleMic: recorder.toggle, cancelMic };
}
