import { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";

import { EditProposalCard } from "@/edits/EditProposalCard";
import { viewOfWire } from "@/edits/types";
import { useConversationProposals } from "@/edits/useProposals";
import { requestSync } from "@/sync/useSync";
import { SelectableText } from "@/theme/components/SelectableText";
import { Text } from "@/theme/components/Text";
import { useTheme } from "@/theme/useTheme";

import { AnswerView } from "./AnswerView";
import { storedPick, type CardPick } from "./cardPick";
import { CardPickBlock } from "./CardPickBlock";
import {
  openCardChanges,
  viewOfCardChangesWire,
  type CardChangesView,
} from "./cardChanges";
import { CardChangesProposal } from "./CardChangesProposal";
import { CardSetProposal } from "./CardSetProposal";
import {
  cardSetChoice,
  choiceLine,
  MAKE_CARDS_MESSAGE,
  pickRows,
  picksOf,
  startingPicks,
  UPDATE_CARDS_MESSAGE,
  shownCardSetStatus,
  storedChoice,
  ticksOf,
  viewOfCardSetWire,
  type CardSetChoice,
  type CardSetPicks,
  type CardSetView,
  type PickPart,
  type TickedSet,
} from "./cardSets";
import { MakeCardsButton, UpdateCardsRow } from "./EndCardsRow";
import { endCards } from "./makeCards";
import {
  groupSections,
  liveView,
  STILL_ANSWERING,
  unansweredState,
} from "./sections";
import { parseSegments, type AboutKind, type MessageRow } from "./types";
import { useConversationCardChanges } from "./useCardChanges";
import {
  useCardSetTicks,
  useChatItemId,
  useConversationCardSets,
} from "./useCardSets";
import {
  useChatSession,
  type PendingQuestion,
  type SendQuestion,
} from "./useChatSession";

// How often a chat waiting on an answer the server is still finishing asks for a sync.
const ANSWER_POLL_MS = 5_000;

/** Everything a chat's thread reads and does, from `useChatThread`; the screen around it reads the first four. */
export type ChatThreadState = {
  pending: PendingQuestion | null;
  send: SendQuestion;
  // A question with no answer and no overlay: still being finished ("waiting") or given up on ("failed").
  unanswered: "waiting" | "failed" | null;
  // While a card set waits on a decision, the composer invites changes to it.
  openCardSet: boolean;
  // The latest stored set still waiting on Save or Discard, which Update cards and the end-of-chat Save act on.
  openStoredSet: CardSetView | null;
  messages: MessageRow[];
  cardSets: Map<string, CardSetView[]>;
  picksFor: (view: CardSetView) => CardSetPicks;
  togglePick: (view: CardSetView, part: PickPart, index: number) => void;
  proposals: ReturnType<typeof useConversationProposals>;
  cardChanges: Map<string, CardChangesView[]>;
  // The card changes still waiting on Apply or Discard, which the bar above the composer offers once they scroll away.
  openChanges: CardChangesView | null;
  // Card changes' Keep ticks (a proposal's rows passed as `cards`), held here like a card set's.
  changeTicksFor: (view: TickedSet) => boolean[];
  toggleChange: (view: TickedSet, index: number) => void;
  updating: boolean;
  aboutKind: string | null;
  aboutKnown: boolean;
};

/**
 * A chat's thread state: its stored card sets, card changes and proposals, the Keep ticks, the live question (`useChatSession`), and
 * the unanswered-question poll. `about` is sent with the question that creates the chat.
 */
export function useChatThread(input: {
  conversationId: string;
  messages: MessageRow[];
  about: { kind: AboutKind; id: string } | null;
  // What the stored chat is about, for a chat opened after it was created (`about` is only for the first question).
  aboutKind?: string | null;
  // False until the stored chat's row has been read, so a card chat never flashes Make cards before its kind is known.
  aboutKnown?: boolean;
}): ChatThreadState {
  const { conversationId, messages, about } = input;
  const cardSets = useConversationCardSets(conversationId);
  const { ticks, toggle } = useCardSetTicks();
  // Ticks an earlier question stored back a set up after a remount; toggled ticks win over them.
  const picksFor = useCallback(
    (view: CardSetView) => picksOf(ticks, messages, view),
    [ticks, messages],
  );
  const togglePick = useCallback(
    (view: CardSetView, part: PickPart, index: number) =>
      toggle(pickRows(view, part), index, startingPicks(messages, view, part)),
    [toggle, messages],
  );

  // The next question carries the open set's ticks when they differ from how it was proposed. Only a stored set can be open then: a
  // live answer blocks sending until its rows land. The latest proposed one is the open one.
  const openStoredSet = useMemo(
    () =>
      [...cardSets.values()]
        .flat()
        .findLast((cardSet) => cardSet.status === "proposed") ?? null,
    [cardSets],
  );
  const choice = useMemo(
    () =>
      cardSetChoice(
        openStoredSet,
        openStoredSet ? picksFor(openStoredSet) : null,
      ),
    [openStoredSet, picksFor],
  );
  const { pending, send } = useChatSession({
    conversationId,
    messages,
    about,
    cardSetChoice: choice,
  });

  // A question with no answer and no overlay (the app was relaunched, or the chat reopened): the server may still be
  // finishing it. Poll for the answer while it is young, and re-read the clock so it turns failed after 3 minutes.
  const [, setTick] = useState(0);
  const unanswered = pending ? null : unansweredState(messages, Date.now());
  useEffect(() => {
    if (unanswered !== "waiting") return;
    const poll = setInterval(() => {
      requestSync();
      setTick((tick) => tick + 1);
    }, ANSWER_POLL_MS);
    return () => clearInterval(poll);
  }, [unanswered]);

  const proposals = useConversationProposals(conversationId);
  const cardChanges = useConversationCardChanges(conversationId);
  const openChanges = useMemo(
    () =>
      openCardChanges(cardChanges, (pending?.live.cardChanges.length ?? 0) > 0),
    [cardChanges, pending],
  );
  const changeTicks = useCardSetTicks();
  const changeTicksFor = useCallback(
    (view: TickedSet) => ticksOf(changeTicks.ticks, view),
    [changeTicks.ticks],
  );
  const toggleChangeTicks = changeTicks.toggle;
  const toggleChange = useCallback(
    (view: TickedSet, index: number) => toggleChangeTicks(view, index, null),
    [toggleChangeTicks],
  );
  // Once the chat has saved its Library item, a later Save updates that item.
  const updating = useChatItemId(conversationId) !== null;
  const cardSetLive = (pending?.live.cardSets.length ?? 0) > 0;
  const openCardSet =
    (pending?.live.cardSets ?? []).some((wire) => wire.status === "proposed") ||
    [...cardSets.values()]
      .flat()
      .some(
        (cardSet) => shownCardSetStatus(cardSet, cardSetLive) === "proposed",
      );

  const aboutKind = input.aboutKind ?? about?.kind ?? null;
  const aboutKnown = input.aboutKnown ?? true;
  return {
    pending,
    send,
    unanswered,
    openCardSet,
    openStoredSet,
    messages,
    cardSets,
    picksFor,
    togglePick,
    proposals,
    cardChanges,
    openChanges,
    changeTicksFor,
    toggleChange,
    updating,
    aboutKind,
    aboutKnown,
  };
}

type ChatThreadProps = {
  thread: ChatThreadState;
  online: boolean;
  onToast: (message: string) => void;
  // After Apply wrote a card-changes proposal's cards (a card page opened from a review goes back to it).
  onCardChangesApplied?: () => void;
};

/**
 * A chat's turns: stored questions and answers (with their edit proposals, card sets and card changes), an unanswered question's
 * waiting or failed answer, and the live question's overlay.
 */
export function ChatThread({
  thread,
  online,
  onToast,
  onCardChangesApplied,
}: ChatThreadProps) {
  const {
    pending,
    send,
    unanswered,
    openStoredSet,
    messages,
    cardSets,
    picksFor,
    togglePick,
    proposals,
    cardChanges,
    openChanges,
    changeTicksFor,
    toggleChange,
    updating,
    aboutKind,
    aboutKnown,
  } = thread;
  const turns = useMemo(
    () => messages.filter((message) => message.id !== pending?.userMessageId),
    [messages, pending],
  );
  const endOffer = endCards({
    turns,
    hasCardSet: (id) => cardSets.has(id),
    aboutKind,
    questionInFlight: pending !== null || unanswered !== null,
    openSet: openStoredSet !== null,
    openChanges: openChanges !== null,
  });
  // One question at a time: a row's switch between card and take waits for the answer being written.
  const askAboutSet =
    pending !== null || unanswered !== null
      ? null
      : (message: string) => {
          send(message, false);
        };
  const offerEnd = aboutKnown ? endOffer : null;
  const endFooter = (index: number) => {
    if (offerEnd?.update && openStoredSet) {
      return (
        <UpdateCardsRow
          index={index}
          openSet={openStoredSet}
          picks={picksFor(openStoredSet)}
          online={online}
          onUpdate={() => send(UPDATE_CARDS_MESSAGE, false)}
          onToast={onToast}
        />
      );
    }
    return (
      <MakeCardsButton
        index={index}
        onPress={() => send(MAKE_CARDS_MESSAGE, false)}
      />
    );
  };
  const unansweredQuestion = unanswered ? messages.at(-1) : undefined;
  // Targets with a proposal in the live answer: older still-proposed ones for them are superseded.
  const liveTargets = new Set(
    (pending?.live.proposals ?? []).map(
      (wire) => `${wire.target_kind}:${wire.target_id}`,
    ),
  );
  // Only the latest answer with edit proposals keeps Apply, Discard and Undo, so edits can't be acted on out of order;
  // once the live answer proposes, no stored one is the latest.
  const latestProposals =
    (pending?.live.proposals.length ?? 0) > 0
      ? null
      : latestProposalAnswer(turns, proposals);
  // A set in the live answer replaces every still-proposed stored one, as the server does when it saves it.
  const cardSetLive = (pending?.live.cardSets.length ?? 0) > 0;
  // Likewise, card changes in the live answer replace every still-proposed stored one.
  const cardChangesLive = (pending?.live.cardChanges.length ?? 0) > 0;
  const renderCardChanges = (
    view: CardChangesView,
    ready: boolean,
    replacedLive: boolean,
  ) => {
    const rows = { id: view.id, cards: view.changes };
    return (
      <CardChangesProposal
        key={view.id}
        changes={view}
        ready={ready}
        online={online}
        replacedLive={replacedLive}
        kept={changeTicksFor(rows)}
        onToggle={(index) => toggleChange(rows, index)}
        onToast={onToast}
        onApplied={onCardChangesApplied}
      />
    );
  };

  return (
    <>
      {turns.map((message, index) =>
        message.role === "user" ? (
          <Question
            key={message.id}
            text={message.text}
            index={index}
            choice={storedChoice(message.segments)}
            pick={storedPick(message.segments)}
          />
        ) : (
          <AnswerView
            key={message.id}
            index={index}
            sections={groupSections(parseSegments(message.segments))}
            quietLabels={
              (proposals.get(message.id) ?? []).length > 0 ||
              cardSets.has(message.id) ||
              cardChanges.has(message.id)
            }
            failed={message.status === "failed"}
            onRetry={() => retry(turns, index, send)}
            footer={
              message.id === offerEnd?.answerId ? endFooter(index) : undefined
            }
          >
            {(proposals.get(message.id) ?? []).map((proposal) => (
              <EditProposalCard
                key={proposal.id}
                proposal={proposal}
                ready
                online={online}
                supersededLive={liveTargets.has(
                  `${proposal.targetKind}:${proposal.targetId}`,
                )}
                latest={message.id === latestProposals}
                onToast={onToast}
              />
            ))}
            {(cardSets.get(message.id) ?? []).map((cardSet) => (
              <CardSetProposal
                key={cardSet.id}
                cardSet={cardSet}
                ready
                online={online}
                replacedLive={cardSetLive}
                updating={updating}
                picks={picksFor(cardSet)}
                onToggle={(part, index) => togglePick(cardSet, part, index)}
                onAsk={askAboutSet}
                onToast={onToast}
              />
            ))}
            {(cardChanges.get(message.id) ?? []).map((view) =>
              renderCardChanges(view, true, cardChangesLive),
            )}
          </AnswerView>
        ),
      )}
      {unansweredQuestion ? (
        <AnswerView
          index={turns.length}
          sections={[]}
          thinking={unanswered === "waiting" ? STILL_ANSWERING : null}
          sentAt={new Date(unansweredQuestion.createdAt).getTime()}
          failed={unanswered === "failed"}
          onRetry={() =>
            send(
              unansweredQuestion.text,
              unansweredQuestion.webSearch === 1,
              storedPick(unansweredQuestion.segments),
            )
          }
        />
      ) : null}
      {pending ? (
        <>
          <Question
            text={pending.text}
            index={turns.length}
            choice={pending.cardSetChoice}
            pick={pending.cardPick}
          />
          <AnswerView
            index={turns.length + 1}
            {...liveView(pending.live)}
            sentAt={pending.sentAt}
            quietLabels={
              pending.live.proposals.length > 0 ||
              pending.live.cardSets.length > 0 ||
              pending.live.cardChanges.length > 0
            }
            failed={pending.live.failed}
            onRetry={() =>
              send(pending.text, pending.webSearch, pending.cardPick)
            }
          >
            {pending.live.proposals.map((wire) => {
              const view = viewOfWire(wire);
              if (view === null) return null;
              return (
                <EditProposalCard
                  key={wire.id}
                  proposal={view}
                  ready={pending.live.messageId !== null}
                  online={online}
                  onToast={onToast}
                />
              );
            })}
            {pending.live.cardSets.map((wire) => {
              const view = viewOfCardSetWire(wire);
              return (
                <CardSetProposal
                  key={wire.id}
                  cardSet={view}
                  ready={pending.live.messageId !== null}
                  online={online}
                  updating={updating}
                  picks={picksFor(view)}
                  onToggle={(part, index) => togglePick(view, part, index)}
                  onAsk={null}
                  onToast={onToast}
                />
              );
            })}
            {pending.live.cardChanges.map((wire) => {
              const view = viewOfCardChangesWire(wire);
              return view === null
                ? null
                : renderCardChanges(
                    view,
                    pending.live.messageId !== null,
                    false,
                  );
            })}
          </AnswerView>
        </>
      ) : null}
    </>
  );
}

/** The id of the latest stored answer that proposed edits, or null when none did. */
function latestProposalAnswer(
  turns: MessageRow[],
  proposals: Map<string, unknown[]>,
): string | null {
  return (
    turns.findLast((turn) => (proposals.get(turn.id) ?? []).length > 0)?.id ??
    null
  );
}

/**
 * Try again on a stored failed answer: send its question again, with the web search it was sent with (older builds'
 * globe) and the cards it was asked about from review.
 */
function retry(
  turns: {
    role: string;
    text: string;
    webSearch: number;
    segments: string | null;
  }[],
  answerIndex: number,
  send: SendQuestion,
): void {
  const question = turns
    .slice(0, answerIndex)
    .findLast((turn) => turn.role === "user");
  if (question)
    send(
      question.text,
      question.webSearch === 1,
      storedPick(question.segments),
    );
}

/** A question, under the cards it was asked about when it came from review's card sheet. */
function Question({
  text,
  index,
  choice,
  pick,
}: {
  text: string;
  index: number;
  choice: CardSetChoice | null;
  pick: CardPick | null;
}) {
  if (!pick) return <UserBubble text={text} index={index} choice={choice} />;
  return (
    <>
      <CardPickBlock pick={pick} index={index} />
      <UserBubble text={text} index={index} choice={choice} />
    </>
  );
}

/** A question, with a muted "Kept 3 of 5 cards · 1 of 2 takes" under it when it carried the open card set's Keep ticks. */
function UserBubble({
  text,
  index,
  choice,
}: {
  text: string;
  index: number;
  choice: CardSetChoice | null;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        alignSelf: "flex-end",
        alignItems: "flex-end",
        maxWidth: "85%",
        gap: theme.spacing.xs,
      }}
    >
      <View
        testID={`chat-user-${index}`}
        style={{
          backgroundColor: theme.colors.bubble,
          borderRadius: theme.radii.card,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.sm,
        }}
      >
        <SelectableText>{text}</SelectableText>
      </View>
      {choice ? (
        <Text
          testID={`chat-user-${index}-kept`}
          variant="secondary"
          tone="ink3"
        >
          {choiceLine(choice)}
        </Text>
      ) : null}
    </View>
  );
}
