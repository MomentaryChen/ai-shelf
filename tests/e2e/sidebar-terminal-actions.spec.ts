import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { tmpdir } from "node:os";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(300_000);

const CLOSE = /^(Close pane|關閉窗格)/;
const MINIMIZE = /^(Minimize to sidebar|縮到側欄)/;
const RESTORE = /^(Restore to main display|放回主畫面)/;

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 120_000,
  });
}

const header = (page: Page, name: string) =>
  page.locator("[data-profile-header]").filter({ hasText: name });

/** Terminal rows listed under one profile. */
const rows = (page: Page, name: string) =>
  header(page, name).locator("xpath=..").locator(".group\\/term");

const expectActive = (page: Page, name: string) =>
  expect(header(page, name)).toHaveClass(/(^| )text-chrome-text( |$)/);

const alive = (page: Page, sessionId: string) =>
  page.evaluate(
    async (id) => (await window.api.ptyAttach(id, { includeBuffer: false })).alive,
    sessionId,
  );

const saved = (page: Page, name: string) =>
  page.evaluate(async (n) => {
    const { forest } = await window.api.profileGroupGetForest();
    const group = forest!.groups[0]!;
    const profile = group.profiles.find((p) => p.name === n)!;
    const { snapshot } = await window.api.wsGroupLayoutGet(group.id, profile.id);
    return { panes: snapshot?.panes.length, broadcast: snapshot?.broadcastInput };
  }, name);

/** Session ids per profile name, from what the window declares to main for paired phones. */
async function recordSessions(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const store = globalThis as unknown as { e2eTerminals: unknown };
    store.e2eTerminals = [];
    ipcMain.on("remote-terminals-sync", (_e, terminals) => {
      store.e2eTerminals = terminals;
    });
  });
  return (name: string) =>
    app.evaluate((_electron, n) => {
      const store = globalThis as unknown as {
        e2eTerminals: { profileName: string; sessionId: string }[];
      };
      return store.e2eTerminals.filter((t) => t.profileName === n).map((t) => t.sessionId);
    }, name);
}

async function openTwoProfiles(app: ElectronApplication, bravoPanes: number) {
  const page = await app.firstWindow();
  await prepareDocsSession(page, waitForAppReady);
  await page.getByRole("tab", { name: /Terminal|終端/i }).click();
  await waitForTerminalPane(page, 120_000);
  const sessions = await recordSessions(app);
  await page.evaluate(async (cwd) => {
    const groupId = (await window.api.profileGroupGetForest()).forest!.groups[0]!.id;
    for (const name of ["Alpha", "Bravo"]) {
      await window.api.profileCreate(name, { groupId, defaultCwd: cwd, defaultTool: "shell" });
    }
    window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
  }, tmpdir());

  const open = async (name: string, count: number) => {
    await expect(header(page, name)).toBeVisible({ timeout: 60_000 });
    await header(page, name).getByText(name, { exact: true }).click();
    await page.getByRole("button", { name: /開啟終端機|Open terminal/i }).click();
    await expect(page.locator(".warp-pane-body")).toHaveCount(1, { timeout: 30_000 });
    for (let n = 2; n <= count; n++) {
      await page.getByRole("button", { name: /^\+ (窗格|Pane)$/ }).click();
      await page.getByRole("menuitem", { name: /Shell only|純終端機|no AI|不開 AI/i }).click();
      await expect(page.locator(".warp-pane-body")).toHaveCount(n, { timeout: 30_000 });
    }
    await expect(rows(page, name)).toHaveCount(count);
    await expect.poll(async () => (await sessions(name)).length).toBe(count);
  };
  await open("Bravo", bravoPanes);
  await open("Alpha", 1);
  await expectActive(page, "Alpha");
  await expect(rows(page, "Bravo")).toHaveCount(bravoPanes);
  return { page, sessions };
}

/**
 * The shown terminal takes the focus two frames after a switch or restore, and a hidden
 * window draws one frame a second: let those frames pass before using the keyboard.
 */
const settleFocus = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
  });

/** Focus a row's own button, then Tab to its close button. */
async function tabToClose(page: Page, name: string) {
  await settleFocus(page);
  const row = rows(page, name).first();
  const close = row.getByRole("button", { name: CLOSE });
  await row.getByRole("button").first().focus();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await expect(close.locator("xpath=..")).toHaveCSS("opacity", "1");
}

