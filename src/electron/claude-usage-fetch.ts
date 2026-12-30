import { BrowserWindow, session } from "electron";
import {
  isProviderLoginUrl,
  isUsageAuthUnavailable,
  UsageAuthUnavailableError,
} from "../usage/auth-unavailable.js";
import { USAGE_PROBE_PARTITION } from "./external-navigation-policy.js";

export interface ClaudeBrowserCookies {
  sessionKey: string;
  lastActiveOrg?: string;
  cfClearance?: string;
}

const LOAD_TIMEOUT_MS = 45_000;

let gate: Promise<void> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = gate.then(fn, fn);
  gate = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function setCookies(ses: Electron.Session, cookies: ClaudeBrowserCookies): Promise<void> {
  const base = {
    url: "https://claude.ai",
    domain: ".claude.ai",
    path: "/",
    secure: true,
    sameSite: "no_restriction" as const,
  };

  await ses.cookies.set({
    ...base,
    name: "sessionKey",
    value: cookies.sessionKey,
    httpOnly: true,
  });

  if (cookies.lastActiveOrg) {
    await ses.cookies.set({
      ...base,
      name: "lastActiveOrg",
      value: cookies.lastActiveOrg,
      httpOnly: false,
    });
  }

  if (cookies.cfClearance) {
    await ses.cookies.set({
      ...base,
      name: "cf_clearance",
      value: cookies.cfClearance,
      httpOnly: false,
    });
  }
}

/**
 * Load claude.ai in a hidden Chromium window (same TLS as a real browser), then call the API
 * with credentials: include so Cloudflare clearance is obtained in-process.
 * An expired session redirects to login. That stays in this hidden window and is reported
 * as "can't query" — it must not open the system browser or steal the cost page.
 */
export function fetchClaudeApiInBrowser(
  cookies: ClaudeBrowserCookies,
  apiPath: string,
): Promise<unknown> {
  return enqueue(async () => {
    const ses = session.fromPartition(USAGE_PROBE_PARTITION);
    await setCookies(ses, cookies);

    const win = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      width: 900,
      height: 700,
      webPreferences: {
        partition: USAGE_PROBE_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.webContents.removeAllListeners("will-navigate");
    win.webContents.removeAllListeners("will-redirect");
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    // Set by the navigation listeners, which control flow analysis does not see.
    let authFailed = false as boolean;
    const loginNoticed = new Promise<never>((_, reject) => {
      const onUrl = (_event: Electron.Event, url: string) => {
        if (!isProviderLoginUrl(url)) return;
        authFailed = true;
        reject(new UsageAuthUnavailableError());
      };
      win.webContents.on("will-redirect", onUrl);
      win.webContents.on("will-navigate", onUrl);
      win.webContents.on("did-navigate", onUrl);
      win.webContents.on("did-redirect-navigation", onUrl);
    });
    void loginNoticed.catch(() => undefined);

    try {
      const load = win.loadURL("https://claude.ai/settings/usage");
      void load.catch(() => undefined);
      try {
        await Promise.race([
          load,
          loginNoticed,
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error("Timed out loading claude.ai")), LOAD_TIMEOUT_MS);
          }),
        ]);
      } catch (err: unknown) {
        if (authFailed || isUsageAuthUnavailable(err)) throw new UsageAuthUnavailableError();
        throw err;
      }

      // Let Cloudflare / session cookies settle after navigation.
      await new Promise((r) => setTimeout(r, 2000));

      const href = String(await win.webContents.executeJavaScript("window.location.href", true));
      if (authFailed || isProviderLoginUrl(href)) throw new UsageAuthUnavailableError();

      const result = (await win.webContents.executeJavaScript(
        `(async () => {
          const res = await fetch(${JSON.stringify(apiPath)}, {
            credentials: "include",
            headers: { Accept: "application/json" },
          });
          const text = await res.text();
          return { ok: res.ok, status: res.status, statusText: res.statusText, url: res.url, text };
        })()`,
        true,
      )) as { ok: boolean; status: number; statusText: string; url: string; text: string };

      if (isProviderLoginUrl(result.url)) throw new UsageAuthUnavailableError();
      if (!result.ok) {
        if (result.status === 401 || result.status === 403) throw new UsageAuthUnavailableError();
        const snippet = result.text.slice(0, 200).replace(/\s+/g, " ").trim();
        throw new Error(
          `${result.statusText || `HTTP ${result.status}`}${snippet ? `: ${snippet}` : ""}`,
        );
      }

      try {
        return JSON.parse(result.text) as unknown;
      } catch {
        throw new Error("claude.ai returned non-JSON — session may be invalid");
      }
    } finally {
      win.destroy();
    }
  });
}
