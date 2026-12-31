import { useEffect, useLayoutEffect, useRef, useCallback, useState, memo } from "react";
import type { MutableRefObject } from "react";
import { ArrowDown } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { SearchAddon } from "@xterm/addon-search";
import "@xterm/xterm/css/xterm.css";
import { bindTerminalClipboard, writeClipboardText } from "../terminal/xterm-clipboard";
import { bindTerminalCommandMarks } from "../terminal/xterm-command-marks";
import { getCommandStatus, setCommandStatus } from "../terminal/command-marks";
import {
  notifyCommandHistoryChanged,
  registerCommandHistorySource,
} from "../terminal/command-history";
import { registerOutputJump } from "../terminal/output-search-jump";
import { buildTerminalPreview, previewPalette } from "../terminal/remote-preview";
import { remotePreviewFeed } from "../terminal/remote-preview-feed";
import {
  attachTerminalSearch,
  buildSearchSnapshot,
  clearTerminalSearch,
  jumpToSessionMatch,
  locateOutputMatch,
  revealOutputMatch,
  type ResolvedSessionMatch,
  type TerminalSearchFlags,
  SEARCH_DEBOUNCE_MS,
} from "../terminal/terminal-search";
import { bindTerminalLinks } from "../terminal/xterm-links";
import { attachUnicode11 } from "../terminal/xterm-unicode";
import { bindTerminalCwd } from "../terminal/xterm-cwd";
import { bindTerminalTitle } from "../terminal/terminal-title";
import { bindTerminalNotifications } from "../terminal/xterm-notify";
import type { TerminalNotifyEvent } from "../terminal/terminal-notify";
import { attachImeAnchor } from "../terminal/xterm-ime-anchor";
import { recordImeAnchor } from "../terminal/ime-anchor-log";
import { attachImeCommitGuard } from "../terminal/ime-commit-guard";
import { attachImeInputTrace, recordImeInputData } from "../terminal/ime-input-trace";
import { shouldRespawnLostSession, shouldWakeShellWithEnter } from "../terminal/pty-attach-session";
import {
  MIN_TERMINAL_FIT_HEIGHT,
  MIN_TERMINAL_FIT_WIDTH,
  paintTerminalGrid,
  phoneSizedFontSize,
  terminalFitAction,
} from "../terminal/terminal-fit";
import {
  completePtyReplay,
  createPtyReplayGate,
  pushPtyChunk,
} from "../../shared/pty-attach-replay.js";
import {
  getTerminalPasteTarget,
  pasteToTerminalSession,
  registerTerminalClear,
  registerTerminalPasteTarget,
} from "../terminal/terminal-session-actions";
import {
  analyzePaste,
  getPasteConfirmReasons,
  toSingleLinePaste,
  type PasteConfirmSettings,
} from "../terminal/paste-confirm";
import {
  copyTerminalOutputForIssue,
  exportTerminalOutput,
} from "../terminal/terminal-output-export";
import { getXtermTheme } from "../app-theme";
import { getAppBg } from "../chat-settings";
import { disposeTerminal } from "../terminal/xterm-dispose";
import { attachTerminalWebgl } from "../terminal/xterm-webgl";
import { watchDevicePixelRatio } from "../terminal/dpr-watch";
import { OS_RESUME_EVENT } from "../os-resume";
import { TerminalFindBar } from "./TerminalFindBar";
import { PasteConfirmDialog, type PendingPaste } from "./PasteConfirmDialog";
import { Osc52ConfirmDialog, type PendingOsc52 } from "./Osc52ConfirmDialog";
import { Osc52Gate, parseOsc52, type Osc52Mode } from "../terminal/osc52";
import { useLocale } from "../i18n/LocaleProvider";
import { classifySshFailure, isSshPaneShell, SSH_ERROR_EXIT_CODE } from "../utils/ssh-failure";

interface Props {
  sessionId: string;
  bg?: string;
  fontFamily: string;
  fontSize: number;
  scrollback: number;
  /** Use WebGL renderer when the GPU allows it (falls back to canvas). */
  webglEnabled?: boolean;
  /** Keep the scrollbar shown while there is scrollback (default); false = show on hover / scroll only. */
  scrollbarAlwaysVisible?: boolean;
  rightClickPaste?: boolean;
  copyOnSelect?: boolean;
  /** Confirm multi-line / large / broadcast pastes; omitted = never confirm. */
  pasteConfirm?: PasteConfirmSettings;
  /**
   * Sessions a paste from this pane should reach (all panes while broadcast
   * input is on). Defaults to this session only.
   */
  getPasteTargets?: (sessionId: string) => string[];
  /** OSC 52 clipboard writes from programs: off / ask / always (default off). */
  osc52Mode?: Osc52Mode;
  active?: boolean;
  focused?: boolean;
  /**
   * Kept mounted off screen (another profile, or a pane not on display). The
   * terminal keeps parsing output (and still raises long-command / bell / OSC
   * notifications) but does not fit, broadcast input or hold a WebGL context;
   * cwd / title reports wait until it is shown again.
   */
  parked?: boolean;
  onExit: () => void;
  onSessionLost?: (sessionId: string) => void;
  onWrite?: (data: string, sessionId: string) => void;
  onRestart?: () => void;
  /** Agent panes only: restart with a brand-new conversation (context-menu item). */
  onNewConversation?: () => void;
  /** Context menu: open a new pane in a git worktree of this pane's repo. */
  onNewWorktreePane?: () => void;
  /** Context menu: open this pane in its own window. */
  onOpenInNewWindow?: () => void;
  /** Live cwd from OSC 7 / shell integration (does not respawn the PTY). */
  onCwdReport?: (sessionId: string, cwd: string) => void;
  /** Program-set window title (OSC 0 / 2), normalized; "" clears it. */
  onTitleReport?: (sessionId: string, title: string) => void;
  /** Pane cwd; relative path links in the output resolve against it. */
  cwd?: string;
  /** Long command finished, BEL, or OSC 9 / 777 — live output only, unfiltered. */
  onTerminalNotify?: (sessionId: string, event: TerminalNotifyEvent) => void;
}

