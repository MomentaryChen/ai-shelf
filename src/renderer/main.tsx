import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { applyAppTheme } from "./app-theme";
import { App } from "./App";
import { RootErrorBoundary } from "./components/ErrorBoundaries";
import { loadSettings } from "./chat-settings";
import { syncMainProcessFromSettings } from "./system-tray-sync";
import { LocaleProvider } from "./i18n/LocaleProvider";
import { isFirebaseConfigured } from "./firebase/config";
import { completeGoogleRedirectSignIn, shouldHandleAuthRedirectOnLoad } from "./firebase/auth.js";
import { ensureAuthSessionSync } from "./auth-session-sync.js";
import { installOsResumeBridge } from "./os-resume";
import type { MessageKey } from "./i18n/messages/en";
import { ErrorBoundary } from "../shared/error-boundary";
import "./index.css";

const AuthBridge = lazy(() => import("./AuthBridge").then((m) => ({ default: m.AuthBridge })));

const ChatWindowApp = lazy(() =>
  import("./ChatWindowApp").then((m) => ({ default: m.ChatWindowApp })),
);
const SettingsWindowApp = lazy(() =>
  import("./SettingsWindowApp").then((m) => ({ default: m.SettingsWindowApp })),
);
const PopoutWindowApp = lazy(() =>
  import("./PopoutWindowApp").then((m) => ({ default: m.PopoutWindowApp })),
);
const AuthGoogleWindow = lazy(() =>
  import("./AuthGoogleWindow").then((m) => ({ default: m.AuthGoogleWindow })),
);

applyAppTheme(loadSettings().appTheme);
syncMainProcessFromSettings();

function parseAppRoute(): string {
  if (window.location.pathname.includes("/__/auth/")) return "auth-google";
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (!hash) return "";
  // Firebase OAuth callback — keep auth window mounted until redirect is consumed.
  if (hash.startsWith("__/auth/")) return "auth-google";
  if (hash.includes("access_token") || hash.includes("id_token")) return "auth-google";
  return hash.split("?")[0] ?? "";
}

/** The main and chat windows start their terminals again on load; a view window attaches to them. */
function reloadNote(): MessageKey | null {
  const route = parseAppRoute();
  if (route === "popout") return "errorBoundary.root.popoutNote";
  if (route === "auth-google" || route === "settings") return null;
  return "errorBoundary.root.terminalsNote";
}

function Root() {
  const [route, setRoute] = useState(parseAppRoute);

  useEffect(() => {
    const onHashChange = () => setRoute(parseAppRoute());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => installOsResumeBridge(), []);

  if (route === "chat") {
    return (
      <Suspense fallback={null}>
        <ChatWindowApp />
      </Suspense>
    );
  }
  if (route === "auth-google") {
    return (
      <Suspense fallback={null}>
        <AuthGoogleWindow />
      </Suspense>
    );
  }
  if (route === "popout") {
    return (
      <Suspense fallback={null}>
        <PopoutWindowApp />
      </Suspense>
    );
  }
  if (route === "settings") {
    return (
      <Suspense fallback={null}>
        <SettingsWindowApp
          onClose={() => {
            window.location.hash = "";
          }}
        />
      </Suspense>
    );
  }
  return <App />;
}

async function bootstrap() {
  if (shouldHandleAuthRedirectOnLoad()) {
    await completeGoogleRedirectSignIn();
  }

  ensureAuthSessionSync();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <RootErrorBoundary scope={`window ${parseAppRoute() || "main"}`} note={reloadNote}>
        <LocaleProvider>
          {isFirebaseConfigured() && (
            // Draws nothing, so its failure is only logged.
            <ErrorBoundary scope="auth bridge" fallback={() => null}>
              <Suspense fallback={null}>
                <AuthBridge />
              </Suspense>
            </ErrorBoundary>
          )}
          <Root />
        </LocaleProvider>
      </RootErrorBoundary>
    </StrictMode>,
  );
}

void bootstrap();
