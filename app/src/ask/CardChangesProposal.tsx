import { useNavigation, useRouter } from "expo-router";
import { useContext, useState } from "react";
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
  rowNumber,
  setEntries,
  skippedLine,
  unchangedLine,
  unchangedRunLine,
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
  PagerToggle,
} from "./ProposalParts";
import { ChangesBarContext } from "./useChangesBar";
import {
  useCardChangesRow,
  useItemCards,
  useTopicIdOfPrimer,
} from "./useCardChanges";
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
 * all in a list) with an EDITED / NEW / REMOVED badge and a Skip link each, then Apply K and Discard. A skipped row
 * folds to one line saying what happens to its card instead, with Undo. Apply and Undo each do every kept row or
 * nothing. Once applied it shows what changed with Undo and Open; discarded, replaced or changed-since ones shrink to
 * one line whose Show opens their rows read-only, never to be applied. Nothing here writes the phone's cards: the
 * server's answer is stored and the cards follow by sync.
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
  // The stored row wins once the phone has it: it carries what Apply, Undo or Discard did.
  const proposal = useCardChangesRow(streamed.id) ?? streamed;
  const block = cardChangesBlock(proposal, replacedLive);
  const topicId = useTopicIdOfPrimer(
    proposal.itemKind === "topic_primer" ? proposal.itemId : null,
  );
  const itemCards = useItemCards(proposal.itemKind, proposal.itemId, topicId);
  const [page, setPage] = useState(0);
  const [mode, setMode] = useCardSetMode();
  const [shown, setShown] = useState(false);
  const { busy, act } = useCardChangesActions(onToast, onApplied);
  // The open proposal reports where it is, so the page's bar can tell when it's scrolled out of view.
  const register = useContext(ChangesBarContext);
  const id = proposal.id;

  const href = itemHref(proposal.itemKind, proposal.itemId, topicId);
  const openItem = href ? () => router.push(href) : null;
  const header = (
    <HeaderLine
      testID="card-changes-item"
      text={`▤ Cards · ${proposal.title}`}
      onPress={openItem}
    />
  );

  if (block.kind === "collapsed" && !shown) {
    return (
      <CollapsedLine
        testID={`card-changes-${id}`}
        statusTestID="card-changes-status"
        left={block.left}
        right={block.right}
        action={{
          testID: "card-changes-show",
          label: "Show",
          onPress: () => setShown(true),
        }}
      />
    );
  }

  if (block.kind === "collapsed") {
    return (
      <Card
        testID={`card-changes-${id}`}
        style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
      >
        {header}
        <View
          testID="card-changes-read-only"
          style={{ gap: theme.spacing.md, opacity: READ_ONLY_OPACITY }}
        >
          {proposal.changes.map((row, index) => (
            <View key={index} style={{ gap: theme.spacing.xs }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: theme.spacing.sm,
                }}
              >
                <Text
                  variant="monoLabel"
                  tone="ink3"
                >{`${rowNumber(row, index)}`}</Text>
                <Badge change={row.change} index={index} />
              </View>
              <CardText row={row} />
            </View>
          ))}
        </View>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: theme.spacing.md,
          }}
        >
          <Text
            testID="card-changes-status"
            variant="secondary"
            tone="ink3"
            style={{ flexShrink: 1 }}
          >
            {block.readOnly}
          </Text>
          <InlineAction
            testID="card-changes-hide"
            label="Hide"
            onPress={() => setShown(false)}
          />
        </View>
      </Card>
    );
  }

  if (block.kind === "applied" || block.kind === "undone") {
    const applied = block.kind === "applied";
    return (
      <Card
        testID={`card-changes-${id}`}
        style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
      >
        {header}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.md,
          }}
        >
          <Text
            testID="card-changes-status"
            variant="secondary"
            tone={applied ? undefined : "ink3"}
            style={
              applied
                ? {
                    color: theme.signals.gotIt,
                    fontFamily: fontFamily.semibold,
                  }
                : undefined
            }
          >
            {applied ? block.line : "Undone"}
          </Text>
          {applied && online ? (
            <InlineAction
              testID="card-changes-undo"
              label="Undo"
              disabled={busy}
              onPress={() =>
                act(
                  (key) => undoCardChanges({ proposalId: id, sessionKey: key }),
                  UNDO_CONFLICT,
                )
              }
            />
          ) : null}
          {applied && openItem ? (
            <InlineAction
              testID="card-changes-open"
              label="Open"
              onPress={openItem}
            />
          ) : null}
        </View>
      </Card>
    );
  }

  const total = proposal.changes.length;
  const keptCount = keptIndices(kept).length;
  // One at a time shows only the changes, so a line names the rest; See all shows them in place, dimmed.
  const unchanged =
    mode === "pager"
      ? unchangedLine(
          proposal.changes,
          itemCards.map((card) => card.id),
        )
      : null;
  const toggle = (index: number) => {
    haptic("selection");
    onToggle(index);
  };

  return (
    <Card
      ref={ready ? register : undefined}
      testID={`card-changes-${id}`}
      style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
    >
      {header}
      <Text variant="secondary" tone="ink2">
        {proposal.description}
      </Text>
      {mode === "pager" && total > 0 ? (
        // Keyed by page, so an open See change closes on the next row.
        <ChangeFace
          key={page}
          row={proposal.changes[page]}
          index={page}
          kept={kept[page]}
          onToggle={() => toggle(page)}
        />
      ) : null}
      {mode === "list" ? (
        <View testID="card-changes-list" style={{ gap: theme.spacing.md }}>
          {setEntries(proposal.changes, itemCards).map((entry) => {
            if (entry.kind === "unchanged") {
              return (
                <UnchangedRow
                  key={`card-${entry.number}`}
                  text={`${entry.number}  ${entry.question}`}
                />
              );
            }
            if (entry.kind === "unchanged-run") {
              return (
                <UnchangedRow
                  key={`run-${entry.from}`}
                  text={unchangedRunLine(entry.from, entry.to)}
                />
              );
            }
            const row = proposal.changes[entry.index];
            return (
              <ChangeListRow
                key={entry.index}
                row={row}
                index={entry.index}
                kept={kept[entry.index]}
                onToggle={() => toggle(entry.index)}
              />
            );
          })}
        </View>
      ) : null}
      {unchanged ? (
        <Text testID="card-changes-unchanged" variant="secondary" tone="ink3">
          {unchanged}
        </Text>
      ) : null}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <PagerToggle
          idPrefix="card-changes"
          mode={mode}
          page={page}
          total={total}
          onPage={setPage}
          onMode={setMode}
        />
        <DecideButtons
          online={online}
          idPrefix="card-changes"
          action="apply"
          label={applyLabel(keptCount)}
          actionDisabled={keptCount === 0}
          disabled={!ready || busy}
          onAction={() =>
            act(
              (key) =>
                applyCardChanges({
                  proposalId: id,
                  kept: keptIndices(kept),
                  sessionKey: key,
                }),
              null,
            )
          }
          onDiscard={() =>
            act(
              (key) => discardCardChanges({ proposalId: id, sessionKey: key }),
              null,
            )
          }
        />
      </View>
    </Card>
  );
}

