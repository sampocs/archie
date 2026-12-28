import { useRouter } from "expo-router";

import { openChat } from "@/ask/openChat";
import { MoreMenu } from "@/ui/NativeMenu";

import type { TakeWithVersions } from "./takes";
import { askToDeleteTake } from "./takeMenuItems";

type TakeMenusProps = { take: TakeWithVersions };

/** The take page's ••• button and its native menu: Ask about this, Delete take. */
export function TakeMenus({ take }: TakeMenusProps) {
  const router = useRouter();

  return (
    <MoreMenu
      testID="take-more"
      items={[
        {
          label: "Ask about this",
          testID: "take-menu-ask",
          icon: "bubble.left.and.text.bubble.right",
          onPress: () => openChat(router, { kind: "take", id: take.id, title: take.title }),
        },
        {
          label: "Delete take",
          testID: "take-menu-delete",
          icon: "trash",
          startsGroup: true,
          destructive: true,
          onPress: () => askToDeleteTake(take),
        },
      ]}
    />
  );
}
