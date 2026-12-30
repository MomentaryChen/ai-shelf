import { app, BrowserWindow, ipcMain, shell, dialog, Menu, clipboard, session } from "electron";
import type { BrowserWindowConstructorOptions, MenuItemConstructorOptions } from "electron";
import { join, normalize, dirname, basename } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { access, appendFile, mkdir, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { execSync, spawn } from "node:child_process";
import {
  createPtyDataPendingState,
  dropPtyDataPending,
  ptyDataEndSeq,
  PTY_DATA_IPC_MAX_CHARS,
  pumpPtyDataPending,
  queuePtyDataPending,
  shouldDropPendingOnBufferAttach,
} from "../shared/pty-data-pending.js";
import {
  appendPtyChunk,
  createPtyChunkBuffer,
  materializePtyChunk,
  trimPtyChunkBuffer,
  type PtyChunkBuffer,
} from "../shared/pty-chunk-buffer.js";
import {
  externalNavigationDecision,
  isOAuthNavigationUrl,
  USAGE_PROBE_PARTITION,
} from "./external-navigation-policy.js";
import { isAppPageUrl } from "./app-page-policy.js";
import { bundledFirebaseConfig } from "./bundled-firebase-config.js";
import { installIpcGuard } from "./ipc-guard.js";
import {
  detectAll,
  detectTool,
  enrichEntryModels,
  shouldEnrichModels,
  DETECTORS,
} from "../inventory/index.js";
import type { ProviderEntry } from "../inventory/types.js";
import { sortProviderEntries } from "../tool-sort.js";
import { canonicalToolId, TOOL_UPDATE } from "../tools.js";
import { resolveToolLaunchCommand } from "../tool-launch.js";
import { testSshConnection } from "./ssh-test.js";
import {
  isValidAgentSessionId,
  planAgentSessionLaunch,
  userArgsControlSession,
} from "../shared/agent-session-resume.js";
import {
  claudeConfigDirForEnv,
  claudeTranscriptExists,
  codexTranscriptExists,
  cursorTranscriptExists,
  listCodexRollouts,
} from "./agent-session.js";
import { stopCodexSessionWatch, watchCodexSession } from "./codex-session-watch.js";
import { createCursorChat } from "./cursor-create-chat.js";
import { distroFromCwd } from "../shared/open-folder-targets.js";
import { createSessionLaunchClaims, wslSessionTranscriptExists } from "./wsl-claude-session.js";
import {
  forgetAgentSessionUsage,
  shouldTrackPaneUsage,
  trackAgentSessionUsage,
} from "./agent-session-usage.js";
import { run } from "../utils/exec.js";
import { formatGitBuildLabel, readGitBuildInfoCached } from "../utils/git-build-info.js";
import { fetchRemoteLatestVersion, resolveToolLatestVersion } from "../utils/latest-version.js";
import {
  getMcpConfigPath,
  backupFile,
  writeJson,
  parseJsonLoose,
  claudeConfigDir,
  codexHome,
  opencodeConfigPath,
} from "../utils/config.js";
import {
  collectAllMcpServers,
  readMcpServers,
  SYNC_TOOLS,
  writeMcpServers,
} from "../utils/mcp-sync.js";
import {
  collectAllSkills,
  getSkillWriteRoot,
  readSkillsForTool,
  SYNC_SKILL_TOOLS,
  writeSkillsToTool,
} from "../utils/skills-sync.js";
import {
  evaluateTeamPolicy,
  filterAllowedMcpNames,
  filterAllowedSkillNames,
  type TeamPolicy,
} from "../shared/team-policy.js";
import {
  exportTeamPolicyToPath,
  getTeamPolicyPath,
  importTeamPolicyFromPath,
  readTeamPolicy,
  writeTeamPolicy,
} from "../utils/team-policy-store.js";
import {
  buildConfigAlignGaps,
  mcpMissingFromTargets,
  resolveMcpSource,
  resolveSkillsSource,
  skillsMissingFromTargets,
} from "../utils/config-policy-diff.js";
import {
  deleteMcpServer,
  listMcpServersDetailed,
  setMcpServerEnabled,
  upsertMcpServer,
} from "../utils/mcp-edit.js";
import { getMcpRegistryInstallPreview, listMcpRegistryServers } from "../utils/mcp-registry.js";
import { pingToolServers } from "../utils/mcp-ping.js";
import { setCodexModel } from "../utils/mcp-codex-toml.js";
import {
  NO_SUITABLE_UNIX_SHELL_ERROR,
  NO_SUITABLE_WINDOWS_SHELL_ERROR,
  SSH_CLIENT_NOT_FOUND_ERROR,
  describeRemoteSsh,
  isValidWslDistroName,
  normalizeRemoteSshConfig,
  prepareSshJumpConfig,
  resolvePtySpawnPlan,
  resolveSshExecutable,
  type GroupLayoutSnapshot,
} from "ai-shelf";
import { searchPtyOutput, searchPtySessions } from "../shared/pty-output-search.js";
import {
  INITIAL_OSC133_STREAM,
  scanOsc133Running,
  type Osc133StreamState,
} from "../shared/osc133-stream.js";
import { ensureShellIntegrationScripts, psSingleQuote } from "./shell-integration.js";
import {
  checkAppUpdate,
  downloadAppUpdate,
  getAppUpdateState,
  getDesktopSelfLatestVersion,
  initAppUpdater,
  isDesktopAutoUpdateEnabled,
  isDesktopUpdateDownloaded,
  onAppUpdateCheckSettled,
  quitAndInstallAppUpdate,
  scheduleStartupUpdateCheck,
  syncAppUpdateUiToRenderer,
} from "./app-updater.js";
import {
  getWorkspaceContext,
  closeWorkspaceContext,
  getWorkspaceTree,
  getGroupLayout,
  saveGroupLayout,
  setLastActiveGroup,
  getOnboardingCompleted,
  setOnboardingCompleted,
  getProfileForest,
  getProfileTree,
  createProfileGroup,
  updateProfileGroup,
  deleteProfileGroup,
  reorderProfileGroups,
  createProfile,
  updateProfile,
  setProfileSavedCommands,
  deleteProfile,
  reorderProfiles,
} from "./workspace-host.js";
import { applyBackup, createJsonBackup, createZipBackup } from "./backup-service.js";
import {
  createConfigSnapshot,
  deleteConfigSnapshot,
  diffConfigSnapshots,
  exportConfigSnapshotBundle,
  importConfigSnapshotBundle,
  listConfigSnapshots,
  restoreConfigSnapshot,
} from "./config-snapshot-service.js";
import { CONFIG_SNAPSHOT_BUNDLE_EXT } from "../shared/config-snapshot-keys.js";
import {
  applySystemTrayEnabled,
  bindMinimizeToTray,
  isSystemTrayEnabled,
  refreshTrayMenu,
  setAppQuitting,
  setMinimizeToTrayEnabled,
  type TrayDeps,
} from "./tray.js";
import { showPaneAgentNotification, syncTrayPaneAttention } from "./agent-notify.js";
import { readSystemTrayEnabledFromDisk, writeSystemTrayEnabledToDisk } from "./tray-pref.js";
import { registerAuthHandlers } from "./auth-handlers.js";
import { registerSettingsHandlers } from "./settings-handlers.js";
import { registerClaudeSettingsHandlers } from "./claude-settings-handlers.js";
import { registerSyncHandlers } from "./sync-handlers.js";
import {
  getRendererOrigin,
  getRendererPageUrl,
  startRendererServer,
  stopRendererServer,
} from "./renderer-server.js";
import { initRemoteAccess, type RemoteAccessTap } from "./remote/remote-access.js";
import { RENDERER_SESSION_PARTITION } from "./session-partition.js";
import { registerUsageHandlers } from "./usage-handlers.js";
import { registerPortsHandlers } from "./ports-handlers.js";
import { registerOpenInEditorHandlers } from "./open-in-editor.js";
import { registerWslHandlers } from "./wsl-handlers.js";
import { convertWslPath } from "../shared/wsl-paths.js";
import { registerGitHandlers } from "./git-handlers.js";
import { registerConversationHistoryHandlers } from "./conversation-history-handlers.js";
import { registerWeekSheetHandlers } from "./week-sheet-handlers.js";
import { registerInstructionFilesHandlers } from "./instruction-files-handlers.js";
import { initSystemResume } from "./system-resume.js";
import { getInitialWindowBounds, initDisplayWatcher, trackWindowState } from "./window-state.js";
import { ptyWakeResizeSteps } from "../shared/system-resume.js";
import {
  canControlPty,
  focusPaneInPopout,
  getPopoutWindows,
  initPaneViews,
} from "./pane-view-windows.js";

/** OAuth redirect/popup chains need third-party cookies in embedded Chromium. */
app.commandLine.appendSwitch(
  "disable-features",
  "BlockThirdPartyCookies,ThirdPartyStoragePartitioning,PartitionedCookies",
);
/**
 * Chromium freezes renderer timers after the machine sleeps, and again while
 * the window is occluded. The terminal then ignores input until something
 * marks the page foreground. These switches keep paints and timers running.
 */
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
import { runChecksForEntry } from "./doctor-checks.js";
import {
  applyHealthMonitorPrefs,
  getHealthMonitorState,
  initHealthMonitor,
  onAppUpdateStateChanged,
  runHealthCheck,
} from "./health-monitor.js";
import { getAppDataDir } from "ai-shelf";
import { buildToolFingerprints } from "../inventory/fingerprint.js";
import { createPersistedInventory } from "../inventory/persisted-scan.js";
import {
  readInventorySnapshotFile,
  writeInventorySnapshotFile,
} from "../inventory/snapshot-store.js";
import { PtyReaper } from "./pty-reaper.js";
import { systemPtyReaperDeps } from "./pty-reaper-system.js";
import { runPtyLogGc, type PtyLogGcResult, type PtyLogRetentionPrefs } from "./pty-log-gc.js";
import { readPtyLogRetentionPrefs, writePtyLogRetentionPrefs } from "./pty-log-retention-pref.js";
import { deleteTask, getTasksDir, initTaskService, listTasks, saveTask } from "./task-service.js";
import {
  appendTaskRunOutput,
  clearTaskRuns,
  deleteTaskRun,
  finishTaskRun,
  initTaskRunStore,
  interruptAllTaskRuns,
  latestTaskRuns,
  listTaskRuns,
  markTaskRunPromptNotSent,
  parseTaskRunStart,
  readTaskRunOutput,
  resizeTaskRun,
  startTaskRun,
} from "./task-run-store.js";
import type { TaskInput } from "../shared/task-types.js";
import { isHeadless } from "./headless.js";
import { InitialInputGate, bracketedPaste } from "../shared/pty-initial-input.js";
import { previewMcpSync } from "../utils/mcp-sync-preview.js";

/** Sign-in can take a window to Google or Firebase; those pages are not the app. */
const isAppPage = (url: string): boolean => isAppPageUrl(url, getRendererOrigin());

// Must stay ahead of every ipcMain.handle, here and in the register* calls below.
installIpcGuard(ipcMain, isAppPage);

registerAuthHandlers();
registerSettingsHandlers();
registerClaudeSettingsHandlers();
registerSyncHandlers();
registerUsageHandlers();
registerPortsHandlers();
registerOpenInEditorHandlers();
registerWslHandlers({
  openPaneShells: () =>
    [...PTY_META.values()].filter((meta) => meta.exitCode == null).map((meta) => meta.shell),
});
registerGitHandlers();
registerConversationHistoryHandlers();
registerWeekSheetHandlers();
registerInstructionFilesHandlers();

/** Update commands for each AI tool */
const TOOL_UPDATE_COMMANDS: Record<string, { check: string[]; update: string[]; label: string }> =
  Object.fromEntries(
    Object.entries(TOOL_UPDATE).map(([tool, cfg]) => [
      tool,
      {
        check: [cfg.cmd, "--version"],
        update: [cfg.cmd, ...cfg.args],
        label: cfg.label,
      },
    ]),
  );

let mainWindow: BrowserWindow | null = null;
let chatWindow: BrowserWindow | null = null;

function getTrayDeps(): TrayDeps {
  return {
    iconPath: APP_ICON,
    getMainWindow: () => mainWindow,
    getChatWindow: () => chatWindow,
    createChatWindow,
    getPopoutWindows,
    focusPaneInPopout,
  };
}

const RENDERER_DIR = join(import.meta.dirname, "..", "renderer");
/** Phone bundle for remote access (vite.remote.config.ts). */
const REMOTE_WEB_DIR = join(import.meta.dirname, "..", "remote");
/** Windows prefers .ico; macOS/Linux use PNG (also used by electron-builder). */
const APP_ICON = join(
  import.meta.dirname,
  "..",
  "assets",
  process.platform === "win32" ? "icon.ico" : "icon.png",
);

const sharedWebPreferences = {
  preload: join(import.meta.dirname, "preload.cjs"),
  contextIsolation: true,
  nodeIntegration: false,
  partition: RENDERER_SESSION_PARTITION,
  /** Required for Firebase Google sign-in popup windows. */
  nativeWindowOpen: true,
  /**
   * Default throttling stalls the renderer after sleep and while the window
   * is in the background, which shows up as a stretch of "not responding".
   */
  backgroundThrottling: false,
} as const;

/** Window title: app name + version (+ dev git label). Version lives here only — not duplicated in the in-app header. */
function formatWindowTitle(base: string): string {
  let title = base;
  try {
    title = `${base} v${app.getVersion()}`;
  } catch {
    /* keep base */
  }
  const gitRoot = app.isPackaged ? app.getAppPath() : process.cwd();
  const gitLabel = formatGitBuildLabel(readGitBuildInfoCached(gitRoot));
  if (gitLabel) {
    title += ` — ${gitLabel}`;
  }
  return title;
}

/**
 * Packaged builds run as a single process: a second launch focuses the existing
 * instance instead of opening another window. In dev (`electron:dev`, i.e.
 * `!app.isPackaged`) we skip the lock so multiple independent instances can run
 * side by side — `gotSingleInstanceLock` stays true there so the whenReady/activate
 * guards below don't bail out. Note: dev instances share the same userData dir / SQLite DB.
 */
const gotSingleInstanceLock = app.isPackaged ? app.requestSingleInstanceLock() : true;
if (app.isPackaged) {
  if (!gotSingleInstanceLock) {
    app.quit();
  } else {
    app.on("second-instance", () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        if (!mainWindow.isVisible()) mainWindow.show();
        mainWindow.focus();
      } else {
        createWindow();
      }
    });
  }
}

const INVENTORY_CACHE_TTL_MS = 30_000;
const inventorySnapshotPath = () => join(getAppDataDir(), "inventory-scan.json");
/** Per-window scan generation so a refresh supersedes the open that is still streaming. */
const inventoryScanTicket = new Map<number, number>();
/**
 * Saved scan in the app data directory, plus a short memory TTL so concurrent
 * callers share one pass. Unchanged executables and config files are reused;
 * only tools whose files changed are detected again.
 */