type RowProps = {
  row: CardChangeView;
  index: number;
  kept: boolean;
  onToggle: () => void;
};

/** One row of the pager: its badge and Skip, then the card as it will be (or as it is now, for a removal). */
function ChangeFace({ row, index, kept, onToggle }: RowProps) {
  const theme = useTheme();
  const number = rowNumber(row, index);
  if (!kept)
    return (
      <SkippedRow
        change={row.change}
        index={index}
        number={number}
        onUndo={onToggle}
      />
    );
  return (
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
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.sm,
        }}
      >
        <Text variant="monoLabel" tone="ink3">{`Card ${number}`}</Text>
        <Badge change={row.change} index={index} />
        <View style={{ flex: 1 }} />
        <SkipLink index={index} number={number} onPress={onToggle} />
      </View>
      <CardText row={row} />
    </View>
  );
}

/** One numbered row of See all: number, badge and Skip, then the card; a skipped one is a single line. */
function ChangeListRow({ row, index, kept, onToggle }: RowProps) {
  const theme = useTheme();
  const number = rowNumber(row, index);
  if (!kept)
    return (
      <SkippedRow
        change={row.change}
        index={index}
        number={number}
        onUndo={onToggle}
      />
    );
  return (
    <View testID="card-changes-row" style={{ gap: theme.spacing.xs }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.sm,
        }}
      >
        <Text variant="monoLabel" tone="ink3">{`${number}`}</Text>
        <Badge change={row.change} index={index} />
        <View style={{ flex: 1 }} />
        <SkipLink index={index} number={number} onPress={onToggle} />
      </View>
      <CardText row={row} />
    </View>
  );
}