test("closes terminals of a profile that is not on screen", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const { page, sessions } = await openTwoProfiles(app, 3);
    const [alphaPty] = await sessions("Alpha");
    const [first, second, third] = await sessions("Bravo");

    // Broadcast is on for Alpha only: saving Bravo's layout must not copy it over.
    await header(page, "Alpha").hover();
    await header(page, "Alpha")
      .getByTitle(/Profile actions|Profile 操作/i)
      .click();
    await page.getByRole("menuitemcheckbox").click();
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await saved(page, "Alpha")).broadcast).toBe(true);

    // Mouse.
    const row = rows(page, "Bravo").first();
    await row.hover();
    await row.getByRole("button", { name: CLOSE }).click();
    await expect(rows(page, "Bravo")).toHaveCount(2);
    await expect.poll(() => alive(page, first!)).toBe(false);
    await expect.poll(() => saved(page, "Bravo")).toEqual({ panes: 2, broadcast: false });
    await expectActive(page, "Alpha");
    expect(await alive(page, alphaPty!)).toBe(true);
    expect(await alive(page, second!)).toBe(true);

    // Minimize / restore only act on the profile on screen, so only its rows offer them.
    await expect(rows(page, "Bravo").getByRole("button", { name: MINIMIZE })).toHaveCount(0);
    await expect(rows(page, "Bravo").getByRole("button", { name: RESTORE })).toHaveCount(0);
    const alphaRow = rows(page, "Alpha").first();
    await alphaRow.getByRole("button", { name: MINIMIZE }).focus();
    await page.keyboard.press("Enter");
    await alphaRow.getByRole("button", { name: RESTORE }).focus();
    await page.keyboard.press("Enter");
    await expect(alphaRow.getByRole("button", { name: MINIMIZE })).toHaveCount(1);
    await expect(page.locator("aside button button")).toHaveCount(0);

    // Keyboard, on a busy terminal: it asks first, and the answer still counts after a switch.
    await page.evaluate(
      (id) => window.api.ptyWrite(id, "echo permission to; sleep 300\r"),
      second!,
    );
    await expect(rows(page, "Bravo").first().getByRole("status")).toBeVisible({ timeout: 20_000 });
    await tabToClose(page, "Bravo");
    await page.keyboard.press("Enter");
    const confirm = page.getByRole("button", { name: /Close and stop|關閉並結束/ });
    await expect(confirm).toBeVisible();
    expect(await alive(page, second!)).toBe(true);
    const bravoId = await header(page, "Bravo").getAttribute("data-profile-header");
    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.getAllWindows()[0]!.webContents.send("tray-activate-profile", id);
    }, bravoId);
    await expectActive(page, "Bravo");
    await expect(rows(page, "Bravo")).toHaveCount(2);
    await confirm.click();
    await expect(rows(page, "Bravo")).toHaveCount(1);
    await expect.poll(() => alive(page, second!)).toBe(false);
    await expect.poll(async () => (await saved(page, "Bravo")).panes).toBe(1);

    // The last terminal: no saved copy of it stays in the list.
    await header(page, "Alpha").getByText("Alpha", { exact: true }).click();
    await expectActive(page, "Alpha");
    await expect(rows(page, "Bravo")).toHaveCount(1);
    await tabToClose(page, "Bravo");
    await page.keyboard.press("Enter");
    await expect(rows(page, "Bravo")).toHaveCount(0);
    await expect.poll(() => alive(page, third!)).toBe(false);
    await expect.poll(async () => (await saved(page, "Bravo")).panes).toBe(0);
    await expectActive(page, "Alpha");
    expect(await alive(page, alphaPty!)).toBe(true);

    // It was remembered for "reopen closed pane" of its own profile.
    await header(page, "Bravo").getByText("Bravo", { exact: true }).click();
    await expectActive(page, "Bravo");
    await expect(rows(page, "Bravo")).toHaveCount(0);
    await settleFocus(page);
    await page.keyboard.press("Control+Shift+T");
    await expect(rows(page, "Bravo")).toHaveCount(1, { timeout: 30_000 });
  } finally {
    await app?.close();
  }
});

test("closes a popped-out terminal of a profile that is not on screen", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const { page, sessions } = await openTwoProfiles(app, 1);
    const [alphaPty] = await sessions("Alpha");
    const [bravoPty] = await sessions("Bravo");
    await header(page, "Bravo").getByText("Bravo", { exact: true }).click();
    await expect(page.locator(".warp-pane-body")).toHaveCount(1);
    const popout = app.waitForEvent("window");
    await page.getByRole("button", { name: /^(Open in new window|在新視窗開啟)$/ }).click();
    const view = await popout;
    if (process.env.AISHELF_HEADLESS !== "0") {
      const shown = await app.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length,
      );
      expect(shown).toBe(0);
    }
    await header(page, "Alpha").getByText("Alpha", { exact: true }).click();
    await expectActive(page, "Alpha");
    expect(view.isClosed()).toBe(false);

    const row = rows(page, "Bravo").first();
    await row.hover();
    await row.getByRole("button", { name: CLOSE }).click();
    await expect(rows(page, "Bravo")).toHaveCount(0);
    await expect.poll(() => view.isClosed()).toBe(true);
    await expect.poll(() => alive(page, bravoPty!)).toBe(false);
    await expect.poll(async () => (await saved(page, "Bravo")).panes).toBe(0);
    await expectActive(page, "Alpha");
    expect(await alive(page, alphaPty!)).toBe(true);
  } finally {
    await app?.close();
  }
});
