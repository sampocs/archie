// The card set a review card belongs to: every live card from the same origin (its source, take, topic primer or
// chat), for the session's "All N cards" sheet. Kept pure so it can be tested.
import type { AboutKind } from "@/ask/types";

import { cardOrigin, type CardOrigin, type ReviewData } from "./eligibility";
import { orderCards } from "./session";
import type { CardRow } from "./types";

// A chat card's set is named after its chat, or this when the chat has no title (or isn't on the phone).
const UNTITLED_CHAT = "Chat";

// How to edit the set in a chat: a new chat about its item, or the chat its cards came from.
export type CardSetChat =
  | { kind: "about"; about: { kind: AboutKind; id: string; title: string } }
  | { kind: "conversation"; id: string };

export type CardSet = { title: string; cards: CardRow[]; chat: CardSetChat };

type KnownOrigin = Exclude<CardOrigin, { kind: "unknown" }>;

/**
 * The live cards (not deleted, reviewable or not) from the card's origin in session order, the origin's title and how
 * to open a chat about them. Null for an origin this phone doesn't know, or whose item it doesn't have.
 */
export function cardSetOf(card: CardRow, data: ReviewData): CardSet | null {
  const origin = cardOrigin(card);
  if (origin.kind === "unknown") return null;

  const named = titleAndChat(origin, data);
  if (named === null) return null;

  const key = originKey(origin);
  const cards = data.cards.filter((candidate) => {
    if (candidate.deletedAt !== null) return false;
    const candidateOrigin = cardOrigin(candidate);
    return candidateOrigin.kind !== "unknown" && originKey(candidateOrigin) === key;
  });
  return { ...named, cards: orderCards(cards) };
}

// The same lookups `cardOriginLabel` uses: a source's title (or its link), a take's, a primer's topic name, a chat's.
function titleAndChat(origin: KnownOrigin, data: ReviewData): { title: string; chat: CardSetChat } | null {
  const about = (kind: AboutKind, id: string, title: string) =>
    ({ title, chat: { kind: "about", about: { kind, id, title } } }) as const;

  switch (origin.kind) {
    case "source": {
      const source = data.sourcesById.get(origin.sourceId);
      return source && source.deletedAt === null ? about("source", source.id, source.title ?? source.url) : null;
    }
    case "take": {
      const take = data.takesById.get(origin.takeId);
      return take ? about("take", take.id, take.title) : null;
    }
    case "topicPrimer": {
      const primer = data.topicPrimersById.get(origin.topicPrimerId);
      const topic = primer ? data.topicsById.get(primer.topicId) : undefined;
      return primer && topic ? about("topic_primer", primer.id, topic.name) : null;
    }
    case "conversation": {
      const title = data.conversationsById.get(origin.conversationId)?.title || UNTITLED_CHAT;
      return { title, chat: { kind: "conversation", id: origin.conversationId } };
    }
  }
}

function originKey(origin: KnownOrigin): string {
  switch (origin.kind) {
    case "source":
      return `source:${origin.sourceId}`;
    case "take":
      return `take:${origin.takeId}`;
    case "topicPrimer":
      return `topicPrimer:${origin.topicPrimerId}`;
    case "conversation":
      return `conversation:${origin.conversationId}`;
  }
}
