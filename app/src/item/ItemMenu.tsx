import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking } from "react-native";

import { openChat } from "@/ask/openChat";
import { goDeeper, queuePrimer, requestPrimer, setCardsOff, setRead, setSourceTopic } from "@/db/actions";
import { db } from "@/db/client";
import type * as schema from "@/db/schema";
import { readingMinutes } from "@/library/primer";
import { deleteWithUndo } from "@/ui/deleteWithUndo";
import { haptic } from "@/ui/haptics";
import { MoreMenu, type MenuItem } from "@/ui/NativeMenu";
import { SnoozeSheet } from "@/ui/SnoozeSheet";
import { TopicChooserSheet } from "@/ui/TopicChooserSheet";

import { CHAT_KIND } from "@/ui/sourceLabels";

import { makeCardsAction } from "./cardsMenu";
import type { SourceCardsPath } from "./sourceCards";
import { startSourceCards } from "./startSourceCards";
import { originalUrl } from "./originalUrl";
import { EpisodesSheet } from "./EpisodesSheet";
import { queueEntries } from "./menuVisibility";
import { primerButtonKind } from "./primerButtonKind";

type SourceRow = typeof schema.sources.$inferSelect;
type ItemMenuProps = {
  source: SourceRow;
  cardCount: number;
  // Where Make cards goes on an item whose cards come from a chat; null without Ask on this account.
  cardsPath: SourceCardsPath | null;
  primerWords: number | null;
  // Whether the item's primer is opened (or asked for) from here; books show theirs on the page.
  primerEntry: boolean;
  summaryVersions: number;
  primerVersions: number;
  onOpenVersions: (kind: "summary" | "primer") => void;
  // Called just before the item goes, while its page is still showing it.
  onDelete: () => void;
};
type Panel = "topic" | "snooze" | "episodes" | null;

/**
 * The ••• button and its native menu, grouped by how often each is used: [Ask about this, Primer, Open original] [Snooze…, Mark as
 * read/unread] [Queue the primer, Make cards, Edit cards, Remove cards, Change topic, Summary versions, Primer
 * versions, Wrong episode?] [Delete]; and the sheets its picker entries open once the menu has closed.
 */
