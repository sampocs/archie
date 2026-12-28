import { ComponentRef, ReactNode, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View, type LayoutRectangle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { haptic } from "@/ui/haptics";

import { menuItemAt, menuPlace, type MenuLook, type MenuPlace } from "./queueMenu";
import { RowMenu } from "./RowMenu";

/** One thing a held row offers. */
export type HoldMenuItem = MenuLook & { onPick: () => void };

type OpenMenu = {
  items: HoldMenuItem[];
  frame: LayoutRectangle;
  preview: ReactNode;
  place: MenuPlace;
  highlighted: number | null;
};

// A finger this still for this long is a hold; moving first scrolls or swipes instead.
const HOLD_MS = 450;

/**
 * The menu a held row opens, and what the finger still holding it does: sliding onto an item and letting go picks it;
 * letting go elsewhere leaves the menu open to tap.
 */
export function useHoldMenu() {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [menu, setMenuState] = useState<OpenMenu | null>(null);
  // The lift can arrive right after the last move, before React re-renders with its highlight; this has it already.
  const latest = useRef<OpenMenu | null>(null);

  function setMenu(next: OpenMenu | null): void {
    latest.current = next;
    setMenuState(next);
  }

  function open(input: { items: HoldMenuItem[]; frame: LayoutRectangle; preview: ReactNode }): void {
    const screen = { width: window.width, height: window.height, insetTop: insets.top, insetBottom: insets.bottom };
    setMenu({ ...input, place: menuPlace(input.frame, input.items, screen), highlighted: null });
  }

  function track(x: number, y: number): void {
    const current = latest.current;
    if (!current) return;
    const highlighted = menuItemAt(current.place, x, y);
    if (highlighted === current.highlighted) return;
    if (highlighted !== null) haptic("selection");
    setMenu({ ...current, highlighted });
  }

  function release(): void {
    const current = latest.current;
    if (current?.highlighted == null) return;
    pick(current.items[current.highlighted]);
  }

  function pick(item: HoldMenuItem): void {
    setMenu(null);
    item.onPick();
  }

  const element = menu ? (
    <RowMenu
      items={menu.items}
      place={menu.place}
      highlighted={menu.highlighted}
      preview={menu.preview}
      frame={menu.frame}
      onPick={pick}
      onClose={() => setMenu(null)}
    />
  ) : null;

  return { open, track, release, element };
}

/** A row whose hold opens a menu, the same one the queue's rows open. A tap, a scroll and a swipe still work on it. */
export function HoldRow({ items, children }: { items: HoldMenuItem[]; children: ReactNode }) {
  const view = useRef<ComponentRef<typeof View>>(null);
  const menu = useHoldMenu();
  // The gesture is built once; it reads the row's current menu through this.
  const latest = useRef({ items, children, menu });
  latest.current = { items, children, menu };

  const panConfig = useMemo(() => {
    const onHold = () => {
      const { items: offered, children: preview } = latest.current;
      if (offered.length === 0) return;
      haptic("selection");
      view.current?.measureInWindow((x, y, width, height) =>
        latest.current.menu.open({ items: offered, preview, frame: { x, y, width, height } }),
      );
    };
    const onTrack = (x: number, y: number) => latest.current.menu.track(x, y);
    const onRelease = () => latest.current.menu.release();

    return {
      activateAfterLongPress: HOLD_MS,
      onActivate: () => {
        "worklet";
        scheduleOnRN(onHold);
      },
      onUpdate: (event: { absoluteX: number; absoluteY: number }) => {
        "worklet";
        scheduleOnRN(onTrack, event.absoluteX, event.absoluteY);
      },
      onDeactivate: () => {
        "worklet";
        scheduleOnRN(onRelease);
      },
    };
  }, []);
  const pan = usePanGesture(panConfig);

  return (
    <>
      <GestureDetector gesture={pan}>
        <View ref={view} collapsable={false}>
          {children}
        </View>
      </GestureDetector>
      {menu.element}
    </>
  );
}
