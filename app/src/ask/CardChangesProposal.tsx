import { useNavigation, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { UnauthorizedError } from "@/api/client";
import { clearSession, useSession } from "@/auth/session";
import { isConflict, isNotFound } from "@/edits/api";
import { DiffRow } from "@/edits/EditProposalCard";
import { NETWORK_FAILED } from "@/edits/proposalState";
import { DetailBullets } from "@/review/ui/DetailBullets";
import { requestSync } from "@/sync/useSync";
import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";
import { Tappable } from "@/ui/Tappable";

import { applyCardChanges, discardCardChanges, undoCardChanges } from "./api";
import {
  applyLabel,
  CHANGE_BADGES,
  cardChangesBlock,
  changeDiff,
  itemHref,
  type CardChange,
  type CardChangeView,
  type CardChangesView,
} from "./cardChanges";
import { keptIndices } from "./cardSets";
import {
  CollapsedLine,
  DashedRule,
  DecideButtons,
  HeaderLine,
  InlineAction,
  KeepMark,
  PagerToggle,
  STRUCK,
  Tick,
} from "./ProposalParts";
import { useCardChangesRow, useTopicIdOfPrimer } from "./useCardChanges";
import { useCardSetMode } from "./useCardSets";

type CardChangesProposalProps = {
  changes: CardChangesView;
  // False while the answer is still streaming: the proposal is stored only when the answer is.
  ready: boolean;
  online: boolean;
  // Newer card changes are in the live answer, so this one is about to be replaced.
  replacedLive?: boolean;
  // The Keep ticks, held by the chat screen so a live proposal keeps them when its stored row takes over.
  kept: boolean[];
  onToggle: (index: number) => void;
  onToast: (message: string) => void;
  // After an Apply that wrote the cards (not one that found them changed since).
  onApplied?: () => void;
};

const GONE = "These card changes are gone";
const UNDO_CONFLICT = "These cards changed since, so Undo can't put them back.";

/**
 * Card changes Ask proposed on one item (a split, a merge, an added card): the item's line, the rows one at a time (or
 * all in a list) with a Keep tick and an EDITED / NEW / REMOVED badge each, then Apply K and Discard. Apply and Undo
 * each do every kept row or nothing. Once applied it shows what changed with Undo and Open; discarded, replaced or
 * changed-since ones shrink to one line. Nothing here writes the phone's cards: the server's answer is stored and the
 * cards follow by sync.
 */
export function CardChangesProposal({
  changes: streamed,
  ready,
  online,
  replacedLive,
  kept,
  onToggle,
  onToast,
  onApplied,
}: CardChangesProposalProps) {
  const theme = useTheme();
  const router = useRouter();
  const navigation = useNavigation();
  const { sessionKey } = useSession();
  // The stored row wins once the phone has it: it carries what Apply, Undo or Discard did.
  const proposal = useCardChangesRow(streamed.id) ?? streamed;
  const block = cardChangesBlock(proposal, replacedLive);
  const topicId = useTopicIdOfPrimer(proposal.itemKind === "topic_primer" ? proposal.itemId : null);
  const [page, setPage] = useState(0);
  const [mode, setMode] = useCardSetMode();
  const [busy, setBusy] = useState(false);
  const id = proposal.id;

  if (block.kind === "collapsed") {
    return (
      <CollapsedLine testID={`card-changes-${id}`} statusTestID="card-changes-status" left={block.left} right={block.right} />
    );
  }

  function act(send: (sessionKey: string) => Promise<{ status: string }>, conflict: string | null): void {
    if (!sessionKey || busy) return;
    setBusy(true);
    send(sessionKey)
      .then((row) => {
        // An Apply that found a card changed since answers `stale` and wrote nothing, so it doesn't count as applied.
        if (row.status === "stale") return;
        haptic("success");
        if (row.status === "applied" && navigation.isFocused()) onApplied?.();
      })
      .catch((error) => {
        if (error instanceof UnauthorizedError) {
          void clearSession();
          return;
        }
        // Any other 409 means the server already moved the proposal on; the sync below brings its state.
        if (isNotFound(error)) onToast(GONE);
        else if (isConflict(error) && conflict) onToast(conflict);
        else if (!isConflict(error)) onToast(NETWORK_FAILED);
      })
      .finally(() => {
        setBusy(false);
        requestSync();
      });
  }

  const href = itemHref(proposal.itemKind, proposal.itemId, topicId);
  const openItem = href ? () => router.push(href) : null;
  const header = <HeaderLine testID="card-changes-item" text={`▤ Cards · ${proposal.title}`} onPress={openItem} />;

  if (block.kind === "applied" || block.kind === "undone") {
    const applied = block.kind === "applied";
    return (
      <Card testID={`card-changes-${id}`} style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}>
        {header}
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}>
          <Text
            testID="card-changes-status"
            variant="secondary"
            tone={applied ? undefined : "ink3"}
            style={applied ? { color: theme.signals.gotIt, fontFamily: fontFamily.semibold } : undefined}
          >
            {applied ? block.line : "Undone"}
          </Text>
          {applied && online ? (
            <InlineAction
              testID="card-changes-undo"
              label="Undo"
              disabled={busy}
              onPress={() => act((key) => undoCardChanges({ proposalId: id, sessionKey: key }), UNDO_CONFLICT)}
            />
          ) : null}
          {applied && openItem ? <InlineAction testID="card-changes-open" label="Open" onPress={openItem} /> : null}
        </View>
      </Card>
    );
  }

  const total = proposal.changes.length;
  const keptCount = keptIndices(kept).length;
  const toggle = (index: number) => {
    haptic("selection");
    onToggle(index);
  };

  return (
    <Card testID={`card-changes-${id}`} style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}>
      {header}
      <Text variant="secondary" tone="ink2">
        {proposal.description}
      </Text>
      {mode === "pager" && total > 0 ? (
        // Keyed by page, so an open See change closes on the next row.
        <ChangeFace key={page} row={proposal.changes[page]} index={page} kept={kept[page]} onToggle={() => toggle(page)} />
      ) : null}
      {mode === "list" ? (
        <View testID="card-changes-list" style={{ gap: theme.spacing.md }}>
          {proposal.changes.map((row, index) => (
            <ChangeListRow key={index} row={row} index={index} kept={kept[index]} onToggle={() => toggle(index)} />
          ))}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <PagerToggle idPrefix="card-changes" mode={mode} page={page} total={total} onPage={setPage} onMode={setMode} />
        <DecideButtons
          online={online}
          idPrefix="card-changes"
          action="apply"
          label={applyLabel(keptCount)}
          actionDisabled={keptCount === 0}
          disabled={!ready || busy}
          onAction={() =>
            act((key) => applyCardChanges({ proposalId: id, kept: keptIndices(kept), sessionKey: key }), null)
          }
          onDiscard={() => act((key) => discardCardChanges({ proposalId: id, sessionKey: key }), null)}
        />
      </View>
    </Card>
  );
}