export function ItemMenu({
  source,
  cardCount,
  cardsPath,
  primerWords,
  primerEntry,
  summaryVersions,
  primerVersions,
  onOpenVersions,
  onDelete,
}: ItemMenuProps) {
  const router = useRouter();
  const [panel, setPanel] = useState<Panel>(null);
  const inInbox = source.state === "inbox" || source.state === "briefed";
  const isRead = source.readAt !== null;
  const queue = queueEntries(source, primerWords);
  const primerQueued = source.primerQueuePosition !== null;
  const makeCards = makeCardsAction(source, cardCount, cardsPath);
  const hasCards = source.cardsOff === 0 && cardCount > 0;

  const items: MenuItem[] = [
    {
      testID: "menu-ask",
      label: "Ask about this",
      icon: "bubble.left.and.text.bubble.right",
      onPress: () => openChat(router, { kind: "source", id: source.id, title: source.title ?? source.url }),
    },
    ...(primerEntry ? primerItems(router, source, primerWords) : []),
    ...(originalUrl(source.url)
      ? [{ testID: "menu-open-original", label: "Open original", icon: "safari", onPress: () => void Linking.openURL(source.url) }]
      : []),
    ...(!queue.snooze
      ? []
      : [{ testID: "menu-snooze", label: "Snooze…", icon: "clock", startsGroup: true, onPress: () => setPanel("snooze") }]),
    ...(source.kind === "newsletter" && inInbox
      ? [
          {
            testID: "menu-read",
            label: isRead ? "Mark as unread" : "Mark as read",
            icon: isRead ? "envelope.badge" : "envelope.open",
            onPress: () => {
              setRead(db, source.id, !isRead);
            },
          },
        ]
      : []),
    ...(!queue.queuePrimer
      ? []
      : [
          {
            testID: "menu-queue-primer",
            label: primerQueued ? "Primer is queued" : "Queue the primer",
            icon: "text.badge.plus",
            startsGroup: true,
            onPress: () => {
              queuePrimer(db, source.id, !primerQueued);
              haptic("success");
            },
          },
        ]),
    ...(makeCards
      ? [
          {
            testID: "menu-review-cards",
            label: "Make cards",
            icon: "rectangle.stack.badge.plus",
            onPress: () => {
              if (makeCards.kind === "go_deeper") goDeeper(db, source.id);
              else if (makeCards.kind === "cards_on" || source.cardsOff === 1) setCardsOff(db, source.id, false);
              haptic("success");
              if (makeCards.kind !== "cards_on" && cardsPath !== null) startSourceCards(router, source, cardsPath);
            },
          },
        ]
      : []),
    ...(hasCards
      ? [
          {
            testID: "menu-edit-cards",
            label: "Edit cards",
            icon: "square.and.pencil",
            onPress: () => editCards(router, source),
          },
          {
            testID: "menu-cards-off",
            label: "Remove cards",
            icon: "rectangle.stack.badge.minus",
            onPress: () => {
              setCardsOff(db, source.id, true);
              haptic("success");
            },
          },
        ]
      : []),
    { testID: "menu-change-topic", label: "Change topic", icon: "tag", onPress: () => setPanel("topic") },
    ...(summaryVersions > 1
      ? [{ testID: "menu-summary-versions", label: "Summary versions", icon: "clock.arrow.circlepath", onPress: () => onOpenVersions("summary") }]
      : []),
    ...(primerVersions > 1
      ? [{ testID: "menu-primer-versions", label: "Primer versions", icon: "clock.arrow.circlepath", onPress: () => onOpenVersions("primer") }]
      : []),
    ...(source.kind === "podcast"
      ? [{ testID: "menu-episode", label: "Wrong episode?", icon: "waveform", onPress: () => setPanel("episodes") }]
      : []),
    {
      testID: "menu-delete",
      label: "Delete",
      icon: "trash",
      destructive: true,
      startsGroup: true,
      onPress: () => {
        onDelete();
        deleteWithUndo("source", source.id);
        router.back();
      },
    },
  ];

  return (
    <>
      <MoreMenu testID="item-more" items={items} />
      <TopicChooserSheet
        visible={panel === "topic"}
        onClose={() => setPanel(null)}
        title="Change topic"
        onChoose={(topic) => {
          setSourceTopic(db, source.id, topic.id);
        }}
      />
      <SnoozeSheet target="source" id={source.id} visible={panel === "snooze"} onClose={() => setPanel(null)} />
      <EpisodesSheet sourceId={source.id} visible={panel === "episodes"} onClose={() => setPanel(null)} />
    </>
  );
}

/**
 * Edit cards opens a chat on the item's current cards, which its model also sees (with their ids), so the owner can ask
 * for any change and gets it back as one card-changes proposal. A chat item's cards came from its own chat, so that chat opens instead.
 */
function editCards(router: ReturnType<typeof useRouter>, source: SourceRow): void {
  if (source.kind === CHAT_KIND && source.chatConversationId) {
    router.push({ pathname: "/ask/[id]", params: { id: source.chatConversationId } });
    return;
  }
  openChat(router, { kind: "source", id: source.id, title: source.title ?? source.url }, undefined, false, {
    editCards: true,
  });
}

/**
 * The item's primer: "Primer · N min" opens it ("Primer · read" once opened), "Create primer" asks for a newsletter's,
 * and nothing shows while one is being written or when there's none.
 */
function primerItems(router: ReturnType<typeof useRouter>, source: SourceRow, primerWords: number | null): MenuItem[] {
  const kind = primerButtonKind(source, primerWords);
  if (kind === "open" && primerWords !== null) {
    const opened = source.primerOpenedAt !== null;
    return [
      {
        testID: "menu-primer",
        label: opened ? "Primer · read" : `Primer · ${readingMinutes(primerWords)} min`,
        icon: "book",
        onPress: () => router.push({ pathname: "/primer/[id]", params: { id: source.id } }),
      },
    ];
  }
  if (kind === "create") {
    return [
      {
        testID: "menu-primer",
        label: "Create primer",
        icon: "book",
        onPress: () => {
          requestPrimer(db, source.id);
          haptic("success");
        },
      },
    ];
  }
  return [];
}
