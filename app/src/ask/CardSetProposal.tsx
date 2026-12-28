import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { UnauthorizedError } from "@/api/client";
import { clearSession, useSession } from "@/auth/session";
import { isConflict, isNotFound } from "@/edits/api";
import { NETWORK_FAILED } from "@/edits/proposalState";
import { setPendingRefreshToast } from "@/notes/pendingToast";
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
  keptTotal,
  saveLabel,
  savedToast,
  switchMessage,
  type CardSetPicks,
  type CardSetView,
  type PickPart,
  type ProposedCard,
  type ProposedTake,
} from "./cardSets";
import { CheatSheetSheet } from "./CheatSheetSheet";
import {
  CollapsedLine,
  DashedRule,
  DecideButtons,
  HeaderLine,
  InlineAction,
  Tick,
} from "./ProposalParts";
import { useCardSetRow } from "./useCardSets";

type CardSetProposalProps = {
  cardSet: CardSetView;
  // False while the answer is still streaming: the set is stored only when the answer is.
  ready: boolean;
  online: boolean;
  // A newer set is in the live answer, so this one is about to be replaced.
  replacedLive?: boolean;
  // The chat already saved its Library item, so Save updates it.
  updating: boolean;
  // The ticks, held by the chat screen so the next question can carry them.
  picks: CardSetPicks;
  onToggle: (part: PickPart, index: number) => void;
  // Sends a question for a row's switch between card and take; null while another question is being answered.
  onAsk: ((message: string) => void) | null;
  onToast: (message: string) => void;
};

const CARD_SET_GONE = "This card set is gone";

/**
 * A card set Ask proposed: the cheat-sheet line (none for a note's set), every card and then every take with a tick each,
 * and one footer row with Discard and one Save for both. Tapping anywhere on a row flips its tick, and a scroll that
 * starts over a row doesn't. A row's switch asks Ask to rewrite it as the other kind. Once the set is decided it shrinks
 * to how it ended.
 */
export function CardSetProposal({
  cardSet: streamed,
  ready,
  online,
  replacedLive,
  updating,
  picks,
  onToggle,
  onAsk,
  onToast,
}: CardSetProposalProps) {
  const theme = useTheme();
  const router = useRouter();
  const { fromNote } = useLocalSearchParams<{ fromNote?: string }>();
  // The stored row wins once the phone has it: it carries what Save or Discard did.
  const cardSet = useCardSetRow(streamed.id) ?? streamed;
  const block = cardSetBlock(cardSet, replacedLive);
  const [sheetOpen, setSheetOpen] = useState(false);
  const { busy, save, discard } = useCardSetDecision(cardSet, picks, onToast);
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

  const canAsk = ready && online && !busy && onAsk !== null;
  const toggle = (part: PickPart, index: number) => {
    haptic("selection");
    onToggle(part, index);
  };

  return (
    <Card
      testID={`card-set-${id}`}
      style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}
    >
      {cheatSheetLine}
      <View testID="card-set-list" style={{ gap: theme.spacing.md }}>
        {cardSet.cards.length > 0 ? (
          <SectionHeader title="Cards" hint="Untick what you don't need" />
        ) : null}
        {cardSet.cards.map((card, index) => (
          <CardRow
            key={`card-${index}`}
            card={card}
            index={index}
            kept={picks.cards[index]}
            onToggle={() => toggle("cards", index)}
            onSwitch={
              canAsk ? () => onAsk(switchMessage("cards", index)) : null
            }
          />
        ))}
        {cardSet.cards.length > 0 && cardSet.takes.length > 0 ? (
          <DashedRule />
        ) : null}
        {cardSet.takes.length > 0 ? (
          <SectionHeader title="Takes" hint="Tick what you agree with" />
        ) : null}
        {cardSet.takes.map((take, index) => (
          <TakeRow
            key={`take-${index}`}
            take={take}
            index={index}
            kept={picks.takes[index]}
            asNew={picks.asNew[index]}
            onToggle={() => toggle("takes", index)}
            onToggleNew={() => toggle("asNew", index)}
            onSwitch={
              canAsk ? () => onAsk(switchMessage("takes", index)) : null
            }
          />
        ))}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <DecideButtons
          online={online}
          idPrefix="card-set"
          action="save"
          label={saveLabel(picks, updating)}
          actionDisabled={keptTotal(picks) === 0}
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
 * Save sends the kept cards and takes; a chat opened by an item's Done closes with the item once they are saved.
 */
export function useCardSetDecision(
  cardSet: CardSetView,
  picks: CardSetPicks,
  onToast: (message: string) => void,
): { busy: boolean; save: () => void; discard: () => void } {
  const router = useRouter();
  const navigation = useNavigation();
  const { fromNote, aboutTitle } = useLocalSearchParams<{
    fromNote?: string;
    aboutTitle?: string;
  }>();
  const { sessionKey } = useSession();
  const [busy, setBusy] = useState(false);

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
        // A 409 means the server already moved the set on; the sync that follows brings its state.
        if (isNotFound(error)) onToast(CARD_SET_GONE);
        else if (!isConflict(error)) onToast(NETWORK_FAILED);
      })
      .finally(() => {
        setBusy(false);
      });
  }

  // A chat opened by a note's Done exists to make that note's cards, so saving them closes the chat and the note
  // together and the app-wide toast follows to the screen below. If the owner left the chat while it saved, nothing
  // is closed under them, but the toast still shows wherever they are.
  function afterSave(): void {
    if (!fromNote || hasCheatSheet(cardSet)) return onToast(savedToast(picks));
    setPendingRefreshToast({
      sourceId: fromNote,
      title: aboutTitle ?? "your note",
      message: savedToast(picks),
    });
    if (navigation.isFocused()) router.dismiss(2);
  }

  return {
    busy,
    save: () =>
      act(
        (key) =>
          saveCardSet({
            proposalId: cardSet.id,
            kept: keptIndices(picks.cards),
            keptTakes: keptIndices(picks.takes),
            newTakes: keptIndices(picks.asNew).filter(
              (index) => picks.takes[index],
            ),
            sessionKey: key,
          }),
        afterSave,
      ),
    discard: () =>
      act(
        (key) => discardCardSet({ proposalId: cardSet.id, sessionKey: key }),
        null,
      ),
  };
}

