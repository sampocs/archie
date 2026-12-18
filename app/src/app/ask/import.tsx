import { randomUUID } from "expo-crypto";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { importClaudeChat } from "@/ask/api";
import { ClaudeChatReader, type ReadFailure } from "@/ask/ClaudeChatReader";
import { ClaudeImportIllustration } from "@/ask/ClaudeImportHero";
import type { ImportedChat } from "@/ask/claudeShare";
import { ThinkingRow } from "@/ask/ThinkingRow";
import { useChat } from "@/ask/useChats";
import { ClientError, UnauthorizedError } from "@/api/client";
import { useSession } from "@/auth/session";
import { requestSync } from "@/sync/useSync";
import { Button } from "@/theme/components/Button";
import { Screen } from "@/theme/components/Screen";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";

type Phase = { name: "reading" } | { name: "saving" } | { name: "opening" } | { name: "failed"; message: string };

// The pull that brings the new chat usually lands in a second; past this the chat opens anyway and fills in.
const OPEN_ANYWAY_MS = 8_000;

const FAILURE_MESSAGES: Record<ReadFailure, string> = {
  unshared: "This chat isn't shared any more. Share it again in Claude and send the new link.",
  unreadable: "Archie couldn't read this chat. It may have nothing answered yet.",
  unreachable: "Couldn't reach Claude. Check your connection and try again.",
};

/**
 * Target of `archie://ask/import?share=<id>` (from the share sheet or Add): reads a chat shared from Claude, saves it
 * as an Ask chat and opens it, so cards are made from it as from any chat. With no session the root layout shows
 * sign-in instead of this route.
 */
export default function ImportClaudeChatScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { share } = useLocalSearchParams<{ share: string }>();
  const { sessionKey } = useSession();
  const [phase, setPhase] = useState<Phase>({ name: "reading" });
  // A new id per attempt: a retry after a lost answer must not hit the id the server may already hold.
  const [attempt, setAttempt] = useState(() => ({ key: 0, conversationId: randomUUID() }));
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const { messages } = useChat(attempt.conversationId);

  const openChat = useRef(false);
  useEffect(() => {
    if (phase.name !== "opening" || openChat.current) return;
    const open = () => {
      if (openChat.current) return;
      openChat.current = true;
      router.replace(`/ask/${attempt.conversationId}`);
    };
    if (messages.length > 0) {
      open();
      return;
    }
    const timer = setTimeout(open, OPEN_ANYWAY_MS);
    return () => clearTimeout(timer);
  }, [phase.name, messages.length, attempt.conversationId, router]);

  async function save(chat: ImportedChat): Promise<void> {
    if (!sessionKey) {
      setPhase({ name: "failed", message: saveFailureMessage(new UnauthorizedError("no session")) });
      return;
    }
    setPhase({ name: "saving" });
    try {
      await importClaudeChat({ conversationId: attempt.conversationId, chat, sessionKey });
    } catch (error) {
      setPhase({ name: "failed", message: saveFailureMessage(error) });
      return;
    }
    haptic("success");
    requestSync();
    setPhase({ name: "opening" });
  }

  function retry(): void {
    setStartedAt(Date.now());
    setAttempt((current) => ({ key: current.key + 1, conversationId: randomUUID() }));
    setPhase({ name: "reading" });
  }

  const label = phase.name === "reading" ? "Reading the chat from Claude…" : "Saving it to Ask…";
  return (
    <Screen title="Import chat" onBack={() => router.replace("/(tabs)/ask")}>
      {share && phase.name === "reading" ? (
        <ClaudeChatReader
          key={attempt.key}
          shareId={share}
          onChat={(chat) => void save(chat)}
          onFailure={(failure) => setPhase({ name: "failed", message: FAILURE_MESSAGES[failure] })}
        />
      ) : null}

      {/* Pushed down toward the middle: the screen holds only this and one line under it. */}
      <View style={{ paddingTop: theme.spacing.xl * 2, paddingBottom: theme.spacing.lg }}>
        <ClaudeImportIllustration />
      </View>

      {!share ? (
        <Text testID="import-failed" variant="secondary" tone="ink2">
          This isn't a shared Claude chat.
        </Text>
      ) : phase.name === "failed" ? (
        <View style={{ gap: theme.spacing.lg }}>
          <Text testID="import-failed" variant="secondary" tone="ink2">
            {phase.message}
          </Text>
          <Button testID="import-retry" label="Try again" onPress={retry} />
        </View>
      ) : (
        <View testID="import-working">
          <ThinkingRow label={label} startedAt={startedAt} />
        </View>
      )}
    </Screen>
  );
}

function saveFailureMessage(error: unknown): string {
  if (error instanceof UnauthorizedError) return "You're signed out. Sign in to Archie and share the chat again.";
  if (error instanceof ClientError) return "Archie couldn't save this chat.";
  return "Couldn't reach Archie. Check your connection and try again.";
}
