import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(300_000);

const GOOGLE_URL = "https://accounts.google.com/stub-signin";
const CONSENT_URL = "https://accounts.google.com/stub-consent";

/** The auth domain this build was made with; builds without Firebase config have none. */
function builtAuthDomain(): string | undefined {
  const file = join(import.meta.dirname, "../../dist/electron/firebase-config.json");
  if (!existsSync(file)) return undefined;
  return (JSON.parse(readFileSync(file, "utf8")) as { authDomain?: string }).authDomain;
}

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 120_000,
  });
}

/** Answer every https request with a stub page, keep links out of the system browser, and record any window shown. */
async function prepareMainProcess(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp, BrowserWindow, shell }) => {
    shell.openExternal = async () => {};
    const shown: string[] = [];
    (globalThis as Record<string, unknown>).shownWindows = shown;
    electronApp.on("browser-window-created", (_event, win) => {
      win.on("show", () => shown.push(win.webContents.getURL()));
    });
    for (const win of BrowserWindow.getAllWindows()) {
      win.on("show", () => shown.push(win.webContents.getURL()));
    }
    const { session } = BrowserWindow.getAllWindows()[0]!.webContents;
    session.protocol.handle("https", (request) => {
      return new Response(`<title>stub</title><p>${new URL(request.url).host}</p>`, {
        headers: { "content-type": "text/html" },
      });
    });
  });
}

/** A hidden run (the default) must never put a window on the developer's screen. */
async function expectNothingShown(app: ElectronApplication): Promise<void> {
  if (process.env.AISHELF_HEADLESS === "0") return;
  const result = await app.evaluate(({ BrowserWindow }) => ({
    hidden: BrowserWindow.getAllWindows().every((w) => !w.isVisible()),
    shown: (globalThis as Record<string, unknown>).shownWindows,
  }));
  expect(result).toEqual({ hidden: true, shown: [] });
}

async function openPopup(app: ElectronApplication, page: Page, url: string): Promise<Page> {
  const created = app.waitForEvent("window");
  await page.evaluate((target) => {
    const holder = window as unknown as { popup: Window | null; messages: unknown[] };
    holder.messages = [];
    window.addEventListener("message", (e) => {
      if (e.origin.startsWith("https://")) holder.messages.push([e.origin, e.data]);
    });
    holder.popup = window.open(target, "auth", "width=500,height=600");
  }, url);
  const popup = await created;
  await popup.waitForLoadState("domcontentloaded");
  return popup;
}

/** What a page can reach: the app API, or Node. */
const reach = (page: Page) =>
  page.evaluate(() => ({
    api: typeof (window as { api?: unknown }).api,
    require: typeof (globalThis as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
  }));
const NO_PRIVILEGES = { api: "undefined", require: "undefined", process: "undefined" };

test("sign-in popup has no app privileges but keeps its opener", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    await prepareDocsSession(page, waitForAppReady);
    await prepareMainProcess(app);

    const authDomain = builtAuthDomain();
    const firstUrl = authDomain ? `https://${authDomain}/__/auth/handler` : GOOGLE_URL;
    const popup = await openPopup(app, page, firstUrl);
    expect(popup.url()).toBe(firstUrl);
    expect(await reach(popup)).toEqual(NO_PRIVILEGES);

    // Same cookies and storage as the opener, and safe settings, in the real window.
    const settings = await app.evaluate(({ BrowserWindow }) => {
      const wins = BrowserWindow.getAllWindows();
      const child = wins.find((w) => w.webContents.getURL().startsWith("https://"))!;
      const main = wins.find((w) => w !== child)!;
      const prefs = (
        child.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }
      ).getLastWebPreferences();
      return {
        sameSession: child.webContents.session === main.webContents.session,
        preload: prefs.preload ?? null,
        contextIsolation: prefs.contextIsolation,
        nodeIntegration: prefs.nodeIntegration,
        sandbox: prefs.sandbox,
      };
    });
    expect(settings).toEqual({
      sameSession: true,
      preload: null,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });

    // Moving on to another allowed host must not bring the API back.
    await popup.evaluate((url) => window.location.assign(url), CONSENT_URL);
    await popup.waitForURL(CONSENT_URL);
    expect(await reach(popup)).toEqual(NO_PRIVILEGES);
    await expectNothingShown(app);

    // What signInWithPopup relies on: opener, messages both ways, and window.closed.
    const appOrigin = new URL(page.url()).origin;
    await popup.evaluate((origin) => {
      window.addEventListener("message", (e) => {
        if (e.data === "ping") window.opener.postMessage("pong", origin);
      });
      window.opener.postMessage("hello", origin);
    }, appOrigin);
    const messages = () =>
      page.evaluate(() => (window as unknown as { messages: unknown[] }).messages);
    await expect.poll(messages).toEqual([["https://accounts.google.com", "hello"]]);
    await page.evaluate(() =>
      (window as unknown as { popup: Window }).popup.postMessage(
        "ping",
        "https://accounts.google.com",
      ),
    );
    await expect.poll(messages).toEqual([
      ["https://accounts.google.com", "hello"],
      ["https://accounts.google.com", "pong"],
    ]);
    const closed = () => page.evaluate(() => (window as unknown as { popup: Window }).popup.closed);
    expect(await closed()).toBe(false);
    await popup.evaluate(() => window.close());
    await expect.poll(closed).toBe(true);

    // The two other ways a popup can start inside the opener's own process.
    for (const url of ["about:blank", `${appOrigin}/index.html`]) {
      const local = await openPopup(app, page, url);
      expect(await reach(local), url).toEqual(NO_PRIVILEGES);
      await local.evaluate((next) => window.location.assign(next), GOOGLE_URL);
      await local.waitForURL(GOOGLE_URL);
      expect(await reach(local), `${url} then Google`).toEqual(NO_PRIVILEGES);
      await local.close();
    }

    // Other Firebase projects and other local servers get no popup at all.
    const denied = await page.evaluate(() =>
      ["https://not-this-project.firebaseapp.com/", "http://localhost:9/", "http://127.0.0.1:9/"]
        .map((url) => window.open(url))
        .every((win) => win === null),
    );
    expect(denied).toBe(true);
    await expectNothingShown(app);
  } finally {
    await app?.close();
  }
});