const inventory = createPersistedInventory({
  ttlMs: INVENTORY_CACHE_TTL_MS,
  readSnapshot: () => readInventorySnapshotFile(inventorySnapshotPath()),
  writeSnapshot: (snapshot) => {
    writeInventorySnapshotFile(inventorySnapshotPath(), snapshot);
  },
  fingerprints: (extraPaths) => buildToolFingerprints(extraPaths),
  detect: async (tool, opts) => {
    const entry = await detectTool(tool, opts);
    if (!entry) throw new Error(`Unknown inventory tool: ${tool}`);
    return entry;
  },
});

type PtyModule = typeof import("node-pty");
let ptyModule: PtyModule | null = null;

async function getPty(): Promise<PtyModule> {
  if (!ptyModule) {
    try {
      ptyModule = await import("node-pty");
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `node-pty native module is not available for Electron. Run: pnpm run rebuild:native:all\n${detail}`,
      );
    }
  }
  return ptyModule;
}

function getCachedInventory(): ProviderEntry[] | null {
  return inventory.get();
}

function setInventoryCache(entries: ProviderEntry[]) {
  inventory.set(entries);
}

function mergeInventoryEntry(entries: ProviderEntry[], entry: ProviderEntry): ProviderEntry[] {
  const i = entries.findIndex((e) => e.tool === entry.tool);
  if (i >= 0) {
    const next = [...entries];
    next[i] = entry;
    return sortProviderEntries(next);
  }
  return sortProviderEntries([...entries, entry]);
}

function toggleDevTools(win: BrowserWindow | null) {
  if (!win || win.isDestroyed()) return;
  win.webContents.toggleDevTools();
}

/** F12 / Ctrl+Shift+I — Electron does not enable these by default. */
function bindDevToolsShortcuts(win: BrowserWindow) {
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const key = input.key;
    const f12 = key === "F12";
    const ctrlShiftI = (input.control || input.meta) && input.shift && key.toLowerCase() === "i";
    if (f12 || ctrlShiftI) {
      event.preventDefault();
      toggleDevTools(win);
    }
  });
}

function setupAppMenu() {
  const isMac = process.platform === "darwin";
  const viewSubmenu: MenuItemConstructorOptions[] = [
    { role: "reload" },
    { role: "forceReload" },
    { type: "separator" },
    {
      label: "Developer Tools",
      accelerator: "F12",
      click: (_item, win) => {
        const bw = win && "webContents" in win ? (win as BrowserWindow) : null;
        toggleDevTools(bw);
      },
    },
    {
      label: "Developer Tools (Alt)",
      accelerator: "CmdOrCtrl+Shift+I",
      click: (_item, win) => {
        const bw = win && "webContents" in win ? (win as BrowserWindow) : null;
        toggleDevTools(bw);
      },
    },
    { type: "separator" },
    // Ctrl/Cmd + 0 / = / - zoom the terminal font in the renderer (see
    // font-zoom.ts). Keep page zoom in the menu but do not register its keys,
    // or the accelerator could fire alongside the terminal shortcut.
    { role: "resetZoom", registerAccelerator: false },
    { role: "zoomIn", registerAccelerator: false },
    { role: "zoomOut", registerAccelerator: false },
    { type: "separator" },
    { role: "togglefullscreen" },
  ];

  // Copy/paste accelerators are handled in xterm (see xterm-clipboard.ts).
  // Menu roles with CmdOrCtrl+C/V would fire twice alongside the terminal handler.
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const }] : []),
    { label: "View", submenu: viewSubmenu },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isAllowedSignInUrl(url: string): boolean {
  return isOAuthNavigationUrl(url, {
    appOrigin: getRendererOrigin(),
    firebaseAuthDomain: bundledFirebaseConfig().authDomain,
  });
}

function isUsageProbeWindow(win: BrowserWindow): boolean {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return false;
  try {
    return win.webContents.session === session.fromPartition(USAGE_PROBE_PARTITION);
  } catch {
    return false;
  }
}

function allowOAuthPopupWindows(win: BrowserWindow): void {
  if (isUsageProbeWindow(win)) {
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    return;
  }
  const popupOptions = {
    width: 520,
    height: 700,
    autoHideMenuBar: true,
    show: !isHeadless(),
    // Popups show third-party sign-in pages, so they get no preload. Every app
    // window (chat, settings, views) is created by the main process instead.
    webPreferences: {
      preload: undefined,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };

  win.webContents.setWindowOpenHandler(({ url }) => {
    // Firebase opens about:blank before navigating to Google.
    if (!url || url === "about:blank") {
      return { action: "allow" as const, overrideBrowserWindowOptions: popupOptions };
    }
    if (!isAllowedSignInUrl(url)) return { action: "deny" as const };
    return { action: "allow" as const, overrideBrowserWindowOptions: popupOptions };
  });
}

function allowOAuthNavigation(win: BrowserWindow): void {
  const usageProbe = isUsageProbeWindow(win);
  const onNavigate = (event: Electron.Event, url: string) => {
    const decision = externalNavigationDecision({
      usageProbe,
      oauthAllowed: isAllowedSignInUrl(url),
    });
    if (decision !== "open-external") return;
    event.preventDefault();
    void shell.openExternal(url);
  };
  win.webContents.on("will-navigate", onNavigate);
  win.webContents.on("will-redirect", onNavigate);
}

app.on("browser-window-created", (_event, win) => {
  allowOAuthPopupWindows(win);
  allowOAuthNavigation(win);
});

/** Keep formatted title; renderer index.html <title> would otherwise reset it to "AI Shelf". */
function bindWindowTitle(win: BrowserWindow, base: string): void {
  const apply = () => {
    if (!win.isDestroyed()) win.setTitle(formatWindowTitle(base));
  };
  win.on("page-title-updated", (event) => {
    event.preventDefault();
    apply();
  });
  win.webContents.on("did-finish-load", apply);
}

function attachWindow(win: BrowserWindow, titleBase: string) {
  bindDevToolsShortcuts(win);
  bindWindowTitle(win, titleBase);
}

const TERMINAL_WINDOW_SIZE = { width: 1200, height: 800 };

/** Height of the in-app title bar (renderer header) that replaces the native caption. */
const MAIN_TITLE_BAR_HEIGHT = 40;

/**
 * Main window draws its own title bar (mode tabs live there). Windows/Linux keep the
 * native min/max/close via the Window Controls Overlay; macOS keeps inset traffic lights.
 */
function mainTitleBarOptions(): Partial<BrowserWindowConstructorOptions> {
  if (process.platform === "darwin") {
    return { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 13 } };
  }
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#0a0a0a",
      symbolColor: "#e8e8ec",
      height: MAIN_TITLE_BAR_HEIGHT,
    },
  };
}
const TERMINAL_WINDOW_MIN = { width: 900, height: 600 };

function createWindow() {
  const { isMaximized, ...bounds } = getInitialWindowBounds(
    "main",
    TERMINAL_WINDOW_SIZE,
    TERMINAL_WINDOW_MIN,
  );
  mainWindow = new BrowserWindow({
    ...bounds,
    show: !isHeadless(),
    minWidth: TERMINAL_WINDOW_MIN.width,
    minHeight: TERMINAL_WINDOW_MIN.height,
    title: formatWindowTitle("AI Shelf"),
    icon: APP_ICON,
    webPreferences: sharedWebPreferences,
    autoHideMenuBar: true,
    backgroundColor: "#0f172a",
    ...mainTitleBarOptions(),
  });

  // maximize() would show a hidden window.
  if (isMaximized && !isHeadless()) mainWindow.maximize();
  trackWindowState(mainWindow, "main");

  void mainWindow.loadURL(getRendererPageUrl());
  attachWindow(mainWindow, "AI Shelf");
  bindMinimizeToTray(mainWindow);

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function createChatWindow(opener?: BrowserWindow | null) {
  if (chatWindow && !chatWindow.isDestroyed()) {
    if (!isHeadless()) chatWindow.focus();
    return;
  }
  const { isMaximized, ...bounds } = getInitialWindowBounds(
    "chat",
    TERMINAL_WINDOW_SIZE,
    TERMINAL_WINDOW_MIN,
    opener,
  );
  chatWindow = new BrowserWindow({
    ...bounds,
    show: !isHeadless(),
    minWidth: TERMINAL_WINDOW_MIN.width,
    minHeight: TERMINAL_WINDOW_MIN.height,
    title: formatWindowTitle("AI Terminal"),
    icon: APP_ICON,
    webPreferences: sharedWebPreferences,
    autoHideMenuBar: true,
    backgroundColor: "#0f172a",
  });
  // maximize() would show a hidden window.
  if (isMaximized && !isHeadless()) chatWindow.maximize();
  trackWindowState(chatWindow, "chat");
  void chatWindow.loadURL(getRendererPageUrl("chat"));
  attachWindow(chatWindow, "AI Terminal");
  bindMinimizeToTray(chatWindow);
  chatWindow.on("closed", () => {
    chatWindow = null;
  });
}

initPaneViews({
  webPreferences: sharedWebPreferences,
  icon: APP_ICON,
  pageUrl: () => getRendererPageUrl("popout"),
  attachWindow,
  isOriginWindow: (win) => win === mainWindow || win === chatWindow,
  killPtySession,
});

ipcMain.handle("open-chat-window", (event) => {
  createChatWindow(BrowserWindow.fromWebContents(event.sender));
});

ipcMain.handle("toggle-devtools", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  toggleDevTools(win);
});

// IPC handlers
ipcMain.handle("get-inventory", () => inventory.load());

ipcMain.handle("start-inventory-scan", async (event, opts: unknown) => {
  const force = !!opts && typeof opts === "object" && (opts as { force?: unknown }).force === true;
  const senderId = event.sender.id;
  const ticket = (inventoryScanTicket.get(senderId) ?? 0) + 1;
  inventoryScanTicket.set(senderId, ticket);
  const current = () => inventoryScanTicket.get(senderId) === ticket;
  const push = (channel: string, payload: unknown) => {
    if (!current() || event.sender.isDestroyed()) return;
    event.sender.send(channel, payload);
  };

  // Joins a scan already running (another window, get-inventory, health check).
  // Saved entries are pushed before any changed tool is re-detected.
  const entries = await inventory.scan((entry) => push("inventory-entry", entry), { force });
  if (!current()) return;

  const enrichCount = entries.filter(shouldEnrichModels).length;
  push("inventory-complete", { count: enrichCount });

  // Background: remote model lists only (tools with credentials or Cursor CLI)
  void Promise.all(
    entries.filter(shouldEnrichModels).map(async (entry) => {
      try {
        const enriched = await enrichEntryModels(entry);
        if (!current()) return;
        setInventoryCache(mergeInventoryEntry(getCachedInventory() ?? entries, enriched));
        push("inventory-enriched", enriched);
      } catch {
        /* keep quick entry */
      }
    }),
  );
});

ipcMain.handle("clear-inventory-cache", () => {
  inventory.invalidate();
});

/** Shared: run doctor checks for a single inventory entry */
function runDoctorForEntry(entry: Awaited<ReturnType<typeof detectAll>>[number]) {
  return runChecksForEntry(entry);
}

ipcMain.handle("run-doctor", async () => {
  const entries = await inventory.load();
  return entries.map(runDoctorForEntry);
});

ipcMain.handle("doctor-tool", async (_event, tool: string) => {
  let entry = getCachedInventory()?.find((e) => e.tool === tool);
  if (!entry) {
    const detected = await detectTool(tool, { quick: true });
    if (!detected) {
      return {
        tool,
        checks: [{ name: "error", status: "fail", detail: `Tool "${tool}" not found` }],
      };
    }
    entry = detected;
    setInventoryCache(mergeInventoryEntry(getCachedInventory() ?? [], entry));
  }
  return runDoctorForEntry(entry);
});

ipcMain.handle("get-env-vars", () => {
  const env = (key: string) => {
    const value = process.env[key];
    return { key, set: !!value, value };
  };
  return [
    {
      provider: "Claude",
      vars: [env("ANTHROPIC_API_KEY"), env("ANTHROPIC_BASE_URL")],
    },
    {
      provider: "Copilot",
      vars: [env("GH_TOKEN"), env("GITHUB_TOKEN"), env("COPILOT_HOME")],
    },
    {
      provider: "Cursor",
      vars: [env("CURSOR_API_KEY")],
    },
    {
      provider: "Codex",
      vars: [env("OPENAI_API_KEY")],
    },
    {
      provider: "Gemini",
      vars: [env("GEMINI_API_KEY"), env("GOOGLE_API_KEY")],
    },
    {
      provider: "Aider",
      vars: [
        env("ANTHROPIC_API_KEY"),
        env("OPENAI_API_KEY"),
        env("DEEPSEEK_API_KEY"),
        env("OPENROUTER_API_KEY"),
      ],
    },
  ];
});

ipcMain.handle("check-update", async () => {
  const results: {
    tool: string;
    label: string;
    currentVersion: string | null;
    latestVersion: string | null;
    available: boolean;
    updateCommand: string;
  }[] = [];

  let entries: Awaited<ReturnType<typeof detectAll>> = [];
  try {
    // Reuse the saved scan when the executable and config files are unchanged.
    entries = await inventory.scan();
  } catch {
    entries = getCachedInventory() ?? [];
  }

  const installedEntries = entries.filter((e) => e.available);
  const latestVersionMap: Record<string, string | null> = {};
  await Promise.all(
    installedEntries.map(async (entry) => {
      latestVersionMap[entry.tool] = await fetchRemoteLatestVersion(entry.tool);
    }),
  );

  for (const entry of entries) {
    const cfg = TOOL_UPDATE_COMMANDS[entry.tool];
    results.push({
      tool: entry.tool,
      label: cfg?.label ?? entry.provider,
      currentVersion: entry.version ?? null,
      latestVersion: resolveToolLatestVersion(
        entry.tool,
        entry.available,
        entry.version ?? null,
        latestVersionMap[entry.tool],
        true,
      ),
      available: entry.available,
      updateCommand: cfg ? cfg.update.join(" ") : "",
    });
  }

  const selfLatest = app.isPackaged ? await resolveDesktopSelfLatestVersion() : null;
  results.push(buildAiShelfSelfEntry(selfLatest));

  return { tools: results };
});

