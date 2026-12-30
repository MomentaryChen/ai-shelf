import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";
import {
  completePtyReplay,
  createPtyReplayGate,
  pushPtyChunk,
  type PtyReplayGate,
} from "../../shared/pty-attach-replay.js";
import type { RemoteServerMessage } from "../../shared/remote-protocol.js";
import type { RemoteConnection } from "../connection.js";
import {
  COMFORT_FONT_PX,
  DEFAULT_CHAR_HEIGHT_RATIO,
  DEFAULT_CHAR_WIDTH_RATIO,
  TERMINAL_LINE_HEIGHT,
  cursorScrollTop,
  fitFontSize,
  fitGrid,
  type GridSize,
} from "../lib/font-fit.js";
import { isTerminalReply, splitInput } from "../lib/input.js";
import { nextSgrMouseMode, wheelReport } from "../lib/wheel.js";
import {
  NO_MODIFIERS,
  applyStickyModifiers,
  barKeySequence,
  toggleModifier,
  type BarKey,
  type ModifierKey,
  type ModifierState,
} from "../lib/keys.js";
import { getPalette, subscribeTheme } from "../theme-store.js";
import { TERMINAL_FONT_FAMILY, terminalMinimumContrast, terminalTheme } from "./theme.js";
import {
  NO_SWIPE_FEEDBACK,
  decideSwipe,
  swipeFeedback,
  type SwipeDrag,
  type SwipeFeedback,
  type SwipeTarget,
} from "../lib/swipe-switch.js";
import { installTouchScroll } from "./touch-scroll.js";

/** `mirror` draws the PTY at the size the desktop gave it; `fit` resizes the PTY to the phone. */
export type SizeMode = "mirror" | "fit";

export interface TerminalViewState {
  /** The first snapshot has been drawn. */
  loaded: boolean;
  exited: boolean;
  exitCode: number | null;
  /** The desktop closed the pane; there is nothing left to attach to. */
  gone: boolean;
  mode: SizeMode;
  mods: ModifierState;
  /** The scrollback is showing something older than the live screen. */
  scrolledUp: boolean;
}

export const INITIAL_TERMINAL_VIEW_STATE: TerminalViewState = {
  loaded: false,
  exited: false,
  exitCode: null,
  gone: false,
  mode: "mirror",
  mods: NO_MODIFIERS,
  scrolledUp: false,
};

export interface TerminalSessionOptions {
  connection: RemoteConnection;
  sessionId: string;
  /** Scrollable box the grid is panned inside. */
  scroller: HTMLElement;
  /** Element xterm.js renders into; a child of `scroller`. */
  mount: HTMLElement;
  initialSize?: GridSize;
  onState: (state: TerminalViewState) => void;
  /** Changing terminal by swiping sideways on the grid. Absent: sideways drags only pan. */
  swipe?: TerminalSwipe;
}

export interface TerminalSwipe {
  /** Whether there is a terminal before and after this one, asked during each drag. */
  neighbours(): { prev: boolean; next: boolean };
  /** What to draw while the finger is down; `offset` 0 and no target when the drag is over. */
  onFeedback(feedback: SwipeFeedback): void;
  /** A deliberate swipe ended: open that neighbour. */
  onSwitch(target: SwipeTarget): void;
}

const FIT_DEBOUNCE_MS = 250;
const FIT_PREFERENCE_KEY = "aishelf.remote.fit";

/** Fit is the default; only an explicit "off" is remembered as mirror. */
function readFitPreference(): boolean {
  try {
    return window.localStorage.getItem(FIT_PREFERENCE_KEY) !== "0";
  } catch {
    return true;
  }
}

function writeFitPreference(fit: boolean): void {
  try {
    window.localStorage.setItem(FIT_PREFERENCE_KEY, fit ? "1" : "0");
  } catch {
    /* private mode: the choice lasts for this page only */
  }
}
/** Arrow keys sent per drag step in a full-screen program; keeps a fling from flooding it. */
const MAX_ARROWS_PER_STEP = 5;
/** The same for sideways wheel steps, which move one column each and have to keep up with the finger. */
const MAX_COLUMNS_PER_STEP = 40;

