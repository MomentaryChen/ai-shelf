import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, expect, test } from "@playwright/test";
import type { Browser, CDPSession, Page } from "@playwright/test";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";

/**
 * The phone's terminal with a stand-in connection, driven by real touch input.
 * Headless Chromium, no Electron: only the page's own code is under test.
 * Needs `pnpm exec playwright install chromium-headless-shell` once, or
 * CHROMIUM_PATH set to another Chromium.
 */
test.setTimeout(60_000);

const executablePath = process.env.CHROMIUM_PATH || undefined;

let server: ViteDevServer;
let browser: Browser;
let page: Page;
let touch: CDPSession;

type Probe = { inputs: string[]; switches: string[]; term: HTMLElement };
const COLS = 40;
const ROWS = 20;

test.beforeAll(async () => {
  test.skip(!existsSync(executablePath ?? chromium.executablePath()), "Chromium is not installed");
  server = await createServer({
    configFile: fileURLToPath(new URL("../../vite.remote.config.ts", import.meta.url)),
    server: { port: 0, host: "127.0.0.1" },
    logLevel: "error",
    // Serve modules as they are asked for; nothing here opens index.html.
    optimizeDeps: { entries: ["terminal/terminal-session.ts"] },
  });
  await server.listen();
  browser = await chromium.launch({ headless: true, executablePath });
});

test.afterAll(async () => {
  await browser?.close();
  await server?.close();
});

/** Open a terminal whose program printed `output` first. */
async function open(output: string) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    isMobile: true,
  });
  page = await context.newPage();
  const base = server.resolvedUrls!.local[0]!;
  await page.route(`${base}blank`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${base}blank`);
  await page.evaluate(
    async ({ output, cols, rows }) => {
      localStorage.setItem("aishelf.remote.fit", "0");
      const load = (path: string) => import(/* @vite-ignore */ path);
      await load("/styles.css");
      const { TerminalSession } = await load("/terminal/terminal-session.ts");
      document.body.innerHTML =
        '<div class="term-area" style="position:fixed;inset:0">' +
        '<div class="term-scroller"><div class="term-mount"></div></div></div>';
      const probe = { inputs: [] as string[], switches: [] as string[] };
      Object.assign(window, { probe });
      let listener: (message: unknown) => void = () => {};
      const connection = {
        isConnected: true,
        send(message: { t: string; data?: string }) {
          if (message.t === "input") probe.inputs.push(message.data!);
          if (message.t === "attach") {
            setTimeout(() =>
              listener({
                t: "snapshot",
                sessionId: "s1",
                buffer: output,
                endSeq: output.length,
                cols,
                rows,
                alive: true,
                exitCode: null,
                reset: false,
              }),
            );
          }
          return true;
        },
        subscribe(next: typeof listener) {
          listener = next;
          return () => {};
        },
        onStatus: () => () => {},
      };
      await new Promise<void>((resolve) => {
        new TerminalSession({
          connection,
          sessionId: "s1",
          scroller: document.querySelector(".term-scroller"),
          mount: document.querySelector(".term-mount"),
          initialSize: { cols, rows },
          onState: (state: { loaded: boolean }) => state.loaded && resolve(),
          swipe: {
            neighbours: () => ({ prev: true, next: true }),
            onFeedback: () => {},
            onSwitch: (target: string) => probe.switches.push(target),
          },
        });
      });
    },
    { output, cols: COLS, rows: ROWS },
  );
  touch = await context.newCDPSession(page);
}

test.afterEach(() => page?.context().close());

const finger = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
  touch.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: type === "touchEnd" ? [] : [{ x, y }],
  });

/** Drag from the middle of the grid; `rest` is how long the finger waits first. */
async function drag(dx: number, dy: number, rest: number) {
  const box = (await page.locator(".xterm-screen").boundingBox())!;
  const x = box.x + box.width / 2 + 1;
  const y = box.y + box.height / 2 + 1;
  await finger("touchStart", x, y);
  await page.waitForTimeout(rest);
  const heldBeforeMove = await page.locator(".term-scroller-held").count();
  for (let i = 1; i <= 10; i++) await finger("touchMove", x + (dx * i) / 10, y + (dy * i) / 10);
  await finger("touchEnd");
  await page.waitForTimeout(100);
  const { inputs, switches } = await page.evaluate(
    () => (window as unknown as { probe: Probe }).probe,
  );
  return { sent: inputs.join(""), switches, heldBeforeMove, cell: box.width / COLS };
}

/** Alternate screen, any-event mouse tracking, SGR reports: what Claude Code asks for. */
const MOUSE_PROGRAM = "\x1b[?1049h\x1b[?1003h\x1b[?1006hwide table";
const count = (sent: string, button: number) => sent.split(`\x1b[<${button};21;11M`).length - 1;

test("a held drag scrolls the program sideways under the finger", async () => {
  await open(MOUSE_PROGRAM);
  const left = await drag(-150, 0, 600);
  expect(left.heldBeforeMove).toBe(1);
  expect(Math.abs(count(left.sent, 67) - 150 / left.cell)).toBeLessThanOrEqual(1);
  expect(left.sent.replaceAll("\x1b[<67;21;11M", "")).toBe("");
  expect(left.switches).toEqual([]);
  await expect(page.locator(".term-scroller-held")).toHaveCount(0);

  const both = await drag(150, 0, 600);
  expect(count(both.sent, 66)).toBe(count(both.sent, 67));
  expect(both.switches).toEqual([]);
});

test("a plain swipe still changes terminal and sends nothing", async () => {
  await open(MOUSE_PROGRAM);
  const swipe = await drag(-150, 0, 0);
  expect(swipe.sent).toBe("");
  expect(swipe.switches).toEqual(["next"]);
});

test("a held drag up or down scrolls as before", async () => {
  await open(MOUSE_PROGRAM);
  const down = await drag(0, -150, 600);
  expect(down.sent).toMatch(/^(\x1b\[<65;\d+;\d+M)+$/);
  expect(down.switches).toEqual([]);
});

test("without a mouse program, resting first changes nothing", async () => {
  await open("$ ");
  const swipe = await drag(-150, 0, 600);
  expect(swipe.heldBeforeMove).toBe(0);
  expect(swipe.sent).toBe("");
  expect(swipe.switches).toEqual(["next"]);
});
