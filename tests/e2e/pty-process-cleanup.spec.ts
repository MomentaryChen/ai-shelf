import { test, expect } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareDocsSession } from "./helpers/docs-demo-workspace.js";
import { launchDocsElectron } from "./helpers/launch-docs-electron.js";
import { waitForTerminalPane } from "./helpers/docs-locale.js";

test.setTimeout(180_000);
test.skip(process.platform === "win32", "node-pty ends the console's processes on Windows");

async function waitForAppReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("tab", { name: /Inventory|清單/i })).toBeEnabled({
    timeout: 120_000,
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Shell scripts that write their pid to `<name>.pid`; every pid read is killed at the end. */
class Programs {
  readonly dir = test.info().outputPath("work");
  private readonly pids = new Set<number>();

  constructor() {
    mkdirSync(this.dir, { recursive: true });
    const script = (name: string, body: string) => {
      writeFileSync(join(this.dir, name), `echo $$ > "$1.pid"\n${body}\n`);
    };
    script("stubborn.sh", `trap "" HUP\nwhile :; do echo tick; sleep 0.2; done`);
    script("quiet.sh", "exec sleep 300");
  }

  async pid(name: string): Promise<number> {
    const file = join(this.dir, `${name}.pid`);
    await expect
      .poll(() => existsSync(file) && /^\d+\n$/.test(readFileSync(file, "utf8")), {
        timeout: 20_000,
      })
      .toBe(true);
    const pid = Number(readFileSync(file, "utf8"));
    this.pids.add(pid);
    expect(isAlive(pid), `${name} runs`).toBe(true);
    return pid;
  }

  cleanUp(): void {
    for (const pid of this.pids) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  }
}

const rows = (page: Page) =>
  page
    .locator("[data-profile-header]")
    .filter({ hasText: "Cleanup" })
    .locator("xpath=..")
    .locator(".group\\/term");

/** Open a profile with `count` plain shells; returns their session ids. */
async function openShells(app: ElectronApplication, cwd: string, count: number) {
  const page = await app.firstWindow();
  await prepareDocsSession(page, waitForAppReady);
  await page.getByRole("tab", { name: /Terminal|終端/i }).click();
  await waitForTerminalPane(page, 120_000);
  await app.evaluate(({ ipcMain }) => {
    const store = globalThis as unknown as { e2eTerminals: unknown };
    store.e2eTerminals = [];
    ipcMain.on("remote-terminals-sync", (_e, terminals) => {
      store.e2eTerminals = terminals;
    });
  });
  await page.evaluate(async (defaultCwd) => {
    const groupId = (await window.api.profileGroupGetForest()).forest!.groups[0]!.id;
    await window.api.profileCreate("Cleanup", { groupId, defaultCwd, defaultTool: "shell" });
    window.dispatchEvent(new Event("ai-shelf-profiles-changed"));
    const store = window as unknown as { e2eExits: string[] };
    store.e2eExits = [];
    window.api.onPtyExit(({ sessionId }) => store.e2eExits.push(sessionId));
  }, cwd);
  const header = page.locator("[data-profile-header]").filter({ hasText: "Cleanup" });
  await expect(header).toBeVisible({ timeout: 60_000 });
  await header.getByText("Cleanup", { exact: true }).click();
  await page.getByRole("button", { name: /開啟終端機|Open terminal/i }).click();
  await expect(page.locator(".warp-pane-body")).toHaveCount(1, { timeout: 30_000 });
  for (let n = 2; n <= count; n++) {
    await page.getByRole("button", { name: /^\+ (窗格|Pane)$/ }).click();
    await page.getByRole("menuitem", { name: /Shell only|純終端機|no AI|不開 AI/i }).click();
    await expect(page.locator(".warp-pane-body")).toHaveCount(n, { timeout: 30_000 });
  }
  const sessions = () =>
    app.evaluate(() => {
      const store = globalThis as unknown as { e2eTerminals: { sessionId: string }[] };
      return store.e2eTerminals.map((t) => t.sessionId);
    });
  await expect.poll(async () => (await sessions()).length).toBe(count);
  return { page, sessions: await sessions() };
}

const type = (page: Page, sessionId: string, line: string) =>
  page.evaluate(([id, text]) => window.api.ptyWrite(id!, `${text}\r`), [sessionId, line]);

const buffer = (page: Page, sessionId: string) =>
  page.evaluate(async (id) => (await window.api.ptyGetOutputBuffer(id)).buffer, sessionId);

async function closeFirstPane(page: Page) {
  const before = await rows(page).count();
  const row = rows(page).first();
  await row.hover();
  await row.getByRole("button", { name: /^(Close pane|關閉窗格)/ }).click();
  const confirm = page.getByRole("button", { name: /Close and stop|關閉並結束/ });
  await expect
    .poll(async () => {
      if (await confirm.isVisible()) await confirm.click();
      return rows(page).count();
    })
    .toBe(before - 1);
}

test("closing a pane ends what it runs, but not what was detached", async () => {
  let app: ElectronApplication | undefined;
  const programs = new Programs();
  try {
    app = await launchDocsElectron();
    const { page, sessions } = await openShells(app, programs.dir, 3);
    const [job, shell, nohup] = sessions as [string, string, string];

    await type(page, job, "nohup sh quiet.sh background >/dev/null 2>&1 &");
    await type(page, job, "setsid sh quiet.sh session &");
    await type(page, job, "sh stubborn.sh job");
    // The shell itself ignores SIGHUP and keeps printing.
    await type(page, shell, "set -- shell; . ./stubborn.sh");
    await type(page, nohup, "nohup sh quiet.sh nohup");
    const detached = [
      await programs.pid("background"),
      await programs.pid("session"),
      await programs.pid("nohup"),
    ];
    const attached = [await programs.pid("job"), await programs.pid("shell")];
    await expect.poll(() => buffer(page, job)).toContain("tick");
    await expect.poll(() => buffer(page, shell)).toContain("tick");
    const logs = await Promise.all(
      sessions.map((id) =>
        page.evaluate(async (s) => (await window.api.ptyGetLogPath(s)).path, id),
      ),
    );
    for (const log of logs) expect(existsSync(log)).toBe(true);

    // Job and shell keep printing until they are killed; none of it may be recorded.
    for (const [i, sessionId] of [job, shell].entries()) {
      await closeFirstPane(page);
      expect(isAlive(attached[i]!), "still in its grace period").toBe(true);
      await expect.poll(() => existsSync(logs[i]!)).toBe(false);
      while (isAlive(attached[i]!)) {
        expect(await buffer(page, sessionId)).toBe("");
        expect(existsSync(logs[i]!)).toBe(false);
        await page.waitForTimeout(200);
      }
    }
    await closeFirstPane(page);
    await expect.poll(() => attached.map(isAlive), { timeout: 15_000 }).toEqual([false, false]);
    expect(detached.map(isAlive)).toEqual([true, true, true]);
    await page.waitForTimeout(500);
    expect(logs.filter((log) => existsSync(log))).toEqual([]);
    const exits = await page.evaluate(() => (window as unknown as { e2eExits: string[] }).e2eExits);
    expect([...exits].sort()).toEqual([...sessions].sort());
  } finally {
    // First: on Linux the programs inherit Playwright's pipes, and close() waits for those.
    programs.cleanUp();
    await app?.close();
  }
});

test("quitting ends what the terminals run, but not what was detached", async () => {
  let app: ElectronApplication | undefined;
  const programs = new Programs();
  try {
    app = await launchDocsElectron();
    const { page, sessions } = await openShells(app, programs.dir, 2);
    const [job, shell] = sessions as [string, string];
    await type(page, job, "nohup sh quiet.sh background >/dev/null 2>&1 &");
    await type(page, job, "sh stubborn.sh job");
    await type(page, shell, "set -- shell; . ./stubborn.sh");
    const background = await programs.pid("background");
    const attached = [await programs.pid("job"), await programs.pid("shell")];

    const started = Date.now();
    const electronProcess = app.process();
    await app.evaluate(({ app: electronApp }) => electronApp.quit());
    // A clean exit: a shell left at quit makes node-pty hang the app, or abort it.
    await expect
      .poll(() => electronProcess.exitCode ?? electronProcess.signalCode, { timeout: 20_000 })
      .toBe(0);
    console.log(`quit took ${Date.now() - started} ms`);
    await expect.poll(() => attached.map(isAlive), { timeout: 2_000 }).toEqual([false, false]);
    expect(isAlive(background)).toBe(true);
  } finally {
    // First: on Linux the programs inherit Playwright's pipes, and close() waits for those.
    programs.cleanUp();
    await app?.close();
  }
});