interface CharMetrics {
  /** Glyph advance width / font size. */
  width: number;
  /** Natural line height / font size. */
  height: number;
}

let cachedMetrics: CharMetrics | null = null;

function measureCharMetrics(): CharMetrics {
  if (cachedMetrics) return cachedMetrics;
  const probe = document.createElement("span");
  const sample = 32;
  const size = 100;
  probe.textContent = "W".repeat(sample);
  probe.style.cssText =
    "position:absolute;top:0;left:0;visibility:hidden;white-space:pre;line-height:normal;";
  probe.style.fontFamily = TERMINAL_FONT_FAMILY;
  probe.style.fontSize = `${size}px`;
  document.body.appendChild(probe);
  const rect = probe.getBoundingClientRect();
  probe.remove();
  if (!(rect.width > 0) || !(rect.height > 0)) {
    // Not laid out yet (hidden tab); use typical values and measure again later.
    return { width: DEFAULT_CHAR_WIDTH_RATIO, height: DEFAULT_CHAR_HEIGHT_RATIO };
  }
  cachedMetrics = { width: rect.width / sample / size, height: rect.height / size };
  return cachedMetrics;
}

function isGridSize(cols: number, rows: number): boolean {
  return Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && rows >= 1;
}

/**
 * The xterm.js instance for one open terminal, plus everything that ties it to
 * the connection: attach and replay, input, sizing and scrolling.
 */
export class TerminalSession {
  private readonly term: Terminal;
  private readonly connection: RemoteConnection;
  private readonly sessionId: string;
  private readonly scroller: HTMLElement;
  private readonly mount: HTMLElement;
  private readonly onState: (state: TerminalViewState) => void;

  private gate: PtyReplayGate = createPtyReplayGate();
  private state: TerminalViewState = INITIAL_TERMINAL_VIEW_STATE;

  /** Keep the cursor row in view; off while the user is panning around. */
  private followCursor = true;
  private lineRemainder = 0;
  /** Where a held finger rests, as a 1-based cell, and the part of a column still owed. */
  private heldCell: { col: number; row: number } | null = null;
  private columnRemainder = 0;
  /**
   * Offset to show once xterm.js has drawn the row change it goes with. Set
   * while a `scrollLines` is waiting for its render; applying it earlier would
   * show the new offset over the old rows for a frame.
   */
  private offsetOnRender: number | null = null;
  private settleOnRender = false;
  /** Ends a glide left over from a flick. */
  private stopGlide: () => void = () => {};
  /** The program asked for SGR mouse reports (DECSET 1006). */
  private sgrMouse = false;
  /** Size each terminal to this phone on opening it, until the user says otherwise. */
  private wantFit = readFitPreference();
  private pasting = false;
  private disposed = false;

  private layoutFrame = 0;
  private followFrame = 0;
  private fitTimer: number | undefined;
  private lastRequest: (GridSize & { at: number }) | null = null;
  /** Size the PTY had before "Fit to phone", to hand back afterwards. */
  private restoreSize: GridSize | null = null;

  private readonly cleanups: (() => void)[] = [];

