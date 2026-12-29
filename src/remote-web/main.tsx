import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { parsePairHash } from "./lib/hash.js";
import { getMessages, htmlLang, pickLocale } from "./lib/i18n.js";
import { trackVisualViewport } from "./viewport.js";

// First thing on load: take the pairing code out of the address bar and the
// history entry, before anything can copy, share or bookmark the URL.
const pair = parsePairHash(location.hash);
if (pair.rest !== location.hash) {
  history.replaceState(history.state, "", location.pathname + location.search + pair.rest);
}

const locale = pickLocale(
  navigator.languages.length > 0 ? navigator.languages : [navigator.language],
);
const messages = getMessages(locale);
document.documentElement.lang = htmlLang(locale);
document.title = messages.appName;

trackVisualViewport();

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<App messages={messages} pairCode={pair.code} />);
}