/** Re-detect one tool's installed version and remote latest (after a single-tool update). */
ipcMain.handle("refresh-tool-update-info", async (_event, tool: string) => {
  if (tool === "ai-shelf") {
    const selfLatest = app.isPackaged ? await resolveDesktopSelfLatestVersion() : null;
    return buildAiShelfSelfEntry(selfLatest);
  }

  const detected = await detectTool(tool, { quick: true });
  if (!detected) return null;

  const cfg = TOOL_UPDATE_COMMANDS[detected.tool] ?? TOOL_UPDATE_COMMANDS[tool];
  const remoteLatest = await fetchRemoteLatestVersion(detected.tool);
  const latestVersion = resolveToolLatestVersion(
    detected.tool,
    detected.available,
    detected.version ?? null,
    remoteLatest,
    true,
  );

  const cached = getCachedInventory();
  if (cached) {
    setInventoryCache(mergeInventoryEntry(cached, detected));
  }

  return {
    tool: detected.tool,
    label: cfg?.label ?? detected.provider,
    currentVersion: detected.version ?? null,
    latestVersion,
    available: detected.available,
    updateCommand: cfg ? cfg.update.join(" ") : "",
  };
});

/** Returns tool list with current versions immediately (no npm checks). */
ipcMain.handle("get-tools-list", async () => {
  const results: {
    tool: string;
    label: string;
    currentVersion: string | null;
    latestVersion: string | null;
    available: boolean;
    updateCommand: string;
  }[] = [];

  const entries = await inventory.load();
  for (const entry of entries) {
    const cfg = TOOL_UPDATE_COMMANDS[entry.tool];
    results.push({
      tool: entry.tool,
      label: cfg?.label ?? entry.provider,
      currentVersion: entry.version ?? null,
      latestVersion: null,
      available: entry.available,
      updateCommand: cfg ? cfg.update.join(" ") : "",
    });
  }

  results.push(buildAiShelfSelfEntry(null));

  return { tools: results };
});

/**
 * Streaming scan: detects each tool individually and pushes results to renderer
 * as they arrive, then pushes npm latest versions per tool.
 * Renderer listens to "tool-detected" and "tool-latest" events.
 */
ipcMain.handle("start-update-scan", async (event) => {
  type ToolInfo = {
    tool: string;
    label: string;
    currentVersion: string | null;
    latestVersion: string | null;
    available: boolean;
    updateCommand: string;
    desktopUpdate?: boolean;
  };

  const push = (channel: string, payload: unknown) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, payload);
  };

  const selfEntry: ToolInfo = buildAiShelfSelfEntry(null);
  push("tool-detected", selfEntry);

  // Detect each AI tool individually in parallel, push as each resolves
  const allTools: ToolInfo[] = [selfEntry];

  await Promise.all(
    DETECTORS.map(async (detect) => {
      try {
        const entry = await detect({ quick: true });
        const cfg = TOOL_UPDATE_COMMANDS[entry.tool];
        const info: ToolInfo = {
          tool: entry.tool,
          label: cfg?.label ?? entry.provider,
          currentVersion: entry.version ?? null,
          latestVersion: null,
          available: entry.available,
          updateCommand: cfg ? cfg.update.join(" ") : "",
        };
        allTools.push(info);
        push("tool-detected", info);
      } catch {
        /* skip failed detectors */
      }
    }),
  );

  // Now check npm / GitHub latest (or desktop updater for ai-shelf) — installed tools only
  await Promise.all(
    allTools.map(async (info) => {
      const { tool, available } = info;
      if (tool !== "ai-shelf" && !available) {
        push("tool-latest", { tool, latestVersion: null });
        return;
      }
      let latestVersion: string | null = null;
      if (tool === "ai-shelf" && app.isPackaged) {
        latestVersion = await resolveDesktopSelfLatestVersion();
      } else if (tool !== "ai-shelf") {
        latestVersion = await fetchRemoteLatestVersion(tool);
      }
      push("tool-latest", { tool, latestVersion });
    }),
  );

  push("scan-complete", null);
});

