import type { useRouter } from "expo-router";

import { openChat } from "@/ask/openChat";
import { deleteTake } from "@/db/actions";
import { db } from "@/db/client";
import type { HoldMenuItem } from "@/library/HoldRow";
import { haptic } from "@/ui/haptics";

import { confirmDeleteTake } from "./prompts";
import type { TakeWithVersions } from "./takes";

/** What holding a take's row offers: the take page's Edit and menu. */
export function takeMenuItems(router: ReturnType<typeof useRouter>, take: TakeWithVersions): HoldMenuItem[] {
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
