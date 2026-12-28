import { useSegments } from "expo-router";
import { useCallback } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { TAB_BAR_HEIGHT } from "@/theme/tabBarInset";
import { useTheme } from "@/theme/useTheme";

import { Toast } from "./Toast";
import { actOnToast, expireToast, useShownToast, type ShownToast } from "./toasts";

/** Draws `showToast`'s message, once for the whole app: pinned to the screen, and above the tab bar where there is one. */
export function ToastRoot() {
  const toast = useShownToast();
  if (!toast) return null;
  // Keyed, so a message that replaces another gets its own full time on screen.
  return <PinnedToast key={toast.id} toast={toast} />;
}

function PinnedToast({ toast }: { toast: ShownToast }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const onTab = useSegments()[0] === "(tabs)";
  const expire = useCallback(() => expireToast(toast.id), [toast.id]);

  return (
    <Toast
      message={toast.message}
      actionLabel={toast.actionLabel}
      onAction={toast.onAction ? () => actOnToast(toast.id) : undefined}
      onHide={expire}
      bottom={insets.bottom + theme.spacing.lg + (onTab ? TAB_BAR_HEIGHT : 0)}
    />
  );
}