test("only app pages can call the main process", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    const refused: string[] = [];
    app.on("console", (message) => {
      if (message.text().includes("[ipc-guard]")) refused.push(message.text());
    });
    await prepareDocsSession(page, waitForAppReady);
    await prepareMainProcess(app);

    // The sign-in window is an app page. Without Firebase config it reports back at once.
    if (!builtAuthDomain()) {
      const signIn = await page.evaluate(() => window.api.authOpenGoogleWindow());
      expect(signIn).toMatchObject({ ok: false, error: "not_configured" });
    }

    // A terminal in its own window: the popout page calls handlers and gets shell output.
    await page.getByRole("tab", { name: /Terminal|終端/i }).click();
    await waitForTerminalPane(page, 120_000);
    await page.evaluate(async (cwd) => {
      const forest = await window.api.profileGroupGetForest();
      await window.api.profileCreate("Guarded", {
        groupId: forest.forest!.groups[0]!.id,
        defaultCwd: cwd,
        defaultTool: "shell",
      });
      window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
    }, tmpdir());
    const row = page.locator(".group\\/profile").filter({ hasText: "Guarded" }).first();
    await expect(row).toBeVisible({ timeout: 60_000 });
    await row.getByText("Guarded", { exact: true }).click();
    await page.getByRole("button", { name: /開啟終端機|Open terminal/i }).click();
    await expect(page.locator(".warp-pane-body")).toHaveCount(1, { timeout: 30_000 });
    const popoutCreated = app.waitForEvent("window");
    await page
      .getByRole("button", { name: /Open in new window|新視窗/i })
      .first()
      .click();
    const popout = await popoutCreated;
    await expect(popout.locator(".warp-pane-body")).toHaveCount(1, { timeout: 30_000 });
    expect(popout.url()).toContain("#popout");
    expect(await popout.evaluate(() => window.api.paneViewGetState())).not.toBeNull();
    const sessionId = await popout.evaluate(async () => {
      const state = await window.api.paneViewGetState();
      const { layout } = state as unknown as { layout: { pane: { sessionId: string } } };
      return layout.pane.sessionId;
    });
    await popout.evaluate((id) => window.api.ptyWrite(id, "echo guard-$((40+2))\r"), sessionId);
    await expect
      .poll(
        () =>
          popout.evaluate(
            (id) => window.api.ptyGetOutputBuffer(id).then((r) => r.buffer),
            sessionId,
          ),
        {
          timeout: 30_000,
        },
      )
      .toContain("guard-42");

    // The chat window works, until it leaves for another site with its preload still loaded.
    const chatCreated = app.waitForEvent("window");
    await page.evaluate(() => window.api.openChatWindow());
    const chat = await chatCreated;
    await chat.waitForLoadState("domcontentloaded");
    expect(await chat.evaluate(async () => typeof (await window.api.getEnvVars()))).toBe("object");
    expect(refused).toEqual([]);

    await chat.evaluate((url) => window.location.assign(url), GOOGLE_URL);
    await chat.waitForURL(GOOGLE_URL);
    expect((await reach(chat)).api).toBe("object");
    for (let i = 0; i < 2; i++) {
      await expect(chat.evaluate(() => window.api.getEnvVars())).rejects.toThrow(/forbidden/);
    }
    await chat.evaluate((id) => window.api.ptyWrite(id, "echo leaked-$((40+2))\r"), sessionId);
    await expect.poll(() => refused.filter((line) => line.includes("pty-write")).length).toBe(1);
    expect(refused.filter((line) => line.includes("get-env-vars"))).toHaveLength(1);
    expect(refused.join("\n")).toContain("https://accounts.google.com");
    expect(refused.join("\n")).not.toContain("stub-signin");

    // The shell is still running and never saw the refused input.
    await popout.evaluate((id) => window.api.ptyWrite(id, "echo after-$((40+2))\r"), sessionId);
    const buffer = () =>
      popout.evaluate((id) => window.api.ptyGetOutputBuffer(id).then((r) => r.buffer), sessionId);
    await expect.poll(buffer, { timeout: 30_000 }).toContain("after-42");
    expect(await buffer()).not.toContain("leaked");
    await expectNothingShown(app);
  } finally {
    await app?.close();
  }
});
