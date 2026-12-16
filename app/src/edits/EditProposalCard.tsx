import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { UnauthorizedError } from "@/api/client";
import { clearSession, useSession } from "@/auth/session";
import { requestSync } from "@/sync/useSync";
import { Button } from "@/theme/components/Button";
import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";

import { isConflict, sendEditAction, type EditAction } from "./api";
import { editLines, parseCard, parseContent } from "./content";
import { foldUnchanged, lineDiff, type ShownLine } from "./diff";
import {
  KICKERS,
  NETWORK_FAILED,
  shownStatus,
  statusLine,
  targetHref,
  undoConflictMessage,
} from "./proposalState";
import type { ProposalView } from "./types";
import { useProposalRow } from "./useProposals";
import { useTargetVersions } from "./useTargetVersions";

type EditProposalCardProps = {
  proposal: ProposalView;
  // False while the answer is still streaming: the proposal is stored only when the answer is.
  ready: boolean;
  online: boolean;
  // A newer proposal for the same target is in the live answer, so this one is about to be superseded.
  supersededLive?: boolean;
  // False for a proposal in an earlier answer than the chat's latest suggestion: it shows how it ended, with no actions,
  // so edits can't be applied or undone out of order.
  latest?: boolean;
  onToast: (message: string) => void;
};

/**
 * One edit Ask proposed: what changes, as a diff, with Apply / Discard, then Applied · Undo or how it ended; only the
 * chat's latest suggestion has actions, and an earlier one still open reads as replaced. A card
 * removal shows the card's question and answer instead of a diff, with a destructive Remove in Apply's place. Neither
 * writes the phone's rows: the server's answer is stored and the card row follows by sync.
 */
export function EditProposalCard({
  proposal: streamed,
  ready,
  online,
  supersededLive,
  latest = true,
  onToast,
}: EditProposalCardProps) {
  const theme = useTheme();
  const router = useRouter();
  const { sessionKey } = useSession();
  const [busy, setBusy] = useState(false);
  // Tapping a folded gap shows the whole text, so the card can be read as it was and as it will be.
  const [expanded, setExpanded] = useState(false);

  // The stored row wins once the phone has it: it carries what Apply, Undo or Discard did.
  const proposal = useProposalRow(streamed.id) ?? streamed;
  const isRemoval = proposal.targetKind === "card_removal";
  const { current } = useTargetVersions(proposal.targetKind, proposal.targetId);
  const status = shownStatus(proposal, current, supersededLive || !latest);
  const removedCard = isRemoval ? parseCard(proposal.before) : null;
  const diff = useMemo(() => {
    if (isRemoval) return [];
    const kind = proposal.targetKind;
    const before = editLines(kind, parseContent(kind, proposal.before));
    return lineDiff(before, editLines(kind, parseContent(kind, proposal.after)));
  }, [isRemoval, proposal.targetKind, proposal.before, proposal.after]);
  const folded = useMemo(() => foldUnchanged(diff), [diff]);
  const foldable = folded.some((line) => line.kind === "gap");
  const lines: ShownLine[] = expanded ? diff : folded;

  function act(action: EditAction): void {
    if (!sessionKey || busy) return;
    setBusy(true);
    sendEditAction({ proposalId: proposal.id, action, sessionKey })
      .then(() => haptic("success"))
      .catch((error) => {
        if (error instanceof UnauthorizedError) {
          void clearSession();
          return;
        }
        // Any other 409 means the server already moved the proposal on; the sync below brings its state.
        if (action === "undo" && isConflict(error)) onToast(undoConflictMessage(proposal.targetKind));
        else if (!isConflict(error)) onToast(NETWORK_FAILED);
      })
      .finally(() => {
        setBusy(false);
        requestSync();
      });
  }

  const id = proposal.id;
  const href = targetHref(proposal.targetKind, proposal.targetId);
  return (
    <Card testID={`edit-proposal-${id}`} style={{ gap: theme.spacing.sm }}>
      <Text variant="kicker" tone="ink2">
        {KICKERS[proposal.targetKind]}
      </Text>
      {isRemoval ? null : href ? (
        <Pressable testID={`edit-title-${id}`} hitSlop={8} onPress={() => router.push(href)}>
          <Text variant="headline">{`${proposal.title} ›`}</Text>
        </Pressable>
      ) : (
        <Text testID={`edit-title-${id}`} variant="headline">
          {proposal.title}
        </Text>
      )}
      <Text tone="ink2">{proposal.description}</Text>
      {isRemoval ? (
        removedCard ? (
          <View testID={`edit-removed-card-${id}`} style={{ gap: theme.spacing.xs }}>
            <Text>{removedCard.question}</Text>
            <Text tone="ink2">{removedCard.answer}</Text>
          </View>
        ) : null
      ) : (
        <View testID={`edit-diff-${id}`} style={{ gap: theme.spacing.xs }}>
          {lines.map((line, index) => (
            <DiffRow key={index} line={line} onExpand={() => setExpanded(true)} />
          ))}
          {expanded && foldable ? (
            <Pressable testID={`edit-diff-collapse-${id}`} hitSlop={8} onPress={() => setExpanded(false)}>
              <Text variant="secondary" tone="ink3">
                Hide unchanged
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
      {status === "proposed" ? (
        online ? (
          <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
            <View style={{ flex: 1 }}>
              <Button
                testID={`edit-apply-${id}`}
                variant={isRemoval ? "secondary" : "primary"}
                labelColor={isRemoval ? theme.signals.missed : undefined}
                label={isRemoval ? "Remove" : "Apply"}
                disabled={!ready || busy}
                onPress={() => act("apply")}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                testID={`edit-discard-${id}`}
                variant="secondary"
                label="Discard"
                disabled={!ready || busy}
                onPress={() => act("discard")}
              />
            </View>
          </View>
        ) : (
          <Text testID={`edit-status-${id}`} tone="ink3">
            Needs a connection
          </Text>
        )
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}>
          <Text testID={`edit-status-${id}`} tone="ink2">
            {statusLine(proposal.targetKind, status)}
          </Text>
          {status === "applied" && latest && online ? (
            <Pressable testID={`edit-undo-${id}`} hitSlop={8} disabled={busy} onPress={() => act("undo")}>
              <Text variant="headline">Undo</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </Card>
  );
}

/** One line of a diff: unchanged, − removed (struck, in red) or + added (green), or a folded gap that expands. */
export function DiffRow({ line, onExpand }: { line: ShownLine; onExpand: () => void }) {
  const theme = useTheme();
  if (line.kind === "gap") {
    return (
      <Pressable testID="edit-diff-gap" hitSlop={8} onPress={onExpand}>
        <Text variant="secondary" tone="ink3">
          {`⋯ ${line.count} unchanged · Show`}
        </Text>
      </Pressable>
    );
  }
  if (line.kind === "same") return <Text tone="ink2">{line.text}</Text>;

  const removed = line.kind === "removed";
  return (
    <Text
      style={{
        color: removed ? theme.signals.missed : theme.signals.gotIt,
        textDecorationLine: removed ? "line-through" : "none",
      }}
    >
      {`${removed ? "−" : "+"} ${line.text}`}
    </Text>
  );
}
