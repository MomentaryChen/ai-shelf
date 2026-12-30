import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { tmpdir } from "node:os";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { disableTerminalWebgl, waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(300_000);

const PROFILE = "Crash Guard";
/** Views and dialogs fade in; a screenshot waits for that. */
const ENTRANCE_MS = 800;

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 120_000,
  });
}

const modeTab = (page: Page, name: RegExp) => page.getByRole("tab", { name });
const TERMINAL = /^(Terminal|終端機?)$/i;
const TOOLS = /^(Tools|工具)$/i;
const RETRY = /^(Try again|再試一次)$/;

/** Every request for this lazy view's chunk fails, as when its file is gone after an update. */
async function breakChunk(page: Page, view: string): Promise<() => Promise<void>> {
  const chunk = new RegExp(`/assets/${view}-[^/]*\\.js`);
  await page.route(chunk, (route) => route.abort());
  return () => page.unroute(chunk);
}

/** One plain shell in a new profile. */
async function openShell(page: Page) {
  await modeTab(page, TERMINAL).click();
  await waitForTerminalPane(page, 120_000);
  await page.evaluate(
    async ({ cwd, name }) => {
      const forest = await window.api.profileGroupGetForest();
      await window.api.profileCreate(name, {
        groupId: forest.forest!.groups[0]!.id,
        defaultCwd: cwd,
        defaultTool: "shell",
      });
      window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
    },
    { cwd: tmpdir(), name: PROFILE },
  );
  const row = page.locator(".group\\/profile").filter({ hasText: PROFILE }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.getByText(PROFILE, { exact: true }).click();
  await page.getByRole("button", { name: /開啟終端機|Open terminal/i }).click();
  await expect(page.locator(".warp-pane-body .xterm")).toHaveCount(1, { timeout: 30_000 });
}

/** Type a sum: the result is not in the typed text, so it can only come from the shell. */
async function expectShellAnswers(page: Page, a: number, b: number) {
  await page.locator(".warp-pane-body .xterm").click();
  await page.keyboard.type(`echo sum-$((${String(a)}+${String(b)}))`);
  await page.keyboard.press("Enter");
  await expect(page.locator(".warp-pane-body .xterm")).toContainText(`sum-${String(a + b)}`, {
    timeout: 20_000,
  });
}

test("a view that fails to load leaves the terminals alone", async () => {
  // The shell sum is POSIX syntax.
  test.skip(process.platform === "win32", "types into a POSIX shell");
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    const logged: string[] = [];
    page.on("console", (message) => logged.push(message.text()));
    await disableTerminalWebgl(page);
    await prepareDocsSession(page, waitForAppReady);
    await openShell(page);
    await expectShellAnswers(page, 1000, 234);
    // Gone when the terminal is mounted again.
    await page
      .locator(".warp-pane-body .xterm")
      .evaluate((el) => el.setAttribute("data-e2e-same", "1"));

    // A tool tab.
    const repairTool = await breakChunk(page, "UuidToolsTab");
    await modeTab(page, TOOLS).click();
    const uuid = page.getByRole("button", { name: /UUID/ });
    await uuid.click();
    const failure = page.getByRole("alert").filter({ hasText: /Couldn't show|無法顯示/ });
    await expect(failure).toBeVisible({ timeout: 20_000 });
    await expect(failure).toContainText("UuidToolsTab");
    await page.waitForTimeout(ENTRANCE_MS);
    await page.screenshot({ path: test.info().outputPath("tool-failed.png") });
    expect(logged.some((text) => text.includes("[error-boundary] tool uuid"))).toBe(true);

    // Still broken: the message comes back.
    await failure.getByRole("button", { name: RETRY }).click();
    await expect(failure).toBeVisible();

    // Another tool is not affected, and the failure does not stick to it.
    await page.getByRole("button", { name: /^\W*JWT/ }).click();
    await expect(failure).toHaveCount(0);

    // A dialog, over the terminal.
    await modeTab(page, TERMINAL).click();
    const repairDialog = await breakChunk(page, "HelpDialog");
    const help = page.getByRole("button", { name: /^(Help|說明)$/ });
    const dialog = page.getByRole("dialog");
    await help.click();
    await expect(dialog).toContainText(/Couldn't show this dialog|無法顯示這個對話框/);
    await page.waitForTimeout(ENTRANCE_MS);
    await page.screenshot({ path: test.info().outputPath("dialog-failed.png") });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The same terminal, and its shell still answers.
    await expect(page.locator(".warp-pane-body .xterm[data-e2e-same]")).toBeVisible();
    await expectShellAnswers(page, 2000, 345);

    // Settings take the terminal's place, so a failure there needs a way back.
    const repairSettings = await breakChunk(page, "SettingsWindowApp");
    const settings = page.locator("aside").getByRole("button", { name: /^(Settings|設定)$/ });
    await settings.click();
    await expect(failure).toContainText("SettingsWindowApp");
    await failure.getByRole("button", { name: /^(Back to terminal|回到終端機)$/ }).click();
    await expect(failure).toHaveCount(0);
    await expect(page.locator(".warp-pane-body .xterm[data-e2e-same]")).toBeVisible();
    await repairSettings();
    await settings.click();
    await expect(page.locator("[data-terminal-settings-panel]")).toBeVisible();
    await settings.click();

    // Once the files are back, both load without a reload.
    await repairDialog();
    await repairTool();
    await help.click();
    await expect(dialog).toContainText("momentary");
    await page.keyboard.press("Escape");
    await modeTab(page, TOOLS).click();
    await uuid.click();
    await expect(page.getByRole("heading", { name: /UUID/ }).first()).toBeVisible();
    await expect(failure).toHaveCount(0);
    await expect(page.locator(".warp-pane-body .xterm[data-e2e-same]")).toHaveCount(1);
  } finally {
    await app?.close();
  }
});

test("a window that fails as a whole offers a reload", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    await prepareDocsSession(page, waitForAppReady);

    const repair = await breakChunk(page, "ChatWindowApp");
    await page.evaluate(() => {
      window.location.hash = "#/chat";
    });
    const reload = page.getByRole("button", { name: /^(Reload window|重新載入視窗)$/ });
    await expect(reload).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("alert")).toContainText("ChatWindowApp");
    await page.screenshot({ path: test.info().outputPath("window-failed.png") });

    await repair();
    await reload.click();
    await waitForTerminalPane(page);
    await expect(reload).toHaveCount(0);
  } finally {
    await app?.close();
  }
});
