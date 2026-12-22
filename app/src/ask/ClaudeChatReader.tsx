import { useEffect, useRef } from "react";
import { View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import {
  chatFromSnapshot,
  claudeSharePageUrl,
  claudeSnapshotPath,
  type ImportedChat,
} from "./claudeShare";

export type ReadFailure = "unshared" | "unreadable" | "unreachable";

type Props = {
  shareId: string;
  onChat: (chat: ImportedChat) => void;
  onFailure: (failure: ReadFailure) => void;
};

// Long enough for a slow page and Cloudflare's check; past it the link reads as unreachable.
const READ_TIMEOUT_MS = 30_000;
// Cloudflare answers these while it checks the browser, then loads the page again, which reads the chat again.
const CHECKING_STATUSES = new Set([403, 429, 503]);
// WKWebView's own user agent stops before Safari's last words; with them the page sees an ordinary iPhone Safari.
const SAFARI_SUFFIX = "Version/18.0 Mobile/15E148 Safari/604.1";

/**
 * Reads a shared Claude chat on the phone, out of sight: Claude's site turns servers away, but a browser loads the
 * share page, and the page may read its own chat. So a hidden web view opens the page and, on every load, asks the
 * page's own address for the chat and hands the answer back. A load that is still Cloudflare's check is skipped.
 */
export function ClaudeChatReader({ shareId, onChat, onFailure }: Props) {
  const settled = useRef(false);

  useEffect(() => {
    const timer = setTimeout(
      () => settle(() => onFailure("unreachable")),
      READ_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
    // The reader lives for one share id; a new id mounts a new reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function settle(report: () => void): void {
    if (settled.current) return;
    settled.current = true;
    report();
  }

  function onMessage(event: WebViewMessageEvent): void {
    const reply = parseReply(event.nativeEvent.data);
    if (!reply || CHECKING_STATUSES.has(reply.status)) return;
    if (reply.status === 0) {
      settle(() => onFailure("unreachable"));
      return;
    }
    if (reply.status === 404 || reply.status === 410) {
      settle(() => onFailure("unshared"));
      return;
    }
    const chat =
      reply.status === 200 ? chatFromSnapshot(parseJson(reply.body)) : null;
    settle(() => (chat ? onChat(chat) : onFailure("unreadable")));
  }

  return (
    // Out of the layout flow, so the screen's gaps don't count it and nothing moves when it goes.
    <View
      style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}
      pointerEvents="none"
    >
      <WebView
        source={{ uri: claudeSharePageUrl(shareId) }}
        injectedJavaScript={readScript(shareId)}
        onMessage={onMessage}
        onError={() => settle(() => onFailure("unreachable"))}
        applicationNameForUserAgent={SAFARI_SUFFIX}
        // Its own store, so nothing from a sign-in elsewhere is sent and nothing it sets outlives the read.
        incognito
        style={{ width: 1, height: 1 }}
      />
    </View>
  );
}

type Reply = { status: number; body: string };

// Runs in the share page after each load; the snapshot address is same-origin there, so the page's cookies (and
// Cloudflare's clearance) go with it.
function readScript(shareId: string): string {
  const path = JSON.stringify(claudeSnapshotPath(shareId));
  return `(function () {
  if (!location.pathname.startsWith("/share/")) return;
  var send = function (status, body) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ status: status, body: body }));
  };
  fetch(${path}, { credentials: "include", headers: { Accept: "application/json" } })
    .then(function (response) { return response.text().then(function (body) { send(response.status, body); }); })
    .catch(function () { send(0, ""); });
})();
true;`;
}

function parseReply(data: string): Reply | null {
  const value = parseJson(data);
  if (typeof value !== "object" || value === null) return null;
  const { status, body } = value as Partial<Reply>;
  return typeof status === "number" && typeof body === "string"
    ? { status, body }
    : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
