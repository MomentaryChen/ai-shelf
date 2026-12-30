import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(300_000);

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 120_000,
  });
}

test("quitting after a backup import keeps the restored layout", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    await prepareDocsSession(page, waitForAppReady);
    await page.getByRole("tab", { name: /Terminal|終端/i }).click();
    await waitForTerminalPane(page, 120_000);
    const ids = await page.evaluate(async (cwd) => {
      const { forest } = await window.api.profileGroupGetForest();
      const groupId = forest!.groups[0]!.id;
      await window.api.profileCreate("Restored", {
        groupId,
        defaultCwd: cwd,
        defaultTool: "shell",
      });
      window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
      const after = await window.api.profileGroupGetForest();
      const profile = after.forest!.groups[0]!.profiles.find((p) => p.name === "Restored")!;
      return { groupId, profileId: profile.id };
    }, tmpdir());
    const savedPanes = () =>
      page.evaluate(
        async ({ groupId, profileId }) =>
          (await window.api.wsGroupLayoutGet(groupId, profileId)).snapshot?.panes.length,
        ids,
      );

    const row = page.locator(".group\\/profile").filter({ hasText: "Restored" }).first();
    await expect(row).toBeVisible({ timeout: 60_000 });
    await row.getByText("Restored", { exact: true }).click();
    await page.getByRole("button", { name: /開啟終端機|Open terminal/i }).click();
    await expect.poll(savedPanes, { timeout: 30_000 }).toBe(1);

    const backupPath = test.info().outputPath("layout.aishelf");
    const dbPath = await app
      .evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
        dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
        return process.env.AISHELF_APP_DATA_DIR!;
      }, backupPath)
      .then((dir) => join(dir, "workspaces.db"));
    expect(await page.evaluate(() => window.api.exportBackup({}))).toMatchObject({ success: true });

    await page.getByRole("button", { name: /^\+ (窗格|Pane)$/ }).click();
    await page.getByRole("menuitem", { name: /Shell only|純終端機|no AI|不開 AI/i }).click();
    await expect.poll(savedPanes, { timeout: 30_000 }).toBe(2);

    expect(await page.evaluate(() => window.api.importBackup())).toMatchObject({ success: true });
    expect(await savedPanes()).toBe(1);
    // Quitting asks the windows to save the layout on screen, which still has two panes.
    await app.close();
    app = undefined;

    const db = new DatabaseSync(dbPath, { readOnly: true });
    const saved = db
      .prepare("SELECT panes_json FROM group_layouts WHERE group_id = ?")
      .get(ids.profileId) as { panes_json: string };
    db.close();
    expect(JSON.parse(saved.panes_json)).toHaveLength(1);
  } finally {
    await app?.close();
  }
});