/** Callback props — routed through a ref so they never force an xterm re-render. */
type TerminalCallbacks = Pick<
  Props,
  | "onExit"
  | "onSessionLost"
  | "onWrite"
  | "onRestart"
  | "onNewConversation"
  | "onCwdReport"
  | "onTitleReport"
  | "onNewWorktreePane"
  | "onOpenInNewWindow"
  | "onTerminalNotify"
>;

type InnerProps = Omit<Props, keyof TerminalCallbacks> & {
  /** Stable ref holding the latest callbacks from the parent. */
  callbacksRef: MutableRefObject<TerminalCallbacks>;
};

/** How long a parked pane keeps its WebGL context before releasing it. */
const PARKED_WEBGL_RELEASE_MS = 5000;

/** True when the viewport is pinned to the latest output (ydisp === ybase). */
function isTerminalAtBottom(term: Terminal): boolean {
  const buffer = term.buffer.active;
  return buffer.viewportY === buffer.baseY;
}

function wheelLines(term: Terminal, ev: WheelEvent): number {
  const sensitivity = term.options.scrollSensitivity ?? 1;
  let lines = 0;
  if (ev.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    lines = ev.deltaY;
  } else if (ev.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    lines = ev.deltaY * term.rows;
  } else {
    lines = ev.deltaY / 50;
  }
  const scaled = Math.round(lines * sensitivity);
  if (scaled === 0) return ev.deltaY > 0 ? 1 : ev.deltaY < 0 ? -1 : 0;
  return scaled;
}