/** A section's name and what its ticks mean: a suggested card is in unless unticked, a suggested take out until ticked. */
function SectionHeader({ title, hint }: { title: string; hint: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: theme.spacing.md,
      }}
    >
      <Text variant="monoLabel">{title}</Text>
      <Text
        variant="secondary"
        tone="ink3"
        style={{ flexShrink: 1, textAlign: "right" }}
      >
        {hint}
      </Text>
    </View>
  );
}

/** One row of the list, tappable as a whole to flip its tick; `action` sits under it with a tap of its own. */
function ProposedRow({
  tickTestID,
  tickLabel,
  kept,
  onToggle,
  action,
  children,
}: {
  tickTestID: string;
  tickLabel: string;
  kept: boolean;
  onToggle: () => void;
  action: ReactNode;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Tappable
      // Not one accessible element: that would hide the row's text from VoiceOver. The tick carries the checkbox.
      accessible={false}
      onPress={onToggle}
      style={{
        flexDirection: "row",
        gap: theme.spacing.sm,
        alignItems: "flex-start",
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <Tick testID={tickTestID} label={tickLabel} kept={kept} />
      </View>
      <View style={{ flex: 1, gap: theme.spacing.xs }}>
        {children}
        {action ? <View style={{ flexDirection: "row" }}>{action}</View> : null}
      </View>
    </Tappable>
  );
}

/** A row's number and its question or claim, whose wrapped lines keep clear of the number. */
function NumberedTitle({
  number,
  text,
  tone,
  struck = false,
}: {
  number: number;
  text: string;
  tone: "ink" | "ink3";
  struck?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "baseline",
        gap: theme.spacing.sm,
      }}
    >
      <Text variant="monoLabel" tone="ink3">{`${number}`}</Text>
      <Text
        variant="secondary"
        tone={tone}
        style={{
          flex: 1,
          fontFamily: fontFamily.semibold,
          textDecorationLine: struck ? "line-through" : "none",
        }}
      >
        {text}
      </Text>
    </View>
  );
}

/** A proposed card: struck through once unticked. */
function CardRow({
  card,
  index,
  kept,
  onToggle,
  onSwitch,
}: {
  card: ProposedCard;
  index: number;
  kept: boolean;
  onToggle: () => void;
  onSwitch: (() => void) | null;
}) {
  const tone = kept ? "ink" : "ink3";
  return (
    <ProposedRow
      tickTestID={`card-set-keep-${index}`}
      tickLabel={`Keep card ${index + 1}`}
      kept={kept}
      onToggle={onToggle}
      action={
        onSwitch ? (
          <InlineAction
            testID={`card-set-make-take-${index}`}
            label="Make it a take"
            accessibilityLabel={`Make card ${index + 1} a take`}
            onPress={onSwitch}
          />
        ) : null
      }
    >
      <NumberedTitle
        number={index + 1}
        text={card.question}
        tone={tone}
        struck={!kept}
      />
      <Text variant="secondary" tone={tone}>
        {card.answer}
      </Text>
      <DetailBullets lines={card.detail} tone={kept ? "ink2" : "ink3"} />
    </ProposedRow>
  );
}

/**
 * A proposed take: its claim, its reasons and any warning about them. Unticked it isn't struck through, since that is how
 * a suggestion starts. One that belongs with a take they hold says so, and can be saved as a new one instead.
 */
function TakeRow({
  take,
  index,
  kept,
  asNew,
  onToggle,
  onToggleNew,
  onSwitch,
}: {
  take: ProposedTake;
  index: number;
  kept: boolean;
  asNew: boolean;
  onToggle: () => void;
  onToggleNew: () => void;
  onSwitch: (() => void) | null;
}) {
  const theme = useTheme();
  const held = take.adds_to;
  const joins = held !== null && !asNew;
  return (
    <ProposedRow
      tickTestID={`card-set-take-${index}`}
      tickLabel={`Keep take ${index + 1}`}
      kept={kept}
      onToggle={onToggle}
      action={
        held ? (
          <InlineAction
            testID={`card-set-take-new-${index}`}
            label={asNew ? "Add to mine instead" : "Make it new"}
            onPress={onToggleNew}
          />
        ) : onSwitch ? (
          <InlineAction
            testID={`card-set-make-card-${index}`}
            label="Make it a card"
            accessibilityLabel={`Make take ${index + 1} a card`}
            onPress={onSwitch}
          />
        ) : null
      }
    >
      {held ? (
        <Text
          testID={`card-set-take-held-${index}`}
          variant="secondary"
          tone="ink2"
        >
          {joins ? `Adds to your take: ${held.title}` : "New take"}
        </Text>
      ) : null}
      <NumberedTitle number={index + 1} text={take.title} tone="ink" />
      <DetailBullets lines={take.reasons} tone="ink2" />
      {take.flag ? (
        <Text
          testID={`card-set-take-flag-${index}`}
          variant="secondary"
          style={{
            color: theme.signals.partly,
            fontFamily: fontFamily.semibold,
          }}
        >
          {take.flag}
        </Text>
      ) : null}
    </ProposedRow>
  );
}
