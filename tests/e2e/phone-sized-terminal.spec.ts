import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(60_000);

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 30_000,
  });
}

const screenBox = async (page: Page) =>
  (await page.locator(".warp-pane-body .xterm-screen").first().boundingBox())!;

/** What main broadcasts when a paired phone fits the PTY (or hands it back). */
const sendMeta = (
  app: ElectronApplication,
  meta: { sessionId: string; cols: number; rows: number; phoneSized: boolean },
) =>
  app.evaluate(({ BrowserWindow }, m) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send("pty-meta", {
        alive: true,
        pid: 1,
        shell: "bash",
        exitCode: null,
        commandRunning: null,
        ...m,
      });
    }
  }, meta);

test("a pane draws the phone's grid, then fills its space again", async () => {
  let app: ElectronApplication | undefined;
  const tui = join(tmpdir(), `ai-shelf-e2e-redraw-${process.pid}.cjs`);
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
    await expect(page.locator(".warp-pane-body")).toHaveCount(1);
    await expect(page.locator(".warp-pane-body .xterm-screen").first()).toBeVisible();
    const sessions = () =>
      app!.evaluate(() =>
        (globalThis as unknown as { e2eTerminals: { sessionId: string }[] }).e2eTerminals.map(
          (t) => t.sessionId,
        ),
      );
    await expect.poll(async () => (await sessions()).length).toBeGreaterThan(0);
    const sessionId = (await sessions())[0]!;
    const ptySize = () =>
      page.evaluate(async (id) => {
        const r = await window.api.ptyAttach(id, { includeBuffer: false });
        return `${r.cols}x${r.rows}`;
      }, sessionId);

    // Let the first fit settle: the PTY starts at 120x30.
    await expect.poll(ptySize).not.toBe("120x30");
    await page.waitForTimeout(500);
    const desktopSize = await ptySize();
    const [cols, rows] = desktopSize.split("x").map(Number) as [number, number];
    const full = await screenBox(page);
    const cell = full.width / cols;

    const phone = { sessionId, cols: 30, rows: Math.min(rows, 12) };
    await page.evaluate((p) => window.api.ptyResize(p.sessionId, p.cols, p.rows), phone);
    await sendMeta(app, { ...phone, phoneSized: true });
    await expect
      .poll(async () => Math.round((await screenBox(page)).width / cell))
      .toBe(phone.cols);

    // Refits that did not come from resizing the pane leave the phone's size alone.
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await page.waitForTimeout(300);
    expect(Math.round((await screenBox(page)).width / cell)).toBe(phone.cols);
    expect(await ptySize()).toBe(`${phone.cols}x${phone.rows}`);

    // A grid taller than the pane is shown whole, in smaller text.
    await sendMeta(app, { sessionId, cols: 30, rows: rows * 2, phoneSized: true });
    await expect.poll(async () => (await screenBox(page)).width / cell).toBeLessThan(25);
    expect((await screenBox(page)).height).toBeLessThanOrEqual(full.height + cell * 3);

    await sendMeta(app, { ...phone, phoneSized: false });
    await expect.poll(ptySize).toBe(desktopSize);
    expect(Math.round((await screenBox(page)).width)).toBe(Math.round(full.width));

    // A full-screen program redraws the moment its terminal changes size. On hand-back
    // that frame must land on the desktop's grid, not wrap on the phone's.
    writeFileSync(
      tui,
      `const draw = () => {
        const w = process.stdout.columns;
        const row = (n, c) => "\\x1b[" + n + ";1H" + c.repeat(w);
        process.stdout.write("\\x1b[2J" + row(1, "A") + row(2, "B") + row(3, "C"));
      };
      process.stdout.on("resize", draw);
      draw();
      setInterval(() => {}, 1000);`,
    );
    const shownRows = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".warp-pane-body .xterm-rows > div")]
          .map((row) => row.textContent!.trim())
          .filter(Boolean),
      );
    const frame = (width: number) => ["A", "B", "C"].map((c) => c.repeat(width));
    await page.evaluate(
      ([id, file]) => window.api.ptyWrite(id!, `node "${file}"\r`),
      [sessionId, tui],
    );
    await expect.poll(shownRows).toEqual(frame(cols));
    await page.evaluate((p) => window.api.ptyResize(p.sessionId, p.cols, p.rows), phone);
    await sendMeta(app, { ...phone, phoneSized: true });
    await expect
      .poll(async () => Math.round((await screenBox(page)).width / cell))
      .toBe(phone.cols);
    await page.waitForTimeout(300);
    await page.evaluate((p) => window.api.ptyResize(p.sessionId, p.cols, p.rows), {
      sessionId,
      cols,
      rows,
    });
    await expect.poll(shownRows).toEqual(frame(cols));

    // Resizing the window here takes the size back from the phone.
    await sendMeta(app, { ...phone, phoneSized: true });
    await expect
      .poll(async () => Math.round((await screenBox(page)).width / cell))
      .toBe(phone.cols);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(1100, 700);
    });
    await expect
      .poll(async () => Math.round((await screenBox(page)).width / cell))
      .toBeGreaterThan(phone.cols);
    expect(await ptySize()).not.toBe(`${phone.cols}x${phone.rows}`);
  } finally {
    await app?.close();
    rmSync(tui, { force: true });
  }
});