ipcMain.handle("run-update", async (_event, tool: string) => {
  if (tool === "ai-shelf" && app.isPackaged) {
    if (isDesktopUpdateDownloaded()) {
      syncAppUpdateUiToRenderer();
      return { success: true, message: "Update ready — confirm restart in the dialog." };
    }

    let updateState = getAppUpdateState();
    if (
      updateState.status === "idle" ||
      updateState.status === "not-available" ||
      updateState.status === "checking"
    ) {
      updateState = await checkAppUpdate();
    }

    if (updateState.status === "available") {
      syncAppUpdateUiToRenderer();
      return { success: true, message: "See the update dialog to download." };
    }
    if (updateState.status === "downloading" || updateState.status === "downloaded") {
      syncAppUpdateUiToRenderer();
      return {
        success: true,
        message:
          updateState.status === "downloaded"
            ? "Update ready — confirm restart in the dialog."
            : "Update download in progress — see the dialog.",
      };
    }
    if (updateState.status === "error") {
      syncAppUpdateUiToRenderer();
      return {
        success: false,
        message: updateState.error ?? "Update check failed.",
      };
    }
    return {
      success: false,
      message: "No desktop update available.",
    };
  }

  const cliPath = join(import.meta.dirname, "..", "cli.js");
  const cliArg = tool === "ai-shelf" ? "self" : tool;
  const result = await run(process.execPath, [cliPath, "update", cliArg], 60_000, {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  if (result.ok) {
    return { success: true, message: result.stdout || "Update completed" };
  }
  return { success: false, message: result.stderr || result.stdout || "Update failed" };
});

ipcMain.handle("run-install", async (_event, tool: string) => {
  const cliPath = join(import.meta.dirname, "..", "cli.js");
  const cliArg = canonicalToolId(tool);
  const result = await run(process.execPath, [cliPath, "install", cliArg], 180_000, {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  if (result.ok) {
    inventory.invalidate();
    return { success: true, message: result.stdout || "Install completed" };
  }
  return { success: false, message: result.stderr || result.stdout || "Install failed" };
});

/** Memoized: probing package managers spawns up to three blocking processes. */
let selfUpdateCmdCache: string | null = null;

function detectSelfUpdateCmd(): string {
  if (selfUpdateCmdCache != null) return selfUpdateCmdCache;
  selfUpdateCmdCache = "npm update -g ai-shelf";
  for (const pm of ["pnpm", "yarn", "npm"] as const) {
    try {
      execSync(`${pm} --version`, { stdio: "ignore" });
      selfUpdateCmdCache =
        pm === "pnpm"
          ? "pnpm update -g ai-shelf"
          : pm === "yarn"
            ? "yarn global upgrade ai-shelf"
            : "npm update -g ai-shelf";
      break;
    } catch {
      /* not available */
    }
  }
  return selfUpdateCmdCache;
}

type SelfUpdateEntry = {
  tool: string;
  label: string;
  currentVersion: string | null;
  latestVersion: string | null;
  available: boolean;
  updateCommand: string;
  desktopUpdate: boolean;
};

function buildAiShelfSelfEntry(latestVersion: string | null = null): SelfUpdateEntry {
  let selfVersion = "unknown";
  try {
    selfVersion = app.getVersion();
  } catch {
    /* ok */
  }

  if (app.isPackaged) {
    return {
      tool: "ai-shelf",
      label: "AI Shelf (desktop)",
      currentVersion: selfVersion,
      latestVersion: latestVersion ?? getDesktopSelfLatestVersion(),
      available: true,
      updateCommand: "",
      desktopUpdate: true,
    };
  }

  return {
    tool: "ai-shelf",
    label: "AI Shelf (self)",
    currentVersion: selfVersion,
    latestVersion,
    available: true,
    updateCommand: detectSelfUpdateCmd(),
    desktopUpdate: false,
  };
}

async function resolveDesktopSelfLatestVersion(): Promise<string | null> {
  await checkAppUpdate();
  return getDesktopSelfLatestVersion();
}

/** Returns only the self (ai-shelf) version and update command — no detectAll(). */
ipcMain.handle("get-self-info", () => {
  let version = "unknown";
  try {
    version = app.getVersion();
  } catch {
    /* ok */
  }
  const git = app.isPackaged
    ? { branch: null, commitShort: null, dirty: false }
    : readGitBuildInfoCached(app.getAppPath());
  return {
    version,
    updateCommand: app.isPackaged ? "" : detectSelfUpdateCmd(),
    desktopUpdate: app.isPackaged,
    branch: git.branch,
    commitShort: git.commitShort,
    dirty: git.dirty,
  };
});

ipcMain.handle("get-app-update-channel", () => ({
  isPackaged: app.isPackaged,
  desktopAutoUpdate: isDesktopAutoUpdateEnabled(),
}));

ipcMain.handle("check-app-update", () => checkAppUpdate());

ipcMain.handle("get-app-update-state", () => getAppUpdateState());

ipcMain.handle("confirm-app-update-download", () => {
  downloadAppUpdate();
  return { ok: true };
});

ipcMain.handle("quit-and-install-app-update", () => {
  quitAndInstallAppUpdate();
  return { ok: true };
});

/** What a restart-to-install would interrupt, so the update modal can warn first. */
ipcMain.handle("get-app-update-impact", () => {
  return { terminals: PTY_SESSIONS.size };
});

// --- MCP Sync ---

ipcMain.handle("get-mcp-raw", () => {
  const rows = SYNC_TOOLS.map((tool) => ({
    tool,
    servers: readMcpServers(tool),
    configPath: getMcpConfigPath(tool),
  }));
  return Object.fromEntries(
    rows.map(({ tool, servers, configPath }) => [tool, { servers, configPath }]),
  );
});

ipcMain.handle(
  "sync-mcp",
  (
    _event,
    opts: {
      serverNames: string[];
      targetTools: string[];
      sourceTool?: string;
    },
  ) => {
    const policy = readTeamPolicy();
    const sourceTool = opts.sourceTool || resolveMcpSource(policy);
    const serverNames = filterAllowedMcpNames(policy, opts.serverNames);
    const allServers = collectAllMcpServers(sourceTool);

    const results: { tool: string; added: string[]; skipped: string[]; error?: string }[] = [];

    for (const tool of opts.targetTools) {
      results.push({ tool, ...writeMcpServers(tool, serverNames, allServers) });
    }

    return results;
  },
);

ipcMain.handle(
  "preview-mcp-sync",
  (
    _event,
    opts: {
      serverNames: string[];
      targetTools: string[];
      sourceTool?: string;
    },
  ) => {
    const policy = readTeamPolicy();
    const sourceTool = opts.sourceTool || resolveMcpSource(policy);
    return previewMcpSync({ ...opts, sourceTool, policy });
  },
);

// --- Team config policy ---

ipcMain.handle("get-team-policy", () => ({
  policy: readTeamPolicy(),
  path: getTeamPolicyPath(),
}));

ipcMain.handle("set-team-policy", (_event, policy: unknown) => {
  if (!policy || typeof policy !== "object") {
    return {
      ok: false,
      policy: readTeamPolicy(),
      path: getTeamPolicyPath(),
      error: "Invalid policy",
    };
  }
  const next = writeTeamPolicy(policy as TeamPolicy);
  return { ok: true, policy: next, path: getTeamPolicyPath() };
});

ipcMain.handle("evaluate-team-policy", () => {
  const policy = readTeamPolicy();
  const mcpByTool = Object.fromEntries(
    SYNC_TOOLS.map((tool) => [tool, Object.keys(readMcpServers(tool))]),
  );
  const skillsByTool = Object.fromEntries(
    SYNC_SKILL_TOOLS.map((tool) => [tool, Object.keys(readSkillsForTool(tool))]),
  );
  return {
    policy,
    path: getTeamPolicyPath(),
    violations: evaluateTeamPolicy(policy, mcpByTool, skillsByTool),
  };
});

ipcMain.handle(
  "get-config-align-gaps",
  (
    _event,
    opts?: {
      mcpSourceTool?: string;
      skillsSourceTool?: string;
      mcpTargets?: string[];
      skillTargets?: string[];
    },
  ) => {
    const policy = readTeamPolicy();
    return {
      policy,
      gaps: buildConfigAlignGaps({
        policy,
        mcpSourceTool: opts?.mcpSourceTool,
        skillsSourceTool: opts?.skillsSourceTool,
        mcpTargets: opts?.mcpTargets,
        skillTargets: opts?.skillTargets,
      }),
      mcpSource: resolveMcpSource(policy, opts?.mcpSourceTool),
      skillsSource: resolveSkillsSource(policy, opts?.skillsSourceTool),
    };
  },
);

ipcMain.handle("import-team-policy", async () => {
  const parent = BrowserWindow.getFocusedWindow();
  const options = {
    title: "Import team policy",
    filters: [{ name: "JSON", extensions: ["json"] }],
    properties: ["openFile" as const],
  };
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths[0]) {
    return { ok: false, policy: readTeamPolicy(), path: getTeamPolicyPath(), canceled: true };
  }
  const imported = importTeamPolicyFromPath(result.filePaths[0]);
  return { ...imported, path: getTeamPolicyPath(), canceled: false };
});

ipcMain.handle("export-team-policy", async () => {
  const parent = BrowserWindow.getFocusedWindow();
  const options = {
    title: "Export team policy",
    defaultPath: "ai-shelf-team-policy.json",
    filters: [{ name: "JSON", extensions: ["json"] }],
  };
  const result = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }
  return { ...exportTeamPolicyToPath(result.filePath), canceled: false };
});

// --- Health monitor ---

ipcMain.handle("get-health-monitor-state", () => getHealthMonitorState());

ipcMain.handle("run-health-check", () => runHealthCheck());

ipcMain.handle("set-health-monitor-prefs", (_event, partial: unknown) => {
  if (!partial || typeof partial !== "object") {
    return { ok: false, prefs: getHealthMonitorState().prefs };
  }
  const p = partial as Record<string, unknown>;
  const patch: Record<string, boolean | number> = {};
  if (typeof p.backgroundChecksEnabled === "boolean") {
    patch.backgroundChecksEnabled = p.backgroundChecksEnabled;
  }
  if (typeof p.trayBadgeEnabled === "boolean") patch.trayBadgeEnabled = p.trayBadgeEnabled;
  if (typeof p.weeklyDoctorSummary === "boolean") patch.weeklyDoctorSummary = p.weeklyDoctorSummary;
  if (typeof p.checkIntervalMinutes === "number" && Number.isFinite(p.checkIntervalMinutes)) {
    patch.checkIntervalMinutes = p.checkIntervalMinutes;
  }
  const prefs = applyHealthMonitorPrefs(patch);
  return { ok: true, prefs };
});

// --- Skills Sync ---

ipcMain.handle("get-skills-raw", () => {
  const rows = SYNC_SKILL_TOOLS.map((tool) => ({
    tool,
    skills: readSkillsForTool(tool),
    writeRoot: getSkillWriteRoot(tool),
  }));
  return Object.fromEntries(
    rows.map(({ tool, skills, writeRoot }) => [tool, { skills, writeRoot }]),
  );
});

ipcMain.handle(
  "sync-skills",
  (
    _event,
    opts: {
      skillNames: string[];
      targetTools: string[];
      sourceTool?: string;
    },
  ) => {
    const policy = readTeamPolicy();
    const sourceTool = opts.sourceTool || resolveSkillsSource(policy);
    const skillNames = filterAllowedSkillNames(policy, opts.skillNames);
    const allSkills = collectAllSkills(sourceTool);

    const results: { tool: string; added: string[]; skipped: string[]; error?: string }[] = [];

    for (const tool of opts.targetTools) {
      results.push({ tool, ...writeSkillsToTool(tool, skillNames, allSkills) });
    }

    return results;
  },
);

/** Align missing MCP/skills from source of truth onto targets (missing-only). */
ipcMain.handle(
  "align-config-from-source",
  (
    _event,
    opts?: {
      mcpSourceTool?: string;
      skillsSourceTool?: string;
      mcpTargets?: string[];
      skillTargets?: string[];
      syncMcp?: boolean;
      syncSkills?: boolean;
    },
  ) => {
    const policy = readTeamPolicy();
    const mcpSource = resolveMcpSource(policy, opts?.mcpSourceTool);
    const skillsSource = resolveSkillsSource(policy, opts?.skillsSourceTool);
    const syncMcp = opts?.syncMcp !== false;
    const syncSkills = opts?.syncSkills !== false;

    const mcpTargets = (opts?.mcpTargets ?? [...SYNC_TOOLS]).filter((t) => t !== mcpSource);
    const skillTargets = (opts?.skillTargets ?? [...SYNC_SKILL_TOOLS]).filter(
      (t) => t !== skillsSource,
    );

    const mcpResults: { tool: string; added: string[]; skipped: string[]; error?: string }[] = [];
    const skillResults: { tool: string; added: string[]; skipped: string[]; error?: string }[] = [];

    if (syncMcp) {
      const { byTarget } = mcpMissingFromTargets({
        sourceTool: mcpSource,
        targetTools: mcpTargets,
        policy,
      });
      const allServers = collectAllMcpServers(mcpSource);
      for (const tool of mcpTargets) {
        const names = byTarget[tool] ?? [];
        if (names.length === 0) {
          mcpResults.push({ tool, added: [], skipped: [] });
          continue;
        }
        mcpResults.push({ tool, ...writeMcpServers(tool, names, allServers) });
      }
    }

    if (syncSkills) {
      const { byTarget } = skillsMissingFromTargets({
        sourceTool: skillsSource,
        targetTools: skillTargets,
        policy,
      });
      const allSkills = collectAllSkills(skillsSource);
      for (const tool of skillTargets) {
        const names = byTarget[tool] ?? [];
        if (names.length === 0) {
          skillResults.push({ tool, added: [], skipped: [] });
          continue;
        }
        skillResults.push({ tool, ...writeSkillsToTool(tool, names, allSkills) });
      }
    }

    return { mcpSource, skillsSource, mcpResults, skillResults };
  },
);

// --- In-app config editing & MCP server management ---

ipcMain.handle("read-config-file", (_event, filePath: string) => {
  if (typeof filePath !== "string" || !filePath) {
    return { success: false, error: "Invalid path", content: "", exists: false };
  }
  try {
    if (!existsSync(filePath)) return { success: true, content: "", exists: false };
    return { success: true, content: readFileSync(filePath, "utf-8"), exists: true };
  } catch (err) {
    return { success: false, error: (err as Error).message, content: "", exists: false };
  }
});

ipcMain.handle("write-config-file", (_event, filePath: string, content: string) => {
  if (typeof filePath !== "string" || !filePath) return { success: false, error: "Invalid path" };
  if (typeof content !== "string") return { success: false, error: "Invalid content" };
  try {
    if (filePath.endsWith(".json")) {
      try {
        parseJsonLoose(content);
      } catch (e) {
        return { success: false, error: `Invalid JSON: ${(e as Error).message}` };
      }
    }
    if (existsSync(filePath)) backupFile(filePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, "utf-8");
    return { success: true };
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("mcp-list-servers", (_event, tool: string) => listMcpServersDetailed(tool));

ipcMain.handle(
  "mcp-upsert-server",
  (_event, tool: string, name: string, entry: Record<string, unknown>, enabled: boolean) =>
    upsertMcpServer(tool, name, entry, enabled),
);

ipcMain.handle("mcp-delete-server", (_event, tool: string, name: string) =>
  deleteMcpServer(tool, name),
);

ipcMain.handle("mcp-set-server-enabled", (_event, tool: string, name: string, enabled: boolean) =>
  setMcpServerEnabled(tool, name, enabled),
);

ipcMain.handle("mcp-ping-tool", (_event, tool: string) => pingToolServers(tool));

ipcMain.handle(
  "mcp-registry-list",
  (_event, opts: { search?: string; cursor?: string; limit?: number }) =>
    listMcpRegistryServers(opts),
);

ipcMain.handle(
  "mcp-registry-preview",
  (
    _event,
    tool: string,
    registryId: string,
    values?: { env?: Record<string, string>; packageArgs?: Record<string, string> },
  ) => getMcpRegistryInstallPreview(registryId, tool, values),
);

function normalizeOpenPath(raw: string): string {
  let p = raw.trim();
  if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
    p = p.slice(1, -1);
  }
  p = p.replace(/[,;:!?.)]+$/g, "");
  if (/^file:\/\//i.test(p)) {
    try {
      const u = new URL(p);
      p = decodeURIComponent(u.pathname);
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    } catch {
      p = p.replace(/^file:\/\/\/?/i, "");
    }
  }
  return p;
}

ipcMain.handle("open-path", async (_event, rawPath: string) => {
  const filePath = normalizeOpenPath(rawPath);
  if (!filePath) return;
  await shell.openPath(filePath);
});

ipcMain.handle("open-external", async (_event, url: string) => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  await shell.openExternal(url);
});

// --- PTY (In-App Terminal) ---

const PLAIN_SHELL_TOOL_ID = "shell";

const PTY_SESSIONS = new Map<string, import("node-pty").IPty>();
/**
 * What closing a session has to stop. Kept until the process exits or the session is closed,
 * so also after a failed write took the session out of PTY_SESSIONS.
 */
type PtyHandle = { proc: import("node-pty").IPty; listeners: { dispose(): void }[] };
const PTY_HANDLES = new Map<string, PtyHandle>();
/** Closed terminals (macOS / Linux) whose processes have not exited yet. */
const ptyReaper = new PtyReaper(systemPtyReaperDeps);
/** Bumped when quit kills every PTY, so a launch still waiting (e.g. on WSL) does not add one. */
let ptyTeardowns = 0;
const claimSessionLaunch = createSessionLaunchClaims();
const PTY_OUTPUT_BUFFERS = new Map<string, PtyChunkBuffer>();

/** Session metadata kept after exit so the status bar can show pid / shell / size / exit. */
type PtySessionMeta = {
  pid: number | null;
  shell: string;
  cols: number;
  rows: number;
  exitCode: number | null;
  /** OSC 133 command state (true = command executing, null = never reported). */
  osc133: Osc133StreamState;
  /** A paired phone fitted the PTY to its screen; desktop panes draw that grid. */
  phoneSized?: boolean;
};
const PTY_META = new Map<string, PtySessionMeta>();

/** Paired phones watching PTY output; null until the app is ready. */
let remoteAccess: RemoteAccessTap | null = null;

const DEFAULT_PTY_BUFFER_MAX_CHARS = 4 * 1024 * 1024;
const MIN_PTY_BUFFER_MAX_CHARS = 256 * 1024;
const MAX_PTY_BUFFER_MAX_CHARS = 64 * 1024 * 1024;

let ptyBufferMaxChars = DEFAULT_PTY_BUFFER_MAX_CHARS;

function clampPtyBufferMaxChars(n: unknown): number {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return DEFAULT_PTY_BUFFER_MAX_CHARS;
  return Math.min(MAX_PTY_BUFFER_MAX_CHARS, Math.max(MIN_PTY_BUFFER_MAX_CHARS, Math.round(v)));
}

function setPtyBufferMaxChars(chars: number) {
  ptyBufferMaxChars = clampPtyBufferMaxChars(chars);
  for (const [sessionId, buf] of PTY_OUTPUT_BUFFERS) {
    const trimmed = trimPtyChunkBuffer(buf, ptyBufferMaxChars);
    if (trimmed != null) mirrorPtyLog(sessionId, trimmed);
  }
}

function readPtyOutput(sessionId: string): string {
  const buf = PTY_OUTPUT_BUFFERS.get(sessionId);
  return buf ? materializePtyChunk(buf) : "";
}

function ptyLogDir(): string {
  return join(app.getPath("userData"), "pty-logs");
}

type PtyLogOp =
  | { kind: "append"; chunks: string[] }
  | { kind: "rewrite"; text: string }
  | { kind: "clear" };

const PTY_LOG_QUEUES = new Map<string, PtyLogOp[]>();
const PTY_LOG_INFLIGHT = new Map<string, Promise<void>>();
const PTY_LOG_FLUSH_TIMERS = new Map<string, ReturnType<typeof setTimeout>>();
const PTY_LOG_FLUSH_IDLE_MS = 50;

const PTY_DATA_STATE = createPtyDataPendingState();
const PTY_DATA_COALESCE_MS = 16;

function enqueuePtyLog(sessionId: string, op: PtyLogOp) {
  let q = PTY_LOG_QUEUES.get(sessionId);
  if (!q) {
    q = [];
    PTY_LOG_QUEUES.set(sessionId, q);
  }
  if (op.kind === "rewrite" || op.kind === "clear") {
    q.length = 0;
    q.push(op);
  } else {
    const last = q.at(-1);
    if (last && last.kind === "append") {
      // Keep pieces. Joining here copies the whole backlog on every read.
      for (const chunk of op.chunks) last.chunks.push(chunk);
    } else {
      q.push({ kind: "append", chunks: [...op.chunks] });
    }
  }
  schedulePtyLogFlush(sessionId);
}

function schedulePtyLogFlush(sessionId: string) {
  if (PTY_LOG_FLUSH_TIMERS.has(sessionId)) return;
  const timer = setTimeout(() => {
    PTY_LOG_FLUSH_TIMERS.delete(sessionId);
    void flushPtyLog(sessionId);
  }, PTY_LOG_FLUSH_IDLE_MS);
  PTY_LOG_FLUSH_TIMERS.set(sessionId, timer);
}

async function flushPtyLog(sessionId: string): Promise<void> {
  const inflight = PTY_LOG_INFLIGHT.get(sessionId);
  if (inflight) {
    schedulePtyLogFlush(sessionId);
    return inflight;
  }
  const q = PTY_LOG_QUEUES.get(sessionId);
  if (!q || q.length === 0) return;

  const run = (async () => {
    const ops = q.splice(0, q.length);
    try {
      const dir = ptyLogDir();
      await mkdir(dir, { recursive: true });
      const file = join(dir, `${sessionId}.log`);
      for (const op of ops) {
        if (op.kind === "clear") {
          try {
            await unlink(file);
          } catch {
            /* ignore */
          }
        } else if (op.kind === "rewrite") {
          await writeFile(file, op.text, "utf8");
        } else {
          const text = op.chunks.join("");
          if (text) await appendFile(file, text, "utf8");
        }
      }
    } catch {
      /* best-effort */
    } finally {
      PTY_LOG_INFLIGHT.delete(sessionId);
      if ((PTY_LOG_QUEUES.get(sessionId)?.length ?? 0) > 0) {
        schedulePtyLogFlush(sessionId);
      } else {
        PTY_LOG_QUEUES.delete(sessionId);
      }
    }
  })();

  PTY_LOG_INFLIGHT.set(sessionId, run);
  await run;
}

/** Drain queued + in-flight log ops so callers (e.g. get-log-path) see a consistent file. */
async function flushPtyLogNow(sessionId: string): Promise<void> {
  for (;;) {
    const timer = PTY_LOG_FLUSH_TIMERS.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      PTY_LOG_FLUSH_TIMERS.delete(sessionId);
    }
    const inflight = PTY_LOG_INFLIGHT.get(sessionId);
    if (inflight) {
      await inflight;
      continue;
    }
    if ((PTY_LOG_QUEUES.get(sessionId)?.length ?? 0) === 0) return;
    await flushPtyLog(sessionId);
  }
}

// --- PTY log retention / GC ---

const PTY_LOG_GC_STARTUP_DELAY_MS = 20_000;
const PTY_LOG_GC_INTERVAL_MS = 60 * 60 * 1000;
let ptyLogGcTimer: ReturnType<typeof setInterval> | null = null;
let ptyLogGcInFlight: Promise<PtyLogGcResult> | null = null;

/** Sessions whose log must survive GC: live PTYs plus panes still holding the buffer / pending writes. */
function protectedPtyLogSessionIds(): Set<string> {
  return new Set<string>([
    ...PTY_SESSIONS.keys(),
    ...PTY_OUTPUT_BUFFERS.keys(),
    ...PTY_LOG_QUEUES.keys(),
    ...PTY_LOG_INFLIGHT.keys(),
  ]);
}

function runPtyLogGcNow(): Promise<PtyLogGcResult> {
  if (ptyLogGcInFlight) return ptyLogGcInFlight;
  ptyLogGcInFlight = (async () => {
    try {
      const res = await runPtyLogGc(ptyLogDir(), readPtyLogRetentionPrefs(), {
        protectedSessionIds: protectedPtyLogSessionIds(),
      });
      if (res.deleted > 0) {
        console.log(`[pty-log-gc] deleted ${res.deleted} log(s), freed ${res.freedBytes} bytes`);
      }
      return res;
    } catch (err: unknown) {
      console.warn("[pty-log-gc]", err instanceof Error ? err.message : err);
      return { scanned: 0, deleted: 0, freedBytes: 0 };
    } finally {
      ptyLogGcInFlight = null;
    }
  })();
  return ptyLogGcInFlight;
}

function initPtyLogGc(): void {
  setTimeout(() => void runPtyLogGcNow(), PTY_LOG_GC_STARTUP_DELAY_MS);
  if (ptyLogGcTimer) clearInterval(ptyLogGcTimer);
  ptyLogGcTimer = setInterval(() => void runPtyLogGcNow(), PTY_LOG_GC_INTERVAL_MS);
}

ipcMain.handle("get-pty-log-retention", () => readPtyLogRetentionPrefs());

ipcMain.handle("set-pty-log-retention", (_event, partial: unknown) => {
  if (!partial || typeof partial !== "object") {
    return { ok: false, prefs: readPtyLogRetentionPrefs() };
  }
  const p = partial as Record<string, unknown>;
  const patch: Partial<PtyLogRetentionPrefs> = {};
  for (const key of ["maxAgeDays", "maxTotalMb", "maxFilesPerTool"] as const) {
    if (typeof p[key] === "number" && Number.isFinite(p[key])) patch[key] = p[key];
  }
  const prefs = writePtyLogRetentionPrefs(patch);
  void runPtyLogGcNow();
  return { ok: true, prefs };
});

ipcMain.handle("run-pty-log-gc", () => runPtyLogGcNow());

/** Rewrite the mirrored log to match the in-memory PTY tail (queued, async). */
function mirrorPtyLog(sessionId: string, text: string) {
  enqueuePtyLog(sessionId, { kind: "rewrite", text });
}

function mirrorPtyLogAppend(sessionId: string, chunk: string) {
  if (!chunk) return;
  enqueuePtyLog(sessionId, { kind: "append", chunks: [chunk] });
}

function appendPtyBuffer(sessionId: string, data: string) {
  if (!data) return;
  let buf = PTY_OUTPUT_BUFFERS.get(sessionId);
  if (!buf) {
    buf = createPtyChunkBuffer();
    PTY_OUTPUT_BUFFERS.set(sessionId, buf);
  }
  const trimmed = appendPtyChunk(buf, data, ptyBufferMaxChars);
  if (trimmed != null) mirrorPtyLog(sessionId, trimmed);
  else mirrorPtyLogAppend(sessionId, data);
}

/**
 * Windows that may host terminals: renderer pages (main, #chat, popout / pane
 * views) except the standalone settings page. Auth popups, the hidden claude.ai
 * usage window and other external pages never listen for PTY events, so skip
 * the per-chunk IPC copy to them.
 */
function ptyBroadcastTargets(): BrowserWindow[] {
  let rendererPage: string | null = null;
  try {
    rendererPage = getRendererPageUrl();
  } catch {
    /* renderer server not up — fall back to every window */
  }
  return BrowserWindow.getAllWindows().filter((win) => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return false;
    if (!rendererPage) return true;
    const url = win.webContents.getURL();
    if (url.includes("#settings")) return false;
    return url.startsWith(rendererPage);
  });
}

