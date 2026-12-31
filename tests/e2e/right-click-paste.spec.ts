import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { tmpdir } from "node:os";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(60_000);
// The program under test is a POSIX one-liner.
test.skip(process.platform === "win32", "needs a POSIX shell");

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 30_000,
  });
}

test("right-click pastes once and stays hidden from a program that reads the mouse", async () => {
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    await app.evaluate(({ ipcMain }) => {
      const store = globalThis as unknown as { e2eTerminals: unknown };
      store.e2eTerminals = [];
      ipcMain.on("remote-terminals-sync", (_e, terminals) => {
        store.e2eTerminals = terminals;
      });
      // Never touch the developer's real clipboard.
      ipcMain.removeHandler("clipboard-read-text");
      ipcMain.handle("clipboard-read-text", () => "CLIPTEXT");
    });
    await prepareDocsSession(page, waitForAppReady);
    await page.getByRole("tab", { name: /Terminal|終端/i }).click();
    await waitForTerminalPane(page, 30_000);
    await page.evaluate(async (cwd) => {
      const groupId = (await window.api.profileGroupGetForest()).forest!.groups[0]!.id;
      await window.api.profileCreate("Alpha", { groupId, defaultCwd: cwd, defaultTool: "shell" });
      window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
    }, tmpdir());
    await page
      .locator("[data-profile-header]")
      .filter({ hasText: "Alpha" })
      .getByText("Alpha", { exact: true })
      .click();
    await page.getByRole("button", { name: /開啟終端機|Open terminal/i }).click();
    const screen = page.locator(".warp-pane-body .xterm-screen").first();
    await expect(screen).toBeVisible();
    const sessions = () =>
      app!.evaluate(() =>
        (globalThis as unknown as { e2eTerminals: { sessionId: string }[] }).e2eTerminals.map(
          (t) => t.sessionId,
        ),
      );
    await expect.poll(async () => (await sessions()).length).toBeGreaterThan(0);
    const sessionId = (await sessions())[0]!;
    // Listen only: reading the buffer through ptyAttach takes pending output from the pane.
    await page.evaluate((id) => {
      const w = window as unknown as { ptyText: string };
      w.ptyText = "";
      window.api.onPtyData((e) => {
        if (e.sessionId === id) w.ptyText += e.data;
      });
    }, sessionId);
    const output = () => page.evaluate(() => (window as unknown as { ptyText: string }).ptyText);

    // Input sent while the shell is still starting can be lost: ask until it answers.
    await expect(async () => {
      await page.evaluate((id) => window.api.ptyWrite(id, "echo SHELL''UP\r"), sessionId);
      await expect.poll(output, { timeout: 1_500 }).toContain("SHELLUP");
    }).toPass({ timeout: 20_000 });

    // Turn mouse reporting on, then show every byte the program receives.
    await page.evaluate(
      (id) =>
        window.api.ptyWrite(
          id,
          "stty -echo -icanon; printf '\\033[?1000h\\033[?1006hREA''DY'; cat -v\r",
        ),
      sessionId,
    );
    await expect.poll(output).toContain("READY");
    await expect(page.locator(".warp-pane-body .xterm.enable-mouse-events")).toHaveCount(1);

    // Control: the left button is reported, so the program really reads the mouse.
    await screen.click({ position: { x: 60, y: 40 } });
    await expect.poll(output).toMatch(/\^\[\[<0;\d+;\d+m/);

    // The pane shell must still see the press (click-to-focus).
    await page.evaluate(() => {
      const w = window as unknown as { shellPresses: number };
      w.shellPresses = 0;
      document.querySelector(".warp-pane-body")!.addEventListener("mousedown", (e) => {
        if ((e as MouseEvent).button === 2) w.shellPresses++;
      });
    });
    await screen.click({ position: { x: 60, y: 40 }, button: "right" });
    await expect.poll(output).toContain("CLIPTEXT");
    await page.waitForTimeout(300);
    const text = await output();
    expect(text.split("CLIPTEXT")).toHaveLength(2);
    expect(text).not.toMatch(/\^\[\[<2;/);
    expect(
      await page.evaluate(() => (window as unknown as { shellPresses: number }).shellPresses),
    ).toBe(1);
  } finally {
    await app?.close();
  }
});
