import { tmpdir } from "node:os";
import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import {
  DOCS_SCREENSHOT_LOCALE,
  disableTerminalWebgl,
  waitForTerminalPane,
} from "./helpers/docs-locale.js";

const settingsLabel = DOCS_SCREENSHOT_LOCALE === "en" ? "Settings" : "設定";
const backLabel = DOCS_SCREENSHOT_LOCALE === "en" ? "Back to terminal" : "回到終端機";
const titleLabel = DOCS_SCREENSHOT_LOCALE === "en" ? "Terminal Settings" : "終端機設定";

test.setTimeout(180_000);

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  const inventoryTab = page.getByRole("tab", { name: /Inventory|清單/i });
  await expect(inventoryTab).toBeVisible({ timeout: 120_000 });
  await expect(inventoryTab).toBeEnabled({ timeout: 120_000 });
}

test("terminal settings replace the terminal column and close returns to it", async () => {
  let app: ElectronApplication | undefined;
  let page: Page | undefined;

  try {
    app = await launchDocsElectron();
    page = await app.firstWindow();
    await disableTerminalWebgl(page);
    await prepareDocsSession(page, waitForAppReady);
    await page.getByRole("tab", { name: /Terminal|終端/i }).click();
    await waitForTerminalPane(page);

    await page.evaluate(async (cwd) => {
      const forest = await window.api.profileGroupGetForest();
      await window.api.profileCreate("Settings Roundtrip", {
        groupId: forest.forest!.groups[0]!.id,
        defaultCwd: cwd,
        // Plain shell: the default tool would be whichever AI CLI is installed.
        defaultTool: "shell",
      });
      window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
    }, tmpdir());
    const row = page.locator(".group\\/profile").filter({ hasText: "Settings Roundtrip" }).first();
    await expect(row).toBeVisible({ timeout: 60_000 });
    await row.getByText("Settings Roundtrip", { exact: true }).click();
    await page.getByRole("button", { name: /開啟終端機|Open terminal/i }).click();
    const terminal = page.locator(".xterm");
    await expect(terminal).toBeVisible({ timeout: 30_000 });
    await terminal.click();
    await page.keyboard.type("echo SETTINGS_ROUNDTRIP_OK\n");
    await expect(terminal).toContainText("SETTINGS_ROUNDTRIP_OK", { timeout: 15_000 });

    const settingsButton = page
      .locator("aside")
      .getByRole("button", { name: settingsLabel, exact: true });
    await expect(settingsButton).toHaveAttribute("aria-pressed", "false");

    await settingsButton.click();
    await expect(page.locator("[data-terminal-settings-panel]")).toBeVisible();
    await expect(page.getByRole("heading", { name: titleLabel })).toBeVisible();
    await expect(app.windows()).toHaveLength(1);
    // The session stays mounted in the hidden parking lot, so it is not on screen.
    await expect(page.locator(".xterm")).toBeHidden();
    await expect(settingsButton).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: test.info().outputPath("settings-replaces-terminal.png") });

    await page.getByRole("button", { name: backLabel }).click();
    await expect(page.locator("[data-terminal-settings-panel]")).toHaveCount(0);
    await expect(settingsButton).toHaveAttribute("aria-pressed", "false");
    await expect(app.windows()).toHaveLength(1);
    await expect(terminal).toBeVisible();
    await expect(terminal).toContainText("SETTINGS_ROUNDTRIP_OK");
    await page.screenshot({ path: test.info().outputPath("terminal-after-settings-close.png") });

    await settingsButton.click();
    await expect(page.locator("[data-terminal-settings-panel]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-terminal-settings-panel]")).toHaveCount(0);
    await expect(app.windows()).toHaveLength(1);
  } finally {
    await app?.close();
  }
});
