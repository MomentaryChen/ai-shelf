import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";

test.setTimeout(180_000);

const POLITE_PORT = 38871;
const STUBBORN_PORT = 38872;

/** A server this test owns, so stopping it affects nothing else on the machine. */
function startServer(port: number, ignoreTerm: boolean): Promise<ChildProcess> {
  const script = `${ignoreTerm ? "process.on('SIGTERM',()=>{});" : ""}require('http').createServer((q,r)=>r.end('ok')).listen(${String(port)},'127.0.0.1',()=>console.log('up'))`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"] });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout.once("data", () => {
      resolve(child);
    });
  });
}

async function openTool(page: Page, name: string | RegExp) {
  await page.getByRole("tab", { name: /^(Tools|工具)$/i }).click();
  await page.getByRole("button", { name, exact: true }).click();
}

test("System tools find, open and stop what uses the machine", async () => {
  const servers = await Promise.all([
    startServer(POLITE_PORT, false),
    startServer(STUBBORN_PORT, true),
  ]);
  let app: ElectronApplication | undefined;
  try {
    app = await launchDocsElectron();
    const page = await app.firstWindow();
    await prepareDocsSession(page, async (p) => {
      await expect(p.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
        timeout: 120_000,
      });
    });
    await openTool(page, "Ports");
    const search = page.getByRole("searchbox", { name: /Search ports|搜尋埠/ });
    const dialog = page.getByRole("dialog");
    const rowFor = (port: number) => page.getByRole("row").filter({ hasText: String(port) });

    await expect(rowFor(POLITE_PORT)).toBeVisible({ timeout: 30_000 });

    await search.fill(String(POLITE_PORT));
    await expect(rowFor(POLITE_PORT)).toHaveCount(1);
    await rowFor(POLITE_PORT)
      .getByRole("button", { name: /^(Stop|停止)$/ })
      .click();
    // Enter must not stop anything by accident.
    await expect(dialog.getByRole("button", { name: /Cancel|取消/ })).toBeFocused();
    await dialog.getByRole("button", { name: /^(Stop|停止)$/ }).click();
    await expect(page.getByRole("status")).toContainText(/is free|已釋出/, { timeout: 20_000 });
    expect(servers[0].exitCode ?? servers[0].signalCode).not.toBeNull();

    if (process.platform !== "win32") {
      await search.fill(String(STUBBORN_PORT));
      await rowFor(STUBBORN_PORT)
        .getByRole("button", { name: /^(Stop|停止)$/ })
        .click();
      await dialog.getByRole("button", { name: /^(Stop|停止)$/ }).click();
      await dialog.getByRole("button", { name: /Force stop|強制停止/ }).click({ timeout: 20_000 });
      await expect(page.getByRole("status")).toContainText(/is free|已釋出/, { timeout: 20_000 });
    }

    await openTool(page, /^(System|系統)$/);
    await expect(page.getByRole("heading", { name: /Top processes|最耗資源的行程/ })).toBeVisible();
    await expect(page.getByRole("row").nth(3)).toBeVisible({ timeout: 30_000 });

    // Fake distros: the panel is testable without Windows, and no real distro can be stopped.
    await app.evaluate(({ ipcMain }) => {
      let running = true;
      ipcMain.removeHandler("wsl-list-distros");
      ipcMain.handle("wsl-list-distros", () => ({
        ok: true,
        platformSupported: true,
        distros: [
          { name: "work", state: "", version: "2", isDefault: true, running, openPanes: 2 },
          { name: "lab", state: "", version: "2", isDefault: false, running: false, openPanes: 0 },
        ],
      }));
      ipcMain.removeHandler("wsl-terminate");
      ipcMain.handle("wsl-terminate", (_event, name: string) => {
        running = name !== "work";
        return { ok: true };
      });
    });
    await openTool(page, "WSL");
    const work = page.getByRole("row").filter({ hasText: "work" });
    await expect(work).toContainText(/Running|執行中/);
    await work.getByRole("button", { name: /^(Stop|停止)$/ }).click();
    await expect(dialog).toContainText("2");
    await dialog.getByRole("button", { name: /^(Stop|停止)$/ }).click();
    await expect(work).toContainText(/Stopped|已停止/);

    await page.getByRole("radio", { name: /^(Paths|路徑)$/ }).click();
    await expect(page.getByRole("combobox")).toHaveValue("work");
    await page.getByRole("textbox", { name: /^(Input|輸入)$/ }).fill("/home/me");
    await expect(page.getByRole("textbox", { name: /^(Output|輸出)$/ })).toHaveValue(
      "\\\\wsl$\\work\\home\\me",
    );
  } finally {
    await app?.close();
    for (const server of servers) server.kill("SIGKILL");
  }
});