type RowProps = { row: CardChangeView; index: number; kept: boolean; onToggle: () => void };

/** One row of the pager, tappable as a whole to flip Keep: its badge and tick, then the card as it will be (or as it is now, for a removal). */
function ChangeFace({ row, index, kept, onToggle }: RowProps) {
  const theme = useTheme();
  return (
    <Tappable
      // Not one accessible element: that would hide the card's text from VoiceOver. The tick carries the checkbox.
      accessible={false}
      onPress={onToggle}
    >
      <View
        testID="card-changes-row"
        style={{
          borderWidth: 1,
          borderColor: theme.colors.line,
          borderRadius: theme.radii.chip,
          padding: theme.spacing.md,
          gap: theme.spacing.sm,
        }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Badge change={row.change} index={index} />
          <KeepMark testID={`card-changes-keep-${index}`} label={`Keep change ${index + 1}`} kept={kept} />
        </View>
        <CardText row={row} kept={kept} />
      </View>
    </Tappable>
  );
}

/** One numbered row of See all, tappable as a whole to flip Keep. */
function ChangeListRow({ row, index, kept, onToggle }: RowProps) {
  const theme = useTheme();
  return (
    <Tappable
      // Not one accessible element: that would hide the card's text from VoiceOver. The tick carries the checkbox.
      accessible={false}
      onPress={onToggle}
      style={{ flexDirection: "row", gap: theme.spacing.sm, alignItems: "flex-start" }}
    >
      <View style={{ paddingTop: 2 }}>
        <Tick testID={`card-changes-keep-${index}`} label={`Keep change ${index + 1}`} kept={kept} />
      </View>
      <View style={{ flex: 1, gap: theme.spacing.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.sm }}>
          <Text variant="monoLabel" tone="ink3">{`${index + 1}`}</Text>
          <Badge change={row.change} index={index} />
        </View>
        <CardText row={row} kept={kept} />
      </View>
    </Tappable>
  );
}

/** The mono EDITED / NEW / REMOVED badge, in the signal colour of what happens to the card. */
function Badge({ change, index }: { change: CardChange; index: number }) {
  const color = useChangeColor(change);
  return (
    <Text testID={`card-changes-badge-${index}`} variant="monoLabel" style={{ color }}>
      {CHANGE_BADGES[change]}
    </Text>
  );
}

/**
 * The card's question, answer and detail. An unkept row fades and strikes through; a removed one is struck through in
 * the badge's colour. An edited row ends with "Keeps its review history · See change", which opens its diff in place.
 */
function CardText({ row, kept }: { row: CardChangeView; kept: boolean }) {
  const theme = useTheme();
  const removedColor = useChangeColor("removed");
  const [diffOpen, setDiffOpen] = useState(false);
  const struck = !kept || row.change === "removed";
  const strike = { textDecorationLine: struck ? ("line-through" as const) : ("none" as const) };
  const color = row.change === "removed" ? { color: removedColor } : undefined;

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <View style={{ gap: theme.spacing.sm, opacity: kept ? 1 : STRUCK }}>
        <Text style={[{ fontFamily: fontFamily.semibold }, strike, color]}>{row.question}</Text>
        <DashedRule />
        <Text variant="secondary" tone="ink2" style={[strike, color]}>
          {row.answer}
        </Text>
        <DetailBullets lines={row.detail} tone="ink3" />
      </View>
      {row.change === "edited" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center" }}>
          <Text variant="secondary" tone="ink3">
            {"Keeps its review history · "}
          </Text>
          <Tappable testID="card-changes-see-change" hitSlop={8} onPress={() => setDiffOpen((open) => !open)}>
            <Text variant="secondary" tone="ink2" style={{ textDecorationLine: "underline", fontFamily: fontFamily.semibold }}>
              {diffOpen ? "Hide change" : "See change"}
            </Text>
          </Tappable>
        </View>
      ) : null}
      {diffOpen ? (
        <View testID="card-changes-diff" style={{ gap: theme.spacing.xs }}>
          {changeDiff(row).map((line, index) => (
            <DiffRow key={index} line={line} onExpand={() => {}} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function useChangeColor(change: CardChange): string {
  const theme = useTheme();
  if (change === "new") return theme.signals.gotIt;
  return change === "removed" ? theme.signals.missed : theme.signals.partly;
}