function sendPtyData(sessionId: string, data: string, endSeq: number) {
  if (!data) return;
  for (const win of ptyBroadcastTargets()) {
    win.webContents.send("pty-data", { sessionId, data, endSeq });
  }
}

/** Exit/meta broadcasts waiting until the pending tail has been sliced out. */
const PTY_DATA_AFTER = new Map<string, Array<() => void>>();

function runPtyDataAfter(sessionId: string) {
  const fns = PTY_DATA_AFTER.get(sessionId);
  PTY_DATA_AFTER.delete(sessionId);
  if (!fns) return;
  for (const fn of fns) fn();
}

function flushPtyDataBroadcast(sessionId: string, after?: () => void) {
  if (after) {
    const list = PTY_DATA_AFTER.get(sessionId) ?? [];
    list.push(after);
    PTY_DATA_AFTER.set(sessionId, list);
  }
  // A coalesce or drain timer already owns the next pump.
  if (PTY_DATA_STATE.timers.has(sessionId)) return;
  pumpPtyDataPending(
    PTY_DATA_STATE,
    sessionId,
    PTY_DATA_IPC_MAX_CHARS,
    (data, endSeq) => {
      sendPtyData(sessionId, data, endSeq);
    },
    (run) => setTimeout(run, 0),
    () => {
      runPtyDataAfter(sessionId);
    },
  );
}

/** Keep the in-memory / mirrored log after exit so Find and export still work. */
function retainPtyBufferOnExit(sessionId: string) {
  flushPtyDataBroadcast(sessionId);
}

function clearPtyBuffer(sessionId: string) {
  // Drop the coalesced tail. Killing the pane should not dump a backlog
  // through the main process; earlier slices were already delivered.
  dropPtyDataPending(PTY_DATA_STATE, sessionId);
  runPtyDataAfter(sessionId);
  PTY_OUTPUT_BUFFERS.delete(sessionId);
  const logTimer = PTY_LOG_FLUSH_TIMERS.get(sessionId);
  if (logTimer) {
    clearTimeout(logTimer);
    PTY_LOG_FLUSH_TIMERS.delete(sessionId);
  }
  enqueuePtyLog(sessionId, { kind: "clear" });
}

function broadcastPtyData(sessionId: string, data: string) {
  appendPtyBuffer(sessionId, data);
  queuePtyDataPending(PTY_DATA_STATE, sessionId, data, PTY_DATA_COALESCE_MS, flushPtyDataBroadcast);
  // Remote sockets do their own pacing, so they take the chunk as it arrives.
  remoteAccess?.data(sessionId, data, ptyDataEndSeq(PTY_DATA_STATE, sessionId));
}

function broadcastPtyExit(sessionId: string, exitCode: number) {
  remoteAccess?.exit(sessionId, exitCode);
  // Finish the output slices before the exit event so the banner stays at the tail.
  flushPtyDataBroadcast(sessionId, () => {
    for (const win of ptyBroadcastTargets()) {
      win.webContents.send("pty-exit", { sessionId, exitCode });
    }
  });
}

function ptyMetaPayload(sessionId: string) {
  const meta = PTY_META.get(sessionId);
  if (!meta) return null;
  return {
    sessionId,
    alive: PTY_SESSIONS.has(sessionId),
    pid: meta.pid,
    shell: meta.shell,
    cols: meta.cols,
    rows: meta.rows,
    exitCode: meta.exitCode,
    commandRunning: meta.osc133.running,
    phoneSized: meta.phoneSized === true,
  };
}

/** Kick ConPTY after sleep or a GPU reset. A same-size resize is a no-op. */
function wakePtySessions(): void {
  for (const [sessionId, proc] of PTY_SESSIONS) {
    const meta = PTY_META.get(sessionId);
    const steps = ptyWakeResizeSteps(meta?.cols ?? 0, meta?.rows ?? 0);
    try {
      for (const step of steps) proc.resize(step.cols, step.rows);
    } catch (err) {
      console.warn("[pty-wake]", sessionId, err instanceof Error ? err.message : err);
    }
  }
}

function broadcastPtyMeta(sessionId: string) {
  remoteAccess?.meta(sessionId);
  const payload = ptyMetaPayload(sessionId);
  if (!payload) return;
  for (const win of ptyBroadcastTargets()) {
    win.webContents.send("pty-meta", payload);
  }
}

/** Codex learned its session id after the pane had already started. */
function broadcastPtyAgentSession(sessionId: string, agentSessionId: string) {
  if (!isValidAgentSessionId(agentSessionId)) return;
  for (const win of ptyBroadcastTargets()) {
    win.webContents.send("pty-agent-session", { sessionId, agentSessionId });
  }
}

async function resolvePtyWorkDir(
  cwd?: string,
): Promise<{ ok: true; dir: string } | { ok: false; error: string }> {
  const trimmed = cwd?.trim();
  if (!trimmed) return { ok: true, dir: homedir() };
  const dir = normalize(trimmed);
  // Touching a folder in a stopped distro boots it, so that check must not block.
  const inDistro = process.platform === "win32" && distroFromCwd(dir) !== null;
  const exists = inDistro
    ? await access(dir).then(
        () => true,
        () => false,
      )
    : existsSync(dir);
  if (exists) return { ok: true, dir };
  return { ok: false, error: `Directory not found: ${trimmed}` };
}

ipcMain.handle("clipboard-read-text", () => clipboard.readText());

// Windows converts LF to CRLF on the clipboard; normalize before verifying.
function clipboardTextMatches(expected: string): boolean {
  const normalize = (s: string) => s.replace(/\r\n/g, "\n");
  return normalize(clipboard.readText()) === normalize(expected);
}

// On Windows, clipboard.writeText fails silently while another process holds
// the clipboard open (clipboard history managers, RDP, Office). Verify the
// write landed and retry with backoff; report failure so the renderer can
// fall back instead of assuming the copy succeeded.
ipcMain.handle("clipboard-write-text", async (_event, text: string | null | undefined) => {
  const value = text ?? "";
  // Clipboard History / RDP / Office often hold the lock longer than a short
  // burst of retries; give Windows more chances before the renderer falls back.
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    clipboard.writeText(value);
    if (clipboardTextMatches(value)) return true;
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
    }
  }
  return false;
});

ipcMain.handle("pick-folder", async (event, defaultPath?: string) => {
  const trimmed = defaultPath?.trim();
  const resolvedDefault =
    trimmed && existsSync(normalize(trimmed)) ? normalize(trimmed) : undefined;
  const options: Electron.OpenDialogOptions = {
    properties: ["openDirectory"],
    ...(resolvedDefault ? { defaultPath: resolvedDefault } : {}),
  };
  const parent = BrowserWindow.fromWebContents(event.sender);
  if (parent && !parent.isDestroyed() && !isHeadless()) {
    if (parent.isMinimized()) parent.restore();
    parent.focus();
  }
  const { canceled, filePaths } = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  return canceled ? null : filePaths[0];
});

/** File picker for a task's `{{file}}` variable; starts in the task's folder. */
ipcMain.handle("pick-file", async (event, defaultPath?: unknown) => {
  const trimmed = typeof defaultPath === "string" ? defaultPath.trim() : "";
  const resolvedDefault =
    trimmed && existsSync(normalize(trimmed)) ? normalize(trimmed) : undefined;
  const options: Electron.OpenDialogOptions = {
    properties: ["openFile"],
    ...(resolvedDefault ? { defaultPath: resolvedDefault } : {}),
  };
  const parent = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } =
    parent && !parent.isDestroyed()
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
  return canceled ? null : (filePaths[0] ?? null);
});

