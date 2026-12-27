import { useEffect, useRef } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { captureFromMessage, MIN_PAGE_WORDS, type PageCapture } from "./pageReads";

/** `unreadable`: the page opened but never showed an article. `unreachable`: it didn't open at all. */
export type PageReadFailure = "unreadable" | "unreachable";

type Props = {
  url: string;
  onRead: (capture: PageCapture) => void;
  onFailure: (failure: PageReadFailure) => void;
};

// Long enough for a slow page and a site's browser check.
const READ_TIMEOUT_MS = 30_000;
// The page is gone; waiting won't bring it.
const GONE_STATUSES = new Set([404, 410]);
// WKWebView's own user agent stops before Safari's last words; with them the page sees an ordinary iPhone Safari.
const SAFARI_SUFFIX = "Version/18.0 Mobile/15E148 Safari/604.1";
// A phone-sized page inside a zero-sized box: sites lay out (and `innerText` reads) as they would in Safari.
const PAGE_SIZE = { width: 390, height: 844 };

/**
 * Reads one article on the phone, out of sight: some sites turn servers away but open for a browser. A hidden web view
 * loads the page, and once its text has stopped growing the page hands it back, as the share sheet's
 * `preprocessing.js` does in Safari. A page that answers an error (a browser check, say) is waited out: when the check
 * passes the site loads the real page, which is read in its turn.
 */
export function PageReader({ url, onRead, onFailure }: Props) {
  const settled = useRef(false);
  const opened = useRef(false);
  const answeredError = useRef(false);

  function settle(report: () => void): void {
    if (settled.current) return;
    settled.current = true;
    report();
  }

  useEffect(() => {
    const timer = setTimeout(
      () => settle(() => onFailure(opened.current ? "unreadable" : "unreachable")),
      READ_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
    // The reader lives for one page; another page mounts another reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View
      style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}
      pointerEvents="none"
      accessibilityElementsHidden
    >
      <WebView
        source={{ uri: url }}
        style={PAGE_SIZE}
        applicationNameForUserAgent={SAFARI_SUFFIX}
        // Its own store, so nothing from a sign-in elsewhere is sent and nothing the page sets outlives the read.
        incognito
        mediaPlaybackRequiresUserAction
        // Every address comes to the check below; without this, one the list doesn't cover is opened in another app.
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={(request) => /^(https?|about|blob|data):/i.test(request.url)}
        injectedJavaScriptBeforeContentLoaded={SILENCE_DIALOGS}
        injectedJavaScript={READ_SCRIPT}
        onLoadStart={() => {
          answeredError.current = false;
        }}
        onHttpError={({ nativeEvent }) => {
          opened.current = true;
          answeredError.current = true;
          if (GONE_STATUSES.has(nativeEvent.statusCode)) settle(() => onFailure("unreadable"));
        }}
        onLoad={() => {
          opened.current = true;
        }}
        onError={() => settle(() => onFailure("unreachable"))}
        onMessage={({ nativeEvent }) => {
          if (answeredError.current) return;
          const capture = captureFromMessage(nativeEvent.data);
          if (capture) settle(() => onRead(capture));
        }}
      />
    </View>
  );
}

// A page's own alert would show over the app as if Archie had raised it.
const SILENCE_DIALOGS = `
window.alert = function () {};
window.confirm = function () { return false; };
window.prompt = function () { return null; };
true;`;

// Runs in the page after each load. Reads the longest <article> (a page can hold teaser cards of others), or the body
// when none has enough words, and sends it once two looks a second apart agree.
const READ_SCRIPT = `(function () {
  var words = function (text) { return text.split(/\\s+/).filter(Boolean).length; };
  var lastLength = -1;
  var look = function () {
    var text = "";
    document.querySelectorAll("article").forEach(function (article) {
      if (article.innerText.length > text.length) text = article.innerText;
    });
    if (words(text) < ${MIN_PAGE_WORDS} && document.body) text = document.body.innerText;
    if (text.length === lastLength && words(text) >= ${MIN_PAGE_WORDS}) {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({ path: location.pathname, title: document.title, text: text })
      );
    }
    lastLength = text.length;
  };
  look();
  setInterval(look, 1000);
})();
true;`;
