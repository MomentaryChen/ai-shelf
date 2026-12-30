import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "../shared/error-boundary.js";
import { App } from "./App.js";
import { createPairTransport } from "./api.js";
import { CrashedScreen } from "./components/Screens.js";
import { pickE2eeProvider } from "./lib/e2ee-provider.js";
import { parsePairFragment } from "./lib/hash.js";
import { getMessages, htmlLang, pickLocale } from "./lib/i18n.js";
import { DeviceKeyStore, openIndexedDbStore } from "./lib/keystore.js";
import { initTheme } from "./theme-store.js";
import { trackVisualViewport } from "./viewport.js";

// Before anything is drawn: the colours chosen on this device.
initTheme();

// First thing on load: take the pairing secret out of the address bar and the
// history entry, before anything can copy, share or bookmark the URL.
const pairFragment = parsePairFragment(location.hash);
if (pairFragment.rest !== location.hash) {
  history.replaceState(history.state, "", location.pathname + location.search + pairFragment.rest);
}

const locale = pickLocale(
  navigator.languages.length > 0 ? navigator.languages : [navigator.language],
);
const messages = getMessages(locale);
document.documentElement.lang = htmlLang(locale);
document.title = messages.appName;

trackVisualViewport();

const provider = pickE2eeProvider();
const keyStore = new DeviceKeyStore(
  openIndexedDbStore(typeof indexedDB === "undefined" ? undefined : indexedDB),
  {
    webcrypto: provider.kind === "webcrypto" ? provider.crypto : null,
    // Unavailable over plain HTTP, like most of `navigator.storage`.
    persist: () => navigator.storage?.persist?.() ?? Promise.resolve(false),
  },
);

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <ErrorBoundary
      scope="phone page"
      fallback={(error) => (
        <CrashedScreen messages={messages} error={error} onReload={() => location.reload()} />
      )}
    >
      <App
        messages={messages}
        pairFragment={pairFragment}
        keyStore={keyStore}
        provider={provider}
        pairTransport={createPairTransport()}
        insecureContext={location.protocol !== "https:"}
      />
    </ErrorBoundary>,
  );
}
