import type { useRouter } from "expo-router";

import { openChat } from "@/ask/openChat";
import { changeTakeKind, deleteTake } from "@/db/actions";
import { db } from "@/db/client";
import type { HoldMenuItem } from "@/library/HoldRow";
import { haptic } from "@/ui/haptics";

import { confirmDeleteTake } from "./prompts";
import { asTakeKind, TAKE_KIND_LABELS, type TakeKind, type TakeWithVersions } from "./takes";

/** What holding a take's row offers: the take page's Edit and menu, with the two kinds as one switch. */
export function takeMenuItems(router: ReturnType<typeof useRouter>, take: TakeWithVersions): HoldMenuItem[] {
  const otherKind: TakeKind = asTakeKind(take.kind) === "opinion" ? "talking_point" : "opinion";

  return [
    {
      action: "ask",
      label: "Ask about this",
      icon: "bubble.left.and.text.bubble.right",
      onPick: () => openChat(router, { kind: "take", id: take.id, title: take.title }),
    },
    {
      action: "edit",
      label: "Edit",
      icon: "pencil",
      onPick: () => router.push({ pathname: "/take/edit", params: { id: take.id } }),
    },
    {
      action: "kind",
      label: `Change to ${TAKE_KIND_LABELS[otherKind].toLowerCase()}`,
      icon: "arrow.left.arrow.right",
      onPick: () => {
        changeTakeKind(db, take.id, otherKind);
        haptic("success");
      },
    },
    { action: "delete", label: "Delete take", icon: "trash", destructive: true, startsGroup: true, onPick: () => askToDeleteTake(take) },
  ];
}

/** Deleting a take takes its versions and cards with it, so it asks first. */
export function askToDeleteTake(take: TakeWithVersions): void {
  confirmDeleteTake({
    title: take.title,
    onConfirm: () => {
      deleteTake(db, take.id);
      haptic("success");
    },
  });
}