ipcMain.handle(
  "pty-spawn",
  async (
    _event,
    tool: string,
    cwd?: string,
    extraArgs?: string,
    shell?: string,
    spawnOptions?: {
      wslDistro?: unknown;
      remote?: unknown;
      agentSession?: { resumeId?: unknown };
      initialInput?: unknown;
      /** Tasks: record this spawn as a run of the task (see task-run-store). */
      taskRun?: unknown;
    },
  ) => {
    const teardowns = ptyTeardowns;
    let pty: PtyModule;
    try {
      pty = await getPty();
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
    const shellOnly = tool === PLAIN_SHELL_TOOL_ID;
    // SSH remote profile: never fall back to a local shell (see resolvePtySpawnPlan).
    const hasRemote = spawnOptions?.remote !== undefined && spawnOptions.remote !== null;
    const remote = hasRemote ? normalizeRemoteSshConfig(spawnOptions.remote) : null;
    if (hasRemote && !remote) {
      return { success: false, error: "Invalid SSH remote configuration" };
    }
    let sshExecutable: string | null = null;
    if (remote) {
      sshExecutable = resolveSshExecutable();
      if (!sshExecutable) {
        return { success: false, error: SSH_CLIENT_NOT_FOUND_ERROR, code: "SSH_NOT_FOUND" };
      }
    }

    // Jump hosts with their own key need a generated ssh_config; ssh then starts in its dir
    // (ssh truncates long -F paths when forwarding them to jump processes).
    let jumpConfig: { dir: string; fileName: string } | null = null;
    if (remote) {
      try {
        jumpConfig = prepareSshJumpConfig(remote, join(app.getPath("userData"), "ssh"));
      } catch (err) {
        return { success: false, error: `SSH jump host config: ${(err as Error).message}` };
      }
    }

    const rawDistro =
      typeof spawnOptions?.wslDistro === "string" ? spawnOptions.wslDistro.trim() : "";
    const wslDistro = rawDistro && isValidWslDistroName(rawDistro) ? rawDistro : "";
    // A WSL pane may be given a Linux folder; the rest of the app needs its Windows form.
    let localCwd = cwd;
    if (shell === "wsl" && process.platform === "win32" && cwd?.trim().startsWith("/")) {
      const converted = convertWslPath(cwd, { direction: "to-windows", distro: wslDistro });
      if (converted.ok) localCwd = converted.result;
    }

    const inWsl = shell === "wsl";
    const resumeId =
      typeof spawnOptions?.agentSession?.resumeId === "string"
        ? spawnOptions.agentSession.resumeId
        : undefined;
    // The saved conversation to look up inside the distro, when the plan below may resume it.
    const wslResumeId =
      inWsl &&
      !remote &&
      tool === "claude" &&
      isValidAgentSessionId(resumeId) &&
      !userArgsControlSession(tool, extraArgs)
        ? resumeId
        : undefined;
    // A WSL launch can wait seconds for the distro to boot; the checks before
    // the PTY starts drop it when nobody wants it any more.
    const wslLaunch =
      inWsl && !remote && process.platform === "win32"
        ? { claim: claimSessionLaunch(wslResumeId) }
        : null;

    // The pane cwd of a remote profile is a remote path (remote.cwd); the local ssh process starts in home.
    const workDirResult = remote
      ? { ok: true as const, dir: jumpConfig?.dir ?? homedir() }
      : await resolvePtyWorkDir(localCwd);
    if (!workDirResult.ok) {
      return { success: false, error: workDirResult.error };
    }
    const workDir = workDirResult.dir;

    // Agent conversation resume (the renderer opts in via `agentSession`). SSH is
    // skipped: that transcript is on the other machine. Claude's WSL transcript
    // lives in the distro. Codex and Cursor transcripts are on the host, so those
    // panes are not resumed inside WSL.
    let launchArgs = extraArgs;
    let agentSessionId: string | undefined;
    let agentSessionResumed = false;
    const initialInput =
      !shellOnly && typeof spawnOptions?.initialInput === "string"
        ? spawnOptions.initialInput.trim()
        : "";
    // A task run is recorded only when its prompt will be typed in (never a shell fallback).
    const taskRun = initialInput ? parseTaskRunStart(spawnOptions?.taskRun) : null;
    const claudeConfigDir = claudeConfigDirForEnv(process.env);
    // Task runs also get a conversation id when resume is off, so their usage can be read;
    // it is then kept for the run record only and not returned to the pane.
    const wantsSession = !!spawnOptions?.agentSession || !!taskRun;
    const pinForPane = !!spawnOptions?.agentSession;
    const cursorAgent = tool === "agent" || tool === "cursor-agent";
    const cursorProjectsDir = join(homedir(), ".cursor", "projects");
    // Read before planning: the lookup is async and the plan is not.
    const wslTranscript = wslResumeId
      ? await wslSessionTranscriptExists(wslDistro, wslResumeId)
      : false;
    if (wslTranscript === "unknown") {
      console.warn("[pty-spawn] WSL did not answer; resuming without checking the transcript");
    }
    const transcriptExists = (id: string) => {
      if (inWsl) return wslTranscript;
      if (tool === "claude") return claudeTranscriptExists(claudeConfigDir, workDir, id);
      if (tool === "codex") return codexTranscriptExists(codexHome(), workDir, id);
      if (cursorAgent) return cursorTranscriptExists(cursorProjectsDir, workDir, id);
      return false;
    };
    let freshId: string | undefined;
    if (
      !shellOnly &&
      !remote &&
      pinForPane &&
      cursorAgent &&
      !inWsl &&
      !userArgsControlSession(tool, extraArgs) &&
      !(isValidAgentSessionId(resumeId) && transcriptExists(resumeId))
    ) {
      freshId = (await createCursorChat(workDir)) ?? undefined;
    }
    const watchCodex =
      !shellOnly &&
      !remote &&
      pinForPane &&
      tool === "codex" &&
      !inWsl &&
      !userArgsControlSession(tool, extraArgs);
    if (!shellOnly && !remote && wantsSession) {
      const sessionPlan = planAgentSessionLaunch({
        tool,
        extraArgs,
        resumeId,
        freshId,
        transcriptExists,
        newId: randomUUID,
      });
      launchArgs = sessionPlan.extraArgs;
      agentSessionId = sessionPlan.sessionId;
      agentSessionResumed = sessionPlan.resumed;
    }
    // Snapshot Codex rollouts before the process starts so a file it writes is
    // new, even when the CLI creates it before spawn returns. A resumed id
    // needs no watch.
    const codexStartedAt = Date.now();
    const codexBaseline =
      watchCodex && !agentSessionId
        ? new Set(listCodexRollouts(codexHome()).map((file) => file.id))
        : null;
    const runAgentSessionId = agentSessionId;
    if (!spawnOptions?.agentSession) {
      agentSessionId = undefined;
      agentSessionResumed = false;
    }

    const cmd: string = shellOnly ? "" : (resolveToolLaunchCommand(tool, launchArgs) ?? "");
    if (!shellOnly && !cmd) return { success: false, error: `Unknown tool: ${tool}` };

    // Nothing below awaits, so these still hold when the PTY is registered.
    if (wslLaunch) {
      const newest = wslLaunch.claim.settle();
      if (!newest || _event.sender.isDestroyed() || teardowns !== ptyTeardowns) {
        return {
          success: false,
          error: "The terminal was closed or restarted while WSL was starting",
        };
      }
    }
    if (teardowns !== ptyTeardowns) return { success: false, error: "The app is quitting" };

    // Date.now() alone collides when the same tool spawns twice in one ms.
    const sessionId = `${tool}-${Date.now()}-${randomUUID().slice(0, 8)}`;

    // OSC 7 hooks so `cd` updates the status bar without respawning the PTY.
    // If script install fails, still spawn — cwd just won't track until restart succeeds.
    let shellIntegration: { pwshCommand?: string; bashInitFile?: string } | undefined;
    try {
      const integration = ensureShellIntegrationScripts(app.getPath("userData"));
      shellIntegration = {
        pwshCommand: `. ${psSingleQuote(integration.pwsh)}`,
        bashInitFile: integration.bash,
      };
    } catch (err) {
      console.warn("[pty-spawn] shell integration unavailable:", err);
    }

    const plan = resolvePtySpawnPlan({
      command: cmd,
      shell,
      shellIntegration,
      wsl: { distro: wslDistro, cwd: workDir },
      ssh:
        remote && sshExecutable
          ? { executable: sshExecutable, config: remote, jumpConfigFile: jumpConfig?.fileName }
          : undefined,
    });

    const ptyOpts = {
      name: "xterm-256color",
      cols: 120,
      rows: 30,
      cwd: workDir,
      env: plan.env,
    };

    try {
      let proc: import("node-pty").IPty | undefined;
      let shellPath = "";
      const candidates = plan.platform === "win32" ? plan.windowsCandidates : plan.unixCandidates;
      for (const [sh, args] of candidates) {
        try {
          proc = pty.spawn(sh, args, ptyOpts);
          shellPath = sh;
          break;
        } catch {
          /* try next */
        }
      }
      if (!proc) {
        throw new Error(
          plan.platform === "win32"
            ? NO_SUITABLE_WINDOWS_SHELL_ERROR
            : NO_SUITABLE_UNIX_SHELL_ERROR,
        );
      }

      PTY_OUTPUT_BUFFERS.set(sessionId, createPtyChunkBuffer());
      PTY_SESSIONS.set(sessionId, proc);
      const listeners: PtyHandle["listeners"] = [];
      PTY_HANDLES.set(sessionId, { proc, listeners });
      // Per-pane tokens and estimated cost, from the pinned local conversation.
      // SSH and WSL keep their transcripts on the other host, so the chip stays blank.
      if (
        agentSessionId &&
        shouldTrackPaneUsage({
          tool,
          agentSessionId,
          remote: remote != null,
          wsl: shell === "wsl",
        })
      ) {
        const usageConfigDir =
          tool === "codex"
            ? codexHome()
            : tool === "agent" || tool === "cursor-agent"
              ? cursorProjectsDir
              : claudeConfigDir;
        trackAgentSessionUsage(sessionId, {
          tool,
          agentSessionId,
          configDir: usageConfigDir,
          cwd: workDir,
        });
      }
      PTY_META.set(sessionId, {
        pid: typeof proc.pid === "number" ? proc.pid : null,
        shell: remote
          ? describeRemoteSsh(remote)
          : shellPath === "wsl.exe" && wslDistro
            ? `wsl:${wslDistro}`
            : basename(shellPath) || shellPath,
        cols: ptyOpts.cols,
        rows: ptyOpts.rows,
        exitCode: null,
        osc133: INITIAL_OSC133_STREAM,
      });

      const dataListener = proc.onData((data) => {
        broadcastPtyData(sessionId, data);
        appendTaskRunOutput(sessionId, data);
        const meta = PTY_META.get(sessionId);
        if (!meta) return;
        const next = scanOsc133Running(meta.osc133, data);
        if (next === meta.osc133) return;
        const changed = next.running !== meta.osc133.running;
        meta.osc133 = next;
        if (changed) broadcastPtyMeta(sessionId);
      });
      listeners.push(dataListener);

      // Kick the shell to emit a prompt after attach (some shells wait for first resize).
      try {
        proc.resize(ptyOpts.cols, ptyOpts.rows);
      } catch {
        /* ignore */
      }

      if (taskRun) {
        startTaskRun(sessionId, taskRun, {
          tool,
          // Remote panes run on the other host; record `[user@]host:dir` like the status bar.
          cwd: remote
            ? `${remote.user ? `${remote.user}@` : ""}${remote.host}:${remote.cwd || "~"}`
            : workDir,
          prompt: initialInput,
          cols: ptyOpts.cols,
          rows: ptyOpts.rows,
          ...(runAgentSessionId ? { agentSessionId: runAgentSessionId, claudeConfigDir } : {}),
        });
      }
      if (initialInput) listeners.push(scheduleInitialInput(sessionId, proc, initialInput));

      if (codexBaseline && !agentSessionId) {
        watchCodexSession({
          sessionId,
          cwd: workDir,
          startedAt: codexStartedAt,
          baseline: codexBaseline,
          onId: (id) => {
            broadcastPtyAgentSession(sessionId, id);
            // The id is learned after spawn. Track it then, or the status bar stays blank.
            if (
              shouldTrackPaneUsage({
                tool: "codex",
                agentSessionId: id,
                remote: remote != null,
                wsl: shell === "wsl",
              })
            ) {
              trackAgentSessionUsage(sessionId, {
                tool: "codex",
                agentSessionId: id,
                configDir: codexHome(),
                cwd: workDir,
              });
            }
          },
        });
      }

      const exitListener = proc.onExit(({ exitCode }) => {
        stopCodexSessionWatch(sessionId);
        finishTaskRun(sessionId, exitCode, "exited");
        PTY_SESSIONS.delete(sessionId);
        PTY_HANDLES.delete(sessionId);
        // Keep the output buffer for Find / export until the pane is killed.
        retainPtyBufferOnExit(sessionId);
        const meta = PTY_META.get(sessionId);
        if (meta) meta.exitCode = exitCode;
        broadcastPtyExit(sessionId, exitCode);
        broadcastPtyMeta(sessionId);
      });
      listeners.push(exitListener);

      broadcastPtyMeta(sessionId);
      // Remote panes report `[user@]host:dir` so the status bar shows where the shell really is.
      const reportedCwd = remote
        ? `${remote.user ? `${remote.user}@` : ""}${remote.host}:${remote.cwd || "~"}`
        : workDir;
      return {
        success: true,
        sessionId,
        cwd: reportedCwd,
        agentSessionId,
        agentSessionResumed,
      };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },
);

/**
 * Type a task prompt into an agent pane once its TUI has settled (see pty-initial-input).
 * Only the main process sees every output chunk, so the wait lives here, not in a renderer.
 */
function scheduleInitialInput(
  sessionId: string,
  proc: import("node-pty").IPty,
  text: string,
): { dispose(): void } {
  const gate = new InitialInputGate(Date.now());
  const sub = proc.onData((data) => gate.noteOutput(data, Date.now()));
  const timer = setInterval(() => {
    if (PTY_SESSIONS.get(sessionId) !== proc) {
      stop();
      return;
    }
    const decision = gate.decide(Date.now());
    if (decision === "wait") return;
    stop();
    if (decision === "give-up") {
      console.warn("[pty-spawn] task prompt not sent: agent stayed on a start-up dialog");
      markTaskRunPromptNotSent(sessionId);
      return;
    }
    proc.write(bracketedPaste(text));
    // Separate write so the TUI has ended the paste before Enter arrives.
    setTimeout(() => {
      if (PTY_SESSIONS.get(sessionId) === proc) proc.write("\r");
    }, 150);
  }, 200);
  function stop() {
    clearInterval(timer);
    sub.dispose();
  }
  return { dispose: stop };
}

/** Private key picker for SSH profiles; starts in ~/.ssh (hidden files shown). */
ipcMain.handle("pick-ssh-key", async (event, defaultPath?: string) => {
  const trimmed = defaultPath?.trim().replace(/^~(?=$|[\\/])/, homedir());
  const sshDir = join(homedir(), ".ssh");
  const start =
    trimmed && existsSync(normalize(trimmed))
      ? normalize(trimmed)
      : existsSync(sshDir)
        ? sshDir
        : homedir();
  const options: Electron.OpenDialogOptions = {
    properties: ["openFile", "showHiddenFiles"],
    defaultPath: start,
  };
  const parent = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } =
    parent && !parent.isDestroyed()
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
  return canceled ? null : (filePaths[0] ?? null);
});

/** Probe the profile's full SSH route without a TTY (Profile settings → Test connection). */
ipcMain.handle("ssh-test-connection", (_event, remote: unknown) =>
  testSshConnection(remote, join(app.getPath("userData"), "ssh")),
);

/** Which local ssh client a remote profile would use (null = none installed). */
ipcMain.handle("ssh-client-status", () => {
  const path = resolveSshExecutable();
  return { found: Boolean(path), path };
});

ipcMain.handle("pty-attach", (_event, sessionId: string, opts?: { includeBuffer?: boolean }) => {
  const alive = PTY_SESSIONS.has(sessionId);
  const meta = PTY_META.get(sessionId);
  const includeBuffer = opts?.includeBuffer !== false;
  // Full-buffer attach already contains any coalesced pending tail — drop it
  // so the coalesce timer cannot re-deliver the same chunk to onPtyData.
  // endSeq still covers that tail so the renderer can skip an in-flight copy.
  const endSeq = ptyDataEndSeq(PTY_DATA_STATE, sessionId);
  if (shouldDropPendingOnBufferAttach(includeBuffer)) {
    dropPtyDataPending(PTY_DATA_STATE, sessionId);
    // The attach payload already contains this tail. If an exit broadcast
    // was waiting on the drain, release it now.
    runPtyDataAfter(sessionId);
  }
  return {
    success: true,
    alive,
    endSeq,
    buffer: includeBuffer ? readPtyOutput(sessionId) : "",
    pid: meta?.pid ?? null,
    shell: meta?.shell ?? null,
    cols: meta?.cols ?? null,
    rows: meta?.rows ?? null,
    exitCode: meta?.exitCode ?? null,
    phoneSized: meta?.phoneSized === true,
  };
});

ipcMain.handle("pty-get-output-buffer", (_event, sessionId: string) => ({
  buffer: readPtyOutput(sessionId),
}));

function sanitizeExportBasename(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (trimmed || "terminal").slice(0, 80);
}

ipcMain.handle("pty-export-output", async (_event, sessionId: string, defaultName?: string) => {
  try {
    const buffer = readPtyOutput(sessionId);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const base = sanitizeExportBasename(defaultName ?? sessionId);
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: "Export terminal output",
      defaultPath: `${base}-${stamp}.log`,
      filters: [
        { name: "Log file", extensions: ["log"] },
        { name: "Text file", extensions: ["txt"] },
      ],
    });
    if (canceled || !filePath) return { success: false, canceled: true as const };
    writeFileSync(filePath, buffer, "utf8");
    return { success: true, path: filePath };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle(
  "pty-search-output",
  (
    _event,
    sessionId: string,
    query: string | null | undefined,
    opts?: {
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      maxMatches?: number;
      contextChars?: number;
    },
  ) => {
    const buffer = readPtyOutput(sessionId);
    return searchPtyOutput(buffer, query ?? "", opts ?? {});
  },
);

const PTY_SEARCH_MAX_SESSIONS = 400;

/** Search the in-memory output records of the sessions the renderer names. */
ipcMain.handle(
  "pty-search-outputs",
  (
    _event,
    sessionIds: unknown,
    query: unknown,
    opts?: {
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      maxMatches?: number;
      contextChars?: number;
    },
  ) => {
    const ids: string[] = [];
    const seen = new Set<string>();
    if (Array.isArray(sessionIds)) {
      for (const id of sessionIds) {
        if (typeof id !== "string" || id.length === 0 || id.length > 200 || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
        if (ids.length >= PTY_SEARCH_MAX_SESSIONS) break;
      }
    }
    const q = typeof query === "string" ? query : "";
    return searchPtySessions(
      ids.map((sessionId) => ({ sessionId, buffer: readPtyOutput(sessionId) })),
      q,
      opts ?? {},
    );
  },
);

ipcMain.handle("pty-get-log-path", async (_event, sessionId: string) => {
  await flushPtyLogNow(sessionId);
  return { path: join(ptyLogDir(), `${sessionId}.log`) };
});

/** Dead session write/resize must not silently no-op — re-emit exit so the UI can stop accepting input. */
function notifyPtySessionGone(sessionId: string): void {
  const meta = PTY_META.get(sessionId);
  if (meta && meta.exitCode == null) meta.exitCode = -1;
  broadcastPtyExit(sessionId, -1);
  broadcastPtyMeta(sessionId);
}

function ptySessionGoneResult(sessionId: string): { success: false; error: string } {
  notifyPtySessionGone(sessionId);
  return { success: false, error: "PTY session is not alive" };
}

function markPtySessionDead(sessionId: string, exitCode: number) {
  finishTaskRun(sessionId, exitCode, "exited");
  PTY_SESSIONS.delete(sessionId);
  retainPtyBufferOnExit(sessionId);
  const meta = PTY_META.get(sessionId);
  if (meta && meta.exitCode == null) meta.exitCode = exitCode;
  broadcastPtyExit(sessionId, exitCode);
  broadcastPtyMeta(sessionId);
}

/** Renderer keeps the native caption buttons in step with the in-app title bar colors. */
ipcMain.on(
  "set-title-bar-overlay",
  (e, opts: { color?: unknown; symbolColor?: unknown } | undefined) => {
    if (process.platform === "darwin") return;
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return;
    const color = typeof opts?.color === "string" ? opts.color : undefined;
    const symbolColor = typeof opts?.symbolColor === "string" ? opts.symbolColor : undefined;
    if (!color && !symbolColor) return;
    try {
      win.setTitleBarOverlay({ color, symbolColor, height: MAIN_TITLE_BAR_HEIGHT });
    } catch {
      /* window was created without an overlay */
    }
  },
);

ipcMain.on("pty-write", (e, sessionId: string, data: string) => {
  // A popped-out pane takes input only from its pop-out window.
  if (!canControlPty(sessionId, e.sender.id)) return;
  const proc = PTY_SESSIONS.get(sessionId);
  if (!proc) {
    notifyPtySessionGone(sessionId);
    return;
  }
  try {
    proc.write(data);
  } catch {
    markPtySessionDead(sessionId, -1);
  }
});

ipcMain.handle("pty-resize", (e, sessionId: string, cols: number, rows: number) => {
  // Ignore (but report success — failure marks the pane dead) resizes from a
  // window that no longer owns the session, e.g. the origin of a popped-out pane.
  if (!canControlPty(sessionId, e.sender.id)) return { success: true as const };
  const proc = PTY_SESSIONS.get(sessionId);
  if (!proc) return ptySessionGoneResult(sessionId);
  try {
    proc.resize(cols, rows);
    resizeTaskRun(sessionId, cols, rows);
    const meta = PTY_META.get(sessionId);
    if (meta) {
      meta.cols = cols;
      meta.rows = rows;
      meta.phoneSized = false;
      broadcastPtyMeta(sessionId);
    }
    return { success: true as const };
  } catch (err: unknown) {
    markPtySessionDead(sessionId, -1);
    return { success: false as const, error: (err as Error).message || "PTY resize failed" };
  }
});

/**
 * Input from a paired phone. It skips `canControlPty`: that gate is keyed by
 * window, and the remote server has already checked the device and that the
 * session is one a desktop window declared.
 */
function remotePtyWrite(sessionId: string, data: string): boolean {
  const proc = PTY_SESSIONS.get(sessionId);
  if (!proc) return false;
  try {
    proc.write(data);
    return true;
  } catch {
    markPtySessionDead(sessionId, -1);
    return false;
  }
}

function remotePtyResize(
  sessionId: string,
  cols: number,
  rows: number,
  phoneSized: boolean,
): boolean {
  const proc = PTY_SESSIONS.get(sessionId);
  if (!proc) return false;
  try {
    proc.resize(cols, rows);
    resizeTaskRun(sessionId, cols, rows);
    const meta = PTY_META.get(sessionId);
    if (meta) {
      meta.cols = cols;
      meta.rows = rows;
      meta.phoneSized = phoneSized;
      broadcastPtyMeta(sessionId);
    }
    return true;
  } catch {
    markPtySessionDead(sessionId, -1);
    return false;
  }
}

function remotePtyMeta(sessionId: string) {
  const meta = PTY_META.get(sessionId);
  if (!meta) return null;
  return {
    cols: meta.cols,
    rows: meta.rows,
    alive: PTY_SESSIONS.has(sessionId),
    exitCode: meta.exitCode,
    commandRunning: meta.osc133.running,
  };
}

/** OSC 133 command state for live sessions (seeds a fresh renderer-side tracker). */
ipcMain.handle("pty-command-states", (_event, sessionIds: unknown) => {
  const out: Record<string, boolean | null> = {};
  if (!Array.isArray(sessionIds)) return out;
  for (const id of sessionIds) {
    if (typeof id !== "string" || !PTY_SESSIONS.has(id)) continue;
    const meta = PTY_META.get(id);
    if (meta) out[id] = meta.osc133.running;
  }
  return out;
});

/**
 * Stop listening to these sessions and end their processes. Nothing of them is reported
 * afterwards (late output, node-pty's exit): the caller has to tell the windows.
 */
function endPtyProcesses(sessionIds: string[]): void {
  const procs: import("node-pty").IPty[] = [];
  for (const sessionId of sessionIds) {
    stopCodexSessionWatch(sessionId);
    const handle = PTY_HANDLES.get(sessionId);
    if (!handle) continue;
    const listed = PTY_SESSIONS.has(sessionId);
    PTY_HANDLES.delete(sessionId);
    PTY_SESSIONS.delete(sessionId);
    for (const listener of handle.listeners) listener.dispose();
    // On Windows a failed write or resize means the console is gone already.
    if (listed || process.platform !== "win32") procs.push(handle.proc);
  }
  if (process.platform !== "win32") {
    ptyReaper.end(procs);
    return;
  }
  for (const proc of procs) {
    try {
      proc.kill();
    } catch {
      /* already dead */
    }
  }
}

function killPtySession(sessionId: string): void {
  finishTaskRun(sessionId, -1, "closed");
  endPtyProcesses([sessionId]);
  clearPtyBuffer(sessionId);
  forgetAgentSessionUsage(sessionId);
  // Keep PTY_META so the status bar can still show shell / last size / exit.
  // Emit exit here: the UI must not sit in a stale "live" gap, and node-pty's own
  // exit is no longer listened to.
  const meta = PTY_META.get(sessionId);
  if (meta && meta.exitCode == null) meta.exitCode = -1;
  broadcastPtyExit(sessionId, meta?.exitCode ?? -1);
  broadcastPtyMeta(sessionId);
}

ipcMain.on("pty-kill", (_e, sessionId: string) => {
  killPtySession(sessionId);
});

// --- Launch in Terminal ---

/** Memoized `where.exe wt` probe (blocking spawn) — answer is stable for the process. */
let hasWindowsTerminalCache: boolean | null = null;

function hasWindowsTerminal(): boolean {
  if (hasWindowsTerminalCache == null) {
    try {
      execSync("where.exe wt", { stdio: "ignore" });
      hasWindowsTerminalCache = true;
    } catch {
      hasWindowsTerminalCache = false;
    }
  }
  return hasWindowsTerminalCache;
}

ipcMain.handle(
  "launch-in-terminal",
  (_event, tool: string, terminal: string = "auto", cwd?: string, extraArgs?: string) => {
    const cmd = resolveToolLaunchCommand(tool, extraArgs);
    if (!cmd) return { success: false, error: `Unknown tool: ${tool}` };

    const isWin = process.platform === "win32";
    const cdPrefix = cwd ? (isWin ? `cd /d "${cwd}" && ` : `cd "${cwd}" && `) : "";
    const pwshCdPrefix = cwd ? `Set-Location '${cwd}'; ` : "";

    try {
      const plat = process.platform;
      if (plat === "win32") {
        const hasWt = hasWindowsTerminal();
        if (terminal === "wt" || terminal === "auto") {
          if (hasWt) {
            const wtArgs = cwd
              ? [
                  "new-tab",
                  "--startingDirectory",
                  cwd,
                  "--",
                  "pwsh.exe",
                  "-NoExit",
                  "-Command",
                  cmd,
                ]
              : ["new-tab", "--", "pwsh.exe", "-NoExit", "-Command", cmd];
            spawn("wt", wtArgs, { detached: true, stdio: "ignore" }).unref();
            return { success: true };
          }
          if (terminal === "wt")
            return { success: false, error: "Windows Terminal (wt) not found in PATH" };
          // auto: fall through to pwsh/cmd
        }
        if (terminal === "pwsh") {
          spawn(
            "cmd",
            ["/c", "start", "pwsh.exe", "-NoExit", "-Command", `${pwshCdPrefix}${cmd}`],
            { detached: true, stdio: "ignore" },
          ).unref();
        } else if (terminal === "powershell") {
          spawn(
            "cmd",
            ["/c", "start", "powershell.exe", "-NoExit", "-Command", `${pwshCdPrefix}${cmd}`],
            { detached: true, stdio: "ignore" },
          ).unref();
        } else {
          // auto fallback (wt failed) or cmd: try pwsh first, then cmd.exe
          try {
            spawn(
              "cmd",
              ["/c", "start", "pwsh.exe", "-NoExit", "-Command", `${pwshCdPrefix}${cmd}`],
              { detached: true, stdio: "ignore" },
            ).unref();
          } catch {
            spawn("cmd", ["/c", "start", "cmd", "/k", `${cdPrefix}${cmd}`], {
              detached: true,
              stdio: "ignore",
            }).unref();
          }
        }
      } else if (plat === "darwin") {
        const script = cwd ? `cd "${cwd}" && ${cmd}` : cmd;
        spawn("osascript", ["-e", `tell application "Terminal" to do script "${script}"`], {
          detached: true,
          stdio: "ignore",
        }).unref();
      } else {
        const bashCmd = `${cdPrefix}${cmd}`;
        const linuxTerms: [string, ...string[]][] = [
          ["gnome-terminal", "--", "bash", "-c", `${bashCmd}; exec bash`],
          ["xfce4-terminal", "-e", `bash -c '${bashCmd}; exec bash'`],
          ["konsole", "-e", `bash -c '${bashCmd}; exec bash'`],
          ["xterm", "-e", `bash -c '${bashCmd}; exec bash'`],
        ];
        for (const [bin, ...args] of linuxTerms) {
          try {
            spawn(bin, args, { detached: true, stdio: "ignore" }).unref();
            break;
          } catch {
            /* try next */
          }
        }
      }
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },
);

ipcMain.handle("set-default-model", async (_event, tool: string, model: string) => {
  try {
    let settingsPath: string;
    let key: string;

    if (tool === "claude") {
      settingsPath = claudeConfigDir("settings.json");
      mkdirSync(claudeConfigDir(), { recursive: true });
      key = "model";
    } else if (tool === "copilot") {
      const copilotHome = process.env["COPILOT_HOME"] ?? join(homedir(), ".copilot");
      mkdirSync(copilotHome, { recursive: true });
      settingsPath = join(copilotHome, "settings.json");
      key = "model";
    } else if (tool === "cursor" || tool === "cursor-agent" || tool === "agent") {
      const appData = process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming");
      settingsPath = join(appData, "Cursor", "User", "settings.json");
      key = "cursor.preferredModel";
    } else if (tool === "gemini") {
      settingsPath = join(homedir(), ".gemini", "settings.json");
      mkdirSync(join(homedir(), ".gemini"), { recursive: true });
      key = "model";
    } else if (tool === "codex") {
      settingsPath = codexHome("config.toml");
      key = "model";
    } else if (tool === "opencode") {
      settingsPath = opencodeConfigPath();
      mkdirSync(dirname(settingsPath), { recursive: true });
      key = "model";
    } else {
      return { success: false, error: `Unknown tool: ${tool}` };
    }

    console.log(`[set-default-model] tool=${tool} key=${key} model=${model} path=${settingsPath}`);

    const { readFileSync, existsSync } = await import("node:fs");

    if (tool === "codex") {
      if (existsSync(settingsPath)) backupFile(settingsPath);
      setCodexModel(settingsPath, model);
      const verifyText = existsSync(settingsPath) ? readFileSync(settingsPath, "utf-8") : "";
      const match = verifyText.match(/^model\s*=\s*["']?([^"'\n]+)["']?/m);
      if (match?.[1]?.trim() !== model) {
        return {
          success: false,
          error: `Write verification failed: expected "${model}", got "${match?.[1] ?? ""}"`,
        };
      }
      console.log(`[set-default-model] success: model=${model}`);
      return { success: true };
    }

    // Read existing settings; abort if file exists but can't be parsed (avoid data loss)
    let data: Record<string, unknown> = {};
    if (existsSync(settingsPath)) {
      const raw = readFileSync(settingsPath, "utf-8");
      data = JSON.parse(raw) as Record<string, unknown>;
    }

    data[key] = model;
    writeJson(settingsPath, data);

    // Verify the write succeeded
    const verify = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    if (verify[key] !== model) {
      return {
        success: false,
        error: `Write verification failed: expected "${model}", got "${String(verify[key])}"`,
      };
    }

    console.log(`[set-default-model] success: ${key}=${model}`);
    return { success: true };
  } catch (err: unknown) {
    console.error("[set-default-model] error:", err);
    return { success: false, error: (err as Error).message };
  }
});

// --- Workspace Manager ---

ipcMain.handle("ws-get-tree", () => getWorkspaceTree());

ipcMain.handle("ws-workspace-create", (_e, name: string, rootPath?: string) => {
  try {
    const ws = getWorkspaceContext().workspaceService.create(name, rootPath);
    return { success: true, workspace: ws };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("ws-group-create", (_e, workspace: string, group: string) => {
  try {
    const g = getWorkspaceContext().groupService.create(workspace, group);
    return { success: true, group: g };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle(
  "ws-session-create",
  async (
    _e,
    workspace: string,
    group: string,
    name: string,
    opts?: { cwd?: string; tool?: string },
  ) => {
    try {
      const s = await getWorkspaceContext().sessionService.create(workspace, group, name, opts);
      return { success: true, session: s };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },
);

ipcMain.handle("ws-session-stop", (_e, workspace: string, group: string, name: string) => {
  try {
    const s = getWorkspaceContext().sessionService.stop(workspace, group, name);
    return { success: true, session: s };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("ws-group-layout-get", (_e, workspaceId: string, groupId: string) => {
  try {
    const snapshot = getGroupLayout(workspaceId, groupId);
    return { success: true, snapshot };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

/**
 * A backup was imported and the app is about to relaunch. The windows still show the
 * old profiles, so nothing they save may reach the restored database.
 */
let backupImported = false;
const BACKUP_IMPORTED_ERROR = "A backup was imported; restart the app to continue";

ipcMain.handle(
  "ws-group-layout-save",
  (_e, workspaceId: string, groupId: string, snapshot: GroupLayoutSnapshot) => {
    if (backupImported) return { success: false, error: BACKUP_IMPORTED_ERROR };
    try {
      const saved = saveGroupLayout(workspaceId, groupId, snapshot);
      return { success: true, snapshot: saved };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },
);

ipcMain.handle("ws-group-layout-set-active", (_e, workspaceId: string, groupId: string) => {
  if (backupImported) return { success: false, error: BACKUP_IMPORTED_ERROR };
  try {
    setLastActiveGroup(workspaceId, groupId);
    refreshTrayMenu();
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("profile-get-tree", () => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the preload still exposes profileGetTree
    return { success: true, tree: getProfileTree() };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("profile-group-get-forest", () => {
  try {
    return { success: true, forest: getProfileForest() };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("get-onboarding-completed", () => {
  try {
    return { success: true, completed: getOnboardingCompleted() };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message, completed: false };
  }
});

ipcMain.handle("set-onboarding-completed", () => {
  try {
    setOnboardingCompleted();
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("profile-group-create", (_e, name: string) => {
  try {
    const group = createProfileGroup(name);
    refreshTrayMenu();
    return { success: true, group };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("profile-group-update", (_e, idOrName: string, newName: string) => {
  try {
    const group = updateProfileGroup(idOrName, newName);
    refreshTrayMenu();
    return { success: true, group };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("profile-group-delete", (_e, idOrName: string) => {
  try {
    deleteProfileGroup(idOrName);
    refreshTrayMenu();
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("profile-group-reorder", (_e, orderedGroupIds: string[]) => {
  try {
    const groups = reorderProfileGroups(orderedGroupIds);
    refreshTrayMenu();
    return { success: true, groups };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle(
  "profile-create",
  (
    _e,
    name: string,
    input?: {
      groupId?: string;
      groupName?: string;
      defaultCwd?: string;
      defaultTool?: string;
      accentColor?: string | null;
      remote?: import("ai-shelf").ProfileRemoteConfig | null;
      broadcastInput?: boolean;
      copyFromProfileId?: string;
    },
  ) => {
    try {
      const profile = createProfile(name, input);
      refreshTrayMenu();
      return { success: true, profile };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },
);

ipcMain.handle(
  "profile-update",
  (
    _e,
    profileId: string,
    patch: {
      name?: string;
      defaultCwd?: string;
      defaultTool?: string;
      broadcastInput?: boolean;
      accentColor?: string | null;
      remote?: import("ai-shelf").ProfileRemoteConfig | null;
      savedCommands?: { id: string; name: string; command: string; broadcast?: boolean }[];
      groupId?: string;
    },
  ) => {
    try {
      const profile = updateProfile(profileId, patch);
      refreshTrayMenu();
      return { success: true, profile };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },
);

ipcMain.handle(
  "profile-set-saved-commands",
  (
    _e,
    profileId: string,
    savedCommands: { id: string; name: string; command: string; broadcast?: boolean }[],
  ) => {
    try {
      const profile = setProfileSavedCommands(profileId, savedCommands);
      refreshTrayMenu();
      return { success: true, profile };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },
);

ipcMain.handle("profile-delete", (_e, profileId: string) => {
  try {
    deleteProfile(profileId);
    refreshTrayMenu();
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("profile-reorder", (_e, groupIdOrName: string, orderedProfileIds: string[]) => {
  try {
    const forest = reorderProfiles(groupIdOrName, orderedProfileIds);
    refreshTrayMenu();
    return { success: true, forest };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("export-backup", async (_event, localStorage: Record<string, string>) => {
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: "Export AI Shelf backup",
      defaultPath: `ai-shelf-backup-${stamp}.aishelf`,
      filters: [
        { name: "AI Shelf Backup (ZIP)", extensions: ["aishelf", "zip"] },
        { name: "JSON Backup", extensions: ["json"] },
      ],
    });
    if (canceled || !filePath) return { success: false, canceled: true as const };

    const appVersion = app.getVersion();
    if (filePath.toLowerCase().endsWith(".json")) {
      const payload = createJsonBackup(appVersion, localStorage);
      writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf-8");
    } else {
      const zipBytes = createZipBackup(appVersion, localStorage);
      writeFileSync(filePath, Buffer.from(zipBytes));
    }
    return { success: true, path: filePath };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("import-backup", async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: "Import AI Shelf backup",
      properties: ["openFile"],
      filters: [{ name: "AI Shelf Backup", extensions: ["aishelf", "zip", "json"] }],
    });
    if (canceled || !filePaths[0]) return { success: false, canceled: true as const };

    const manifest = applyBackup(readFileSync(filePaths[0]));
    backupImported = true;
    return {
      success: true,
      localStorage: manifest.localStorage,
      exportedAt: manifest.exportedAt,
      appVersion: manifest.appVersion,
    };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

// --- Config snapshots (MCP / .claude.json / skills) ---

function inventoryForSnapshot(): Promise<ProviderEntry[]> {
  return inventory.load();
}

ipcMain.handle("config-snapshot-list", () => {
  try {
    return { success: true, snapshots: listConfigSnapshots() };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message, snapshots: [] };
  }
});

ipcMain.handle("config-snapshot-create", async (_event, label: string | null | undefined) => {
  try {
    const entries = await inventoryForSnapshot();
    const manifest = createConfigSnapshot(entries, label ?? "", app.getVersion());
    return { success: true, snapshot: manifest };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("config-snapshot-restore", (_event, id: string) => {
  try {
    const manifest = restoreConfigSnapshot(id);
    return { success: true, snapshot: manifest };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("config-snapshot-delete", (_event, id: string) => {
  try {
    deleteConfigSnapshot(id);
    return { success: true };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("config-snapshot-diff", (_event, idA: string, idB: string) => {
  try {
    const diff = diffConfigSnapshots(idA, idB);
    return { success: true, diff };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("config-snapshot-export", async (_event, id: string) => {
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: "Export config snapshot",
      defaultPath: `ai-shelf-config-${stamp}.${CONFIG_SNAPSHOT_BUNDLE_EXT}`,
      filters: [
        { name: "AI Shelf Config Snapshot", extensions: [CONFIG_SNAPSHOT_BUNDLE_EXT, "zip"] },
      ],
    });
    if (canceled || !filePath) return { success: false, canceled: true as const };

    writeFileSync(filePath, exportConfigSnapshotBundle(id));
    return { success: true, path: filePath };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("config-snapshot-import", async (_event, label?: string) => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: "Import config snapshot",
      properties: ["openFile"],
      filters: [
        {
          name: "AI Shelf Config Snapshot",
          extensions: [CONFIG_SNAPSHOT_BUNDLE_EXT, "zip"],
        },
      ],
    });
    if (canceled || !filePaths[0]) return { success: false, canceled: true as const };

    const manifest = importConfigSnapshotBundle(
      readFileSync(filePaths[0]),
      label ?? "",
      app.getVersion(),
    );
    return { success: true, snapshot: manifest };
  } catch (err: unknown) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("relaunch-app", () => {
  app.relaunch();
  // Go through the normal quit flow (layout flush, PTY teardown, scheduler/server
  // shutdown) — app.exit() would skip before-quit / will-quit entirely.
  app.quit();
  return { ok: true };
});

ipcMain.handle("set-system-tray-enabled", (_event, enabled: unknown) => {
  const on = enabled === true;
  writeSystemTrayEnabledToDisk(on);
  applySystemTrayEnabled(on, getTrayDeps());
  return { ok: true, systemTrayEnabled: on };
});

ipcMain.handle("get-system-tray-enabled", () => ({
  systemTrayEnabled: isSystemTrayEnabled(),
}));

ipcMain.handle("set-pty-buffer-max-chars", (_event, chars: unknown) => {
  setPtyBufferMaxChars(clampPtyBufferMaxChars(chars));
  return { ok: true, terminalPtyBufferChars: ptyBufferMaxChars };
});

ipcMain.handle("get-pty-buffer-max-chars", () => ({
  terminalPtyBufferChars: ptyBufferMaxChars,
}));

ipcMain.handle(
  "show-pane-agent-notification",
  (
    _event,
    payload:
      | { title?: string; body?: string; paneId?: string; silent?: boolean }
      | null
      | undefined,
  ) => {
    const title = typeof payload?.title === "string" ? payload.title : "AI Shelf";
    const body = typeof payload?.body === "string" ? payload.body : "";
    return showPaneAgentNotification(
      { title, body, paneId: payload?.paneId, silent: payload?.silent },
      getTrayDeps(),
    );
  },
);

ipcMain.handle("set-tray-pane-attention", (_event, count: unknown) => {
  const n =
    typeof count === "number" && Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
  syncTrayPaneAttention(n, getTrayDeps());
  return { ok: true, count: n };
});

ipcMain.handle("tasks-list", () => listTasks());

ipcMain.handle("tasks-save", (_event, input: unknown) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "invalid-input" };
  }
  const raw = input as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const task: TaskInput = {
    id: text(raw.id),
    name: text(raw.name) ?? "",
    prompt: text(raw.prompt) ?? "",
    description: text(raw.description),
    profileId: text(raw.profileId),
    tool: text(raw.tool),
    optimizePrompt: text(raw.optimizePrompt),
  };
  return saveTask(task);
});

ipcMain.handle("tasks-delete", (_event, id: unknown) => {
  if (typeof id !== "string" || !id.trim()) return { ok: false, error: "invalid-id" };
  const res = deleteTask(id.trim());
  if (res.ok) clearTaskRuns(id.trim());
  return res;
});

ipcMain.handle("tasks-runs-list", (_event, taskId: unknown) =>
  typeof taskId === "string" ? listTaskRuns(taskId) : [],
);

ipcMain.handle("tasks-runs-latest", () => latestTaskRuns());

ipcMain.handle("tasks-run-output", (_event, taskId: unknown, runId: unknown) =>
  typeof taskId === "string" && typeof runId === "string" ? readTaskRunOutput(taskId, runId) : null,
);

ipcMain.handle("tasks-run-delete", (_event, taskId: unknown, runId: unknown) =>
  typeof taskId === "string" && typeof runId === "string"
    ? deleteTaskRun(taskId, runId)
    : { ok: false, error: "invalid-id" },
);

ipcMain.handle("tasks-runs-clear", (_event, taskId: unknown) =>
  typeof taskId === "string" ? clearTaskRuns(taskId) : { ok: false, error: "invalid-id" },
);

ipcMain.handle("tasks-open-dir", () => {
  const dir = getTasksDir();
  mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});

async function startApp(): Promise<void> {
  if (!gotSingleInstanceLock) return;
  await startRendererServer(RENDERER_DIR);

  // Apply close-to-tray preference before bindMinimizeToTray runs inside createWindow.
  // Tray icon uses a minimal menu first; profile forest (SQLite) loads on the next tick.
  const trayEnabled = readSystemTrayEnabledFromDisk();
  setMinimizeToTrayEnabled(trayEnabled);

  setupAppMenu();
  // Before the first window: its settings and terminal list talk to these handlers.
  remoteAccess = initRemoteAccess({
    staticRoot: REMOTE_WEB_DIR,
    isAppPage,
    pty: {
      meta: remotePtyMeta,
      snapshot: (sessionId) => {
        const meta = remotePtyMeta(sessionId);
        if (!meta) return null;
        // Same tick for both reads, and the pending tail stays for desktop windows.
        return {
          ...meta,
          buffer: readPtyOutput(sessionId),
          endSeq: ptyDataEndSeq(PTY_DATA_STATE, sessionId),
        };
      },
      write: remotePtyWrite,
      resize: remotePtyResize,
    },
  });
  createWindow();
  initDisplayWatcher();
  initSystemResume({ wakePtys: wakePtySessions });

  if (trayEnabled) {
    applySystemTrayEnabled(true, getTrayDeps(), { skipForestMenu: true });
  }
  setImmediate(() => {
    applySystemTrayEnabled(trayEnabled, getTrayDeps());
  });

  initAppUpdater(() => mainWindow);
  scheduleStartupUpdateCheck();
  initHealthMonitor(
    () => mainWindow,
    () => inventory.load(),
  );
  initPtyLogGc();
  initTaskService();
  initTaskRunStore();
  onAppUpdateCheckSettled(() => onAppUpdateStateChanged());
}

app
  .whenReady()
  .then(startApp)
  .catch((err: unknown) => {
    console.error("[main] startup failed:", err);
  });

/** Longest wait on quit for closed terminals; the windows are gone by then. */
const QUIT_PTY_GRACE_MS = 1_000;
/** An update may have started the new version already, which gives up if this one still runs. */
const UPDATE_PTY_GRACE_MS = 250;
let quitWaitsForPtys = false;

app.on("will-quit", (e) => {
  // Here and not in before-quit: with the windows closed, nobody sees the wait and no
  // renderer can react to it.
  if (quitWaitsForPtys || ptyReaper.busy()) {
    e.preventDefault();
    if (quitWaitsForPtys) return;
    quitWaitsForPtys = true;
    const updating = getAppUpdateState().status === "installing";
    void ptyReaper.drain(updating ? UPDATE_PTY_GRACE_MS : QUIT_PTY_GRACE_MS).finally(() => {
      quitWaitsForPtys = false;
      app.quit();
    });
    return;
  }
  void remoteAccess?.stop();
  stopRendererServer();
});

// Kill all active PTY sessions before the app exits
let profileLayoutFlushDone = false;
let profileLayoutFlushInProgress = false;

function isTerminalRendererWindow(win: BrowserWindow): boolean {
  if (win.webContents.isDestroyed()) return false;
  const url = win.webContents.getURL();
  // View windows hold no layout of their own (their panes live in the origin window's).
  return !url.includes("#settings") && !url.includes("#popout");
}

function flushProfileLayoutsFromRenderer(): Promise<void> {
  const wins = BrowserWindow.getAllWindows().filter(isTerminalRendererWindow);
  if (wins.length === 0) return Promise.resolve();

  return new Promise((resolve) => {
    const pending = new Set(wins.map((w) => w.webContents.id));
    const timeout = setTimeout(() => {
      ipcMain.removeListener("profile-layout-flush-done", onDone);
      resolve();
    }, 3000);

    const onDone = (e: Electron.IpcMainEvent) => {
      pending.delete(e.sender.id);
      if (pending.size === 0) {
        clearTimeout(timeout);
        ipcMain.removeListener("profile-layout-flush-done", onDone);
        resolve();
      }
    };

    ipcMain.on("profile-layout-flush-done", onDone);
    for (const win of wins) {
      if (win.webContents.isDestroyed()) {
        pending.delete(win.webContents.id);
        continue;
      }
      win.webContents.send("profile-layout-flush");
    }
    if (pending.size === 0) {
      clearTimeout(timeout);
      ipcMain.removeListener("profile-layout-flush-done", onDone);
      resolve();
    }
  });
}

function tearDownOnQuit(): void {
  setAppQuitting(true);
  interruptAllTaskRuns();
  endPtyProcesses([...PTY_HANDLES.keys()]);
  ptyTeardowns += 1;
  closeWorkspaceContext();
}

app.on("before-quit", (e) => {
  if (profileLayoutFlushDone || backupImported) {
    tearDownOnQuit();
    return;
  }
  if (profileLayoutFlushInProgress) {
    e.preventDefault();
    return;
  }
  e.preventDefault();
  profileLayoutFlushInProgress = true;
  void flushProfileLayoutsFromRenderer().finally(() => {
    profileLayoutFlushInProgress = false;
    profileLayoutFlushDone = true;
    app.quit();
  });
});

app.on("window-all-closed", () => {
  if (isSystemTrayEnabled()) {
    // Keep running in the tray so PTY sessions stay alive when windows are hidden.
    return;
  }
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (!gotSingleInstanceLock) return;
  if (mainWindow === null) createWindow();
});
