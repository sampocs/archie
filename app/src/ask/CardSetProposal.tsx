import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { UnauthorizedError } from "@/api/client";
import { clearSession, useSession } from "@/auth/session";
import { isConflict, isNotFound } from "@/edits/api";
import { NETWORK_FAILED } from "@/edits/proposalState";
import { setPendingRefreshToast } from "@/notes/pendingToast";
import { requestSync } from "@/sync/useSync";
import { DetailBullets } from "@/review/ui/DetailBullets";
import { Card } from "@/theme/components/Card";
import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";
import { Tappable } from "@/ui/Tappable";

import { discardCardSet, saveCardSet } from "./api";
import {
  cardSetBlock,
  hasCheatSheet,
  keptIndices,
  opensByGoingBack,
  saveLabel,
  savedToast,
  type CardSetView,
  type ProposedCard,
} from "./cardSets";
import { CheatSheetSheet } from "./CheatSheetSheet";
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
import { useCardSetMode, useCardSetRow } from "./useCardSets";

type CardSetProposalProps = {
  cardSet: CardSetView;
  // False while the answer is still streaming: the set is stored only when the answer is.
  ready: boolean;
  online: boolean;
  // A newer set is in the live answer, so this one is about to be replaced.
  replacedLive?: boolean;
  // The chat already saved its Library item, so Save updates it.
  updating: boolean;
  // The Keep ticks, held by the chat screen so the next question can carry them.
  kept: boolean[];
  onToggle: (index: number) => void;
  onToast: (message: string) => void;
};

const CARD_SET_GONE = "This card set is gone";

/**
 * A card set Ask proposed: the cheat-sheet line (none for a note's set), the cards one at a time (or all in a list) with a Keep tick each, and
 * one footer row with Save K / Update K and Discard. Tapping anywhere on a card flips its Keep, and a scroll that
 * starts over a card doesn't. Once it is decided it shrinks to how it ended.
 */
export function CardSetProposal({
  cardSet: streamed,
  ready,
  online,
  replacedLive,
  updating,
  kept,
  onToggle,
  onToast,
}: CardSetProposalProps) {
  const theme = useTheme();
  const router = useRouter();
  const { fromNote } = useLocalSearchParams<{ fromNote?: string }>();
  // The stored row wins once the phone has it: it carries what Save or Discard did.
  const cardSet = useCardSetRow(streamed.id) ?? streamed;
  const block = cardSetBlock(cardSet, replacedLive);
  const [page, setPage] = useState(0);
  const [mode, setMode] = useCardSetMode();
  const [sheetOpen, setSheetOpen] = useState(false);
  const { busy, keptCount, save, discard } = useCardSetDecision(
    cardSet,
    kept,
    onToast,
  );
  const id = cardSet.id;

  // A set that is over without a save: "Earlier proposal · Replaced" or "Cheat sheet · … · Discarded" ("Cards · … ·
  // Discarded" for a note's set).
  if (block.kind === "collapsed") {
    return (
      <CollapsedLine
        testID={`card-set-${id}`}
        statusTestID="card-set-status"
        left={block.left}
        right={block.right}
      />
    );
  }

  const sheet = (
    <CheatSheetSheet
      title={cardSet.title}
      markdown={cardSet.cheatSheet}
      visible={sheetOpen}
      onClose={() => setSheetOpen(false)}
    />
  );
  const cheatSheetLine = hasCheatSheet(cardSet) ? (
    <HeaderLine
      testID="card-set-cheat-sheet"
      text={`▤ Cheat sheet · ${cardSet.title}`}
      onPress={() => setSheetOpen(true)}
    />
  ) : null;

  if (block.kind === "saved") {
    const itemId = block.itemId;
    return (
      <Card
        testID={`card-set-${id}`}
        style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
      >
        {cheatSheetLine}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.md,
          }}
        >
          <Text
            testID="card-set-status"
            variant="secondary"
            style={{
              color: theme.signals.gotIt,
              fontFamily: fontFamily.semibold,
            }}
          >
            {block.line}
          </Text>
          {itemId ? (
            <InlineAction
              testID="card-set-open"
              label="Open"
              onPress={() =>
                opensByGoingBack(fromNote, itemId)
                  ? router.back()
                  : router.push({
                      pathname: "/source/[id]",
                      params: { id: itemId },
                    })
              }
            />
          ) : null}
        </View>
        {sheet}
      </Card>
    );
  }

  const total = cardSet.cards.length;
  const toggle = (index: number) => {
    haptic("selection");
    onToggle(index);
  };

  return (
    <Card
      testID={`card-set-${id}`}
      style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
    >
      {cheatSheetLine}
      {mode === "pager" && total > 0 ? (
        <CardFace
          card={cardSet.cards[page]}
          index={page}
          kept={kept[page]}
          onToggle={() => toggle(page)}
        />
      ) : null}
      {mode === "list" ? (
        <View testID="card-set-list" style={{ gap: theme.spacing.sm }}>
          {cardSet.cards.map((card, index) => (
            <ListRow
              key={index}
              card={card}
              index={index}
              kept={kept[index]}
              onToggle={() => toggle(index)}
            />
          ))}
        </View>
      ) : null}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <PagerToggle
          idPrefix="card-set"
          mode={mode}
          page={page}
          total={total}
          onPage={setPage}
          onMode={setMode}
        />
        <DecideButtons
          online={online}
          idPrefix="card-set"
          action="save"
          label={saveLabel(keptCount, updating)}
          actionDisabled={keptCount === 0}
          disabled={!ready || busy}
          onAction={save}
          onDiscard={discard}
        />
      </View>
      {sheet}
    </Card>
  );
}