  constructor(options: TerminalSessionOptions) {
    this.connection = options.connection;
    this.sessionId = options.sessionId;
    this.scroller = options.scroller;
    this.mount = options.mount;
    this.onState = options.onState;

    const initial = options.initialSize;
    this.term = new Terminal({
      cols: initial && isGridSize(initial.cols, initial.rows) ? initial.cols : 80,
      rows: initial && isGridSize(initial.cols, initial.rows) ? initial.rows : 24,
      theme: terminalTheme(getPalette()),
      minimumContrastRatio: terminalMinimumContrast(getPalette()),
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: 10,
      lineHeight: TERMINAL_LINE_HEIGHT,
      cursorBlink: true,
      cursorStyle: "block",
      scrollback: 5000,
      smoothScrollDuration: 0,
      // Proposed API is needed for term.unicode (Unicode 11 widths).
      allowProposedApi: true,
    });
    try {
      // Same width table as the desktop, or wide glyphs shift every row.
      this.term.loadAddon(new Unicode11Addon());
      this.term.unicode.activeVersion = "11";
    } catch {
      // Falls back to the built-in Unicode 6 widths.
    }
    this.term.open(this.mount);
    // Opt-in for now: measured no faster than the DOM renderer for plain text and
    // slower the first time it meets CJK glyphs. `?gpu=1` turns it on to compare.
    if (new URLSearchParams(window.location.search).get("gpu") === "1") this.useGpuRenderer();

    // The page's theme was changed (or the system's, when it is followed): an
    // open terminal is repainted at once, by either renderer.
    this.cleanups.push(
      subscribeTheme(() => {
        const palette = getPalette();
        this.term.options.theme = terminalTheme(palette);
        this.term.options.minimumContrastRatio = terminalMinimumContrast(palette);
      }),
    );

    const subscriptions = [
      this.term.onData((data) => this.handleData(data)),
      // Returning false leaves the sequence to xterm.js; this only listens in.
      this.term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
        this.sgrMouse = nextSgrMouseMode(this.sgrMouse, params.flat(), true);
        return false;
      }),
      this.term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
        this.sgrMouse = nextSgrMouseMode(this.sgrMouse, params.flat(), false);
        return false;
      }),
      this.term.onWriteParsed(() => this.scheduleFollow()),
      this.term.onScroll(() => this.syncScrolledUp()),
      this.term.onRender(() => this.applyOffsetOnRender()),
    ];
    this.cleanups.push(() => subscriptions.forEach((s) => s.dispose()));

    this.cleanups.push(this.connection.subscribe((message) => this.handleMessage(message)));
    this.cleanups.push(
      this.connection.onStatus((status) => {
        if (status === "connected") this.attach();
      }),
    );

    const swipe = options.swipe;
    /** How the pan stood when the sideways drag began; null outside one. */
    let side: Pick<SwipeDrag, "width" | "overflow" | "atLeftEdge" | "atRightEdge"> | null = null;
    const sideDrag = (dx: number): SwipeDrag | null => {
      if (!side || !swipe) return null;
      const { prev, next } = swipe.neighbours();
      return { axis: "x", dx, ...side, hasPrev: prev, hasNext: next };
    };
    const touchScroll = installTouchScroll(this.scroller, {
      scrollBy: (dx, dy) => this.scrollBy(dx, dy),
      settle: () => this.settleScroll(),
      hold: {
        begin: (x, y) => this.beginHold(x, y),
        move: (dx) => this.scrollProgramSideways(dx),
        end: () => {
          this.heldCell = null;
          this.scroller.classList.remove("term-scroller-held");
        },
      },
      // A sideways drag changes terminal (see lib/swipe-switch.ts). It is read
      // here and nowhere else: nothing about it is ever sent to the PTY. Only
      // `hold` above, a drag after a rest, reaches the program.
      side: swipe && {
        begin: () => {
          const { scrollLeft, scrollWidth, clientWidth } = this.scroller;
          const room = scrollWidth - clientWidth;
          side = {
            width: clientWidth,
            overflow: room > 1,
            atLeftEdge: scrollLeft <= 1,
            atRightEdge: scrollLeft >= room - 1,
          };
        },
        move: (dx) => {
          const drag = sideDrag(dx);
          if (drag) swipe.onFeedback(swipeFeedback(drag));
        },
        end: (dx, velocity, cancelled) => {
          const drag = sideDrag(dx);
          side = null;
          if (!drag) return false;
          const verdict = this.disposed ? "none" : decideSwipe({ ...drag, velocity, cancelled });
          if (verdict === "none") {
            // Let go early, or at an end: the picture goes back where it was.
            swipe.onFeedback(NO_SWIPE_FEEDBACK);
            return false;
          }
          swipe.onSwitch(verdict);
          return true;
        },
      },
    });
    this.stopGlide = () => touchScroll.stop();
    this.cleanups.push(() => touchScroll.dispose());

    const relayout = () => this.scheduleLayout();
    const observer = new ResizeObserver(relayout);
    observer.observe(this.scroller);
    // The on-screen keyboard only changes the visual viewport on some browsers.
    window.visualViewport?.addEventListener("resize", relayout);
    window.addEventListener("orientationchange", relayout);
    this.cleanups.push(() => {
      observer.disconnect();
      window.visualViewport?.removeEventListener("resize", relayout);
      window.removeEventListener("orientationchange", relayout);
    });

    this.layout();
    if (this.connection.isConnected) this.attach();
  }

  dispose(): void {
    if (this.disposed) return;
    // Leaving while the PTY is phone-sized would strand the desktop pane at that size.
    if (this.state.mode === "fit" && this.restoreSize && !this.state.exited && !this.state.gone) {
      this.sendResize(this.restoreSize);
    }
    this.disposed = true;
    this.connection.send({ t: "detach", sessionId: this.sessionId });
    cancelAnimationFrame(this.layoutFrame);
    cancelAnimationFrame(this.followFrame);
    window.clearTimeout(this.fitTimer);
    for (const cleanup of this.cleanups) cleanup();
    this.term.dispose();
  }

  // ── Key bar ───────────────────────────────────────────────────────────────

  pressModifier(key: ModifierKey): void {
    this.patch({ mods: toggleModifier(this.state.mods, key) });
  }

  pressKey(key: BarKey): void {
    if (!this.canSendInput()) return;
    const data = barKeySequence(key, this.state.mods, {
      applicationCursor: this.term.modes.applicationCursorKeysMode,
    });
    this.patch({ mods: NO_MODIFIERS });
    this.sendInput(data);
  }

  paste(text: string): void {
    if (!text || !this.canSendInput()) return;
    // term.paste applies bracketed paste and newline rules, then emits onData.
    this.pasting = true;
    try {
      this.term.paste(text);
    } finally {
      this.pasting = false;
    }
  }

  /** Show or hide the on-screen keyboard by moving focus in or out of xterm's textarea. */
  toggleKeyboard(): void {
    const textarea = this.term.textarea;
    if (textarea && document.activeElement === textarea) this.term.blur();
    else this.term.focus();
  }

  jumpToLatest(): void {
    this.stopGlide();
    this.lineRemainder = 0;
    this.offsetOnRender = null;
    this.settleOnRender = false;
    this.setScrollOffset(0, false);
    this.term.scrollToBottom();
    this.followCursor = true;
    this.syncScrolledUp();
    this.follow();
  }

  // ── Size ──────────────────────────────────────────────────────────────────

  /** Switch between drawing the desktop's size and resizing the PTY to this phone. */
  toggleFit(): void {
    this.wantFit = this.state.mode === "mirror";
    writeFitPreference(this.wantFit);
    if (this.state.mode === "mirror") {
      if (!this.canSendInput()) return;
      this.restoreSize = { cols: this.term.cols, rows: this.term.rows };
      this.patch({ mode: "fit" });
      this.layout();
      this.requestFit();
      return;
    }
    window.clearTimeout(this.fitTimer);
    this.patch({ mode: "mirror" });
    const restore = this.restoreSize;
    this.restoreSize = null;
    if (restore && !this.state.exited && !this.state.gone) this.sendResize(restore);
    this.layout();
  }

  private availableSize(): { width: number; height: number } {
    return { width: this.scroller.clientWidth, height: this.scroller.clientHeight };
  }

  private scheduleLayout(): void {
    if (this.layoutFrame || this.disposed) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = 0;
      this.layout();
    });
  }

  private layout(): void {
    if (this.disposed) return;
    const { width, height } = this.availableSize();
    if (width <= 0 || height <= 0) return;
    const metrics = measureCharMetrics();

    const fontSize =
      this.state.mode === "fit"
        ? COMFORT_FONT_PX
        : fitFontSize({ availWidth: width, cols: this.term.cols, charWidthRatio: metrics.width });
    if (this.term.options.fontSize !== fontSize) this.term.options.fontSize = fontSize;

    if (this.state.mode === "fit") {
      // The keyboard or a rotation changed the room available: follow it.
      window.clearTimeout(this.fitTimer);
      this.fitTimer = window.setTimeout(() => this.requestFit(), FIT_DEBOUNCE_MS);
    }
    this.follow();
  }

  private fitTarget(): GridSize | null {
    const { width, height } = this.availableSize();
    if (width <= 0 || height <= 0) return null;
    const metrics = measureCharMetrics();
    return fitGrid({
      availWidth: width,
      availHeight: height,
      cellWidth: metrics.width * COMFORT_FONT_PX,
      cellHeight: metrics.height * COMFORT_FONT_PX * TERMINAL_LINE_HEIGHT,
    });
  }

  private requestFit(): void {
    window.clearTimeout(this.fitTimer);
    if (this.disposed || this.state.mode !== "fit" || !this.canSendInput()) return;
    const target = this.fitTarget();
    if (!target) return;
    if (target.cols === this.term.cols && target.rows === this.term.rows) return;
    // Ask once per size: if the server refuses it, asking again would only loop.
    const last = this.lastRequest;
    if (last && last.cols === target.cols && last.rows === target.rows) return;
    this.sendResize(target);
  }

  private sendResize(size: GridSize): void {
    if (
      this.connection.send({
        t: "resize",
        sessionId: this.sessionId,
        cols: size.cols,
        rows: size.rows,
      })
    ) {
      this.lastRequest = { ...size, at: Date.now() };
    }
  }

  /** The PTY reported its size (snapshot or meta): draw on exactly that grid. */
  private applyPtySize(cols: number, rows: number): void {
    if (!isGridSize(cols, rows)) return;
    if (cols === this.term.cols && rows === this.term.rows) return;
    this.term.resize(cols, rows);

    if (this.state.mode === "fit") {
      const last = this.lastRequest;
      const ours = last !== null && last.cols === cols && last.rows === rows;
      if (!ours) {
        // Someone at the desktop resized the pane. Yield instead of fighting over it.
        window.clearTimeout(this.fitTimer);
        this.restoreSize = null;
        this.lastRequest = null;
        this.patch({ mode: "mirror" });
      }
    }
    this.layout();
  }

  // ── Connection ────────────────────────────────────────────────────────────

  private attach(): void {
    if (this.disposed) return;
    // Live data that beats the snapshot waits in the new gate.
    this.gate = createPtyReplayGate();
    this.connection.send({ t: "attach", sessionId: this.sessionId });
  }

  private handleMessage(message: RemoteServerMessage): void {
    if (this.disposed) return;
    switch (message.t) {
      case "welcome":
      case "terminals": {
        const listed = message.terminals.some((t) => t.sessionId === this.sessionId);
        if (!listed) {
          this.patch({ gone: true });
        } else if (this.state.gone) {
          this.patch({ gone: false });
          // `welcome` is followed by the `connected` status, which attaches.
          if (message.t === "terminals") this.attach();
        }
        return;
      }
      case "snapshot": {
        if (message.sessionId !== this.sessionId) return;
        // A second snapshot on the same attach replaces what was drawn.
        const firstOfAttach = !this.gate.attached;
        if (this.gate.attached) this.gate = createPtyReplayGate();
        if (firstOfAttach) {
          // A new attach starts from the desktop's size: the server put it back
          // when the last connection ended, so an earlier fit no longer holds.
          window.clearTimeout(this.fitTimer);
          this.restoreSize = null;
          this.lastRequest = null;
          if (this.state.mode !== "mirror") this.patch({ mode: "mirror" });
        }
        // In band, not `term.reset()`: that leaves xterm's queued writes alone, and
        // they would then be parsed onto the fresh screen ahead of the snapshot.
        this.sgrMouse = false;
        this.term.write("\x1bc");
        this.applyPtySize(message.cols, message.rows);
        for (const chunk of completePtyReplay(this.gate, message.buffer, message.endSeq)) {
          this.term.write(chunk);
        }
        this.followCursor = true;
        this.patch({
          loaded: true,
          gone: false,
          exited: !message.alive,
          exitCode: message.exitCode,
          scrolledUp: false,
        });
        this.scheduleFollow();
        if (
          firstOfAttach &&
          this.wantFit &&
          message.alive &&
          isGridSize(message.cols, message.rows)
        ) {
          this.restoreSize = { cols: message.cols, rows: message.rows };
          this.patch({ mode: "fit" });
          this.layout();
          this.requestFit();
        }
        return;
      }
      case "data": {
        if (message.sessionId !== this.sessionId) return;
        const text = pushPtyChunk(this.gate, { data: message.data, endSeq: message.endSeq });
        if (text) this.term.write(text);
        return;
      }
      case "meta":
        if (message.sessionId !== this.sessionId) return;
        this.applyPtySize(message.cols, message.rows);
        this.patch({ exited: !message.alive, exitCode: message.exitCode });
        return;
      case "exit":
        if (message.sessionId !== this.sessionId) return;
        this.patch({ exited: true, exitCode: message.exitCode, mods: NO_MODIFIERS });
        return;
      case "error":
        if (message.sessionId !== undefined && message.sessionId !== this.sessionId) return;
        if (message.code === "unknown_session") {
          // Without a session id it can only be about the attach still in flight.
          if (message.sessionId === this.sessionId || !this.gate.attached) {
            this.patch({ gone: true });
          }
        } else if (message.code === "not_attached" && this.gate.attached) {
          // The server lost the attachment (it restarted its side); the gate
          // is replaced by attach(), so repeated errors cannot loop.
          this.attach();
        } else if (message.code === "stale" && !this.gate.attached) {
          // The desktop refused the attach as held back on the way (R5): no
          // snapshot is coming for it, so ask again with a current `ack`.
          this.attach();
        }
        return;
      default:
        return;
    }
  }

  // ── Input ─────────────────────────────────────────────────────────────────

  private canSendInput(): boolean {
    return (
      !this.disposed &&
      !this.state.exited &&
      !this.state.gone &&
      this.gate.attached &&
      this.connection.isConnected
    );
  }

  private handleData(data: string): void {
    if (!this.canSendInput()) return;
    if (this.pasting) {
      this.sendInput(data);
      return;
    }
    // The desktop terminal answers the program's queries; see isTerminalReply.
    if (isTerminalReply(data)) return;
    const modified = applyStickyModifiers(data, this.state.mods);
    if (modified.consumed) this.patch({ mods: NO_MODIFIERS });
    this.sendInput(modified.data);
  }

  private sendInput(data: string): void {
    for (const frame of splitInput(data)) {
      if (!this.connection.send({ t: "input", sessionId: this.sessionId, data: frame })) break;
    }
    // Typing means "show me the prompt again".
    this.followCursor = true;
    this.stopGlide();
    this.lineRemainder = 0;
    this.offsetOnRender = null;
    this.settleOnRender = false;
    this.setScrollOffset(0, false);
    this.term.scrollToBottom();
    this.scheduleFollow();
  }

  // ── Scrolling ─────────────────────────────────────────────────────────────

  private cellHeight(): number {
    const screen = this.mount.querySelector<HTMLElement>(".xterm-screen");
    const measured = screen && this.term.rows > 0 ? screen.clientHeight / this.term.rows : 0;
    if (measured > 0) return measured;
    const fontSize = this.term.options.fontSize ?? COMFORT_FONT_PX;
    return measureCharMetrics().height * fontSize * TERMINAL_LINE_HEIGHT;
  }

  /**
   * A drag pans the grid inside the viewport first; once it hits the edge the
   * rest moves the scrollback, like nested scrolling.
   */
  private scrollBy(dx: number, dy: number): void {
    if (this.disposed) return;
    const scroller = this.scroller;
    if (dx !== 0) scroller.scrollLeft += dx;
    if (dy === 0) return;

    this.followCursor = false;
    const before = scroller.scrollTop;
    scroller.scrollTop = before + dy;
    const rest = dy - (scroller.scrollTop - before);
    if (Math.abs(rest) < 0.5) {
      this.lineRemainder = 0;
      this.settleOnRender = false;
      // A row change still waiting for its render takes the offset with it.
      if (this.offsetOnRender !== null) this.offsetOnRender = 0;
      else this.setScrollOffset(0, false);
      return;
    }

    this.lineRemainder += rest / this.cellHeight();
    const lines = Math.trunc(this.lineRemainder);
    const mouse = this.term.modes.mouseTrackingMode;
    const ownScrollback =
      (mouse === "none" || mouse === "x10") && this.term.buffer.active.type !== "alternate";
    if (ownScrollback) {
      // xterm.js moves by whole rows; the part of a row still owed is shown by
      // shifting the grid, so the text follows the finger instead of stepping.
      this.lineRemainder -= lines;
      this.settleOnRender = false;
      const moved = this.scrollRows(lines);
      const buffer = this.term.buffer.active;
      const atTop = buffer.viewportY <= 0 && this.lineRemainder < 0;
      const atBottom = buffer.viewportY >= buffer.baseY && this.lineRemainder > 0;
      if (atTop || atBottom) this.lineRemainder = 0;
      // A row change is drawn in the next frame; the offset has to wait for it.
      if (moved || this.offsetOnRender !== null) this.offsetOnRender = this.lineRemainder;
      else this.setScrollOffset(this.lineRemainder, false);
      this.syncScrolledUp();
      return;
    }
    if (lines === 0) return;
    this.lineRemainder -= lines;

    if (mouse !== "none" && mouse !== "x10") {
      // The program scrolls its own view (Claude Code, vim, less with mouse on).
      // Arrow keys here would walk its input history instead of the transcript.
      if (!this.canSendInput()) return;
      const report = wheelReport(
        lines < 0 ? "up" : "down",
        Math.ceil(this.term.cols / 2),
        Math.ceil(this.term.rows / 2),
        this.sgrMouse,
      );
      if (!report) return;
      const count = Math.min(Math.abs(lines), MAX_ARROWS_PER_STEP);
      this.connection.send({ t: "input", sessionId: this.sessionId, data: report.repeat(count) });
      return;
    }
    if (this.term.buffer.active.type === "alternate") {
      // Full-screen programs have no scrollback; xterm.js sends arrows for the wheel too.
      if (!this.canSendInput()) return;
      const arrow = barKeySequence(lines < 0 ? "up" : "down", NO_MODIFIERS, {
        applicationCursor: this.term.modes.applicationCursorKeysMode,
      });
      const count = Math.min(Math.abs(lines), MAX_ARROWS_PER_STEP);
      this.connection.send({ t: "input", sessionId: this.sessionId, data: arrow.repeat(count) });
    }
  }

  /**
   * A finger resting on a program that handles the wheel: a sideways drag now
   * scrolls what is under it (a wide table in Claude Code). The program decides
   * by the reported cell, so that is the one the finger rests on.
   */
  private beginHold(clientX: number, clientY: number): boolean {
    const mouse = this.term.modes.mouseTrackingMode;
    if (mouse === "none" || mouse === "x10" || !this.canSendInput()) return false;
    const rect = this.mount.querySelector(".xterm-screen")?.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return false;
    const cell = (at: number, size: number, count: number) =>
      Math.min(count, Math.max(1, Math.floor((at / size) * count) + 1));
    this.heldCell = {
      col: cell(clientX - rect.left, rect.width, this.term.cols),
      row: cell(clientY - rect.top, rect.height, this.term.rows),
    };
    this.columnRemainder = 0;
    this.scroller.classList.add("term-scroller-held");
    navigator.vibrate?.(10);
    return true;
  }

  private scrollProgramSideways(dx: number): void {
    const screen = this.mount.querySelector<HTMLElement>(".xterm-screen");
    if (!this.heldCell || !screen?.clientWidth || !this.canSendInput()) return;
    this.columnRemainder += dx / (screen.clientWidth / this.term.cols);
    const columns = Math.trunc(this.columnRemainder);
    if (columns === 0) return;
    this.columnRemainder -= columns;
    const { col, row } = this.heldCell;
    const report = wheelReport(columns < 0 ? "left" : "right", col, row, this.sgrMouse);
    if (!report) return;
    const count = Math.min(Math.abs(columns), MAX_COLUMNS_PER_STEP);
    this.connection.send({ t: "input", sessionId: this.sessionId, data: report.repeat(count) });
  }

  /**
   * Draws the grid on the GPU, which keeps scrolling smooth on a phone; the
   * built-in DOM renderer stays when WebGL is missing or its context is lost.
   */
  private useGpuRenderer(): void {
    void import("@xterm/addon-webgl")
      .then(({ WebglAddon }) => {
        if (this.disposed) return;
        const addon = new WebglAddon();
        addon.onContextLoss(() => addon.dispose());
        this.term.loadAddon(addon);
      })
      .catch(() => {
        // The DOM renderer is already drawing.
      });
  }

  /** Scrolls the scrollback by whole rows; false when it was already at that end. */
  private scrollRows(lines: number): boolean {
    if (lines === 0) return false;
    const buffer = this.term.buffer.active;
    const before = buffer.viewportY;
    this.term.scrollLines(lines);
    return buffer.viewportY !== before;
  }

  /** Shifts the grid by part of a row (positive = text moves up). */
  private setScrollOffset(rows: number, animate: boolean): void {
    const style = this.mount.style;
    // Whole device pixels keep the text sharp while it is shifted.
    const ratio = window.devicePixelRatio || 1;
    const px = Math.round(-rows * this.cellHeight() * ratio) / ratio;
    style.transition = animate ? "transform 120ms ease-out" : "none";
    // Never cleared: dropping the transform would make the browser repaint the layer.
    style.transform = `translate3d(0, ${px}px, 0)`;
  }

  private applyOffsetOnRender(): void {
    if (this.offsetOnRender === null) return;
    const rows = this.offsetOnRender;
    this.offsetOnRender = null;
    this.setScrollOffset(rows, false);
    if (!this.settleOnRender) return;
    this.settleOnRender = false;
    this.lineRemainder = 0;
    requestAnimationFrame(() => {
      if (!this.disposed && this.offsetOnRender === null && this.lineRemainder === 0) {
        this.setScrollOffset(0, true);
      }
    });
  }

  /** Brings the grid back onto a whole row once the finger and the glide are done. */
  private settleScroll(): void {
    if (this.disposed || this.lineRemainder === 0) return;
    const mouse = this.term.modes.mouseTrackingMode;
    if ((mouse !== "none" && mouse !== "x10") || this.term.buffer.active.type === "alternate") {
      return;
    }
    // Settle on the nearest row, so the text never slides back most of a row.
    const step = Math.abs(this.lineRemainder) >= 0.5 ? Math.sign(this.lineRemainder) : 0;
    if (step !== 0 && this.scrollRows(step)) {
      // Kept in step at once, so a drag that starts before the render is not a row off.
      this.lineRemainder -= step;
      this.offsetOnRender = this.lineRemainder;
      this.settleOnRender = true;
      this.syncScrolledUp();
      return;
    }
    if (this.offsetOnRender !== null) {
      this.offsetOnRender = this.lineRemainder;
      this.settleOnRender = true;
      return;
    }
    this.lineRemainder = 0;
    this.setScrollOffset(0, true);
  }

  private syncScrolledUp(): void {
    const buffer = this.term.buffer.active;
    const scrolledUp = buffer.viewportY < buffer.baseY;
    if (scrolledUp !== this.state.scrolledUp) this.patch({ scrolledUp });
  }

  private scheduleFollow(): void {
    if (this.followFrame || this.disposed) return;
    this.followFrame = requestAnimationFrame(() => {
      this.followFrame = 0;
      this.follow();
    });
  }

  /** Keep the cursor row above the keyboard when the grid is taller than the viewport. */
  private follow(): void {
    if (this.disposed || !this.followCursor) return;
    const scroller = this.scroller;
    const top = cursorScrollTop({
      cursorRow: this.term.buffer.active.cursorY,
      cellHeight: this.cellHeight(),
      viewportHeight: scroller.clientHeight,
      contentHeight: scroller.scrollHeight,
    });
    if (Math.abs(scroller.scrollTop - top) >= 1) scroller.scrollTop = top;
  }

  private patch(change: Partial<TerminalViewState>): void {
    let changed = false;
    for (const key of Object.keys(change) as (keyof TerminalViewState)[]) {
      if (this.state[key] !== change[key]) changed = true;
    }
    if (!changed) return;
    this.state = { ...this.state, ...change };
    if (!this.disposed) this.onState(this.state);
  }
}