function EmbeddedTerminalInner({
  sessionId,
  bg,
  fontFamily,
  fontSize,
  scrollback,
  webglEnabled = true,
  scrollbarAlwaysVisible = true,
  rightClickPaste = true,
  copyOnSelect = true,
  pasteConfirm,
  getPasteTargets,
  osc52Mode = "off",
  active = true,
  focused = true,
  parked = false,
  cwd,
  callbacksRef,
}: InnerProps) {
  const { t } = useLocale();
  /** Read inside the long-lived terminal effect without re-creating the terminal. */
  const tRef = useRef(t);
  tRef.current = t;
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const activeRef = useRef(active);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const parkedRef = useRef(parked);
  parkedRef.current = parked;
  /** Set by the xterm effect: release / restore what a parked pane does not need. */
  const applyParkedRef = useRef<((parked: boolean) => void) | null>(null);
  const fitRef = useRef<((forceMetrics?: boolean) => void) | null>(null);
  const scrollToBottomRef = useRef<(() => void) | null>(null);
  const [hasNewOutput, setHasNewOutput] = useState(false);
  const stableOnExit = useCallback(() => callbacksRef.current.onExit(), [callbacksRef]);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [matchIndex, setMatchIndex] = useState(0);
  const [matchCapped, setMatchCapped] = useState(false);
  const [outsideScrollback, setOutsideScrollback] = useState(0);
  const [outsideCapped, setOutsideCapped] = useState(false);
  const [invalidRegex, setInvalidRegex] = useState(false);
  const [findInputFocusKey, setFindInputFocusKey] = useState(0);

  const findOpenRef = useRef(false);
  const findQueryRef = useRef(findQuery);
  const searchFlagsRef = useRef<TerminalSearchFlags>({
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  });
  const matchIndexRef = useRef(0);
  const matchCountRef = useRef(0);
  const sessionMatchesRef = useRef<ResolvedSessionMatch[]>([]);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  findQueryRef.current = findQuery;
  searchFlagsRef.current = { caseSensitive, wholeWord, regex };
  matchIndexRef.current = matchIndex;
  matchCountRef.current = matchCount;

  const refocusFindInput = useCallback(() => {
    setFindInputFocusKey((k) => k + 1);
  }, []);

  const clearMatchStats = useCallback(() => {
    setMatchCount(0);
    setMatchIndex(0);
    setMatchCapped(false);
    setOutsideScrollback(0);
    setOutsideCapped(false);
    setInvalidRegex(false);
    matchIndexRef.current = 0;
    matchCountRef.current = 0;
    sessionMatchesRef.current = [];
  }, []);

  const closeFind = useCallback(() => {
    findOpenRef.current = false;
    setFindOpen(false);
    clearTerminalSearch(searchRef.current);
    clearMatchStats();
    termRef.current?.focus();
  }, [clearMatchStats]);

  const goToMatchIndex = useCallback(
    (idx: number): boolean => {
      const term = termRef.current;
      const session = sessionMatchesRef.current;
      if (!term || session.length === 0 || idx < 1 || idx > session.length) {
        return false;
      }

      const ok =
        jumpToSessionMatch(
          term,
          session[idx - 1]!,
          findQueryRef.current,
          searchFlagsRef.current,
          searchRef.current,
          idx,
        ) === "ok";

      setMatchIndex(idx);
      matchIndexRef.current = idx;
      if (!findOpenRef.current) {
        term.focus();
      } else {
        refocusFindInput();
      }
      return ok;
    },
    [refocusFindInput],
  );

  const refreshMatchCount = useCallback(async (): Promise<number> => {
    const q = findQueryRef.current;
    const term = termRef.current;
    if (!q) {
      clearMatchStats();
      return 0;
    }

    try {
      const snapshot = await buildSearchSnapshot(
        sessionIdRef.current,
        term,
        q,
        searchFlagsRef.current,
        searchRef.current,
      );
      sessionMatchesRef.current = snapshot.session;
      const total = snapshot.session.length;
      setMatchCount(total);
      setMatchCapped(snapshot.sessionCapped);
      setOutsideScrollback(snapshot.outsideScrollback);
      setOutsideCapped(snapshot.outsideCapped);
      setInvalidRegex(snapshot.invalidRegex);
      matchCountRef.current = total;
      if (total === 0) {
        setMatchIndex(0);
        matchIndexRef.current = 0;
      } else if (matchIndexRef.current > total) {
        setMatchIndex(total);
        matchIndexRef.current = total;
      }
      return total;
    } catch (err) {
      console.error("[terminal-search] refresh failed", err);
      clearMatchStats();
      return 0;
    }
  }, [clearMatchStats]);

  const runSearch = useCallback(
    async (direction: "next" | "prev") => {
      if (sessionMatchesRef.current.length === 0 && findQueryRef.current) {
        await refreshMatchCount();
      }
      const total = sessionMatchesRef.current.length;
      if (total === 0) {
        setMatchIndex(0);
        matchIndexRef.current = 0;
        return;
      }

      let idx = matchIndexRef.current || 1;
      if (direction === "next") {
        idx = idx >= total ? 1 : idx + 1;
      } else {
        idx = idx <= 1 ? total : idx - 1;
      }

      goToMatchIndex(idx);
      refocusFindInput();
    },
    [goToMatchIndex, refreshMatchCount, refocusFindInput],
  );

  const refreshMatchCountRef = useRef(refreshMatchCount);
  refreshMatchCountRef.current = refreshMatchCount;

  const goToMatchIndexRef = useRef(goToMatchIndex);
  goToMatchIndexRef.current = goToMatchIndex;

  const runFindQuery = useCallback(async () => {
    if (!findOpenRef.current) return;
    const total = await refreshMatchCountRef.current();
    if (total > 0) {
      goToMatchIndexRef.current(1);
    } else {
      setMatchIndex(0);
      matchIndexRef.current = 0;
    }
    refocusFindInput();
  }, [refocusFindInput]);

  const openFind = useCallback(() => {
    findOpenRef.current = true;
    setFindOpen(true);
    refocusFindInput();
    if (findQueryRef.current) {
      void runFindQuery();
    }
  }, [runFindQuery, refocusFindInput]);

  const openFindRef = useRef(openFind);
  openFindRef.current = openFind;

  const rightClickPasteRef = useRef(rightClickPaste);
  rightClickPasteRef.current = rightClickPaste;

  const copyOnSelectRef = useRef(copyOnSelect);
  copyOnSelectRef.current = copyOnSelect;

  const pasteConfirmRef = useRef(pasteConfirm);
  pasteConfirmRef.current = pasteConfirm;
  const getPasteTargetsRef = useRef(getPasteTargets);
  getPasteTargetsRef.current = getPasteTargets;

  const [pendingPaste, setPendingPaste] = useState<PendingPaste | null>(null);
  /** Set by the xterm effect: deliver text to this pane only, via term.paste. */
  const pasteLocalRef = useRef<((text: string) => void) | null>(null);

  /** Deliver to every target; each pane pastes through its own xterm (own bracketed mode). */
  const deliverPaste = useCallback(
    (text: string, targets: string[]) => {
      for (const target of targets) {
        if (target === sessionId) pasteLocalRef.current?.(text);
        else pasteToTerminalSession(target, text);
      }
    },
    [sessionId],
  );

  const requestPaste = useCallback(
    (text: string) => {
      const targets = getPasteTargetsRef.current?.(sessionId) ?? [sessionId];
      const settings = pasteConfirmRef.current;
      const stats = analyzePaste(text);
      if (!settings || getPasteConfirmReasons(stats, targets.length, settings).length === 0) {
        deliverPaste(text, targets);
        return;
      }
      const bracketed = targets.every((target) =>
        target === sessionId
          ? (termRef.current?.modes.bracketedPasteMode ?? false)
          : (getTerminalPasteTarget(target)?.isBracketedPaste() ?? false),
      );
      setPendingPaste({ text, stats, targets, bracketed });
    },
    [sessionId, deliverPaste],
  );
  const requestPasteRef = useRef(requestPaste);
  requestPasteRef.current = requestPaste;

  const osc52ModeRef = useRef(osc52Mode);
  osc52ModeRef.current = osc52Mode;
  const osc52GateRef = useRef<Osc52Gate | null>(null);
  osc52GateRef.current ??= new Osc52Gate();
  const [pendingOsc52, setPendingOsc52] = useState<PendingOsc52 | null>(null);
  const closeOsc52Dialog = (allow: boolean) => {
    const current = pendingOsc52;
    setPendingOsc52(null);
    if (current) {
      if (allow) {
        osc52GateRef.current!.noteWritten(current.text, Date.now());
        void writeClipboardText(current.text);
      } else {
        osc52GateRef.current!.noteDenied(Date.now());
      }
    }
    requestAnimationFrame(() => termRef.current?.focus());
  };

  const closePasteDialog = (text: string | null) => {
    const current = pendingPaste;
    setPendingPaste(null);
    if (current && text) deliverPaste(text, current.targets);
    requestAnimationFrame(() => termRef.current?.focus());
  };

  activeRef.current = active;

  useEffect(() => {
    setHasNewOutput(false);
  }, [sessionId]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const background = bg ?? getAppBg();

    const term = new Terminal({
      theme: getXtermTheme(background),
      fontFamily,
      fontSize,
      lineHeight: 1.5,
      cursorBlink: true,
      cursorStyle: "block",
      scrollback,
      scrollOnUserInput: false,
      smoothScrollDuration: 0,
      // Proposed API is needed for term.unicode (Unicode 11 widths).
      allowProposedApi: true,
      rightClickSelectsWord: !rightClickPasteRef.current,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    attachUnicode11(term);
    term.open(el);
    termRef.current = term;
    // Assigned once fit() exists. WebGL loads async, so the callback runs later.
    let scheduleFit = (_forceMetrics = false) => {};
    // Released while parked (Chromium caps live WebGL contexts per renderer).
    let webgl = webglEnabled && !parkedRef.current
      ? attachTerminalWebgl(term, () => scheduleFit(true))
      : null;
    const searchAddon = attachTerminalSearch(term);
    searchRef.current = searchAddon;

    let exited = false;
    let cancelled = false;
    /** Pane meta shell from attach; `ssh:…` marks a remote (SSH profile) pane. */
    let ptyShell: string | null = null;

    /** Plain text of the last rows — where ssh prints why it failed. */
    const readOutputTail = (rows = 60): string => {
      const buf = term.buffer.active;
      const lines: string[] = [];
      for (let i = Math.max(0, buf.length - rows); i < buf.length; i++) {
        lines.push(buf.getLine(i)?.translateToString(true) ?? "");
      }
      return lines.join("\n");
    };

    const markExited = (exitCode?: number | null) => {
      if (cancelled || exited) return;
      exited = true;
      const wasAtBottom = isTerminalAtBottom(term);
      const remote = isSshPaneShell(ptyShell);
      if (remote && exitCode === SSH_ERROR_EXIT_CODE) {
        const kind = classifySshFailure(readOutputTail());
        term.writeln(`\r\n\x1b[33m${tRef.current(`terminal.ssh.fail.${kind}`)}\x1b[0m`);
      }
      term.writeln(
        remote
          ? `\r\n\x1b[90m${tRef.current("terminal.ssh.exitedPrompt")}\x1b[0m`
          : "\r\n\x1b[90m[process exited — press any key to close]\x1b[0m",
      );
      if (!wasAtBottom) setHasNewOutput(true);
      const d = term.onKey(({ key }) => {
        d.dispose();
        // Remote panes: R reconnects in place (same pane, same profile target).
        const restart = callbacksRef.current.onRestart;
        if (remote && restart && (key === "r" || key === "R")) {
          restart();
          return;
        }
        stableOnExit();
      });
    };

    const writePty = (data: string) => {
      if (cancelled || exited) return;
      // Fire-and-forget; dead sessions re-emit pty-exit / pty-meta for markExited.
      window.api.ptyWrite(sessionId, data);
    };

    const doClear = () => {
      term.clear();
      writePty("\x0c");
    };
    const doExportOutput = () => {
      void exportTerminalOutput(sessionId, sessionId);
    };
    const doCopyOutputForIssue = () => {
      void copyTerminalOutputForIssue(sessionId);
    };
    const unregisterClear = registerTerminalClear(sessionId, doClear);
    let pasteToThisPaneOnly = false;
    // Latest OSC 7 cwd, stamped on each command as it starts.
    let currentCwd: string | undefined;
    // OSC 133 prompt / output marks. Not live until the replayed backlog is parsed.
    const commandMarks = bindTerminalCommandMarks(term, {
      getCwd: () => currentCwd,
      onCommandFinished: (info) => {
        // Parked panes notify too (minimized, background profile): the receiver
        // decides, and an off-screen pane is the one the user cannot watch.
        callbacksRef.current.onTerminalNotify?.(sessionId, {
          kind: "command",
          command: info.command,
          exitCode: info.exitCode,
          durationMs: info.durationMs,
        });
      },
      onStatus: (status, live) => {
        // A command finished, or the replayed backlog was parsed.
        notifyCommandHistoryChanged();
        if (!live) {
          // Replayed backlog has no timings; keep a stored result unless the replay
          // shows a different one (a command finished while this pane was unmounted).
          const prev = getCommandStatus(sessionId);
          if (!status || (prev && prev.exitCode === status.exitCode)) return;
        }
        setCommandStatus(sessionId, status);
      },
    });
    commandMarks.setLive(false);
    const unregisterOutputJump = registerOutputJump(sessionId, (hit) => {
      const located = locateOutputMatch(term, hit);
      if (!located) return false;
      revealOutputMatch(term, located);
      return true;
    });
    const unregisterHistory = registerCommandHistorySource(sessionId, {
      list: commandMarks.listCommands,
      jump: commandMarks.jumpToCommand,
      outputText: commandMarks.commandOutputText,
      lastOutputText: commandMarks.lastOutputText,
    });
    const unbindClipboard = bindTerminalClipboard(term, el, {
      onOpenFind: () => openFindRef.current(),
      onClear: doClear,
      // Menu items appear only when the host supplied the action (a pop-out window has
      // no layout to restart into or split, so it leaves these out).
      onRestart: callbacksRef.current.onRestart
        ? () => callbacksRef.current.onRestart?.()
        : undefined,
      onNewConversation: () => callbacksRef.current.onNewConversation?.(),
      canStartNewConversation: () => Boolean(callbacksRef.current.onNewConversation),
      onNewWorktreePane: callbacksRef.current.onNewWorktreePane
        ? () => callbacksRef.current.onNewWorktreePane?.()
        : undefined,
      onOpenInNewWindow: callbacksRef.current.onOpenInNewWindow
        ? () => callbacksRef.current.onOpenInNewWindow?.()
        : undefined,
      onExportOutput: doExportOutput,
      onCopyOutputForIssue: doCopyOutputForIssue,
      getRightClickPaste: () => rightClickPasteRef.current,
      getCopyOnSelect: () => copyOnSelectRef.current,
      // Paste confirmation (multi-line / large / broadcast) decides the targets.
      onPaste: (text) => requestPasteRef.current(text),
      // Programs writing the clipboard (never on replay; reads are never supported).
      onOsc52: (data) => {
        if (!commandMarks.isLive() || parkedRef.current) return;
        const req = parseOsc52(data);
        if (req.kind !== "write") return;
        const gate = osc52GateRef.current!;
        const now = Date.now();
        const decision = gate.decide(req.text, osc52ModeRef.current, now);
        if (decision === "write") {
          gate.noteWritten(req.text, now);
          void writeClipboardText(req.text);
        } else if (decision === "ask") {
          // One pending request per pane: the newest replaces an unanswered one.
          setPendingOsc52({ text: req.text, bytes: req.bytes });
        }
      },
      commandMarks: {
        hasMarks: commandMarks.hasMarks,
        canJump: commandMarks.canJump,
        canCopyLastOutput: commandMarks.canCopyLastOutput,
        jumpPrompt: (direction) => void commandMarks.jumpPrompt(direction),
        copyLastOutput: () => {
          const text = commandMarks.lastOutputText();
          if (text) void writeClipboardText(text);
        },
      },
    });
    const pasteLocal = (text: string) => {
      if (cancelled || exited) return;
      pasteToThisPaneOnly = true;
      try {
        term.paste(text);
      } finally {
        pasteToThisPaneOnly = false;
      }
    };
    pasteLocalRef.current = pasteLocal;
    const unregisterPaste = registerTerminalPasteTarget(sessionId, {
      paste: pasteLocal,
      isBracketedPaste: () => term.modes.bracketedPasteMode,
    });
    // Pin IME to Ink-style inverse caret (Claude Code / Codex AI prompts).
    const unbindImeAnchor = attachImeAnchor(term, {
      onAnchor: (a) => recordImeAnchor(sessionId, a),
    });
    // Rescue CJK commits dropped when blur clears the textarea mid-finalize.
    const unbindImeCommitGuard = attachImeCommitGuard(term);
    // Dropped CJK input has no live repro; see terminal/ime-input-log.
    const unbindImeTrace = attachImeInputTrace(term, sessionId);
    const unbindLinks = bindTerminalLinks(term, { getCwd: () => cwdRef.current });
    // Parked: the pane may belong to a background profile, so hold the latest
    // report and deliver it once the pane is on screen again.
    let pendingCwd: string | null = null;
    let pendingTitle: string | null = null;
    let pendingSessionLost = false;
    const unbindCwd = bindTerminalCwd(term, (cwd) => {
      currentCwd = cwd;
      if (parkedRef.current) {
        pendingCwd = cwd;
        return;
      }
      callbacksRef.current.onCwdReport?.(sessionId, cwd);
    });
    const unbindTitle = bindTerminalTitle(term, (title) => {
      if (parkedRef.current) {
        pendingTitle = title;
        return;
      }
      callbacksRef.current.onTitleReport?.(sessionId, title);
    });
    const unbindNotify = bindTerminalNotifications(term, commandMarks.isLive, (event) => {
      callbacksRef.current.onTerminalNotify?.(sessionId, event);
    });

    let opened = true;
    let wakeTimer = 0;
    let statusTimer = 0;
    let ptySizeTimer = 0;
    let receivedBytes = 0;
    let replayed = false;
    let didFit = false;
    let allowPtyResize = true;
    let fitTimer = 0;
    let sentCols = -1;
    let sentRows = -1;
    /**
     * Grid a paired phone gave the PTY. The pane draws exactly that grid: programs
     * address the cursor for it, so any other width scrambles the screen.
     */
    let phoneGrid: { cols: number; rows: number } | null = null;
    /** Pane box when the phone took over; a different box means the user resized it here. */
    let phoneBox: { width: number; height: number } | null = null;
    const replayGate = createPtyReplayGate();

    const syncNewOutputHint = () => {
      if (isTerminalAtBottom(term)) setHasNewOutput(false);
    };

    const writeSafe = (data: string) => {
      if (!opened || !data) return;
      receivedBytes += data.length;
      const wasAtBottom = isTerminalAtBottom(term);
      try {
        term.write(data);
      } catch (err) {
        console.error("[xterm-write]", sessionId, err);
        return;
      }
      if (!wasAtBottom) setHasNewOutput(true);
    };

    const scrollToBottom = () => {
      term.scrollToBottom();
      setHasNewOutput(false);
      term.focus();
    };
    scrollToBottomRef.current = scrollToBottom;

    const flushPtySize = () => {
      ptySizeTimer = 0;
      if (cancelled || exited) return;
      const cols = Math.max(term.cols, 2);
      const rows = Math.max(term.rows, 2);
      if (cols === sentCols && rows === sentRows) return;
      sentCols = cols;
      sentRows = rows;
      void window.api.ptyResize(sessionId, cols, rows).then((r) => {
        if (cancelled || r.success) return;
        markExited();
      });
    };

    const schedulePtySize = (immediate: boolean) => {
      if (immediate) {
        if (ptySizeTimer) {
          window.clearTimeout(ptySizeTimer);
          ptySizeTimer = 0;
        }
        flushPtySize();
        return;
      }
      if (ptySizeTimer) return;
      ptySizeTimer = window.setTimeout(flushPtySize, 50);
    };

    const setTermFontSize = (px: number) => {
      if (term.options.fontSize !== px) term.options.fontSize = px;
    };

    /** Draw the phone's grid. False when the pane was resized here and takes the PTY back. */
    const fitPhoneGrid = (
      grid: { cols: number; rows: number },
      target: HTMLElement,
    ): boolean => {
      const box = { width: target.clientWidth, height: target.clientHeight };
      if (box.width < MIN_TERMINAL_FIT_WIDTH || box.height < MIN_TERMINAL_FIT_HEIGHT) return true;
      if (phoneBox && (phoneBox.width !== box.width || phoneBox.height !== box.height)) {
        return false;
      }
      phoneBox = box;
      // Measure at the user's own font size, so repeated fits give the same answer.
      setTermFontSize(fontSizeRef.current);
      const proposal = fitAddon.proposeDimensions();
      if (proposal) {
        setTermFontSize(
          phoneSizedFontSize({ baseFontSize: fontSizeRef.current, proposal, ...grid }),
        );
      }
      const same = term.cols === grid.cols && term.rows === grid.rows;
      paintTerminalGrid(term, same ? "remeasure" : "resize", grid.cols, grid.rows);
      return true;
    };

    /** Follow a PTY size set elsewhere: a phone's own fit, or the size handed back. */
    const followPtyGrid = (grid: { cols: number; rows: number }, phoneSized: boolean) => {
      if (phoneSized) {
        if (!phoneGrid) {
          // A pane still mounting or parked has no settled box; its first fit records one.
          const target = replayed && !parkedRef.current ? containerRef.current : null;
          phoneBox =
            target &&
            target.clientWidth >= MIN_TERMINAL_FIT_WIDTH &&
            target.clientHeight >= MIN_TERMINAL_FIT_HEIGHT
              ? { width: target.clientWidth, height: target.clientHeight }
              : null;
        }
        phoneGrid = grid;
      } else {
        phoneGrid = null;
        phoneBox = null;
        setTermFontSize(fontSizeRef.current);
      }
      // The PTY has this size now, so a different fit here must send ours again.
      window.clearTimeout(ptySizeTimer);
      ptySizeTimer = 0;
      sentCols = grid.cols;
      sentRows = grid.rows;
      // At once, parked or not, in both directions: the program's redraw for the new
      // width is right behind, and waiting for the fit would wrap it on the old grid.
      if (replayed && (term.cols !== grid.cols || term.rows !== grid.rows)) {
        paintTerminalGrid(term, "resize", grid.cols, grid.rows);
      }
      scheduleFit(true);
    };

    // Hold the grid until the backlog is parsed at the PTY's own size.
    // Fitting first (often the default 80x24, or a not-yet-laid-out pane)
    // wraps Claude's cursor-addressed frame so one row paints as many.
    const fit = (forceMetrics = false) => {
      // Parked: the box is display:none — never resize the PTY to it.
      if (cancelled || !replayed || parkedRef.current) return;
      const target = containerRef.current;
      if (!target) return;
      let proposal: { cols: number; rows: number } | undefined;
      try {
        if (phoneGrid) {
          if (fitPhoneGrid(phoneGrid, target)) return;
          phoneGrid = null;
          phoneBox = null;
          setTermFontSize(fontSizeRef.current);
        }
        proposal = fitAddon.proposeDimensions();
      } catch {
        return;
      }
      const action = terminalFitAction({
        proposal,
        containerWidth: target.clientWidth,
        containerHeight: target.clientHeight,
        currentCols: term.cols,
        currentRows: term.rows,
        forceMetrics,
      });
      if (action === "skip" || !proposal) return;
      paintTerminalGrid(term, action, proposal.cols, proposal.rows);
      if (action === "resize" && allowPtyResize) {
        const immediate = !didFit;
        didFit = true;
        schedulePtySize(immediate);
      } else {
        didFit = true;
      }
    };

    // Trailing debounce: opening Claude fires font load, WebGL swap, and flex
    // settle back to back. Resizing on each one reflows the frame mid-paint.
    let fitForce = false;
    scheduleFit = (forceMetrics = false) => {
      if (cancelled) return;
      fitForce = fitForce || forceMetrics;
      if (fitTimer) window.clearTimeout(fitTimer);
      fitTimer = window.setTimeout(() => {
        fitTimer = 0;
        if (cancelled) return;
        const forceNow = fitForce;
        fitForce = false;
        fit(forceNow);
      }, 50);
    };
    fitRef.current = scheduleFit;

    // Quick back-and-forth switches keep the context; a pane left parked
    // gives it up so many kept panes never exceed the browser's WebGL cap.
    let webglReleaseTimer = 0;
    applyParkedRef.current = (nowParked) => {
      if (cancelled) return;
      window.clearTimeout(webglReleaseTimer);
      webglReleaseTimer = 0;
      if (nowParked) {
        // The box may differ when shown again; that is not the user resizing it.
        phoneBox = null;
        if (webgl) {
          webglReleaseTimer = window.setTimeout(() => {
            webglReleaseTimer = 0;
            if (cancelled || !parkedRef.current) return;
            webgl?.dispose();
            webgl = null;
          }, PARKED_WEBGL_RELEASE_MS);
        }
        return;
      }
      if (webglEnabled && !webgl) {
        webgl = attachTerminalWebgl(term, () => scheduleFit(true));
      }
      if (pendingCwd !== null) {
        const next = pendingCwd;
        pendingCwd = null;
        callbacksRef.current.onCwdReport?.(sessionId, next);
      }
      if (pendingTitle !== null) {
        const next = pendingTitle;
        pendingTitle = null;
        callbacksRef.current.onTitleReport?.(sessionId, next);
      }
      if (pendingSessionLost) {
        pendingSessionLost = false;
        callbacksRef.current.onSessionLost?.(sessionId);
      }
      // Size may have changed while parked (window resize, other split).
      scheduleFit(true);
    };

    const offScroll = term.onScroll(syncNewOutputHint);

    /*
     * xterm's scrollbar auto-hides, and its hidden state looks the same whether
     * there is history or not. Mark the container when the active buffer has
     * scrollback so CSS can keep the bar shown only when it has somewhere to go
     * (the alternate screen, e.g. full-screen TUIs, has none).
     */
    let hasScrollback = false;
    const syncScrollbackFlag = () => {
      const next = term.buffer.active.baseY > 0;
      if (next === hasScrollback) return;
      hasScrollback = next;
      el.toggleAttribute("data-has-scrollback", next);
    };
    const offScrollbackScroll = term.onScroll(syncScrollbackFlag);
    const offScrollbackWrite = term.onWriteParsed(syncScrollbackFlag);
    const offScrollbackBuffer = term.buffer.onBufferChange(syncScrollbackFlag);

    // Thumbnail for the phone's terminal list; read only while a phone is connected.
    const unregisterPreview = remotePreviewFeed.register(sessionId, () =>
      buildTerminalPreview(
        term.buffer.active,
        term.rows,
        term.cols,
        previewPalette(term.options.theme),
      ),
    );
    const markPreviewDirty = () => remotePreviewFeed.markDirty(sessionId);
    const previewListeners = [
      term.onWriteParsed(markPreviewDirty),
      term.onScroll(markPreviewDirty),
      term.onResize(markPreviewDirty),
      term.buffer.onBufferChange(markPreviewDirty),
    ];

    /** Ensure mouse wheel scrolls history in Electron (xterm viewport may not receive the event). */
    const onWheel = (ev: WheelEvent) => {
      if (ev.ctrlKey || ev.metaKey) return;
      const buffer = term.buffer.active;
      if (buffer.baseY <= 0) return;

      const before = buffer.viewportY;
      const lines = wheelLines(term, ev);
      if (lines === 0) return;

      term.scrollLines(lines);
      syncNewOutputHint();

      if (term.buffer.active.viewportY !== before) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false, capture: true });

    const offData = window.api.onPtyDataFor(sessionId, ({ sessionId: sid, data, endSeq }) => {
      if (sid !== sessionId) return;
      const text = pushPtyChunk(replayGate, { data, endSeq });
      if (text) writeSafe(text);
    });

    const offMeta = window.api.onPtyMeta((meta) => {
      if (meta.sessionId !== sessionId || cancelled) return;
      if (meta.phoneSized && meta.alive) {
        if (phoneGrid?.cols === meta.cols && phoneGrid.rows === meta.rows) return;
        followPtyGrid({ cols: meta.cols, rows: meta.rows }, true);
      } else if (phoneGrid) {
        // Handed back (or resized by another window): fill the pane again.
        followPtyGrid({ cols: meta.cols, rows: meta.rows }, false);
      }
    });

    const offExit = window.api.onPtyExit(({ sessionId: sid, exitCode }) => {
      if (sid !== sessionId) return;
      markExited(exitCode);
    });

    term.onData((data) => {
      if (cancelled || exited) return;
      recordImeInputData(sessionId, data);
      // Parked: only xterm's own replies (DA, cursor reports) — never broadcast them.
      if (pasteToThisPaneOnly || parkedRef.current) {
        writePty(data);
        return;
      }
      const write = callbacksRef.current.onWrite;
      if (write) write(data, sessionId);
      else writePty(data);
    });

    const replayAtPtySize = (r: {
      buffer?: string;
      endSeq?: number;
      cols: number | null;
      rows: number | null;
      alive: boolean;
      phoneSized?: boolean;
    }) => {
      // Parse the backlog on the grid that produced it. The default 80×24
      // wraps a Claude frame into a stack of repeated rows, and a later fit
      // cannot unwrap cursor-addressed output.
      if (r.cols && r.rows && r.cols >= 2 && r.rows >= 1) {
        paintTerminalGrid(term, "resize", r.cols, r.rows);
        sentCols = r.cols;
        sentRows = r.rows;
      }
      const writes = completePtyReplay(
        replayGate,
        r.buffer ?? "",
        typeof r.endSeq === "number" ? r.endSeq : (r.buffer?.length ?? 0),
      );
      for (const chunk of writes) writeSafe(chunk);
      term.write("", () => commandMarks.setLive(true));
      replayed = true;
      if (r.alive && r.phoneSized && r.cols && r.rows) {
        followPtyGrid({ cols: r.cols, rows: r.rows }, true);
      } else {
        phoneGrid = null;
        scheduleFit(true);
      }
    };

    void window.api.ptyAttach(sessionId).then((r) => {
      if (cancelled) return;
      ptyShell = r.shell ?? null;
      if (!r.alive) {
        // Replay history for a known-dead session (Find / "press any key") and
        // only ask the parent to respawn when meta vanished entirely.
        allowPtyResize = false;
        replayAtPtySize(r);
        markExited(r.exitCode);
        if (
          shouldRespawnLostSession({
            exitCode: r.exitCode,
            shell: r.shell,
            pid: r.pid,
          })
        ) {
          // Parked: the host may be showing another profile — respawn on show.
          if (parkedRef.current) pendingSessionLost = true;
          else callbacksRef.current.onSessionLost?.(sessionId);
        }
        return;
      }
      replayAtPtySize(r);

      // Auto-Enter is only safe for plain shells — AI CLIs can treat a
      // premature CR as submit before the first prompt paints.
      if (shouldWakeShellWithEnter(sessionId)) {
        wakeTimer = window.setTimeout(() => {
          if (cancelled || exited || receivedBytes > 0) return;
          writePty("\r");
          scheduleFit();
        }, 400);
      }

      statusTimer = window.setTimeout(() => {
        if (cancelled || receivedBytes > 0) return;
        const wasAtBottom = isTerminalAtBottom(term);
        term.writeln(
          "\r\n\x1b[33m[terminal] waiting for shell output — click here and press Enter\x1b[0m",
        );
        if (!wasAtBottom) setHasNewOutput(true);
      }, 2500);
    });

    const ro = new ResizeObserver(() => scheduleFit());
    ro.observe(el);

    const onWindowResize = () => scheduleFit();
    window.addEventListener("resize", onWindowResize);

    void document.fonts.ready.then(() => {
      if (!cancelled) scheduleFit(true);
    });
    const onFontsLoadingDone = () => {
      if (cancelled) return;
      scheduleFit(true);
    };
    document.fonts.addEventListener("loadingdone", onFontsLoadingDone);

    const onPointerDown = () => {
      if (!findOpenRef.current) term.focus();
    };
    el.addEventListener("pointerdown", onPointerDown);

    // Sleep, unlock, and GPU resets leave the canvas blank and the caret dead
    // until xterm is measured again and WebGL is recreated.
    const onOsResume = () => {
      if (cancelled) return;
      webgl?.recover();
      scheduleFit(true);
      try {
        term.refresh(0, Math.max(term.rows - 1, 0));
      } catch {
        /* disposed mid-wake */
      }
      if (focusedRef.current && !findOpenRef.current) term.focus();
    };
    window.addEventListener(OS_RESUME_EVENT, onOsResume);

    // A monitor with another scale changes DPR, often with no CSS resize.
    // xterm redraws glyphs itself; refit so cols/rows and the PTY follow.
    const unwatchDpr = watchDevicePixelRatio(window, () => {
      if (cancelled) return;
      scheduleFit(true);
      try {
        term.refresh(0, Math.max(term.rows - 1, 0));
      } catch {
        /* disposed mid-change */
      }
    });

    return () => {
      cancelled = true;
      opened = false;
      window.clearTimeout(wakeTimer);
      window.clearTimeout(statusTimer);
      window.clearTimeout(ptySizeTimer);
      window.clearTimeout(fitTimer);
      window.clearTimeout(webglReleaseTimer);
      fitRef.current = null;
      applyParkedRef.current = null;
      scrollToBottomRef.current = null;
      termRef.current = null;
      searchRef.current = null;
      offScroll.dispose();
      offScrollbackScroll.dispose();
      offScrollbackWrite.dispose();
      offScrollbackBuffer.dispose();
      unregisterPreview();
      for (const d of previewListeners) d.dispose();
      offData();
      offMeta();
      offExit();
      el.removeEventListener("wheel", onWheel, { capture: true });
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener(OS_RESUME_EVENT, onOsResume);
      unwatchDpr();
      document.fonts.removeEventListener("loadingdone", onFontsLoadingDone);
      unregisterClear();
      unregisterPaste();
      if (pasteLocalRef.current === pasteLocal) pasteLocalRef.current = null;
      unbindClipboard();
      unbindImeAnchor();
      unbindImeCommitGuard();
      unbindImeTrace();
      unbindLinks();
      unbindCwd();
      unbindTitle();
      unbindNotify();
      unregisterHistory();
      unregisterOutputJump();
      commandMarks.dispose();
      webgl?.dispose();
      ro.disconnect();
      searchAddon.dispose();
      disposeTerminal(term);
    };
    // fontFamily / fontSize / scrollback / bg: applied live below — do not remount xterm.
    // Remounting on bg used to respawn dead panes via onSessionLost.
  }, [sessionId, stableOnExit, webglEnabled]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const applyTheme = () => {
      const background = bg ?? getAppBg();
      term.options.theme = getXtermTheme(background);
      remotePreviewFeed.markDirty(sessionId);
    };
    applyTheme();
    window.addEventListener("app-theme-change", applyTheme);
    return () => window.removeEventListener("app-theme-change", applyTheme);
  }, [bg]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = fontFamily;
    term.options.fontSize = fontSize;
    term.options.scrollback = scrollback;
    // Remeasure cell size after font metrics change (or trim buffer after scrollback).
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => fitRef.current?.(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [fontFamily, fontSize, scrollback]);

  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.rightClickSelectsWord = !rightClickPaste;
  }, [rightClickPaste]);

  useEffect(() => {
    if (!findOpen) return;
    if (!findQuery) {
      clearTerminalSearch(searchRef.current);
      clearMatchStats();
      return;
    }
    const timer = window.setTimeout(() => {
      void runFindQuery();
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [findQuery, caseSensitive, wholeWord, regex, findOpen, runFindQuery, clearMatchStats]);

  useEffect(() => {
    if (!focused && findOpen) closeFind();
  }, [focused, findOpen, closeFind]);

  const wasParkedRef = useRef(parked);
  useEffect(() => {
    if (wasParkedRef.current === parked) return;
    wasParkedRef.current = parked;
    applyParkedRef.current?.(parked);
  }, [parked]);

  useEffect(() => {
    if (!active) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => fitRef.current?.());
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [active]);

  useEffect(() => {
    if (!focused || findOpen) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        fitRef.current?.();
        termRef.current?.focus();
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [focused, sessionId, findOpen]);

  return (
    <div
      className="ui-view-rise absolute inset-0 isolate"
      data-terminal-overlay-open={findOpen ? "" : undefined}
      data-scrollbar-always={scrollbarAlwaysVisible ? "" : undefined}
    >
      <div ref={containerRef} className="absolute inset-0 z-0 h-full w-full" />
      <div className="pointer-events-none absolute inset-0 z-10">
        <TerminalFindBar
          open={findOpen}
          focusKey={findInputFocusKey}
          query={findQuery}
          caseSensitive={caseSensitive}
          wholeWord={wholeWord}
          regex={regex}
          matchIndex={matchIndex}
          matchCount={matchCount}
          matchCapped={matchCapped}
          outsideScrollback={outsideScrollback}
          outsideCapped={outsideCapped}
          invalidRegex={invalidRegex}
          onQueryChange={setFindQuery}
          onCaseSensitiveChange={setCaseSensitive}
          onWholeWordChange={setWholeWord}
          onRegexChange={setRegex}
          onNext={() => void runSearch("next")}
          onPrevious={() => void runSearch("prev")}
          onClose={closeFind}
        />
        <PasteConfirmDialog
          pending={pendingPaste}
          onCancel={() => closePasteDialog(null)}
          onPaste={() => closePasteDialog(pendingPaste?.text ?? null)}
          onPasteSingleLine={() =>
            closePasteDialog(pendingPaste ? toSingleLinePaste(pendingPaste.text) : null)
          }
        />
        <Osc52ConfirmDialog
          pending={pendingOsc52}
          onDeny={() => closeOsc52Dialog(false)}
          onAllow={() => closeOsc52Dialog(true)}
        />
        {hasNewOutput && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              scrollToBottomRef.current?.();
            }}
            className="pointer-events-auto absolute bottom-3 right-3 flex cursor-pointer items-center gap-1.5 rounded-lg border border-chrome-border-focus bg-chrome-surface-raised/95 px-2.5 py-1.5 text-[11px] font-medium text-chrome-text shadow-pop backdrop-blur-sm transition-colors hover:border-chrome-border-hover hover:bg-chrome-surface-hover-strong"
            title={t("terminal.scrollToBottom")}
          >
            <ArrowDown className="h-3 w-3" aria-hidden />
            <span>{t("terminal.newOutput")}</span>
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Data props are shallow-compared by the default `memo` comparator (every key,
 * so a newly added prop can never be silently ignored). Callback props are kept
 * in a ref instead: their identity changes (e.g. `onWrite` rebuilt when broadcast
 * input toggles) reach the live pane without re-rendering xterm.
 */
const EmbeddedTerminalMemo = memo(EmbeddedTerminalInner);

export function EmbeddedTerminal({
  onExit,
  onSessionLost,
  onWrite,
  onRestart,
  onNewConversation,
  onCwdReport,

  onTitleReport,
  onNewWorktreePane,
  onOpenInNewWindow,
  onTerminalNotify,
  ...dataProps
}: Props) {
  const callbacksRef = useRef<TerminalCallbacks>({
    onExit,
    onSessionLost,
    onWrite,
    onRestart,
    onNewConversation,
    onCwdReport,

    onTitleReport,
    onNewWorktreePane,
    onOpenInNewWindow,
    onTerminalNotify,
  });
  useLayoutEffect(() => {
    callbacksRef.current = {
      onExit,
      onSessionLost,
      onWrite,
      onRestart,
      onNewConversation,
      onCwdReport,

      onTitleReport,
      onNewWorktreePane,
      onOpenInNewWindow,
      onTerminalNotify,
    };
  });
  return <EmbeddedTerminalMemo {...dataProps} callbacksRef={callbacksRef} />;
}