/**
 * Save and Discard for a proposed set, shared by its block and the Save beside Update cards at the end of the chat.
 * Save sends the kept cards; a chat opened by a note's Done closes with the note once its cards are saved.
 */
export function useCardSetDecision(
  cardSet: CardSetView,
  kept: boolean[],
  onToast: (message: string) => void,
): { busy: boolean; keptCount: number; save: () => void; discard: () => void } {
  const router = useRouter();
  const navigation = useNavigation();
  const { fromNote, aboutTitle } = useLocalSearchParams<{
    fromNote?: string;
    aboutTitle?: string;
  }>();
  const { sessionKey } = useSession();
  const [busy, setBusy] = useState(false);
  const keptCount = keptIndices(kept).length;

  function act(
    send: (sessionKey: string) => Promise<unknown>,
    done: (() => void) | null,
  ): void {
    if (!sessionKey || busy) return;
    setBusy(true);
    send(sessionKey)
      .then(() => {
        haptic("success");
        done?.();
      })
      .catch((error) => {
        if (error instanceof UnauthorizedError) {
          void clearSession();
          return;
        }
        // A 409 means the server already moved the set on; the sync below brings its state.
        if (isNotFound(error)) onToast(CARD_SET_GONE);
        else if (!isConflict(error)) onToast(NETWORK_FAILED);
      })
      .finally(() => {
        setBusy(false);
        requestSync();
      });
  }

  // A chat opened by a note's Done exists to make that note's cards, so saving them closes the chat and the note
  // together and the app-wide toast follows to the screen below. If the owner left the chat while it saved, nothing
  // is closed under them, but the toast still shows wherever they are.
  function afterSave(count: number): void {
    if (!fromNote || hasCheatSheet(cardSet))
      return onToast(savedToast(cardSet));
    setPendingRefreshToast({
      sourceId: fromNote,
      title: aboutTitle ?? "your note",
      cardCount: count,
    });
    if (navigation.isFocused()) router.dismiss(2);
  }

  return {
    busy,
    keptCount,
    save: () =>
      act(
        (key) =>
          saveCardSet({
            proposalId: cardSet.id,
            kept: keptIndices(kept),
            sessionKey: key,
          }),
        () => afterSave(keptCount),
      ),
    discard: () =>
      act(
        (key) => discardCardSet({ proposalId: cardSet.id, sessionKey: key }),
        null,
      ),
  };
}

/** One card of the pager, tappable as a whole to flip Keep: CARD n with its tick, the question, then the answer under a dashed rule. */
function CardFace({
  card,
  index,
  kept,
  onToggle,
}: {
  card: ProposedCard;
  index: number;
  kept: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <Tappable
      // Not one accessible element: that would hide the card's text from VoiceOver. The tick carries the checkbox.
      accessible={false}
      onPress={onToggle}
    >
      <View
        testID="card-set-card"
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
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <Text variant="monoLabel" tone="ink3">{`Card ${index + 1}`}</Text>
          <KeepMark
            testID={`card-set-keep-${index}`}
            label={`Keep card ${index + 1}`}
            kept={kept}
          />
        </View>
        <View style={{ gap: theme.spacing.sm, opacity: kept ? 1 : STRUCK }}>
          <Text
            style={{
              fontFamily: fontFamily.semibold,
              textDecorationLine: kept ? "none" : "line-through",
            }}
          >
            {card.question}
          </Text>
          <DashedRule />
          <Text variant="secondary" tone="ink2">
            {card.answer}
          </Text>
          <DetailBullets lines={card.detail} tone="ink3" />
        </View>
      </View>
    </Tappable>
  );
}

/** One numbered row of See all, tappable as a whole to flip Keep. */
function ListRow({
  card,
  index,
  kept,
  onToggle,
}: {
  card: ProposedCard;
  index: number;
  kept: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <Tappable
      // Not one accessible element: that would hide the card's text from VoiceOver. The tick carries the checkbox.
      accessible={false}
      onPress={onToggle}
      style={{
        flexDirection: "row",
        gap: theme.spacing.sm,
        alignItems: "flex-start",
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Tick
          testID={`card-set-keep-${index}`}
          label={`Keep card ${index + 1}`}
          kept={kept}
        />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="secondary" tone={kept ? "ink" : "ink3"}>
          <Text variant="monoLabel" tone="ink3">{`${index + 1}  `}</Text>
          <Text
            style={{
              fontFamily: fontFamily.semibold,
              textDecorationLine: kept ? "none" : "line-through",
            }}
            tone={kept ? "ink" : "ink3"}
          >
            {card.question}
          </Text>
        </Text>
        <Text variant="secondary" tone={kept ? "ink" : "ink3"}>
          {card.answer}
        </Text>
        <DetailBullets lines={card.detail} tone="ink3" />
      </View>
    </Tappable>
  );
}