/** An untouched card of See all, dimmed to one line ("2  Why is solar…  UNCHANGED"), or a fold of several. */
function UnchangedRow({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      testID="card-changes-unchanged-row"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.sm,
        opacity: UNCHANGED_OPACITY,
      }}
    >
      <Text
        variant="secondary"
        tone="ink3"
        numberOfLines={1}
        style={{ flex: 1 }}
      >
        {text}
      </Text>
      <Text variant="monoLabel" tone="ink3">
        UNCHANGED
      </Text>
    </View>
  );
}

function SkipLink({
  index,
  number,
  onPress,
}: {
  index: number;
  number: number;
  onPress: () => void;
}) {
  return (
    <InlineAction
      testID={`card-changes-skip-${index}`}
      label="Skip"
      accessibilityLabel={`Skip the change to card ${number}`}
      onPress={onPress}
    />
  );
}

/** A skipped row, folded to what happens to its card instead ("Card 2 won't be removed"), with Undo to take it back. */
function SkippedRow({
  change,
  index,
  number,
  onUndo,
}: {
  change: CardChange;
  index: number;
  number: number;
  onUndo: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      testID={`card-changes-skipped-${index}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.md,
        backgroundColor: theme.colors.press,
        borderRadius: theme.radii.chip,
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.sm,
      }}
    >
      <Text variant="secondary" tone="ink2" style={{ flex: 1 }}>
        {skippedLine(change, number)}
      </Text>
      <InlineAction
        testID={`card-changes-unskip-${index}`}
        label="Undo"
        accessibilityLabel={`Undo skipping the change to card ${number}`}
        onPress={onUndo}
      />
    </View>
  );
}

/** The mono EDITED / NEW / REMOVED badge, in the signal colour of what happens to the card. */
function Badge({ change, index }: { change: CardChange; index: number }) {
  const color = useChangeColor(change);
  return (
    <Text
      testID={`card-changes-badge-${index}`}
      variant="monoLabel"
      style={{ color }}
    >
      {CHANGE_BADGES[change]}
    </Text>
  );
}

/**
 * The card's question, answer and detail; a removed one is struck through in the badge's colour, detail too. An edited
 * row ends with "Keeps its review history · See change", which opens its diff in place.
 */
function CardText({ row }: { row: CardChangeView }) {
  const theme = useTheme();
  const removedColor = useChangeColor("removed");
  const [diffOpen, setDiffOpen] = useState(false);
  const removed = row.change === "removed";
  const struck = removed
    ? { textDecorationLine: "line-through" as const, color: removedColor }
    : undefined;

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <Text style={[{ fontFamily: fontFamily.semibold }, struck]}>
        {row.question}
      </Text>
      <DashedRule />
      <Text variant="secondary" tone="ink2" style={struck}>
        {row.answer}
      </Text>
      <DetailBullets lines={row.detail} tone="ink3" style={struck} />
      {row.change === "edited" ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <Text variant="secondary" tone="ink3">
            {"Keeps its review history · "}
          </Text>
          <Tappable
            testID="card-changes-see-change"
            hitSlop={8}
            onPress={() => setDiffOpen((open) => !open)}
          >
            <Text
              variant="secondary"
              tone="ink2"
              style={{
                textDecorationLine: "underline",
                fontFamily: fontFamily.semibold,
              }}
            >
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

// How faded an untouched card is in an open proposal's See all.
const UNCHANGED_OPACITY = 0.55;

// How faded a replaced, discarded or changed-since proposal's rows are once Show opens them.
const READ_ONLY_OPACITY = 0.6;

/**
 * Apply, Undo and Discard for a card-changes proposal, shared by its block and the waiting-changes bar above the
 * composer. Each sends one request; the server's answer comes back by sync.
 */
export function useCardChangesActions(
  onToast: (message: string) => void,
  onApplied?: () => void,
): {
  busy: boolean;
  act: (
    send: (sessionKey: string) => Promise<{ status: string }>,
    conflict: string | null,
  ) => void;
} {
  const navigation = useNavigation();
  const { sessionKey } = useSession();
  const [busy, setBusy] = useState(false);

  function act(
    send: (sessionKey: string) => Promise<{ status: string }>,
    conflict: string | null,
  ): void {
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

  return { busy, act };
}
