import {
  Fragment,
  Suspense,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  memo,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronLeft,
  Monitor,
  Terminal,
  FolderOpen,
  Hand,
  LayoutGrid,
  RotateCcw,
  SquareTerminal,
} from "lucide-react";
import { TITLE_BAR_TERMINAL_SLOT_ID } from "./TitleBarBrand";
import { WarmTypingDots } from "./WarmTypingDots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  PaneViewDecl,
  PaneViewIntent,
  ProfileForest,
  ProviderEntry,
  ProfileInfo,
  ProfileRemoteConfig,
  RunTaskRequest,
  RunTaskResult,
  TaskRunStart,
} from "../types";
import { installPlatform } from "../utils/install-platform";
import { resolveProfileShell } from "../utils/profile-shell";
import { isRemotePaneCwd } from "../utils/remote-ssh";
import { ToolLogo } from "./ToolLogo";
import { EmptyState } from "./EmptyState";
import { toolLabel } from "../utils";
import { AuthBadge } from "./Badge";
import { EmbeddedTerminal } from "./EmbeddedTerminal";
import { TerminalHostSlot, useTerminalHostNodes } from "./TerminalHostSlot";
import { selectKeptTerminals } from "../terminal/terminal-keep-alive";
import { TerminalStatusBar } from "./TerminalStatusBar";
import { Sidebar } from "./Sidebar";

const SettingsWindowApp = lazyView(
  () => import("../SettingsWindowApp"),
  (m) => m.SettingsWindowApp,
);
import { BusyPaneCloseDialog } from "./BusyPaneCloseDialog";
import { GitWorktreeDialog } from "./GitWorktreeDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { ProfileCreateDialog } from "./ProfileCreateDialog";
import { ProfileGroupNameDialog } from "./ProfileGroupNameDialog";
import { ProfileSettingsDialog, type ProfileSettingsPatch } from "./ProfileSettingsDialog";
import { SplitPaneLayout, type PanePopOutSize, type PanePopOutTrigger } from "./SplitPaneLayout";
import { ResizeDivider } from "./ResizeDivider";
import {
  useProfileWorkspace,
  type ProfileWorkspaceViewHooks,
  type SpawnPaneOptions,
} from "../hooks/useProfileWorkspace";
import {
  usePaneAgentAwareness,
  type BackgroundAgentNotice,
  type BackgroundAgentOptions,
  type BackgroundAgentPane,
} from "../hooks/usePaneAgentAwareness";
import {
  buildRemoteTerminals,
  locateRemoteTerminal,
  remoteWorkspaceOf,
  withRemotePreviews,
  type RemoteTerminalProfile,
} from "../terminal/remote-terminals";
import {
  buildRemoteLaunchOptions,
  resolveRemoteCreateRequest,
} from "../terminal/remote-launch-options";
import { remotePreviewFeed } from "../terminal/remote-preview-feed";
import {
  enqueuePaneNotice,
  strongestAttention,
} from "../../shared/background-agent-attention.js";
import { BackgroundAgentToasts, type BackgroundAgentToast } from "./BackgroundAgentToasts";
import { AttentionInbox, type AttentionInboxViewItem } from "./AttentionInbox";
import { nextAttentionPaneId, sortAttentionInbox } from "../../shared/attention-inbox.js";
import {
  isPaneAgentBusy,
  strongestPaneAgentStatus,
  type PaneAgentStatus,
} from "../../shared/pane-agent-state.js";
import { usePaneShortcuts } from "../hooks/usePaneShortcuts";
import { useTerminalNotifications } from "../hooks/useTerminalNotifications";
import { CommandHistoryPanel, type SaveCommandResult } from "./CommandHistoryPanel";
import { OutputSearchDialog } from "./OutputSearchDialog";
import {
  collectOutputSearchTargets,
  type OutputSearchProfilePanes,
} from "../terminal/output-search-catalog";
import {
  ConversationHistoryDialog,
  type ConversationResumeOutcome,
} from "./ConversationHistoryDialog";
import { WeekSheetDialog } from "./WeekSheetDialog";
import type { ConversationSummary } from "../../shared/conversation-history.js";
import type {
  RemoteAccessState,
  RemoteCloseTerminalReply,
  RemoteCloseTerminalRefusal,
  RemoteCloseTerminalRequest,
  RemoteCreateTerminalReply,
  RemoteCreateTerminalRefusal,
  RemoteCreateTerminalRequest,
  RemoteTerminalInfo,
} from "../../shared/remote-protocol";
import { savedCommandNameFor } from "../terminal/command-history";
import {
  copySplitRatios,
  equalizeAllSplits,
  equalizeRunAtSplit,
  findPaneInDirection,
  resizePaneInDirection,
  swapPaneLeaves,
} from "../terminal/split-tree";
import { useProfileQuickSwitch } from "../hooks/useProfileQuickSwitch";
import { useSlideDirection } from "../hooks/useSlideDirection";
import { useTerminalFocusMru } from "../hooks/useTerminalFocusMru";
import { preferredVisibleGroupId } from "../terminal/visible-group";
import { shouldIgnoreShortcutForIme } from "../terminal/ime-keys";
import { getActiveKeybindings } from "../shortcuts/active-keybindings";
import { openShortcutCheatsheet } from "../shortcuts/open-shortcuts";
import { registerSettingsOpener } from "../open-settings";
import { clearTerminalSession, pasteToTerminalSession } from "../terminal/terminal-session-actions";
import { matchShortcut, resolveKeybindings } from "../shortcuts/keybindings";
import { shortcutKeys } from "../shortcuts/shortcut-registry";
import { applyLayoutPreset, isLayoutPreset, type LayoutPreset } from "../terminal/layout-presets";
import { LayoutPresetMenu } from "./LayoutPresetMenu";
import { PaneHandoffDialog, type HandoffPane } from "./PaneHandoffDialog";
import {
  collectPanes,
  findPane,
  mapPanesInTree,
  removePaneFromTree,
  movePaneInTree,
  updateSplitRatio,
  type LayoutNode,
  type PaneInfo,
  type SplitDirection,
} from "../terminal/split-tree";
import {
  normalizePaneTitle,
  paneDisplayLabel,
  paneDisplayLabels,
  paneToolLabel,
} from "../utils/pane-label";
import { PROFILES_CHANGED_EVENT } from "../utils/profile-events";
import { collectTaskPanes, keepTaskLink } from "../tasks/task-utils";
import { slideClassName } from "../utils/workspace-slide";
import { hitPaneDropZone } from "../terminal/pane-drop-zone";
import {
  displayLayoutWithoutPoppedOut,
  focusAfterPopOut,
  withoutPoppedOut,
  splitNextToPane,
} from "../terminal/popout-panes";
import {
  addPaneToView,
  deserializeViews,
  findViewOfPane,
  hiddenPaneIds,
  newViewId,
  placePaneInView,
  removePaneFromViews,
  resolveViews,
  serializeViews,
  viewPaneIds,
  type PaneView,
} from "../terminal/pane-views";
import type { PaneDropZone } from "../terminal/pane-drop-zone";
import {
  commitSpawnedPane,
  insertSpawnedPane,
  respawnPaneInHost,
} from "../terminal/pane-spawn-commit";
import { deleteThenDiscard } from "../terminal/profile-delete";
import { RestoreFailedPane } from "./RestoreFailedPane";
import { ViewErrorBoundary } from "./ErrorBoundaries";
import { lazyView } from "../utils/lazy-view";
import {
  closedPaneEntry,
  countClosedPanes,
  peekClosedPane,
  pushClosedPane,
  reinsertClosedPane,
  remapClosedPaneAnchor,
  removeClosedPane,
  type ClosedPaneEntry,
  type ClosedPaneStacks,
} from "../terminal/closed-panes";
import {
  hasProfilePaneDrag,
  readProfilePaneDrag,
  shouldShowSavedTerminalPreview,
  visiblePanes,
  withProfilePaneCount,
} from "../terminal/profile-pane-display";
import { parseProfileCacheKey } from "../terminal/background-profile-panes";
import { applyAppTheme, useAppThemeRevision } from "../app-theme";
import {
  profileAccentMarkerStyle,
  profileTopBarBadgeStyle,
  profileTopBarLabelStyle,
} from "../utils/profile-colors";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  getAppBg,
  isAppThemeTerminalBg,
  bumpDirHistory,
  loadSettings,
  saveSettings,
  subscribeSettingsChanges,
  type ChatSettings,
} from "../chat-settings";
import { unfocusedPaneDimOpacity } from "../terminal/pane-dim";
import { resolveToolLaunchExtraArgs } from "../../tool-launch.js";
import { agentSessionSupported } from "../../shared/agent-session-resume.js";
import {
  PLAIN_SHELL_TOOL_ID,
  isPlainShellTool,
  profileToolChoices,
  profileToolLabel,
  resolveEmbeddedPtyShell,
  resolveInstalledLaunchTool,
  resolveLaunchTool,
  toolIdsFromInventory,
} from "../utils/available-tools";
import { moveBesideId } from "../utils/reorder-by-id";
import { useLocale } from "../i18n/LocaleProvider";
import { zoomFontSize } from "../terminal/font-zoom";
import { effectiveMaximizedPaneId, toggleMaximizedPaneId } from "../terminal/split-tree";
import type { Command } from "./CommandPalette";
import { useTerminalCommands } from "../hooks/useTerminalCommands";
import {
  SIDEBAR_EASE,
  SIDEBAR_GUTTER_WIDTH,
  SIDEBAR_MOTION_MS,
  SIDEBAR_RAIL_WIDTH,
} from "../sidebar-collapse";

/** Opens a pane in the task's profile and types the prompt into the agent (Tasks mode). */
export type TaskRunner = (request: RunTaskRequest) => Promise<RunTaskResult>;

const SIDEBAR_WIDTH_KEY = "ai-inventory-sidebar-width";
const SIDEBAR_COLLAPSED_KEY = "ai-inventory-sidebar-collapsed";
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 440;

function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    const n = raw ? Number(raw) : 268;
    if (!Number.isFinite(n)) return 268;
    return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, n));
  } catch {
    return 268;
  }
}

function loadSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

const TOOL_DESCRIPTIONS: Record<string, string> = {
  claude: "Anthropic coding agent — context-rich, file-aware sessions",
  copilot: "GitHub Copilot CLI — explain, suggest and chat",
  cursor: "Cursor agent — AI pair programmer for your workspace",
  codex: "OpenAI Codex CLI — read, edit, and run code locally",
  gemini: "Google Gemini CLI — large-context terminal coding agent",
  aider: "Aider — git-aware pair programming with diff edits",
  opencode: "OpenCode — multi-provider terminal coding agent",
};

/** Ignore model-enrichment churn when deciding if terminal chrome needs a re-render. */
function inventoryTerminalFingerprint(data: ProviderEntry[]): string {
  return data.map((e) => `${e.tool}:${e.available ? 1 : 0}`).join("|");
}

function profileKeyOf(profile: { workspaceId: string; id: string }): string {
  return `${profile.workspaceId}:${profile.id}`;
}

function toHandoffPane(
  pane: PaneInfo,
  label: string,
  agentStatus: HandoffPane["agentStatus"],
): HandoffPane {
  return {
    id: pane.id,
    sessionId: pane.sessionId,
    tool: pane.tool,
    cwd: pane.cwd,
    ...(pane.agentSessionId ? { agentSessionId: pane.agentSessionId } : {}),
    label,
    agentStatus,
  };
}

/** Main and chat windows restore the same profile independently — keep their views apart. */
function viewStoreKey(profileKey: string): string {
  const route = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  return `${route === "chat" ? "chat" : "main"}|${profileKey}`;
}

function ChatTabInner({
  data,
  active = true,
  inventoryScanning = false,
  onRegisterCommands,
  onRequestTerminalMode,
  onRegisterTaskRunner,
  onTaskPanesChange,
  onFillTaskPrompt,
}: {
  data: ProviderEntry[];
  active?: boolean;
  inventoryScanning?: boolean;
  onRegisterCommands?: (commands: Command[]) => void;
  onRequestTerminalMode?: () => void;
  onRegisterTaskRunner?: (runner: TaskRunner | null) => void;
  /** Ids of the tasks that have a live terminal (in any loaded profile). */
  onTaskPanesChange?: (taskIds: string[]) => void;
  /**
   * Drop a handoff into a task draft and show Tasks. The editor opens; the task
   * is not saved or started.
   */
  onFillTaskPrompt?: (taskId: string | null, prompt: string) => void;
}) {
  const { t } = useLocale();
  const [layout, setLayout] = useState<LayoutNode | null>(null);
  const layoutRef = useRef<LayoutNode | null>(null);
  layoutRef.current = layout;
  const respawningPaneIdsRef = useRef(new Set<string>());
  const [focusedPaneId, setFocusedPaneId] = useState<string | null>(null);
  const [settings, setSettings] = useState<ChatSettings>(loadSettings);
  const [broadcastInput, setBroadcastInput] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  const [addingTerminal, setAddingTerminal] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(loadSidebarCollapsed);
  /** Settings replace the terminal column; closing mounts the same panes again. */
  const [terminalSettingsOpen, setTerminalSettingsOpen] = useState(false);
  useEffect(() => {
    registerSettingsOpener(() => setTerminalSettingsOpen(true));
    return () => registerSettingsOpener(null);
  }, []);
  // Main window: the top bar lives in the app title bar. Chat / pop-out windows
  // have no slot, so they keep it as a row above the panes.
  const [titleBarSlot, setTitleBarSlot] = useState<HTMLElement | null>(() =>
    document.getElementById(TITLE_BAR_TERMINAL_SLOT_ID),
  );
  useLayoutEffect(() => {
    setTitleBarSlot(document.getElementById(TITLE_BAR_TERMINAL_SLOT_ID));
  }, []);
  const [sidebarContentCollapsed, setSidebarContentCollapsed] = useState(loadSidebarCollapsed);
  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  sidebarCollapsedRef.current = sidebarCollapsed;
  const [sidebarMotionEpoch, setSidebarMotionEpoch] = useState(0);
  const [sidebarForest, setSidebarForest] = useState<ProfileForest | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  /** Pane whose "still busy, close?" question is open; its profile may leave the screen meanwhile. */
  const [busyClose, setBusyClose] = useState<{ profileKey: string | null; paneId: string } | null>(
    null,
  );
  const [handoffPaneId, setHandoffPaneId] = useState<string | null>(null);
  /**
   * Extra view windows of this window's profiles. Their panes stay in the profile
   * layout (saved / restored / counted there) and are only hidden from this display.
   */
  const [views, setViewsState] = useState<PaneView[]>([]);
  const viewsRef = useRef(views);
  const setViews = useCallback((next: PaneView[] | ((prev: PaneView[]) => PaneView[])) => {
    const value = typeof next === "function" ? next(viewsRef.current) : next;
    viewsRef.current = value;
    setViewsState(value);
  }, []);
  /**
   * Recently closed panes per profile (Ctrl+Shift+T "reopen closed pane"), in memory only.
   * The ref is read in close / reopen handlers so a re-render never double-records.
   */
  const [closedPanes, setClosedPanesState] = useState<ClosedPaneStacks>({});
  const closedPanesRef = useRef(closedPanes);
  const setClosedPanes = useCallback((fn: (prev: ClosedPaneStacks) => ClosedPaneStacks) => {
    const next = fn(closedPanesRef.current);
    if (next === closedPanesRef.current) return;
    closedPanesRef.current = next;
    setClosedPanesState(next);
  }, []);
  /** Set once the reopen handler exists (it is defined further down, with the view code). */
  const reopenClosedPaneRef = useRef<() => void>(() => {});
  const reopenInFlightRef = useRef(false);
  const [commandHistoryOpen, setCommandHistoryOpen] = useState(false);
  const [outputSearchOpen, setOutputSearchOpen] = useState(false);
  const [conversationHistoryOpen, setConversationHistoryOpen] = useState(false);
  const [weekSheetGroupId, setWeekSheetGroupId] = useState<string | null>(null);
  /** Pane the "new pane in a git worktree" dialog splits from. */
  const [worktreePaneId, setWorktreePaneId] = useState<string | null>(null);
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [pendingDeleteProfile, setPendingDeleteProfile] = useState<ProfileInfo | null>(null);
  const [createProfileOpen, setCreateProfileOpen] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [renameGroupOpen, setRenameGroupOpen] = useState(false);
  const [settingsProfileId, setSettingsProfileId] = useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [displayDropActive, setDisplayDropActive] = useState(false);
  const [profileSidebarDrag, setProfileSidebarDrag] = useState(false);
  const [windowFocused, setWindowFocused] = useState(() => document.hasFocus());
  useAppThemeRevision();
  const initialRestoreDoneRef = useRef(false);
  const restoreInFlightRef = useRef(false);
  /** Synchronous mirror of per-group last profile (avoids stale sidebarForest on fast switches). */
  const lastActiveByGroupRef = useRef<Record<string, string>>({});

  const panes = layout ? collectPanes(layout) : [];
  const paneLabels = useMemo(
    () => paneDisplayLabels(layout ? collectPanes(layout) : []),
    [layout],
  );
  const focusedPane = focusedPaneId ? (panes.find((p) => p.id === focusedPaneId) ?? null) : null;

  useEffect(() => {
    const onFocus = () => setWindowFocused(true);
    const onBlur = () => setWindowFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const keymap = useMemo(
    () => resolveKeybindings(settings.keybindings),
    [settings.keybindings],
  );
  const paneShortcutLabels = useMemo(
    () => ({
      focusNext: shortcutKeys("focusNext", keymap),
      splitRight: shortcutKeys("splitHorizontal", keymap),
      splitDown: shortcutKeys("splitVertical", keymap),
      commandPalette: shortcutKeys("commandPalette", keymap),
      toggleMaximize: shortcutKeys("toggleMaximizePane", keymap),
      reopenClosed: shortcutKeys("reopenClosedPane", keymap),
    }),
    [keymap],
  );
  const useAppThemeBg = isAppThemeTerminalBg(settings.terminalBg);
  const bg = useAppThemeBg ? getAppBg() : settings.terminalBg;
  const terminalFontFamily = settings.terminalFontFamily;
  const terminalFontSize = settings.terminalFontSize;
  const terminalScrollback = settings.terminalScrollback;
  const availableTools = useMemo(() => toolIdsFromInventory(data), [data]);

  const spawnPane = useCallback(async (
    tool: string,
    cwd: string,
    target: ProfileRemoteConfig | null,
    opts?: SpawnPaneOptions,
  ): Promise<PaneInfo | null> => {
    const extraArgs = resolveToolLaunchExtraArgs(settings.toolLaunchArgs, tool);
    const remote = target?.kind === "ssh" ? target : null;
    // A WSL profile overrides the global shell; its panes are otherwise local ones.
    const { shell, wslDistro } = resolveProfileShell(
      target,
      resolveEmbeddedPtyShell(settings.preferredShell, settings.externalTerminal, tool),
      settings.wslDistro,
      installPlatform(),
    );
    // A remote pane's cwd (`host:dir`) is meaningless locally, and vice versa.
    const localCwd = remote || isRemotePaneCwd(cwd) ? "" : cwd;
    // Conversation resume reads the local transcript store, so remote panes skip it.
    const agentSession =
      !remote &&
      (settings.terminalResumeAgentSessions || opts?.forceAgentSession) &&
      agentSessionSupported(tool)
        ? { resumeId: opts?.resumeAgentSessionId }
        : undefined;
    const initialInput = opts?.initialInput?.trim()
      ? { initialInput: opts.initialInput, ...(opts.taskRun ? { taskRun: opts.taskRun } : {}) }
      : {};
    const spawnOptions = remote
      ? { remote, ...initialInput }
      : shell === "wsl" || agentSession || opts?.initialInput
        ? {
            ...(shell === "wsl" ? { wslDistro } : {}),
            ...(agentSession ? { agentSession } : {}),
            ...initialInput,
          }
        : undefined;
    const result = await window.api.ptySpawn(
      tool,
      localCwd || undefined,
      extraArgs,
      shell,
      spawnOptions,
    );
    if (!result.success || !result.sessionId) {
      const msg = result.error ?? "unknown error";
      console.error("[pty-spawn]", tool, msg);
      setTerminalError(
        result.code === "SSH_NOT_FOUND"
          ? t("chat.err.sshNotFound")
          : t("chat.err.startFailed", { tool, msg }),
      );
      return null;
    }
    setTerminalError(null);
    return {
      id: result.sessionId,
      tool,
      sessionId: result.sessionId,
      cwd: result.cwd || cwd || "",
      ...(result.agentSessionId ? { agentSessionId: result.agentSessionId } : {}),
    };
  }, [
    settings.externalTerminal,
    settings.preferredShell,
    settings.terminalResumeAgentSessions,
    settings.toolLaunchArgs,
    settings.wslDistro,
    t,
  ]);

  const spawnPaneResilient = useCallback(
    async (
      tool: string,
      cwd: string,
      remote: ProfileRemoteConfig | null,
      opts?: SpawnPaneOptions,
    ): Promise<PaneInfo | null> => {
      // Fallbacks stay on the same target: a remote profile retries over ssh, never locally.
      const order = [tool, ...(tool !== "shell" ? ["shell"] : [])];
      for (const t of order) {
        // The saved conversation id belongs to the agent tool, never the shell fallback.
        const pane = await spawnPane(t, cwd, remote, t === tool ? opts : undefined);
        if (pane) return pane;
      }
      return spawnPane("shell", cwd, remote);
    },
    [spawnPane],
  );

  // Views are saved per machine with the profile layout and reopened when the profile restores.
  const viewHooks = useMemo<ProfileWorkspaceViewHooks>(
    () => ({
      onPersist: (profile, tree) => {
        const key = profileKeyOf(profile);
        void window.api.paneViewStoreSave(
          viewStoreKey(key),
          serializeViews(
            viewsRef.current.filter((v) => v.profileKey === key),
            tree,
          ),
        );
      },
      prepareRestoredViews: async (profile, slotPanes) => {
        const key = profileKeyOf(profile);
        const saved = await window.api.paneViewStoreGet(viewStoreKey(key));
        const restored = deserializeViews(saved, slotPanes, key);
        return () => setViews((prev) => [...prev.filter((v) => v.profileKey !== key), ...restored]);
      },
    }),
    [setViews],
  );

  const {
    activeProfile,
    backgroundProfilePanes,
    liveProfilePanes,
    hasLiveCachedPanes,
    restoring,
    isRestoring,
    migrationDone,
    activateProfile,
    getActiveProfile,
    paneSpawnHost,
    restoreLastProfile,
    discardProfileSessions,
    syncActiveProfile,
    remapProfileWorkspace,
    getProfileDefaultCwd,
    getProfilePanes,
    getProfileFocusedPaneId,
    isPaneLive,
    canAddPane,
    maxPanes,
    minimizedPaneIds,
    displayLayout,
    isPaneMinimized,
    focusPaneInDisplay,
    placePaneInDisplay,
    minimizePane,
    unminimizePanes,
    forgetMinimizedPane,
    persistCurrentProfile,
    flushPersistCurrentProfile,
    closePaneInStashedProfile,
    getProfileLayoutByKey,
    insertPaneInStashedProfile,
    renamePaneInStashedProfile,
  } = useProfileWorkspace(
    layout,
    setLayout,
    focusedPaneId,
    setFocusedPaneId,
    spawnPaneResilient,
    settings.workingDir,
    broadcastInput,
    viewHooks,
    respawningPaneIdsRef,
  );
  const activeProfileKey = activeProfile ? profileKeyOf(activeProfile) : null;
  const activeProfileKeyRef = useRef(activeProfileKey);
  activeProfileKeyRef.current = activeProfileKey;
  /** Active-profile panes living in a view window (hidden here). */
  const poppedOutPaneIds = useMemo(
    () => hiddenPaneIds(views, activeProfileKey),
    [views, activeProfileKey],
  );
  /** Panes on screen in this window (view panes take input only from their own window). */
  const dockedPanes = useMemo(
    () => withoutPoppedOut(panes, poppedOutPaneIds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, poppedOutPaneIds],
  );

  /** Read at call time so add / restart always target the active profile's machine. */
  const activeRemoteRef = useRef<ProfileRemoteConfig | null>(null);
  activeRemoteRef.current = activeProfile?.remote ?? null;

  /** Layout drawn in this window: popped-out panes are left out. */
  const shownLayout = useMemo(
    () => displayLayoutWithoutPoppedOut(displayLayout, poppedOutPaneIds, focusedPaneId),
    [displayLayout, poppedOutPaneIds, focusedPaneId],
  );

  /*
   * Kept terminals: every pane's xterm renders from one fixed spot (portaled into
   * a per-session host node) and the layout only moves that node around. Switching
   * profile or the displayed pane then re-shows a live terminal instead of
   * rebuilding xterm + WebGL and replaying the whole PTY backlog.
   */
  const terminalHosts = useTerminalHostNodes();
  const shownSessionIds = useMemo(
    () => new Set(shownLayout ? collectPanes(shownLayout).map((p) => p.sessionId) : []),
    [shownLayout],
  );
  /** Panes in any view window — that window owns their xterm. */
  const viewWindowPaneIds = useMemo(() => new Set(views.flatMap(viewPaneIds)), [views]);
  const terminalLastShownRef = useRef(new Map<string, number>());
  const terminalShowTickRef = useRef(0);
  const keptTerminalPanes = useMemo(() => {
    const selection = selectKeptTerminals({
      livePanes: [...(layout ? collectPanes(layout) : []), ...liveProfilePanes],
      shownSessionIds,
      excludedPaneIds: viewWindowPaneIds,
      lastShown: terminalLastShownRef.current,
      tick: ++terminalShowTickRef.current,
    });
    terminalLastShownRef.current = selection.lastShown;
    return selection.panes;
  }, [layout, liveProfilePanes, shownSessionIds, viewWindowPaneIds]);
  useEffect(() => {
    terminalHosts.prune(new Set(keptTerminalPanes.map((p) => p.sessionId)));
  }, [keptTerminalPanes, terminalHosts]);

  /**
   * Maximized pane — view state only, never written to the layout. It lapses on
   * its own when the pane closes, is minimized, or another pane takes focus.
   */
  const [maximizedPaneId, setMaximizedPaneId] = useState<string | null>(null);
  const shownMaximizedPaneId = effectiveMaximizedPaneId(
    shownLayout,
    maximizedPaneId,
    focusedPaneId,
  );
  useEffect(() => {
    // Drop a lapsed maximize so refocusing that pane later does not re-maximize it.
    if (maximizedPaneId && !shownMaximizedPaneId) setMaximizedPaneId(null);
  }, [maximizedPaneId, shownMaximizedPaneId]);
  const toggleMaximizePane = useCallback(
    (paneId: string) => {
      setMaximizedPaneId((prev) => toggleMaximizedPaneId(shownLayout, prev, paneId));
    },
    [shownLayout],
  );
  /** Panes on screen here (minimized / popped-out excluded) — layout presets need two. */
  const shownPaneCount = useMemo(() => collectPanes(shownLayout).length, [shownLayout]);
  /**
   * Rearrange the panes on screen into a preset. Built on the full layout so
   * minimized / popped-out panes stay in the tree (in a strip the display drops).
   */
  const applyLayoutPresetToShown = useCallback(
    (preset: LayoutPreset) => {
      if (!shownLayout) return;
      const shownIds = new Set(collectPanes(shownLayout).map((p) => p.id));
      if (shownIds.size < 2) return;
      // A maximized pane would hide the new arrangement.
      setMaximizedPaneId(null);
      setLayout((prev) => {
        if (!prev) return prev;
        const hiddenPaneIds = new Set(
          collectPanes(prev)
            .map((p) => p.id)
            .filter((id) => !shownIds.has(id)),
        );
        return applyLayoutPreset(prev, preset, { hiddenPaneIds, focusedPaneId });
      });
    },
    [shownLayout, focusedPaneId],
  );
  /** Stable entry for the command palette (its command list should not rebuild on every focus change). */
  const applyLayoutPresetRef = useRef(applyLayoutPresetToShown);
  applyLayoutPresetRef.current = applyLayoutPresetToShown;

  /** Live panes of non-active profiles, labelled for notifications. */
  const backgroundAgentPanes = useMemo<BackgroundAgentPane[]>(() => {
    if (backgroundProfilePanes.length === 0) return [];
    const names = new Map<string, string>();
    for (const g of sidebarForest?.groups ?? []) {
      for (const p of g.profiles) names.set(p.id, p.name);
    }
    return backgroundProfilePanes.map((b) => ({
      pane: b.pane,
      profileId: b.profileId,
      profileName: names.get(b.profileId) ?? b.profileId,
    }));
  }, [backgroundProfilePanes, sidebarForest]);
  const backgroundAgentPanesRef = useRef(backgroundAgentPanes);
  backgroundAgentPanesRef.current = backgroundAgentPanes;

  /** Live terminal per task, across the active profile and the stashed ones. */
  const taskPanes = useMemo(
    () =>
      collectTaskPanes([
        { profileId: activeProfile?.id ?? "", panes: layout ? collectPanes(layout) : [] },
        ...backgroundProfilePanes.map((b) => ({ profileId: b.profileId, panes: [b.pane] })),
      ]),
    [activeProfile?.id, layout, backgroundProfilePanes],
  );
  const taskPanesRef = useRef(taskPanes);
  const taskRunInFlightRef = useRef(false);
  taskPanesRef.current = taskPanes;
  // Task ids are file-safe (no spaces), so a space-joined key is a stable change signal.
  const taskPaneIdsKey = [...taskPanes.keys()].sort().join(" ");
  useEffect(() => {
    onTaskPanesChange?.(taskPaneIdsKey ? taskPaneIdsKey.split(" ") : []);
  }, [taskPaneIdsKey, onTaskPanesChange]);

  const [backgroundToasts, setBackgroundToasts] = useState<BackgroundAgentToast[]>([]);
  const backgroundToastSeqRef = useRef(0);
  const handleBackgroundNotice = useCallback((notice: BackgroundAgentNotice) => {
    const id = ++backgroundToastSeqRef.current;
    setBackgroundToasts((prev) => enqueuePaneNotice(prev, { ...notice, id }));
  }, []);
  const dismissBackgroundToast = useCallback((id: number) => {
    setBackgroundToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);
  const backgroundAgentOptions = useMemo<BackgroundAgentOptions>(
    () => ({ panes: backgroundAgentPanes, onNotice: handleBackgroundNotice }),
    [backgroundAgentPanes, handleBackgroundNotice],
  );

  const {
    paneAgentStates,
    recordPaneAgentInput,
    backgroundAttention,
    backgroundPaneAttention,
    attentionInbox,
    markPaneSeen,
  } = usePaneAgentAwareness(
    panes,
    focusedPaneId,
    settings,
    t,
    windowFocused,
    backgroundAgentOptions,
    active,
  );

  const handoffTargets = useMemo(() => {
    if (!layout) return [];
    return withoutPoppedOut(visiblePanes(layout, minimizedPaneIds), poppedOutPaneIds)
      .filter((pane) => !pane.restoreFailed)
      .map((pane) =>
        toHandoffPane(pane, paneLabels[pane.id] ?? paneDisplayLabel(pane), paneAgentStates[pane.id]),
      );
  }, [layout, minimizedPaneIds, poppedOutPaneIds, paneLabels, paneAgentStates]);
  const handoffSource = handoffPaneId
    ? (handoffTargets.find((pane) => pane.id === handoffPaneId) ?? null)
    : null;

  /** Attention inbox rows, resolved to the pane's current label and profile. */
  const attentionInboxItems = useMemo<AttentionInboxViewItem[]>(() => {
    const items: AttentionInboxViewItem[] = [];
    for (const item of sortAttentionInbox(attentionInbox)) {
      const local = panes.find((p) => p.id === item.paneId);
      if (local) {
        items.push({
          ...item,
          paneLabel: paneDisplayLabel(local),
          profileName: activeProfile?.name ?? null,
        });
        continue;
      }
      const bg = backgroundAgentPanes.find((b) => b.pane.id === item.paneId);
      if (bg) {
        items.push({ ...item, paneLabel: paneDisplayLabel(bg.pane), profileName: bg.profileName });
      }
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attentionInbox, layout, backgroundAgentPanes, activeProfile?.name]);
  const attentionInboxItemsRef = useRef(attentionInboxItems);
  attentionInboxItemsRef.current = attentionInboxItems;
  /** Jump to / focus a pane wherever it lives (view window, stashed profile, this layout). */
  const jumpToPaneRef = useRef((_paneId: string) => {});
  /** Attention inbox: jump to the oldest pane waiting on the user (skips the one in view). */
  const jumpNextAttention = useCallback(() => {
    const current = active && windowFocused ? focusedPaneId : null;
    const paneId = nextAttentionPaneId(attentionInboxItemsRef.current, current);
    if (paneId) jumpToPaneRef.current(paneId);
  }, [active, windowFocused, focusedPaneId]);
  const jumpNextAttentionRef = useRef(jumpNextAttention);
  jumpNextAttentionRef.current = jumpNextAttention;

  const handleTerminalNotify = useTerminalNotifications({
    panes,
    backgroundPanes: backgroundAgentPanes,
    shownSessionIds,
    focusedPaneId,
    windowFocused,
    viewActive: active,
    settings,
    t,
  });

  const updateSettings = useCallback((partial: Partial<ChatSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      saveSettings(next);
      return next;
    });
  }, []);

  const recordDirHistory = useCallback(
    (dir: string) => {
      const d = dir.trim();
      if (!d) return;
      setSettings((prev) => {
        const next = {
          ...prev,
          workingDir: d,
          dirHistory: bumpDirHistory(prev.dirHistory, d),
        };
        saveSettings(next);
        return next;
      });
    },
    [],
  );

  // Broadcast input / paste targets: docked panes only (main ignores writes to a
  // popped-out session from any window but its pop-out).
  const panesRef = useRef(dockedPanes);
  panesRef.current = dockedPanes;

  const handlePtyWrite = useCallback(
    (data: string, sessionId: string) => {
      const current = panesRef.current;
      if (broadcastInput && current.length > 1) {
        for (const p of current) {
          void window.api.ptyWrite(p.sessionId, data);
          recordPaneAgentInput(p.sessionId);
        }
      } else {
        void window.api.ptyWrite(sessionId, data);
        recordPaneAgentInput(sessionId);
      }
    },
    [broadcastInput, recordPaneAgentInput],
  );

  const broadcastActive = broadcastInput && dockedPanes.length > 1;

  const broadcastInputRef = useRef(broadcastInput);
  broadcastInputRef.current = broadcastInput;

  // Stable (refs) so memoized EmbeddedTerminals always see the live broadcast state.
  const getPasteTargets = useCallback((sessionId: string): string[] => {
    const current = panesRef.current;
    if (broadcastInputRef.current && current.length > 1) return current.map((p) => p.sessionId);
    return [sessionId];
  }, []);

  const pasteConfirm = useMemo(
    () => ({
      enabled: settings.terminalPasteConfirm,
      maxLines: settings.terminalPasteConfirmMaxLines,
      maxChars: settings.terminalPasteConfirmMaxChars,
      alwaysWhenBroadcast: settings.terminalPasteConfirmBroadcast,
    }),
    [
      settings.terminalPasteConfirm,
      settings.terminalPasteConfirmMaxLines,
      settings.terminalPasteConfirmMaxChars,
      settings.terminalPasteConfirmBroadcast,
    ],
  );

  // Palette "broadcast command" — always sends to every pane and presses Enter,
  // independent of the broadcast-input toggle (which only mirrors keystrokes).
  const broadcastCommandToPanes = useCallback((text: string) => {
    const current = panesRef.current;
    if (current.length === 0) return;
    const line = text.endsWith("\n") || text.endsWith("\r") ? text : `${text}\r`;
    for (const p of current) {
      void window.api.ptyWrite(p.sessionId, line);
      recordPaneAgentInput(p.sessionId);
    }
  }, [recordPaneAgentInput]);

  useEffect(() => {
    return subscribeSettingsChanges(() => {
      const next = loadSettings();
      setSettings(next);
      applyAppTheme(next.appTheme);
    });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      /* ignore */
    }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [sidebarCollapsed]);

  const sidebarAnimating = sidebarMotionEpoch > 0;

  const commitSidebarCollapsed = useCallback((next: boolean) => {
    if (sidebarCollapsedRef.current === next) return;
    sidebarCollapsedRef.current = next;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setSidebarMotionEpoch(0);
      setSidebarContentCollapsed(next);
    } else {
      setSidebarMotionEpoch((n) => n + 1);
      // Open the full list immediately so the growing column reveals it.
      // Closing keeps the wide list until the column has finished clipping shut.
      if (!next) setSidebarContentCollapsed(false);
    }
    setSidebarCollapsed(next);
  }, []);

  useEffect(() => {
    if (sidebarMotionEpoch === 0) return;
    const id = window.setTimeout(() => {
      setSidebarMotionEpoch(0);
      setSidebarContentCollapsed(sidebarCollapsedRef.current);
    }, SIDEBAR_MOTION_MS);
    return () => window.clearTimeout(id);
  }, [sidebarMotionEpoch]);

  const refreshSidebarForest = useCallback(async (preferredGroupId?: string | null) => {
    const r = await window.api.profileGroupGetForest();
    if (!r.success || !r.forest) return;
    // Prefer in-session activations over forest (forest refresh can lag behind activate).
    lastActiveByGroupRef.current = {
      ...(r.forest.lastActiveByGroup ?? {}),
      ...lastActiveByGroupRef.current,
    };
    const forest = r.forest;
    setSidebarForest(forest);
    setSelectedGroupId(
      preferredVisibleGroupId(forest, [
        preferredGroupId,
        activeProfile?.workspaceId,
        forest.lastActiveGroupId,
      ]),
    );
  }, [activeProfile?.workspaceId]);

  useEffect(() => {
    void refreshSidebarForest();
  }, [refreshSidebarForest, activeProfile?.id]);

  // Keep active profile paneCount / saved-terminal preview in sync locally —
  // avoid full forest IPC on every split/close.
  useEffect(() => {
    if (!activeProfile?.id) return;
    setSidebarForest((prev) => prev && withProfilePaneCount(prev, activeProfile.id, panes.length));
  }, [activeProfile?.id, panes.length]);

  useEffect(() => {
    const unsub = window.api.onSyncDataApplied(() => {
      void refreshSidebarForest();
    });
    const onProfilesChanged = () => {
      void refreshSidebarForest();
    };
    window.addEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
    return () => {
      unsub();
      window.removeEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
    };
  }, [refreshSidebarForest]);

  useEffect(() => {
    const onDragEnd = () => setProfileSidebarDrag(false);
    document.addEventListener("dragend", onDragEnd);
    return () => document.removeEventListener("dragend", onDragEnd);
  }, []);

  useEffect(() => {
    if (!terminalSettingsOpen) return;
    const el = document.activeElement;
    if (el instanceof HTMLElement && el.closest(".xterm")) el.blur();
  }, [terminalSettingsOpen]);


  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (shouldIgnoreShortcutForIme(ev)) return;
      if (!matchShortcut(ev, getActiveKeybindings(), ["toggleSidebar"])) return;

      const target = ev.target as HTMLElement | null;
      // xterm uses a hidden textarea; still allow sidebar toggle (same as pane shortcuts).
      if (target && !target.closest(".xterm")) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable ||
          target.closest("[contenteditable='true']")
        ) {
          return;
        }
      }

      ev.preventDefault();
      ev.stopImmediatePropagation();
      commitSidebarCollapsed(!sidebarCollapsedRef.current);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [commitSidebarCollapsed]);

  useEffect(() => {
    if (!migrationDone || initialRestoreDoneRef.current || restoreInFlightRef.current) return;

    let cancelled = false;
    restoreInFlightRef.current = true;
    void (async () => {
      try {
        const r = await window.api.profileGroupGetForest();
        if (cancelled || !r.success || !r.forest) return;
        const result = await restoreLastProfile(r.forest);
        if (cancelled) return;
        if (result?.cwd) updateSettings({ workingDir: result.cwd });
        if (result?.broadcastInput !== undefined) setBroadcastInput(result.broadcastInput);
      } catch (err) {
        console.error("[profile-restore]", err);
      } finally {
        restoreInFlightRef.current = false;
        if (!cancelled) initialRestoreDoneRef.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [migrationDone, restoreLastProfile, updateSettings]);

  useEffect(() => {
    const unsub = window.api.onProfileLayoutFlush(() => {
      void flushPersistCurrentProfile().finally(() => {
        window.api.sendProfileLayoutFlushDone();
      });
    });
    return unsub;
  }, [flushPersistCurrentProfile]);

  const resolveCwd = useCallback(
    (override?: string) => {
      if (override?.trim()) return override.trim();
      const fromProfile = getProfileDefaultCwd();
      if (fromProfile) return fromProfile;
      if (settings.workingDir?.trim()) return settings.workingDir.trim();
      return "";
    },
    [settings.workingDir, getProfileDefaultCwd],
  );

  const addPane = useCallback(
    async (
      tool: string,
      cwd?: string,
      splitTargetId?: string,
      direction: SplitDirection = "horizontal",
      opts?: {
        keepOthersVisible?: boolean;
        initialInput?: string;
        taskId?: string;
        /** Conversation to resume (history "Resume in new pane"); bypasses the resume setting. */
        resumeAgentSessionId?: string;
        taskRun?: TaskRunStart;
        /** Only add the pane while this profile is the open one (after awaiting a switch to it). */
        profileId?: string;
      },
    ): Promise<PaneInfo | null> => {
      if (isRestoring()) {
        setTerminalError(t("chat.err.restoringWait"));
        return null;
      }
      // From the workspace refs, not this render: callers await a profile switch first.
      const profile = getActiveProfile();
      if (opts?.profileId && profile?.id !== opts.profileId) return null;
      // Still opening: its saved panes must be in place first, or the new one replaces them.
      await paneSpawnHost(profile).settle();
      if (getActiveProfile()?.id !== profile?.id) return null;
      const paneCount = profile
        ? getProfilePanes(profile.id).length
        : collectPanes(layoutRef.current).length;
      if (paneCount >= maxPanes) {
        setTerminalError(t("chat.err.maxPanes", { max: maxPanes }));
        return null;
      }
      if (!window.api?.ptySpawn) {
        setTerminalError(t("chat.err.apiNotReady"));
        return null;
      }
      const focusedAtStart = profile ? getProfileFocusedPaneId(profile.id) : focusedPaneId;

      const spawned = await spawnPaneResilient(
        tool || "shell",
        resolveCwd(cwd),
        profile?.remote ?? null,
        opts?.initialInput || opts?.resumeAgentSessionId
          ? {
              ...(opts.initialInput
                ? { initialInput: opts.initialInput, ...(opts.taskRun ? { taskRun: opts.taskRun } : {}) }
                : {}),
              ...(opts.resumeAgentSessionId
                ? { resumeAgentSessionId: opts.resumeAgentSessionId, forceAgentSession: true }
                : {}),
            }
          : undefined,
      );
      if (!spawned) return null;
      // A shell fallback never got the prompt, so it is not the task's terminal.
      const pane =
        opts?.taskId && spawned.tool === tool ? { ...spawned, taskId: opts.taskId } : spawned;

      // The user may have switched profile meanwhile: the pane joins the one it was opened for.
      const placed = await commitSpawnedPane(
        paneSpawnHost(profile, {
          focusPaneId: pane.id,
          showPaneIds:
            opts?.keepOthersVisible && splitTargetId ? [pane.id, splitTargetId] : [pane.id],
        }),
        pane.sessionId,
        (prev) =>
          insertSpawnedPane(prev, pane, [splitTargetId, focusedAtStart], direction, maxPanes),
      );
      return placed ? pane : null;
    },
    [
      maxPanes,
      isRestoring,
      resolveCwd,
      spawnPaneResilient,
      focusedPaneId,
      getActiveProfile,
      getProfilePanes,
      getProfileFocusedPaneId,
      paneSpawnHost,
      t,
    ],
  );

  /** The current `addPane`, for callers that outlive the render they started in. */
  const addPaneRef = useRef(addPane);
  addPaneRef.current = addPane;

  /** A pane of the profile on screen, with that profile (its restart must land there). */
  const locateActivePane = useCallback(
    (paneId: string): { profile: ProfileInfo | null; pane: PaneInfo } | null => {
      const profile = getActiveProfile();
      const open = profile ? getProfilePanes(profile.id) : collectPanes(layoutRef.current);
      const pane = open.find((p) => p.id === paneId);
      return pane ? { profile, pane } : null;
    },
    [getActiveProfile, getProfilePanes],
  );

  const respawnPaneWithCwd = useCallback(
    async (paneId: string, cwdOverride?: string): Promise<boolean> => {
      const hit = locateActivePane(paneId);
      if (!hit) return false;
      const { profile, pane: victim } = hit;
      const cwd = cwdOverride?.trim() || victim.cwd || resolveCwd();
      if (respawningPaneIdsRef.current.has(paneId)) return false;
      respawningPaneIdsRef.current.add(paneId);
      const tool = victim.tool;
      try {
        const result = await respawnPaneInHost(
          paneSpawnHost(profile, { focusPaneId: paneId }),
          victim,
          cwd,
          // Main resumes only when the transcript exists for the new cwd, else starts fresh.
          () =>
            spawnPaneResilient(tool, cwd, profile?.remote ?? null, {
              resumeAgentSessionId: victim.agentSessionId,
            }),
        );
        if (result === "failed") {
          setTerminalError((prev) => prev ?? t("chat.err.sessionDead", { tool }));
        }
        if (result !== "ok") return false;
        setTerminalError(null);
        return true;
      } finally {
        respawningPaneIdsRef.current.delete(paneId);
      }
    },
    [locateActivePane, paneSpawnHost, spawnPaneResilient, resolveCwd, t],
  );

  /**
   * Restart a pane's PTY. Agent panes resume their conversation unless
   * `newConversation` is set ("Start new conversation").
   */
  const respawnPane = useCallback(
    async (paneId: string, opts?: { newConversation?: boolean }) => {
      if (respawningPaneIdsRef.current.has(paneId)) return;
      const hit = locateActivePane(paneId);
      if (!hit) return;
      const { profile, pane: victim } = hit;
      respawningPaneIdsRef.current.add(paneId);
      const cwd = victim.cwd || resolveCwd();
      const tool = victim.tool;
      try {
        const result = await respawnPaneInHost(paneSpawnHost(profile), victim, cwd, () =>
          spawnPaneResilient(tool, cwd, profile?.remote ?? null, {
            resumeAgentSessionId: opts?.newConversation ? undefined : victim.agentSessionId,
          }),
        );
        if (result === "failed") {
          setTerminalError((prev) => prev ?? t("chat.err.sessionDead", { tool }));
        } else if (result === "ok") {
          setTerminalError(null);
        }
      } finally {
        respawningPaneIdsRef.current.delete(paneId);
      }
    },
    [locateActivePane, paneSpawnHost, spawnPaneResilient, resolveCwd, t],
  );

  const renamePane = useCallback((paneId: string, title: string) => {
    const normalized = normalizePaneTitle(title);
    setLayout((prev) =>
      prev
        ? mapPanesInTree(prev, (p) =>
            p.id === paneId ? { ...p, title: normalized } : p,
          )
        : prev,
    );
  }, []);

  /** Update pane cwd from OSC 7 without killing the session. */
  const reportPaneCwd = useCallback((sessionId: string, nextCwd: string) => {
    const cwd = nextCwd.trim();
    if (!cwd) return;
    setLayout((prev) => {
      if (!prev) return prev;
      const panes = collectPanes(prev);
      const hit = panes.find((p) => p.sessionId === sessionId);
      if (!hit || hit.cwd === cwd) return prev;
      return mapPanesInTree(prev, (p) =>
        p.sessionId === sessionId ? { ...p, cwd } : p,
      );
    });
  }, []);

  /** Live pane title from OSC 0 / 2 ("" clears); shown only while no user title is set. */
  const reportPaneTitle = useCallback((sessionId: string, nextTitle: string) => {
    const autoTitle = nextTitle.trim() || undefined;
    setLayout((prev) => {
      if (!prev) return prev;
      const hit = collectPanes(prev).find((p) => p.sessionId === sessionId);
      if (!hit || hit.autoTitle === autoTitle) return prev;
      return mapPanesInTree(prev, (p) =>
        p.sessionId === sessionId ? { ...p, autoTitle } : p,
      );
    });
  }, []);

  const changePaneCwd = useCallback(
    async (paneId: string) => {
      const layoutNow = layoutRef.current;
      const pane = layoutNow ? findPane(layoutNow, paneId) : null;
      if (!pane) return;
      const picked = await window.api.pickFolder(pane.cwd || resolveCwd() || undefined);
      if (!picked) return;
      const ok = await respawnPaneWithCwd(paneId, picked);
      if (ok) recordDirHistory(picked);
    },
    [resolveCwd, recordDirHistory, respawnPaneWithCwd],
  );

  const openFolderPane = useCallback(
    async (cwdHint?: string) => {
      if (isRestoring()) {
        setTerminalError(t("chat.err.restoringWait"));
        return;
      }
      const profile = getActiveProfile();
      if (profile ? getProfilePanes(profile.id).length >= maxPanes : !canAddPane) {
        setTerminalError(t("chat.err.maxPanes", { max: maxPanes }));
        return;
      }
      const picked = await window.api.pickFolder(cwdHint?.trim() || resolveCwd() || undefined);
      // The folder was picked for that profile; drop it if another one was opened meanwhile.
      if (!picked || getActiveProfile()?.id !== profile?.id) return;
      recordDirHistory(picked);
      const tool = resolveInstalledLaunchTool(profile?.defaultTool ?? availableTools[0], data);
      const created = await addPane(tool, picked);
      if (!created) {
        setTerminalError((prev) => prev ?? t("chat.err.cannotOpen"));
      }
    },
    [
      isRestoring,
      canAddPane,
      maxPanes,
      resolveCwd,
      recordDirHistory,
      getActiveProfile,
      getProfilePanes,
      availableTools,
      data,
      addPane,
      t,
    ],
  );

  const clearPaneScreen = useCallback(
    (paneId: string) => {
      const pane = layout ? findPane(layout, paneId) : null;
      if (!pane) return;
      clearTerminalSession(pane.sessionId);
    },
    [layout],
  );

  const performClosePane = useCallback(
    (paneId: string) => {
      if (activeProfile) forgetMinimizedPane(activeProfile.id, paneId);
      setLayout((prev) => {
        if (prev) {
          const victim = collectPanes(prev).find((p) => p.id === paneId);
          if (victim) window.api.ptyKill(victim.sessionId);
        }
        return removePaneFromTree(prev, paneId);
      });
      setFocusedPaneId((prev) => (prev === paneId ? null : prev));
    },
    [activeProfile, forgetMinimizedPane],
  );

  /** A user closing one pane: remember it for "reopen closed pane", then close it. */
  const closePaneAndRemember = useCallback(
    (paneId: string) => {
      const tree = layoutRef.current;
      const pane = tree ? findPane(tree, paneId) : null;
      const key = activeProfileKeyRef.current;
      if (pane && key) {
        setClosedPanes((prev) => pushClosedPane(prev, key, closedPaneEntry(pane, tree, null)));
      }
      performClosePane(paneId);
    },
    [performClosePane, setClosedPanes],
  );

  const closePane = useCallback(
    (paneId: string, opts?: { skipConfirm?: boolean }) => {
      if (!opts?.skipConfirm) {
        const status = paneAgentStates[paneId];
        if (status && isPaneAgentBusy(status)) {
          setBusyClose({ profileKey: activeProfileKeyRef.current, paneId });
          return;
        }
      }
      closePaneAndRemember(paneId);
    },
    [paneAgentStates, closePaneAndRemember],
  );

  const splitPane = useCallback(
    async (paneId: string, direction: SplitDirection) => {
      if (!canAddPane) return;
      const parent = layout ? collectPanes(layout).find((p) => p.id === paneId) : null;
      const tool = resolveLaunchTool(
        parent?.tool ?? availableTools[0],
        availableTools,
      );
      await addPane(tool, parent?.cwd || resolveCwd(), paneId, direction, {
        keepOthersVisible: true,
      });
    },
    [layout, availableTools, addPane, canAddPane, resolveCwd],
  );

  const openWorktreeDialog = useCallback(
    (paneId?: string) => {
      const id = paneId ?? focusedPaneId;
      const pane = id && layout ? collectPanes(layout).find((p) => p.id === id) : null;
      if (!pane?.cwd) {
        setTerminalError(t("git.worktree.err.noPane"));
        return;
      }
      // Worktrees are created with the local git; a remote (SSH) pane's repo lives elsewhere.
      if (isRemotePaneCwd(pane.cwd)) {
        setTerminalError(t("git.worktree.err.remotePane"));
        return;
      }
      if (isRestoring()) {
        setTerminalError(t("chat.err.restoringWait"));
        return;
      }
      if (!canAddPane) {
        setTerminalError(t("chat.err.maxPanes", { max: maxPanes }));
        return;
      }
      setWorktreePaneId(pane.id);
    },
    [focusedPaneId, layout, isRestoring, canAddPane, maxPanes, t],
  );

  /** Split the source pane and start the same tool in the new worktree. */
  const openWorktreePane = useCallback(
    async (path: string): Promise<string | null> => {
      const sourceId = worktreePaneId;
      const parent = sourceId && layout ? collectPanes(layout).find((p) => p.id === sourceId) : null;
      const tool = resolveLaunchTool(parent?.tool ?? availableTools[0], availableTools);
      const created = await addPane(tool, path, parent?.id, "horizontal", {
        keepOthersVisible: true,
      });
      return created ? null : t("git.worktree.err.openFailed", { path });
    },
    [worktreePaneId, layout, availableTools, addPane, t],
  );

  async function handleActivateProfile(profile: ProfileInfo) {
    lastActiveByGroupRef.current = {
      ...lastActiveByGroupRef.current,
      [profile.workspaceId]: profile.id,
    };
    setProfileBusy(true);
    setTerminalError(null);
    try {
      const r = await activateProfile(profile);
      if (r?.cwd) updateSettings({ workingDir: r.cwd });
      if (r?.broadcastInput !== undefined) setBroadcastInput(r.broadcastInput);
      return r;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTerminalError(t("chat.err.enableProfile", { msg }));
      return undefined;
    } finally {
      setProfileBusy(false);
    }
  }

  const handleActivateProfileRef = useRef(handleActivateProfile);
  handleActivateProfileRef.current = handleActivateProfile;

  useEffect(() => {
    const unsub = window.api.onTrayActivateProfile((profileId) => {
      void (async () => {
        const r = await window.api.profileGroupGetForest();
        if (!r.success || !r.forest) return;
        let profile: import("../types").ProfileInfo | undefined;
        for (const g of r.forest.groups) {
          profile = g.profiles.find((p) => p.id === profileId);
          if (profile) break;
        }
        if (profile) await handleActivateProfileRef.current(profile);
      })();
    });
    return unsub;
  }, []);

  jumpToPaneRef.current = (paneId: string) => {
    // A pane in a view window never becomes this window's focused pane, so clear it here.
    markPaneSeen(paneId);
    if (findViewOfPane(viewsRef.current, paneId)) {
      void window.api.paneViewFocus(paneId);
      return;
    }
    const bg = backgroundAgentPanesRef.current.find((b) => b.pane.id === paneId);
    if (bg) {
      void openBackgroundPaneRef.current(bg.profileId, paneId);
      return;
    }
    if (activeProfile) focusPaneInDisplay(activeProfile.id, paneId);
    else setFocusedPaneId(paneId);
  };

  useEffect(() => {
    const unsub = window.api.onPaneAgentFocus((paneId) => {
      jumpToPaneRef.current(paneId);
    });
    return unsub;
  }, []);

  async function restorePaneToDisplay(profile: ProfileInfo, paneId: string) {
    if (findViewOfPane(viewsRef.current, paneId)) {
      void window.api.paneViewFocus(paneId);
      return;
    }
    if (activeProfile?.id !== profile.id) {
      await handleActivateProfile(profile);
    }
    focusPaneInDisplay(profile.id, paneId);
  }

  async function restorePaneToDisplayById(
    profileId: string,
    paneId: string,
    opts?: { targetPaneId?: string; zone?: PaneDropZone },
  ) {
    if (findViewOfPane(viewsRef.current, paneId)) {
      void window.api.paneViewFocus(paneId);
      return;
    }
    if (activeProfile?.id !== profileId) {
      const r = await window.api.profileGroupGetForest();
      if (!r.success || !r.forest) return;
      let profile: import("../types").ProfileInfo | undefined;
      for (const g of r.forest.groups) {
        profile = g.profiles.find((p) => p.id === profileId);
        if (profile) break;
      }
      if (!profile) return;
      await handleActivateProfile(profile);
    }
    if (opts?.targetPaneId && opts.zone) {
      placePaneInDisplay(profileId, paneId, opts.targetPaneId, opts.zone);
      return;
    }
    focusPaneInDisplay(profileId, paneId);
  }

  async function placePaneBeside(
    profile: ProfileInfo,
    dragPaneId: string,
    targetPaneId: string,
    zone: PaneDropZone,
  ) {
    if (activeProfile?.id !== profile.id) {
      await handleActivateProfile(profile);
    }
    placePaneInDisplay(profile.id, dragPaneId, targetPaneId, zone);
  }

  function handleDisplayDragOver(e: React.DragEvent) {
    if (!hasProfilePaneDrag(e.dataTransfer)) return;
    // Do not stopPropagation — pane shells must receive dragover for zone targeting.
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (e.target === e.currentTarget) setDisplayDropActive(true);
  }

  function handleDisplayDrop(e: React.DragEvent) {
    if (!hasProfilePaneDrag(e.dataTransfer)) return;
    if (e.target !== e.currentTarget) return;
    const payload = readProfilePaneDrag(e.dataTransfer);
    if (!payload) return;
    e.preventDefault();
    setDisplayDropActive(false);

    const visible =
      layout && activeProfile?.id === payload.profileId
        ? visiblePanes(layout, minimizedPaneIds)
        : [];
    const anchor = visible.find((p) => p.id !== payload.paneId);

    if (anchor && visible.length >= 1) {
      const rect = e.currentTarget.getBoundingClientRect();
      let zone = hitPaneDropZone(e.clientX, e.clientY, rect);
      if (zone === "swap") zone = "right";
      void restorePaneToDisplayById(payload.profileId, payload.paneId, {
        targetPaneId: anchor.id,
        zone,
      });
      return;
    }

    void restorePaneToDisplayById(payload.profileId, payload.paneId);
  }

  async function handleNewTerminal(profile: ProfileInfo) {
    if (addingTerminal || profileBusy || isRestoring()) return;
    setAddingTerminal(true);
    setTerminalError(null);
    try {
      let opened: { cwd: string } | undefined;
      if (getActiveProfile()?.id !== profile.id) {
        opened = await handleActivateProfile(profile);
        // It failed (shown already), or the user moved on to another profile.
        if (getActiveProfile()?.id !== profile.id) return;
      }
      const cwd = profile.defaultCwd?.trim() || getProfileDefaultCwd() || opened?.cwd;
      const created = await addPane(
        resolveInstalledLaunchTool(profile.defaultTool, data),
        cwd || undefined,
        undefined,
        "horizontal",
        { profileId: profile.id },
      );
      if (!created) {
        setTerminalError((prev) => prev ?? t("chat.err.cannotOpen"));
      }
    } catch (err) {
      setTerminalError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingTerminal(false);
    }
  }

  const handleNewTerminalRef = useRef(handleNewTerminal);
  handleNewTerminalRef.current = handleNewTerminal;

  /**
   * Conversation history "Resume in new pane": focus the pane that already holds the
   * conversation, else open a pane in its cwd that resumes it through the same
   * agent-session path restored panes use.
   */
  async function resumeConversation(session: ConversationSummary): Promise<ConversationResumeOutcome> {
    if (addingTerminal || profileBusy || isRestoring()) return "busy";
    if (!session.cwd) return "failed";
    // Two panes writing the same transcript would corrupt it — reuse the open one.
    for (const profile of allProfiles) {
      const open = getProfilePanes(profile.id).find((p) => p.agentSessionId === session.sessionId);
      if (open) {
        onRequestTerminalMode?.();
        await restorePaneToDisplayById(profile.id, open.id);
        return "focused";
      }
    }
    const local = panes.find((p) => p.agentSessionId === session.sessionId);
    if (local) {
      onRequestTerminalMode?.();
      setFocusedPaneId(local.id);
      return "focused";
    }
    // The transcript lives on this machine; a remote (SSH) profile cannot resume it.
    if (activeRemoteRef.current) return "remote";
    onRequestTerminalMode?.();
    setAddingTerminal(true);
    setTerminalError(null);
    try {
      const created = await addPane(session.tool, session.cwd, undefined, "horizontal", {
        resumeAgentSessionId: session.sessionId,
      });
      if (!created) return "failed";
      // Main starts a fresh conversation when it cannot resume (WSL shell, launch flags
      // that pick a conversation, transcript not found) — say so instead of hiding it.
      return created.agentSessionId === session.sessionId ? "ok" : "not-resumed";
    } catch {
      return "failed";
    } finally {
      setAddingTerminal(false);
    }
  }

  /**
   * Tasks: activate the task's profile (by id, or by name for hand-written files), open a
   * pane with its agent tool, and have main type the prompt in once the agent is ready.
   */
  async function runTask(request: RunTaskRequest): Promise<RunTaskResult> {
    // Synchronous guard: state flags lag a render, so a double click could start two runs.
    if (taskRunInFlightRef.current) return { ok: false, reason: "busy" };
    taskRunInFlightRef.current = true;
    try {
      return await startOrShowTask(request);
    } finally {
      taskRunInFlightRef.current = false;
    }
  }

  async function startOrShowTask({
    taskId,
    taskName,
    prompt,
    variables,
    profileId,
    tool,
  }: RunTaskRequest): Promise<RunTaskResult> {
    if (addingTerminal || profileBusy || isRestoring()) return { ok: false, reason: "busy" };
    const id = taskId?.trim() || undefined;
    // One terminal per task: show the one it already has instead of running it again.
    const existing = id ? taskPanesRef.current.get(id) : undefined;
    if (existing) {
      if (existing.profileId) await restorePaneToDisplayById(existing.profileId, existing.paneId);
      else setFocusedPaneId(existing.paneId);
      return { ok: true };
    }
    let profile: ProfileInfo | null = activeProfile ?? null;
    let wanted = profileId?.trim();
    if (wanted) {
      const r = await window.api.profileGroupGetForest();
      const all = r.success && r.forest ? r.forest.groups.flatMap((g) => g.profiles) : [];
      // Tasks saved while the list still offered compatibility copies may refer to one.
      wanted = r.forest?.copySources?.[wanted] ?? wanted;
      profile = all.find((p) => p.id === wanted) ?? all.find((p) => p.name === wanted) ?? null;
      if (!profile) return { ok: false, reason: "profile-not-found" };
    }
    const launchTool = resolveInstalledLaunchTool(tool?.trim() || profile?.defaultTool, data);
    if (isPlainShellTool(launchTool)) return { ok: false, reason: "no-agent-tool" };

    setAddingTerminal(true);
    setTerminalError(null);
    try {
      let opened: { cwd: string } | undefined;
      if (profile && getActiveProfile()?.id !== profile.id) {
        opened = await handleActivateProfile(profile);
        // The user moved on to another profile while this one was opening.
        if (getActiveProfile()?.id !== profile.id) return { ok: false, reason: "busy" };
        // Opening the profile may have restored the task's terminal from its saved layout.
        const restored = id
          ? getProfilePanes(profile.id).find((p) => p.taskId === id)
          : undefined;
        if (restored) {
          focusPaneInDisplay(profile.id, restored.id);
          return { ok: true };
        }
      }
      const cwd = profile?.defaultCwd?.trim() || getProfileDefaultCwd() || opened?.cwd || undefined;
      const created = await addPane(launchTool, cwd, undefined, "horizontal", {
        initialInput: prompt,
        ...(profile ? { profileId: profile.id } : {}),
        ...(id
          ? {
              taskId: id,
              taskRun: {
                taskId: id,
                taskName: taskName?.trim() || id,
                ...(variables && Object.keys(variables).length ? { variables } : {}),
              },
            }
          : {}),
      });
      return created ? { ok: true } : { ok: false, reason: "spawn-failed" };
    } catch (err) {
      setTerminalError(err instanceof Error ? err.message : String(err));
      return { ok: false, reason: "spawn-failed" };
    } finally {
      setAddingTerminal(false);
    }
  }

  const runTaskRef = useRef(runTask);
  runTaskRef.current = runTask;
  useEffect(() => {
    if (!onRegisterTaskRunner) return;
    onRegisterTaskRunner((request) => runTaskRef.current(request));
    return () => onRegisterTaskRunner(null);
  }, [onRegisterTaskRunner]);

  const runSavedCommand = useCallback(
    async (profileId: string, command: string, broadcast: boolean) => {
      const profile = sidebarForest?.groups
        .flatMap((g) => g.profiles)
        .find((p) => p.id === profileId);
      if (!profile) return;

      if (activeProfile?.id !== profileId) {
        await handleActivateProfileRef.current(profile);
      }

      // Popped-out panes take input only from their own window.
      const docked = () =>
        withoutPoppedOut(
          getProfilePanes(profileId),
          hiddenPaneIds(viewsRef.current, profileKeyOf(profile)),
        ).filter((p) => !p.restoreFailed);
      let targetPanes = docked();
      if (targetPanes.length === 0) {
        await handleNewTerminalRef.current(profile);
        targetPanes = docked();
      }
      if (targetPanes.length === 0) return;

      const line = command.endsWith("\n") || command.endsWith("\r") ? command : `${command}\r`;
      if (broadcast) {
        for (const p of targetPanes) {
          void window.api.ptyWrite(p.sessionId, line);
          recordPaneAgentInput(p.sessionId);
        }
        return;
      }

      const focusId = getProfileFocusedPaneId(profileId);
      const target =
        (focusId ? targetPanes.find((p) => p.id === focusId) : null) ?? targetPanes[0];
      if (!target) return;
      void window.api.ptyWrite(target.sessionId, line);
      recordPaneAgentInput(target.sessionId);
    },
    [sidebarForest, activeProfile?.id, getProfilePanes, getProfileFocusedPaneId, recordPaneAgentInput],
  );

  async function handleToggleBroadcast(profileId: string, enabled: boolean) {
    if (activeProfile?.id === profileId) setBroadcastInput(enabled);
    await window.api.profileUpdate(profileId, { broadcastInput: enabled });
  }

  const openExternal = useCallback(
    async (tool: string): Promise<{ success: boolean; error?: string }> => {
      const extraArgs = resolveToolLaunchExtraArgs(settings.toolLaunchArgs, tool);
      return window.api.launchInTerminal(
        tool,
        settings.externalTerminal,
        resolveCwd() || undefined,
        extraArgs,
      );
    },
    [settings.toolLaunchArgs, settings.externalTerminal, resolveCwd],
  );

  /** Newest pane this window can reopen for the active profile (view windows reopen their own). */
  const nextClosedPane = useMemo(
    () => peekClosedPane(closedPanes, activeProfileKey, null, new Set(views.map((v) => v.id))),
    [closedPanes, activeProfileKey, views],
  );

  const paletteActions = useMemo(
    () => ({
      addPane: (tool: string) => {
        onRequestTerminalMode?.();
        void addPane(tool);
      },
      openExternal: (tool: string) => {
        onRequestTerminalMode?.();
        void openExternal(tool);
      },
      activateProfile: (profileId: string) => {
        onRequestTerminalMode?.();
        const profile = sidebarForest?.groups
          .flatMap((g) => g.profiles)
          .find((p) => p.id === profileId);
        if (profile) void handleActivateProfileRef.current(profile);
      },
      broadcastCommand: (text: string) => {
        onRequestTerminalMode?.();
        broadcastCommandToPanes(text);
      },
      runSavedCommand: (profileId: string, command: string, broadcast: boolean) => {
        onRequestTerminalMode?.();
        void runSavedCommand(profileId, command, broadcast);
      },
      newWorktreePane: () => {
        onRequestTerminalMode?.();
        openWorktreeDialog();
      },
      openCommandHistory: () => {
        onRequestTerminalMode?.();
        setCommandHistoryOpen(true);
      },
      openOutputSearch: () => {
        onRequestTerminalMode?.();
        setOutputSearchOpen(true);
      },
      openConversationHistory: () => {
        onRequestTerminalMode?.();
        setConversationHistoryOpen(true);
      },
      jumpNextAttention: () => {
        onRequestTerminalMode?.();
        jumpNextAttentionRef.current();
      },
      applyLayoutPreset: (preset: LayoutPreset) => {
        onRequestTerminalMode?.();
        applyLayoutPresetRef.current(preset);
      },
      reopenClosedPane: () => {
        onRequestTerminalMode?.();
        reopenClosedPaneRef.current();
      },
    }),
    [
      addPane,
      openExternal,
      sidebarForest,
      broadcastCommandToPanes,
      runSavedCommand,
      onRequestTerminalMode,
      openWorktreeDialog,
    ],
  );

  const outputSearchPanes = useMemo(() => {
    const meta = new Map<string, { name: string; group: string }>();
    for (const g of sidebarForest?.groups ?? []) {
      for (const p of g.profiles) meta.set(`${g.id}:${p.id}`, { name: p.name, group: g.name });
    }
    const profiles: OutputSearchProfilePanes[] = [];
    if (activeProfile && layout) {
      const info = meta.get(`${activeProfile.workspaceId}:${activeProfile.id}`);
      profiles.push({
        workspaceId: activeProfile.workspaceId,
        profileId: activeProfile.id,
        profileName: info?.name ?? activeProfile.name,
        groupName: info?.group ?? "",
        panes: collectPanes(layout),
      });
    }
    const grouped = new Map<string, OutputSearchProfilePanes & { panes: PaneInfo[] }>();
    for (const b of backgroundProfilePanes) {
      const key = `${b.workspaceId}:${b.profileId}`;
      let entry = grouped.get(key);
      if (!entry) {
        const info = meta.get(key);
        entry = {
          workspaceId: b.workspaceId,
          profileId: b.profileId,
          profileName: info?.name ?? b.profileId,
          groupName: info?.group ?? "",
          panes: [],
        };
        grouped.set(key, entry);
        profiles.push(entry);
      }
      entry.panes.push(b.pane);
    }
    return collectOutputSearchTargets(profiles);
  }, [activeProfile, layout, backgroundProfilePanes, sidebarForest]);

  // Skip the default Profiles mirror workspace so Ctrl+1–9 follows the sidebar.
  const paletteGroupId = preferredVisibleGroupId(sidebarForest, [
    selectedGroupId,
    activeProfile?.workspaceId,
    sidebarForest?.lastActiveGroupId,
  ]);

  const terminalCommands = useTerminalCommands(
    t,
    data,
    sidebarForest,
    activeProfile?.id ?? null,
    {
      currentGroupId: paletteGroupId,
      paneCount: panes.length,
      savedCommands: activeProfile?.savedCommands ?? [],
      attentionCount: attentionInboxItems.length,
      shownPaneCount,
      reopenClosedLabel: nextClosedPane ? paneDisplayLabel(nextClosedPane) : null,
    },
    paletteActions,
  );

  useEffect(() => {
    onRegisterCommands?.(terminalCommands);
  }, [terminalCommands, onRegisterCommands]);

  const profileLabel = activeProfile?.name ?? null;

  /** End a deleted profile's terminals; when it was open, no profile is open afterwards. */
  function handleProfileDeleted(profileId: string) {
    if (getActiveProfile()?.id === profileId) setBroadcastInput(false);
    discardProfileSessions(profileId);
    lastActiveByGroupRef.current = Object.fromEntries(
      Object.entries(lastActiveByGroupRef.current).filter(([, id]) => id !== profileId),
    );
  }

  async function deleteProfileGroup(groupId: string) {
    const r = await deleteThenDiscard({
      remove: () => window.api.profileGroupDelete(groupId),
      profileIds: () => {
        const open = getActiveProfile();
        return [
          ...allProfiles.filter((p) => p.workspaceId === groupId).map((p) => p.id),
          ...backgroundProfilePanesRef.current
            .filter((b) => b.workspaceId === groupId)
            .map((b) => b.profileId),
          ...(open?.workspaceId === groupId ? [open.id] : []),
        ];
      },
      discard: handleProfileDeleted,
    });
    if (!r.ok) setTerminalError(t("chat.err.deleteProfileGroup", { msg: r.error }));
    await refreshSidebarForest();
  }

  async function deleteProfile(profileId: string) {
    setSettingsBusy(true);
    const r = await deleteThenDiscard({
      remove: () => window.api.profileDelete(profileId),
      profileIds: () => [profileId],
      discard: handleProfileDeleted,
    });
    setSettingsBusy(false);
    // Closed on failure too: the error shows in the terminal area behind the dialog.
    setSettingsProfileId(null);
    if (!r.ok) setTerminalError(t("chat.err.deleteProfile", { msg: r.error }));
    await refreshSidebarForest();
  }

  const sidebarGroups = useMemo(
    () => (sidebarForest?.groups ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        profileCount: g.profiles.length,
        agentAttention: strongestAttention(g.profiles.map((p) => backgroundAttention[p.id]?.kind)),
      })),
    [sidebarForest, backgroundAttention],
  );
  const currentGroupId = paletteGroupId ?? "";
  const currentGroup =
    sidebarForest?.groups.find((g) => g.id === currentGroupId) ?? sidebarForest?.groups[0] ?? null;
  const profileMotion = useSlideDirection(activeProfile?.id ?? null, currentGroup?.profiles ?? NO_SLIDE_ITEMS);
  const profileStageClass = slideClassName(profileMotion.direction, "profile-stage", profileMotion.epoch);
  const profileBadgeClass = slideClassName(profileMotion.direction, "profile-slide", profileMotion.epoch);
  const allProfiles = useMemo(
    () => sidebarForest?.groups.flatMap((g) => g.profiles) ?? [],
    [sidebarForest],
  );
  /** Switch to a background profile and focus the pane (notification / toast click). */
  const openBackgroundPaneRef = useRef(async (_profileId: string, _paneId: string) => {});
  openBackgroundPaneRef.current = async (profileId: string, paneId: string) => {
    const profile = allProfiles.find((p) => p.id === profileId);
    if (!profile) return;
    await restorePaneToDisplay(profile, paneId);
  };
  const openBackgroundToast = useCallback(
    (toast: BackgroundAgentToast) => {
      dismissBackgroundToast(toast.id);
      void openBackgroundPaneRef.current(toast.profileId, toast.paneId);
    },
    [dismissBackgroundToast],
  );

  const settingsProfile = useMemo(
    () => allProfiles.find((p) => p.id === settingsProfileId) ?? null,
    [allProfiles, settingsProfileId],
  );
  const sidebarProfiles = useMemo(
    () =>
      (currentGroup?.profiles ?? []).map((p) => {
        const live = getProfilePanes(p.id);
        const liveLabels = paneDisplayLabels(live);
        const isActive = p.id === activeProfile?.id;
        const terminals =
          live.length > 0
            ? live.map((pane, idx) => ({
                id: pane.id,
                profileId: p.id,
                tool: pane.tool,
                label: liveLabels[pane.id] ?? paneDisplayLabel(pane),
                description: pane.cwd || `${paneToolLabel(pane.tool)} ${idx + 1}`,
                live: true,
                minimized: isActive ? isPaneMinimized(p.id, pane.id) : false,
                agentAttention: isActive ? null : (backgroundPaneAttention[pane.id]?.kind ?? null),
                agentStatus: paneAgentStates[pane.id] ?? null,
              }))
            : shouldShowSavedTerminalPreview(live.length, isActive)
              ? p.terminals.map((terminal, idx) => ({
                  id: `saved-${p.id}-${idx}`,
                  profileId: p.id,
                  tool: terminal.tool,
                  label: terminal.title?.trim() || `${paneToolLabel(terminal.tool)} ${idx + 1}`,
                  description: terminal.cwd,
                  live: false,
                }))
              : [];
        return {
          id: p.id,
          name: p.name,
          defaultTool: isPlainShellTool(resolveInstalledLaunchTool(p.defaultTool, data))
            ? undefined
            : p.defaultTool,
          accentColor: p.accentColor,
          terminalCount: terminals.length,
          broadcastInput: p.broadcastInput,
          savedCommands: p.savedCommands ?? [],
          terminals,
          agentAttention: isActive ? null : (backgroundAttention[p.id] ?? null),
          agentStatus: strongestPaneAgentStatus(live.map((pane) => paneAgentStates[pane.id])),
        };
      }),
    [
      paneAgentStates,
      backgroundAttention,
      backgroundPaneAttention,
      currentGroup?.profiles,
      getProfilePanes,
      activeProfile?.id,
      isPaneMinimized,
      layout,
      // getProfilePanes reads the stashed profiles from a ref.
      backgroundProfilePanes,
      minimizedPaneIds,
      data,
    ],
  );

  useProfileQuickSwitch({
    groupProfiles: currentGroup?.profiles ?? [],
    allProfiles,
    activeProfileId: activeProfile?.id ?? null,
    enabled: active && !profileBusy && !restoring && !terminalSettingsOpen,
    onActivate: (profile) => {
      void handleActivateProfileRef.current(profile);
    },
  });

  const { focusPreviousTerminal } = useTerminalFocusMru({
    activeProfile,
    focusedPaneId,
    enabled: active && !profileBusy && !restoring && !terminalSettingsOpen,
    isPaneLive: (ref) => isPaneLive(ref.workspaceId, ref.profileId, ref.paneId),
    onActivate: async (ref) => {
      // ProfileForest.groups[].id === DB workspace id === ProfileInfo.workspaceId
      setSelectedGroupId(ref.workspaceId);
      await restorePaneToDisplayById(ref.profileId, ref.paneId);
    },
  });

  usePaneShortcuts({
    panes: dockedPanes,
    focusedPaneId,
    // layout may be null on an empty workspace — Ctrl+Tab MRU must still run
    // so focus can return to a live terminal in another workspace/profile.
    enabled: active && !profileBusy && !restoring && !terminalSettingsOpen,
    onFocusPane: (paneId) => {
      if (activeProfile) focusPaneInDisplay(activeProfile.id, paneId);
      else setFocusedPaneId(paneId);
    },
    onFocusRecentTerminal: () => {
      void focusPreviousTerminal();
    },
    onClosePane: closePane,
    onClearPane: clearPaneScreen,
    onRestartPane: (id) => void respawnPane(id),
    onSplitPane: (id, dir) => void splitPane(id, dir),
    onToggleMaximizePane: toggleMaximizePane,
    onFontZoom: (direction) => {
      const next = zoomFontSize(settings.terminalFontSize, direction, DEFAULT_TERMINAL_FONT_SIZE);
      if (next !== settings.terminalFontSize) updateSettings({ terminalFontSize: next });
    },
    onOpenCommandHistory: () => setCommandHistoryOpen(true),
    onOpenOutputSearch: () => setOutputSearchOpen(true),
    // Neighbours and dividers come from the visible tree (minimized / popped-out panes excluded);
    // the change lands in `layout`, which persists like a mouse drag.
    onSwapPane: (paneId, direction) => {
      if (!shownLayout) return;
      const other = findPaneInDirection(shownLayout, paneId, direction);
      if (!other) return;
      setLayout((prev) => (prev ? swapPaneLeaves(prev, paneId, other) : prev));
    },
    onResizePane: (paneId, direction) => {
      if (!shownLayout) return;
      const next = resizePaneInDirection(shownLayout, paneId, direction);
      if (next === shownLayout) return;
      setLayout((prev) => (prev ? copySplitRatios(prev, next) : prev));
    },
    onEqualizePanes: () => {
      if (!shownLayout) return;
      const next = equalizeAllSplits(shownLayout);
      setLayout((prev) => (prev ? copySplitRatios(prev, next) : prev));
    },
    onApplyLayoutPreset: applyLayoutPresetToShown,
    onJumpNextAttention: jumpNextAttention,
    onReopenClosedPane: () => reopenClosedPaneRef.current(),
    canReopenClosedPane: nextClosedPane !== null,
  });

  // --- Profile view windows -------------------------------------------------
  /** Active-profile panes in view windows (listed when nothing else is on screen). */
  const poppedOutShown = useMemo(
    () => (poppedOutPaneIds.size === 0 ? [] : panes.filter((p) => poppedOutPaneIds.has(p.id))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, poppedOutPaneIds],
  );

  /** For view windows: a pane that could not be started has no terminal, so it stays (or returns) here. */
  const lookupProfilePane = useCallback(
    (profileKey: string, paneId: string): PaneInfo | null => {
      const pane = findPane(getProfileLayoutByKey(profileKey), paneId);
      return pane?.restoreFailed ? null : pane;
    },
    [getProfileLayoutByKey],
  );

  const profileByKey = useCallback(
    (profileKey: string): ProfileInfo | null => {
      if (activeProfile && profileKeyOf(activeProfile) === profileKey) return activeProfile;
      const i = profileKey.indexOf(":");
      const workspaceId = profileKey.slice(0, i);
      const profileId = profileKey.slice(i + 1);
      return (
        allProfiles.find((p) => p.id === profileId && p.workspaceId === workspaceId) ??
        allProfiles.find((p) => p.id === profileId) ??
        null
      );
    },
    [activeProfile, allProfiles],
  );

  // Panes closed / restarted in the profile: drop them from views (or pick up the new session).
  useEffect(() => {
    if (restoring || profileBusy) return;
    const next = resolveViews(views, lookupProfilePane);
    if (next !== views) setViews(next);
  }, [views, layout, backgroundProfilePanes, restoring, profileBusy, lookupProfilePane, setViews]);

  // Keep the per-machine view store in step with every view change (any profile).
  // Deduped per key: focus / re-resolve churn must not rewrite the file.
  const savedViewKeysRef = useRef(new Set<string>());
  const lastSavedViewsRef = useRef(new Map<string, string>());
  useEffect(() => {
    const keys = new Set([...savedViewKeysRef.current, ...views.map((v) => v.profileKey)]);
    for (const key of keys) {
      const tree = getProfileLayoutByKey(key);
      if (!tree) continue;
      const saved = serializeViews(
        views.filter((v) => v.profileKey === key),
        tree,
      );
      const json = JSON.stringify(saved);
      if (lastSavedViewsRef.current.get(key) === json) continue;
      lastSavedViewsRef.current.set(key, json);
      void window.api.paneViewStoreSave(viewStoreKey(key), saved);
    }
    savedViewKeysRef.current = new Set(views.map((v) => v.profileKey));
  }, [views, getProfileLayoutByKey]);

  // A pane moved into a view must not stay focused here.
  useEffect(() => {
    if (!focusedPaneId || !poppedOutPaneIds.has(focusedPaneId)) return;
    const hidden = new Set([...minimizedPaneIds, ...poppedOutPaneIds]);
    setFocusedPaneId(focusAfterPopOut(layoutRef.current, hidden, focusedPaneId, focusedPaneId));
  }, [focusedPaneId, poppedOutPaneIds, minimizedPaneIds]);

  // Tell main which terminals are open here, so a paired phone can list and attach to them.
  const lastRemoteSyncRef = useRef("");
  /** What was last declared, without previews; the preview feed re-sends it. */
  const remoteTerminalsRef = useRef<RemoteTerminalInfo[] | null>(null);
  useEffect(() => {
    // Mid-restore or mid-switch the layout is briefly empty; declaring that would
    // tell an attached phone its terminal had closed.
    if (restoring || profileBusy) return;
    const profiles: RemoteTerminalProfile[] = [];
    // The workspace (profile group) each profile sits in, for the phone's switcher.
    const workspaces = sidebarForest?.groups ?? [];
    if (layout) {
      const activeKey = activeProfile ? profileKeyOf(activeProfile) : "";
      profiles.push({
        profileKey: activeKey,
        profileName: activeProfile?.name ?? "",
        ...remoteWorkspaceOf(workspaces, activeKey),
        accentColor: activeProfile?.accentColor ?? null,
        panes: collectPanes(layout),
        labels: paneLabels,
        agentStates: paneAgentStates,
      });
    }
    const background = new Map<string, RemoteTerminalProfile & { panes: PaneInfo[] }>();
    for (const entry of backgroundProfilePanes) {
      const key = `${entry.workspaceId}:${entry.profileId}`;
      let group = background.get(key);
      if (!group) {
        const profile = profileByKey(key);
        group = {
          profileKey: key,
          profileName: profile?.name ?? "",
          ...remoteWorkspaceOf(workspaces, key),
          accentColor: profile?.accentColor ?? null,
          panes: [],
        };
        background.set(key, group);
      }
      group.panes.push(entry.pane);
    }
    profiles.push(...background.values());
    const terminals = buildRemoteTerminals(profiles, paneDisplayLabels);
    const serialized = JSON.stringify(terminals);
    if (serialized === lastRemoteSyncRef.current) return;
    lastRemoteSyncRef.current = serialized;
    remoteTerminalsRef.current = terminals;
    window.api.remoteTerminalsSync(
      withRemotePreviews(terminals, (sessionId) => remotePreviewFeed.get(sessionId)),
    );
  }, [
    activeProfile,
    layout,
    paneLabels,
    paneAgentStates,
    backgroundProfilePanes,
    profileByKey,
    sidebarForest,
    restoring,
    profileBusy,
  ]);

  // Screen text for the phone's terminal list (it shows the last line of each): read from the xterms mounted here,
  // only while a paired device is connected, and sent outside React so typing in
  // a terminal never re-runs the effect above.
  useEffect(() => {
    const offFeed = remotePreviewFeed.subscribe(() => {
      const terminals = remoteTerminalsRef.current;
      if (!terminals) return;
      window.api.remoteTerminalsSync(
        withRemotePreviews(terminals, (sessionId) => remotePreviewFeed.get(sessionId)),
      );
    });
    let pushed = false;
    const apply = (state: RemoteAccessState) => {
      remotePreviewFeed.setEnabled(state.enabled && state.connectedCount > 0);
    };
    const offState = window.api.onRemoteAccessState((state) => {
      pushed = true;
      apply(state);
    });
    void window.api
      .remoteAccessGetState()
      .then((state) => {
        if (!pushed) apply(state);
      })
      .catch(() => {});
    return () => {
      // Off first, so the feed's last word (no previews) still reaches main.
      offState();
      pushed = true;
      remotePreviewFeed.setEnabled(false);
      offFeed();
    };
  }, []);

  // What a paired phone may start from here: every sidebar profile, each with the
  // plain shell and the installed CLIs. Main hands the phone ids of its own for
  // these and sends back only this window's own profile key and tool id.
  const remoteLaunchTools = useMemo(
    () =>
      profileToolChoices(availableTools).map((tool) => ({ tool, label: profileToolLabel(tool) })),
    [availableTools],
  );
  const lastRemoteLaunchSyncRef = useRef("");
  useEffect(() => {
    if (!sidebarForest) return;
    const options = buildRemoteLaunchOptions(sidebarForest.groups, remoteLaunchTools, (p) =>
      resolveInstalledLaunchTool(p.defaultTool, data),
    );
    const serialized = JSON.stringify(options);
    if (serialized === lastRemoteLaunchSyncRef.current) return;
    lastRemoteLaunchSyncRef.current = serialized;
    window.api.remoteLaunchOptionsSync(options);
  }, [sidebarForest, remoteLaunchTools, data]);

  /**
   * A paired phone chose a profile and a tool from the list above. Same path as
   * the sidebar's "new terminal": show the profile, then add a pane to it.
   */
  const remoteCreateInFlightRef = useRef(false);
  async function remoteCreateTerminal(
    request: RemoteCreateTerminalRequest,
  ): Promise<RemoteCreateTerminalReply> {
    const { requestId } = request;
    const refuse = (reason: RemoteCreateTerminalRefusal): RemoteCreateTerminalReply => ({
      requestId,
      ok: false,
      reason,
    });
    if (remoteCreateInFlightRef.current || addingTerminal || profileBusy || isRestoring()) {
      return refuse("busy");
    }
    // Looked up again here: only a profile and a tool this window offers now.
    const hit = resolveRemoteCreateRequest(request, allProfiles, remoteLaunchTools);
    if (!hit) return refuse("unknown");
    const { profile, tool } = hit;
    remoteCreateInFlightRef.current = true;
    setAddingTerminal(true);
    try {
      const key = profileKeyOf(profile);
      if (activeProfileKeyRef.current !== key) {
        await handleActivateProfileRef.current(profile);
        // `addPane` closes over the profile on screen: wait for the render that has this one.
        const deadline = performance.now() + 5000;
        do {
          if (performance.now() > deadline) return refuse("failed");
          await new Promise((resolve) => setTimeout(resolve, 30));
        } while (activeProfileKeyRef.current !== key || isRestoring());
      }
      if (getProfilePanes(profile.id).length >= maxPanes) return refuse("full");
      // Switching profiles can take a while: do not start a terminal nobody is waiting for.
      if (!(await window.api.remoteCreateTerminalConfirm(requestId))) return refuse("failed");
      const created = await addPaneRef.current(tool, profile.defaultCwd?.trim() || undefined);
      return created ? { requestId, ok: true, sessionId: created.sessionId } : refuse("failed");
    } catch {
      return refuse("failed");
    } finally {
      remoteCreateInFlightRef.current = false;
      setAddingTerminal(false);
    }
  }
  const remoteCreateTerminalRef = useRef(remoteCreateTerminal);
  remoteCreateTerminalRef.current = remoteCreateTerminal;
  useEffect(
    () =>
      window.api.onRemoteCreateTerminal((request) => {
        void remoteCreateTerminalRef
          .current(request)
          .then((reply) => window.api.remoteCreateTerminalResult(reply));
      }),
    [],
  );

  /**
   * A paired phone asked to close one of the terminals declared above. Same
   * path as the pane's own close control once its "still busy?" question has
   * been answered (the phone asks that itself): the pane is remembered for
   * "reopen closed pane", then closed. Works for the profile on screen and for
   * stashed ones, without switching profile.
   */
  const backgroundProfilePanesRef = useRef(backgroundProfilePanes);
  backgroundProfilePanesRef.current = backgroundProfilePanes;
  async function remoteCloseTerminal(
    request: RemoteCloseTerminalRequest,
  ): Promise<RemoteCloseTerminalReply> {
    const { requestId } = request;
    const refuse = (reason: RemoteCloseTerminalRefusal): RemoteCloseTerminalReply => ({
      requestId,
      ok: false,
      reason,
    });
    if (profileBusy || isRestoring()) return refuse("busy");
    const locate = () =>
      locateRemoteTerminal(
        typeof request.sessionId === "string" ? request.sessionId : "",
        layoutRef.current ? collectPanes(layoutRef.current) : [],
        backgroundProfilePanesRef.current,
      );
    if (!locate()) return refuse("unknown");
    try {
      // Not after the phone was told it failed, and not for a connection that is gone.
      if (!(await window.api.remoteCloseTerminalConfirm(requestId))) return refuse("failed");
      // Looked up again: the await let the layout move on.
      const hit = locate();
      if (!hit) return refuse("unknown");
      if (isRestoring()) return refuse("busy");
      if (hit.where === "active") {
        closePaneAndRemember(hit.pane.id);
      } else {
        closeProfilePaneAndRemember(hit.profileKey, hit.pane.id);
      }
      return { requestId, ok: true };
    } catch {
      return refuse("failed");
    }
  }
  const remoteCloseTerminalRef = useRef(remoteCloseTerminal);
  remoteCloseTerminalRef.current = remoteCloseTerminal;
  useEffect(
    () =>
      window.api.onRemoteCloseTerminal((request) => {
        void remoteCloseTerminalRef
          .current(request)
          .then((reply) => window.api.remoteCloseTerminalResult(reply));
      }),
    [],
  );

  // Declare every view to main, which opens / updates / closes the windows to match.
  const lastViewSyncRef = useRef("");
  useEffect(() => {
    const decls: PaneViewDecl[] = views.map((v) => {
      const profile = profileByKey(v.profileKey);
      const labels: Record<string, string> = {};
      const busy: Record<string, boolean> = {};
      const agentStatus: Record<string, PaneAgentStatus> = {};
      for (const pane of collectPanes(v.layout)) {
        labels[pane.id] = paneLabels[pane.id] ?? paneDisplayLabel(pane);
        const status = paneAgentStates[pane.id];
        busy[pane.id] = Boolean(status && isPaneAgentBusy(status));
        if (status && status !== "idle") agentStatus[pane.id] = status;
      }
      return {
        viewId: v.id,
        profileKey: v.profileKey,
        profileName: profile?.name ?? "",
        accentColor: profile?.accentColor ?? null,
        layout: v.layout,
        focusedPaneId: v.focusedPaneId,
        labels,
        busy,
        agentStatus,
        bounds: v.bounds,
        tools: availableTools,
        closedPaneCount: countClosedPanes(closedPanes, v.profileKey, v.id),
      };
    });
    const serialized = JSON.stringify(decls);
    if (serialized === lastViewSyncRef.current) return;
    lastViewSyncRef.current = serialized;
    window.api.paneViewSync(decls);
  }, [views, profileByKey, paneLabels, paneAgentStates, availableTools, closedPanes]);

  /** Drag released off this window, or "Open in new window": main decides, then sends a move intent. */
  function popOutPane(paneId: string, trigger: PanePopOutTrigger, size?: PanePopOutSize) {
    const pane = layoutRef.current ? findPane(layoutRef.current, paneId) : null;
    // A pane that could not be restored has no terminal to show in another window.
    if (!activeProfile || !pane || pane.restoreFailed) return;
    let paneSize = size;
    if (!paneSize) {
      const rect = document
        .querySelector<HTMLElement>(`[data-pane-id="${CSS.escape(paneId)}"]`)
        ?.getBoundingClientRect();
      if (rect) paneSize = { width: rect.width, height: rect.height };
    }
    void window.api.paneViewDragEnd({
      paneId,
      profileKey: profileKeyOf(activeProfile),
      profileName: activeProfile.name,
      trigger,
      width: paneSize?.width,
      height: paneSize?.height,
    });
  }

  /** Show a pane that just left a view here again (switching profile when needed). */
  function focusDockedPane(profileKey: string, paneId: string) {
    if (activeProfileKey === profileKey) {
      if (activeProfile) focusPaneInDisplay(activeProfile.id, paneId);
      else setFocusedPaneId(paneId);
      return;
    }
    const profile = profileByKey(profileKey);
    if (profile) void openBackgroundPaneRef.current(profile.id, paneId);
  }

  function dockPane(paneId: string) {
    const view = findViewOfPane(viewsRef.current, paneId);
    if (!view) return;
    setViews((prev) => removePaneFromViews(prev, paneId));
    focusDockedPane(view.profileKey, paneId);
  }

  /** Close a pane wherever its profile is (active layout or stashed). */
  function closeProfilePane(profileKey: string, paneId: string) {
    if (activeProfileKey === profileKey && layoutRef.current && findPane(layoutRef.current, paneId)) {
      performClosePane(paneId);
      return;
    }
    const closed = closePaneInStashedProfile(paneId, (workspaceId, profileId) =>
      profileByKey(`${workspaceId}:${profileId}`),
    );
    if (!closed) return;
    // Without live panes the sidebar lists the saved ones: do not show the closed pane as such.
    const left = collectPanes(getProfileLayoutByKey(profileKey)).length;
    const { profileId } = parseProfileCacheKey(profileKey);
    setSidebarForest((prev) => prev && withProfilePaneCount(prev, profileId, left));
  }

  /** `closePaneAndRemember` for a pane of any profile, on screen or stashed. */
  function closeProfilePaneAndRemember(profileKey: string, paneId: string) {
    const tree = getProfileLayoutByKey(profileKey);
    const pane = findPane(tree, paneId);
    // Closed meanwhile (its process ended, or from the phone).
    if (!pane) return;
    setClosedPanes((prev) => pushClosedPane(prev, profileKey, closedPaneEntry(pane, tree, null)));
    closeProfilePane(profileKey, paneId);
  }

  /** Rename a pane wherever its profile is (active layout or stashed). */
  function renameProfilePane(profileKey: string, paneId: string, title: string) {
    if (activeProfileKey === profileKey && layoutRef.current && findPane(layoutRef.current, paneId)) {
      renamePane(paneId, title);
      return;
    }
    renamePaneInStashedProfile(paneId, title, (workspaceId, profileId) =>
      profileByKey(`${workspaceId}:${profileId}`),
    );
  }

  /** Same array back when `fn` changes nothing (keeps syncs / store writes quiet). */
  function updateView(viewId: string, fn: (view: PaneView) => PaneView) {
    setViews((prev) => {
      let changed = false;
      const next = prev.map((v) => {
        if (v.id !== viewId) return v;
        const updated = fn(v);
        if (updated !== v) changed = true;
        return updated;
      });
      return changed ? next : prev;
    });
  }

  /**
   * "New terminal" pressed in a view window. This window owns spawning and the
   * layouts: the pane joins the view's profile (active or stashed) next to
   * `anchorPaneId` and is shown in that view, never here.
   * Returns a localized error, or null on success.
   */
  async function spawnPaneForView(
    viewId: string,
    anchorPaneId: string,
    tool?: string,
    direction: SplitDirection = "horizontal",
    /** "Reopen closed pane": start this closed pane again where it was in the view. */
    reopen?: ClosedPaneEntry,
  ): Promise<string | null> {
    if (isRestoring()) return t("chat.err.restoringWait");
    const view = viewsRef.current.find((v) => v.id === viewId);
    if (!view) return t("pane.popout.missing");
    const profileKey = view.profileKey;
    const inView = viewPaneIds(view);
    const reopenAnchor = reopen?.position?.anchorPaneId;
    const anchorId =
      reopenAnchor && inView.includes(reopenAnchor)
        ? reopenAnchor
        : inView.includes(anchorPaneId)
          ? anchorPaneId
          : inView[0];
    const tree = getProfileLayoutByKey(profileKey);
    const anchor = anchorId ? findPane(tree, anchorId) : null;
    if (!tree || !anchor) return t("pane.popout.missing");
    if (collectPanes(tree).length >= maxPanes) return t("chat.err.maxPanes", { max: maxPanes });
    // Spawn on the view profile's target (remote / default cwd), not the active one's.
    const isActive = activeProfileKey === profileKey;
    const profile = profileByKey(profileKey);
    if (!isActive && !profile) return t("pane.popout.missing");
    const remote = isActive ? activeRemoteRef.current : (profile?.remote ?? null);
    const cwd =
      reopen?.cwd || anchor.cwd || (isActive ? resolveCwd() : (profile?.defaultCwd?.trim() ?? ""));
    const pane = reopen
      ? await spawnClosedPane(reopen, remote, cwd)
      : await spawnPaneResilient(resolveLaunchTool(tool || anchor.tool, availableTools), cwd, remote);
    if (!pane) return t("chat.err.cannotOpen");

    // The profile may have been switched while spawning: find the anchor again. The
    // profile layout and the view change in the same tick, so the view never holds a
    // pane its profile lacks and this window never mounts the new terminal.
    if (layoutRef.current && findPane(layoutRef.current, anchor.id)) {
      setLayout((prev) => splitNextToPane(prev, anchor.id, pane, Infinity, direction) ?? prev);
    } else if (
      !insertPaneInStashedProfile(
        anchor.id,
        pane,
        (workspaceId, profileId) => profileByKey(`${workspaceId}:${profileId}`),
        direction,
      )
    ) {
      window.api.ptyKill(pane.sessionId);
      return t("pane.popout.missing");
    }
    setViews((prev) =>
      prev.map((v) => {
        if (v.id !== viewId) return v;
        if (!reopen) return addPaneToView({ ...v, focusedPaneId: anchor.id }, pane, direction);
        const { layout } = reinsertClosedPane(v.layout, pane, reopen.position, anchor.id);
        return { ...v, layout, focusedPaneId: pane.id };
      }),
    );
    if (reopen) forgetReopenedPane(profileKey, reopen, pane.id);
    return null;
  }

  // --- Reopen closed pane (Ctrl+Shift+T) -------------------------------------

  /** A live pane already holding this agent conversation (two writers corrupt its transcript). */
  function findOpenConversationPane(
    entry: ClosedPaneEntry,
  ): { profileId: string; paneId: string } | null {
    // The closed pane itself never counts (in case a layout snapshot still lists it).
    const holds = (p: PaneInfo) => p.agentSessionId === entry.agentSessionId && p.id !== entry.paneId;
    for (const profile of allProfiles) {
      const open = getProfilePanes(profile.id).find(holds);
      if (open) return { profileId: profile.id, paneId: open.id };
    }
    const local = collectPanes(layoutRef.current).find(holds);
    return local && activeProfile ? { profileId: activeProfile.id, paneId: local.id } : null;
  }

  function isTaskOpen(taskId: string): boolean {
    if (collectPanes(layoutRef.current).some((p) => p.taskId === taskId)) return true;
    return allProfiles.some((profile) =>
      getProfilePanes(profile.id).some((p) => p.taskId === taskId),
    );
  }

  /**
   * Start a closed pane again: same tool and cwd, its user title, and for agent panes the
   * old conversation through the normal restart path (main resumes only when the resume
   * setting is on, the transcript exists and the shell supports it; else a fresh one).
   */
  async function spawnClosedPane(
    entry: ClosedPaneEntry,
    remote: ProfileRemoteConfig | null,
    cwd: string,
  ): Promise<PaneInfo | null> {
    const spawned = await spawnPaneResilient(
      entry.tool,
      cwd,
      remote,
      entry.agentSessionId ? { resumeAgentSessionId: entry.agentSessionId } : undefined,
    );
    if (!spawned) return null;
    const taskLink = entry.taskId && !isTaskOpen(entry.taskId) ? keepTaskLink(entry, spawned) : {};
    return { ...spawned, ...(entry.title ? { title: entry.title } : {}), ...taskLink };
  }

  /** Drop the reopened entry; entries that sat beside the old pane now point at the new one. */
  function forgetReopenedPane(profileKey: string, entry: ClosedPaneEntry, newPaneId: string) {
    setClosedPanes((prev) =>
      remapClosedPaneAnchor(
        removeClosedPane(prev, profileKey, entry),
        profileKey,
        entry.paneId,
        newPaneId,
      ),
    );
  }

  /** Reopen the newest pane closed in this window (or in a view window that is gone). */
  async function reopenClosedPane(): Promise<void> {
    const key = activeProfileKey;
    const profile = activeProfile;
    if (reopenInFlightRef.current || !key || !profile) return;
    const liveViewIds = new Set(viewsRef.current.map((v) => v.id));
    const entry = peekClosedPane(closedPanesRef.current, key, null, liveViewIds);
    if (!entry) return;
    if (isRestoring() || profileBusy) {
      setTerminalError(t("chat.err.restoringWait"));
      return;
    }
    if (!canAddPane) {
      setTerminalError(t("chat.err.maxPanes", { max: maxPanes }));
      return;
    }
    if (entry.agentSessionId) {
      const open = findOpenConversationPane(entry);
      if (open) {
        setClosedPanes((prev) => removeClosedPane(prev, key, entry));
        await restorePaneToDisplayById(open.profileId, open.paneId);
        return;
      }
    }
    const fallbackPaneId = focusedPaneId;
    reopenInFlightRef.current = true;
    try {
      const pane = await spawnClosedPane(entry, activeRemoteRef.current, entry.cwd || resolveCwd());
      if (!pane) {
        setTerminalError((prev) => prev ?? t("chat.err.cannotOpen"));
        return;
      }
      // Profile switched while spawning: the pane would land in the wrong layout.
      if (activeProfileKeyRef.current !== key) {
        window.api.ptyKill(pane.sessionId);
        return;
      }
      const { anchorPaneId } = reinsertClosedPane(
        layoutRef.current,
        pane,
        entry.position,
        fallbackPaneId,
      );
      setLayout((prev) => reinsertClosedPane(prev, pane, entry.position, fallbackPaneId).layout);
      setFocusedPaneId(pane.id);
      // Show it next to its old neighbour without hiding what is on screen.
      unminimizePanes(profile.id, anchorPaneId ? [pane.id, anchorPaneId] : [pane.id]);
      forgetReopenedPane(key, entry, pane.id);
    } finally {
      reopenInFlightRef.current = false;
    }
  }
  reopenClosedPaneRef.current = () => void reopenClosedPane();

  /** "Reopen closed pane" pressed in a view window: bring back the newest pane closed there. */
  async function reopenClosedPaneInView(
    viewId: string,
    anchorPaneId?: string,
  ): Promise<string | null> {
    const view = viewsRef.current.find((v) => v.id === viewId);
    if (!view) return t("pane.popout.missing");
    const entry = peekClosedPane(closedPanesRef.current, view.profileKey, viewId);
    if (!entry) return t("pane.reopenClosed.empty");
    if (entry.agentSessionId && findOpenConversationPane(entry)) {
      setClosedPanes((prev) => removeClosedPane(prev, view.profileKey, entry));
      return t("pane.reopenClosed.alreadyOpen");
    }
    if (reopenInFlightRef.current) return t("chat.err.restoringWait");
    reopenInFlightRef.current = true;
    try {
      return await spawnPaneForView(
        viewId,
        anchorPaneId ?? view.focusedPaneId ?? "",
        undefined,
        "horizontal",
        entry,
      );
    } finally {
      reopenInFlightRef.current = false;
    }
  }

  const handleViewIntentRef = useRef((_intent: PaneViewIntent) => {});
  handleViewIntentRef.current = (intent: PaneViewIntent) => {
    if (intent.type === "move") {
      const { paneId, fromViewId, target } = intent;
      const fromView = fromViewId ? viewsRef.current.find((v) => v.id === fromViewId) : null;
      if (fromViewId && !fromView) return;
      // A sidebar drag can be a pane of a non-active profile: main passes its profile along.
      const profileKey = fromView ? fromView.profileKey : intent.profileKey || activeProfileKey;
      if (!profileKey) return;
      const pane = lookupProfilePane(profileKey, paneId);
      if (!pane) return;
      if (target.kind === "dock") {
        dockPane(paneId);
        return;
      }
      if (target.kind === "into-view") {
        const into = viewsRef.current.find((v) => v.id === target.viewId);
        // Main checks this too: a view only ever holds panes of its own profile.
        if (!into || into.profileKey !== profileKey) return;
        // Dragged from the sidebar onto the view that already shows it: just focus it there.
        if (findViewOfPane(viewsRef.current, paneId)?.id === into.id) {
          updateView(into.id, (v) =>
            v.focusedPaneId === paneId ? v : { ...v, focusedPaneId: paneId },
          );
          return;
        }
        setViews((prev) =>
          removePaneFromViews(prev, paneId).map((v) =>
            v.id === into.id ? addPaneToView(v, pane) : v,
          ),
        );
        return;
      }
      setViews((prev) => [
        ...removePaneFromViews(prev, paneId),
        {
          id: newViewId(),
          profileKey,
          layout: { kind: "pane", pane },
          focusedPaneId: paneId,
          bounds: target.bounds,
        },
      ]);
      return;
    }

    const view = viewsRef.current.find((v) => v.id === intent.viewId);
    if (!view) return;
    const { action } = intent;
    switch (action.type) {
      case "focus":
        updateView(view.id, (v) =>
          v.focusedPaneId === action.paneId ? v : { ...v, focusedPaneId: action.paneId },
        );
        return;
      case "new-pane": {
        const viewId = view.id;
        const direction = action.direction === "vertical" ? "vertical" : "horizontal";
        const tool = typeof action.tool === "string" ? action.tool : undefined;
        void spawnPaneForView(viewId, action.anchorPaneId, tool, direction)
          .catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
          .then((error) => {
            if (error) window.api.paneViewNotify(viewId, error);
          });
        return;
      }
      case "adopt-pane": {
        // A sidebar terminal dropped on a pane of this view.
        const pane = lookupProfilePane(view.profileKey, action.paneId);
        if (!pane) {
          window.api.paneViewNotify(
            view.id,
            t("pane.view.rejectOtherProfile", {
              profile: profileByKey(view.profileKey)?.name || "?",
            }),
          );
          return;
        }
        setViews((prev) =>
          (findPane(view.layout, pane.id) ? prev : removePaneFromViews(prev, pane.id)).map((v) =>
            v.id === view.id ? placePaneInView(v, pane, action.targetPaneId, action.zone) : v,
          ),
        );
        return;
      }
      case "close-pane": {
        // A user closing one pane in the view: remember it there. When it was the view's
        // last pane the window goes away, so this window's reopen takes it (profile position).
        const pane = lookupProfilePane(view.profileKey, action.paneId);
        if (pane && findPane(view.layout, pane.id)) {
          const lastInView = viewPaneIds(view).length <= 1;
          const entry = lastInView
            ? closedPaneEntry(pane, getProfileLayoutByKey(view.profileKey), null)
            : closedPaneEntry(pane, view.layout, view.id);
          setClosedPanes((prev) => pushClosedPane(prev, view.profileKey, entry));
        }
        closeProfilePane(view.profileKey, action.paneId);
        return;
      }
      case "reopen-closed-pane": {
        const viewId = view.id;
        const anchor = typeof action.anchorPaneId === "string" ? action.anchorPaneId : undefined;
        void reopenClosedPaneInView(viewId, anchor)
          .catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
          .then((error) => {
            if (error) window.api.paneViewNotify(viewId, error);
          });
        return;
      }
      case "dock-pane":
        dockPane(action.paneId);
        return;
      case "dock-all": {
        const first = viewPaneIds(view)[0];
        setViews((prev) => prev.filter((v) => v.id !== view.id));
        if (first) focusDockedPane(view.profileKey, first);
        return;
      }
      case "close-view":
        for (const paneId of viewPaneIds(view)) closeProfilePane(view.profileKey, paneId);
        setViews((prev) => prev.filter((v) => v.id !== view.id));
        return;
      case "move-in-view":
        updateView(view.id, (v) => ({
          ...v,
          layout: movePaneInTree(v.layout, action.dragPaneId, action.targetPaneId, action.zone),
        }));
        return;
      case "resize":
        updateView(view.id, (v) => ({
          ...v,
          layout: updateSplitRatio(v.layout, action.splitId, action.ratio),
        }));
        return;
      case "equalize-split":
        updateView(view.id, (v) => ({
          ...v,
          layout: equalizeRunAtSplit(v.layout, action.splitId),
        }));
        return;
      case "apply-layout-preset": {
        // IPC data: only known presets.
        const preset: unknown = action.preset;
        if (!isLayoutPreset(preset)) return;
        updateView(view.id, (v) => ({
          ...v,
          layout: applyLayoutPreset(v.layout, preset, { focusedPaneId: v.focusedPaneId }),
        }));
        return;
      }
      case "cwd":
        reportPaneCwd(action.sessionId, action.cwd);
        return;
      case "title":
        reportPaneTitle(action.sessionId, action.title);
        return;
      case "rename":
        renameProfilePane(view.profileKey, action.paneId, action.title);
        return;
      case "bounds":
        updateView(view.id, (v) => ({ ...v, bounds: action.bounds }));
        return;
    }
  };
  useEffect(() => window.api.onPaneViewIntent((intent) => handleViewIntentRef.current(intent)), []);
  /** History panel "save": append to the active profile's saved commands. */
  const saveCommandToProfile = async (command: string): Promise<SaveCommandResult> => {
    const profile = activeProfile;
    if (!profile) return "error";
    const existing = profile.savedCommands ?? [];
    const text = command.trim();
    if (existing.some((s) => s.command.trim() === text)) return "exists";
    const snippet = {
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: savedCommandNameFor(text),
      command: text,
    };
    const r = await window.api.profileUpdate(profile.id, { savedCommands: [...existing, snippet] });
    if (!r.success) return "error";
    if (r.profile) syncActiveProfile(r.profile);
    await refreshSidebarForest();
    return "saved";
  };

  const sidebarColumnStyle: CSSProperties = {
    width: sidebarCollapsed ? SIDEBAR_RAIL_WIDTH : sidebarWidth,
    transition: sidebarAnimating ? `width ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_EASE}` : undefined,
  };
  const sidebarGutterStyle: CSSProperties = {
    width: sidebarCollapsed ? 0 : SIDEBAR_GUTTER_WIDTH,
    transition: sidebarAnimating ? `width ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_EASE}` : undefined,
  };

  const sidebar = (
    <div
      data-sidebar-column
      className={`relative h-full min-w-0 shrink-0 ${sidebarAnimating ? "overflow-hidden" : "overflow-visible"}`}
      style={sidebarColumnStyle}
    >
      <div className="h-full" style={{ width: sidebarAnimating ? sidebarWidth : "100%" }}>
      <Sidebar
        groups={sidebarGroups}
        currentGroupId={currentGroupId}
        profiles={sidebarProfiles}
        activeProfileId={activeProfile?.id ?? null}
        activeTerminalId={focusedPaneId}
        collapsed={sidebarContentCollapsed}
        onGroupChange={(groupId) => {
          setSelectedGroupId(groupId);
          const group = sidebarForest?.groups.find((g) => g.id === groupId);
          if (!group || group.profiles.length === 0) return;
          const rememberedId =
            lastActiveByGroupRef.current[groupId] ?? sidebarForest?.lastActiveByGroup?.[groupId];
          const remembered =
            (rememberedId && group.profiles.find((p) => p.id === rememberedId)) || null;
          const target = remembered ?? group.profiles[0]!;
          void handleActivateProfile(target);
        }}
        onCreateGroup={() => {
          setCreateGroupOpen(true);
        }}
        onOpenWeekSheet={(groupId) => setWeekSheetGroupId(groupId)}
        onRenameGroup={(groupId) => {
          setSelectedGroupId(groupId);
          setRenameGroupOpen(true);
        }}
        onDeleteGroup={(groupId) => {
          const group = sidebarForest?.groups.find((g) => g.id === groupId);
          if (!group) return;
          setPendingDeleteGroup({ id: group.id, name: group.name });
        }}
        onCreateProfile={(groupId) => {
          setSelectedGroupId(groupId);
          setCreateProfileOpen(true);
        }}
        settingsOpen={terminalSettingsOpen}
        onOpenSettings={() => setTerminalSettingsOpen((open) => !open)}
        onProfileSelect={(profileId) => {
          setTerminalSettingsOpen(false);
          const profile = currentGroup?.profiles.find((p) => p.id === profileId);
          if (profile) void handleActivateProfile(profile);
        }}
        onProfileReorder={(dragProfileId, dropProfileId, zone) => {
          if (!currentGroup) return;
          const reordered = moveBesideId(
            currentGroup.profiles,
            dragProfileId,
            dropProfileId,
            zone,
            (p) => p.id,
          );
          if (!reordered) return;
          const orderedIds = reordered.map((p) => p.id);
          const prevForest = sidebarForest;
          setSidebarForest((prev) =>
            prev
              ? {
                  ...prev,
                  groups: prev.groups.map((g) =>
                    g.id === currentGroup.id ? { ...g, profiles: reordered } : g,
                  ),
                }
              : prev,
          );
          void (async () => {
            const r = await window.api.profileReorder(currentGroup.id, orderedIds);
            if (!r.success) {
              setSidebarForest(prevForest);
              return;
            }
            await refreshSidebarForest();
          })();
        }}
        onProfileMoveToGroup={(profileId, targetGroupId) => {
          const profile = allProfiles.find((p) => p.id === profileId);
          if (!profile || profile.workspaceId === targetGroupId) return;
          void (async () => {
            if (profile.id === activeProfile?.id) {
              await flushPersistCurrentProfile();
            }
            const r = await window.api.profileUpdate(profileId, { groupId: targetGroupId });
            if (!r.success) {
              window.alert(r.error ?? t("profile.failedSave"));
              return;
            }
            if (r.profile) {
              remapProfileWorkspace(profileId, profile.workspaceId, r.profile.workspaceId);
              syncActiveProfile(r.profile);
              if (r.profile.id === activeProfile?.id) {
                updateSettings({ workingDir: r.profile.defaultCwd?.trim() ?? "" });
                setBroadcastInput(r.profile.broadcastInput ?? false);
                setSelectedGroupId(targetGroupId);
              }
            }
            await refreshSidebarForest();
          })();
        }}
        onProfileSettings={(profileId) => setSettingsProfileId(profileId)}
        onProfileOpenFolder={(profileId) => {
          const profile = sidebarForest?.groups.flatMap((g) => g.profiles).find((p) => p.id === profileId);
          if (!profile) return;
          void (async () => {
            if (getActiveProfile()?.id !== profile.id) await handleActivateProfile(profile);
            if (getActiveProfile()?.id !== profile.id) return;
            const hint =
              profile.defaultCwd?.trim() ||
              getProfileDefaultCwd() ||
              settings.workingDir?.trim() ||
              undefined;
            await openFolderPane(hint);
          })();
        }}
        onProfileAddTerminal={(profileId) => {
          const profile = sidebarForest?.groups.flatMap((g) => g.profiles).find((p) => p.id === profileId);
          if (profile) void handleNewTerminal(profile);
        }}
        onProfileToggleBroadcast={(profileId, enabled) => {
          void (async () => {
            await handleToggleBroadcast(profileId, enabled);
            await refreshSidebarForest();
          })();
        }}
        onProfilePaneDragChange={setProfileSidebarDrag}
        onTerminalDragOut={(profileId, paneId) => {
          // Released where nothing in this window took it: main checks what is under the
          // cursor (a view window of that profile, or empty desktop for a new view).
          const profile =
            activeProfile?.id === profileId
              ? activeProfile
              : allProfiles.find((p) => p.id === profileId);
          if (!profile) return;
          void window.api.paneViewDragEnd({
            paneId,
            profileKey: profileKeyOf(profile),
            profileName: profile.name,
            trigger: "drag",
          });
        }}
        onTerminalRename={(profileId, terminalId, title) => {
          if (activeProfile?.id === profileId) {
            renamePane(terminalId, title);
            return;
          }
          // A terminal of a background profile (e.g. shown in a view window).
          renamePaneInStashedProfile(terminalId, title, (workspaceId, id) =>
            profileByKey(`${workspaceId}:${id}`),
          );
        }}
        onTerminalClose={(profileId, terminalId) => {
          if (activeProfile?.id === profileId) {
            closePane(terminalId);
            return;
          }
          const profile = allProfiles.find((p) => p.id === profileId);
          if (!profile) return;
          const profileKey = profileKeyOf(profile);
          const status = paneAgentStates[terminalId];
          if (status && isPaneAgentBusy(status)) setBusyClose({ profileKey, paneId: terminalId });
          else closeProfilePaneAndRemember(profileKey, terminalId);
        }}
        onTerminalMinimize={(profileId, terminalId) => {
          if (activeProfile?.id !== profileId) return;
          minimizePane(profileId, terminalId);
        }}
        onTerminalRestore={(profileId, terminalId) => {
          const profile = sidebarForest?.groups
            .flatMap((g) => g.profiles)
            .find((p) => p.id === profileId);
          if (!profile) return;
          void restorePaneToDisplay(profile, terminalId);
        }}
        onTerminalReorder={(profileId, dragTerminalId, dropTerminalId, zone) => {
          if (activeProfile?.id !== profileId) return;
          setLayout((prev) =>
            prev ? movePaneInTree(prev, dragTerminalId, dropTerminalId, zone) : prev,
          );
          void persistCurrentProfile();
        }}
        onSavedCommandRun={(profileId, command, broadcast) => {
          void runSavedCommand(profileId, command, broadcast);
        }}
        onTerminalSelect={(profileId, terminalId, opts) => {
          setTerminalSettingsOpen(false);
          const profile = sidebarForest?.groups
            .flatMap((g) => g.profiles)
            .find((p) => p.id === profileId);
          if (!profile) return;
          const pane = getProfilePanes(profile.id).find((p) => p.id === terminalId);
          if (pane) {
            if (
              opts?.placeBeside &&
              activeProfile?.id === profile.id &&
              focusedPaneId &&
              focusedPaneId !== pane.id
            ) {
              void placePaneBeside(profile, pane.id, focusedPaneId, "right");
              return;
            }
            void restorePaneToDisplay(profile, pane.id);
            return;
          }
          void handleActivateProfile(profile);
        }}
      />
      </div>
      <button
        type="button"
        title={sidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
        aria-expanded={!sidebarCollapsed}
        onClick={() => commitSidebarCollapsed(!sidebarCollapsed)}
        className="absolute right-2 top-2 z-30 flex h-8 w-8 items-center justify-center rounded-lg text-chrome-text-muted transition-colors duration-200 hover:bg-chrome-hover hover:text-chrome-text"
      >
        <ChevronLeft
          className="h-4 w-4"
          style={{
            transform: sidebarCollapsed ? "rotate(180deg)" : undefined,
            transition: `transform ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_EASE}`,
          }}
        />
      </button>
    </div>
  );

  const sidebarDialogs = (
    <>
      <ProfileCreateDialog
        open={createProfileOpen}
        profiles={allProfiles}
        profileGroups={(sidebarForest?.groups ?? []).map((g) => ({ id: g.id, name: g.name }))}
        defaultGroupId={currentGroup?.id ?? sidebarForest?.groups[0]?.id ?? ""}
        availableTools={availableTools}
        inventoryScanning={inventoryScanning}
        onClose={() => setCreateProfileOpen(false)}
        onCreate={async (opts) => {
          const r = await window.api.profileCreate(opts.name, {
            groupId: opts.groupId,
            defaultCwd: opts.defaultCwd || undefined,
            defaultTool: opts.defaultTool,
            accentColor: opts.accentColor,
            broadcastInput: opts.broadcastInput,
            remote: opts.remote,
            copyFromProfileId: opts.copyFromProfileId,
          });
          // Failure keeps the dialog open with the reason (it used to close silently).
          if (!r.success || !r.profile) return r.error ?? t("profile.failedCreate");
          setCreateProfileOpen(false);
          setSelectedGroupId(opts.groupId);
          void (async () => {
            await handleActivateProfile(r.profile!);
            await refreshSidebarForest(opts.groupId);
          })();
        }}
        onQuickCreateGroup={async (name) => {
          const r = await window.api.profileGroupCreate(name);
          if (!r.success || !r.group) {
            return { ok: false, error: r.error ?? t("profileGroup.failedCreate") };
          }
          await refreshSidebarForest();
          setSelectedGroupId(r.group.id);
          return { ok: true, groupId: r.group.id };
        }}
      />
      <ProfileGroupNameDialog
        open={createGroupOpen}
        title={t("profileGroup.createTitle")}
        submitLabel={t("profileGroup.create")}
        busy={profileBusy}
        onClose={() => setCreateGroupOpen(false)}
        onSubmit={(name) => {
          setCreateGroupOpen(false);
          void (async () => {
            const r = await window.api.profileGroupCreate(name);
            if (r.success && r.group) setSelectedGroupId(r.group.id);
            await refreshSidebarForest();
          })();
        }}
      />
      <ProfileGroupNameDialog
        open={renameGroupOpen}
        title={t("profileGroup.renameTitle")}
        initialName={currentGroup?.name ?? ""}
        submitLabel={t("profileGroup.rename")}
        busy={profileBusy}
        onClose={() => setRenameGroupOpen(false)}
        onSubmit={(name) => {
          if (!currentGroup) {
            setRenameGroupOpen(false);
            return;
          }
          setRenameGroupOpen(false);
          void (async () => {
            await window.api.profileGroupUpdate(currentGroup.id, name);
            await refreshSidebarForest();
          })();
        }}
      />
      <ProfileSettingsDialog
        open={settingsProfileId !== null}
        profile={settingsProfile}
        profileGroups={(sidebarForest?.groups ?? []).map((g) => ({ id: g.id, name: g.name }))}
        availableTools={availableTools}
        inventoryScanning={inventoryScanning}
        busy={settingsBusy}
        onClose={() => setSettingsProfileId(null)}
        onSave={async (profileId: string, patch: ProfileSettingsPatch) => {
          setSettingsBusy(true);
          const previousWorkspaceId = settingsProfile?.workspaceId;
          if (previousWorkspaceId && patch.groupId && patch.groupId !== previousWorkspaceId) {
            await flushPersistCurrentProfile();
          }
          const r = await window.api.profileUpdate(profileId, patch);
          setSettingsBusy(false);
          if (!r.success) return r.error ?? t("profile.failedSave");
          if (r.profile) {
            if (previousWorkspaceId && r.profile.workspaceId !== previousWorkspaceId) {
              remapProfileWorkspace(profileId, previousWorkspaceId, r.profile.workspaceId);
              setSelectedGroupId(r.profile.workspaceId);
            }
            syncActiveProfile(r.profile);
            if (r.profile.id === activeProfile?.id) {
              updateSettings({ workingDir: r.profile.defaultCwd?.trim() ?? "" });
              setBroadcastInput(r.profile.broadcastInput ?? false);
            }
          }
          setSettingsProfileId(null);
          await refreshSidebarForest();
        }}
        onDelete={(profile) => {
          setPendingDeleteProfile(profile);
        }}
      />
      <GitWorktreeDialog
        open={worktreePaneId !== null}
        cwd={(worktreePaneId ? panes.find((p) => p.id === worktreePaneId)?.cwd : null) ?? ""}
        onClose={() => setWorktreePaneId(null)}
        onCreated={openWorktreePane}
      />
      <ConversationHistoryDialog
        open={conversationHistoryOpen}
        onClose={() => setConversationHistoryOpen(false)}
        onResume={(session) => resumeConversation(session)}
      />
      <WeekSheetDialog groupId={weekSheetGroupId} onClose={() => setWeekSheetGroupId(null)} />
      <OutputSearchDialog
        open={outputSearchOpen}
        onClose={() => setOutputSearchOpen(false)}
        panes={outputSearchPanes}
        onOpenRow={async (row) => {
          if (findViewOfPane(viewsRef.current, row.paneId)) {
            await window.api.paneViewFocus(row.paneId);
            return;
          }
          await restorePaneToDisplayById(row.profileId, row.paneId);
        }}
      />
      <CommandHistoryPanel
        open={commandHistoryOpen}
        onClose={() => setCommandHistoryOpen(false)}
        // Panes in a view window take input only there (re-run would be dropped).
        panes={dockedPanes}
        focusedPaneId={focusedPaneId}
        broadcastCount={broadcastActive ? dockedPanes.length : 1}
        onFocusPane={(paneId) => {
          if (activeProfile) focusPaneInDisplay(activeProfile.id, paneId);
          else setFocusedPaneId(paneId);
        }}
        onRerun={(sessionId, command) => handlePtyWrite(`${command}\r`, sessionId)}
        onSave={activeProfile ? saveCommandToProfile : undefined}
      />
      <BusyPaneCloseDialog
        open={busyClose !== null}
        onCancel={() => setBusyClose(null)}
        onConfirm={() => {
          setBusyClose(null);
          if (busyClose?.profileKey) {
            closeProfilePaneAndRemember(busyClose.profileKey, busyClose.paneId);
          } else if (busyClose) {
            closePaneAndRemember(busyClose.paneId);
          }
        }}
      />
      <ConfirmDialog
        open={pendingDeleteGroup !== null}
        title={t("profileGroup.deleteTitle")}
        description={t("profileGroup.deleteConfirm", { name: pendingDeleteGroup?.name ?? "" })}
        confirmLabel={t("profileGroup.deleteAction")}
        confirmVariant="destructive"
        onCancel={() => setPendingDeleteGroup(null)}
        onConfirm={() => {
          const group = pendingDeleteGroup;
          setPendingDeleteGroup(null);
          if (group) void deleteProfileGroup(group.id);
        }}
      />
      <ConfirmDialog
        open={pendingDeleteProfile !== null}
        title={t("profile.deleteTitle")}
        description={t("profile.deleteConfirm", { name: pendingDeleteProfile?.name ?? "" })}
        confirmLabel={t("profile.deleteAction")}
        confirmVariant="destructive"
        onCancel={() => setPendingDeleteProfile(null)}
        onConfirm={() => {
          const profile = pendingDeleteProfile;
          setPendingDeleteProfile(null);
          if (profile) void deleteProfile(profile.id);
        }}
      />
    </>
  );

  const topBar = (
    <WarpTopBar
      embedded={Boolean(titleBarSlot)}
      profileKey={activeProfile?.id ?? null}
      profileEnterClass={profileBadgeClass}
      profileLabel={profileLabel}
      profileAccentColor={activeProfile?.accentColor ?? null}
      paneCount={panes.length}
      maxPanes={maxPanes}
      canAddPane={canAddPane}
      restoring={profileBusy || restoring}
      onAddPane={(tool) => void addPane(tool)}
      onOpenFolder={() => void openFolderPane()}
      available={data.filter((e) => e.available)}
      splitShortcutLabels={{
        splitRight: paneShortcutLabels.splitRight ?? t("keybindings.unbound"),
        splitDown: paneShortcutLabels.splitDown ?? t("keybindings.unbound"),
      }}
      layoutMenu={
        <LayoutPresetMenu
          paneCount={shownPaneCount}
          onSelect={applyLayoutPresetToShown}
          trigger={
            <Button
              variant="chromeOutline"
              size="sm"
              className={titleBarSlot ? "min-h-7 px-2.5 text-[12px]" : undefined}
              aria-label={t("pane.layout.menu")}
            >
              <LayoutGrid />
              <span className={titleBarSlot ? "max-lg:hidden" : undefined}>{t("pane.layout.menu")}</span>
              <ChevronDown aria-hidden className="opacity-70" />
            </Button>
          }
        />
      }
      inbox={
        <AttentionInbox
          items={attentionInboxItems}
          onOpen={(paneId) => jumpToPaneRef.current(paneId)}
          onJumpNext={jumpNextAttention}
          jumpShortcut={shortcutKeys("nextAttentionPane", keymap)}
          embedded={Boolean(titleBarSlot)}
        />
      }
    />
  );

  /** One kept xterm per session, portaled into its host node (see TerminalHostSlot). */
  const keptTerminals = keptTerminalPanes.map((pane) => {
    // No PTY to attach to: the pane shows RestoreFailedPane instead.
    if (pane.restoreFailed) return null;
    const shown = shownSessionIds.has(pane.sessionId);
    return createPortal(
      <EmbeddedTerminal
        sessionId={pane.sessionId}
        bg={useAppThemeBg ? undefined : settings.terminalBg}
        fontFamily={terminalFontFamily}
        fontSize={terminalFontSize}
        scrollback={terminalScrollback}
        webglEnabled={settings.terminalWebglEnabled}
        scrollbarAlwaysVisible={settings.terminalScrollbarAlwaysVisible}
        rightClickPaste={settings.terminalRightClickPaste}
        copyOnSelect={settings.terminalCopyOnSelect}
        pasteConfirm={pasteConfirm}
        getPasteTargets={getPasteTargets}
        osc52Mode={settings.terminalOsc52}
        parked={!shown || terminalSettingsOpen}
        // Hidden behind settings or a maximized pane: becoming active again refits xterm.
        active={
          active &&
          shown &&
          !terminalSettingsOpen &&
          (!shownMaximizedPaneId || shownMaximizedPaneId === pane.id)
        }
        focused={shown && focusedPaneId === pane.id && !terminalSettingsOpen}
        onWrite={handlePtyWrite}
        onCwdReport={reportPaneCwd}
        onTitleReport={reportPaneTitle}
        cwd={pane.cwd}
        onTerminalNotify={handleTerminalNotify}
        onSessionLost={() => {
          if (respawningPaneIdsRef.current.has(pane.id)) return;
          void respawnPane(pane.id);
        }}
        onRestart={() => void respawnPane(pane.id)}
        onNewConversation={
          pane.agentSessionId
            ? () => void respawnPane(pane.id, { newConversation: true })
            : undefined
        }
        onNewWorktreePane={() => openWorktreeDialog(pane.id)}
        onOpenInNewWindow={() => popOutPane(pane.id, "menu")}
        onExit={() => closePane(pane.id, { skipConfirm: true })}
      />,
      terminalHosts.get(pane.sessionId),
      pane.sessionId,
    );
  });

  const emptyStateTool = resolveInstalledLaunchTool(activeProfile?.defaultTool, data);
  const switchingToLivePanes =
    !layout && profileBusy && (activeProfile ? hasLiveCachedPanes(activeProfile) : false);
  const terminalArea = (
    <div className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${profileStageClass}`}>
      {layout ? (
    <div
      className={`relative flex min-h-0 flex-1 flex-col overflow-hidden p-1.5 ${
        displayDropActive ? "ring-2 ring-inset ring-chrome-ui-accent/40" : ""
      }`}
      onDragOver={handleDisplayDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDisplayDropActive(false);
        }
      }}
      onDrop={handleDisplayDrop}
    >
      <div className="flex min-h-0 flex-1 flex-col">
      {shownLayout ? (
      <SplitPaneLayout
        node={shownLayout}
        paneMotionScope={activeProfile?.id ?? null}
        focusedPaneId={focusedPaneId}
        bg={bg}
        sidebarPaneDragActive={profileSidebarDrag}
        profileAccentColor={activeProfile?.accentColor ?? null}
        broadcastActive={broadcastActive}
        unfocusedDimOpacity={unfocusedPaneDimOpacity(settings.terminalUnfocusedPaneDim)}
        broadcastPaneCount={dockedPanes.length}
        paneAgentStates={paneAgentStates}
        paneLabels={paneLabels}
        maximizedPaneId={shownMaximizedPaneId}
        onToggleMaximizePane={toggleMaximizePane}
        maximizeShortcutKeys={paneShortcutLabels.toggleMaximize}
        onFocusPane={(paneId) => {
          if (activeProfile) focusPaneInDisplay(activeProfile.id, paneId);
          else setFocusedPaneId(paneId);
        }}
        onClosePane={closePane}
        onMinimizePane={(paneId) => {
          if (activeProfile) minimizePane(activeProfile.id, paneId);
        }}
        onRenamePane={renamePane}
        onSplitPane={(id, dir) => void splitPane(id, dir)}
        onPaneCwdClick={(paneId) => void changePaneCwd(paneId)}
        onPaneBranchClick={openWorktreeDialog}
        onResizeSplit={(splitId, ratio) =>
          setLayout((prev) => (prev ? updateSplitRatio(prev, splitId, ratio) : prev))
        }
        onEqualizeSplit={(splitId) => {
          // Slot counts come from the visible tree (minimized panes excluded), like onEqualizePanes.
          const next = equalizeRunAtSplit(shownLayout, splitId);
          if (next === shownLayout) return;
          setLayout((prev) => (prev ? copySplitRatios(prev, next) : prev));
        }}
        onMovePane={(dragPaneId, targetPaneId, zone) => {
          setLayout((prev) => (prev ? movePaneInTree(prev, dragPaneId, targetPaneId, zone) : prev));
        }}
        onProfilePaneDrop={(dragPaneId, targetPaneId, zone) => {
          if (!activeProfile) return;
          placePaneInDisplay(activeProfile.id, dragPaneId, targetPaneId, zone);
        }}
        onPopOutPane={(paneId, trigger, size) => popOutPane(paneId, trigger, size)}
        onSendPane={setHandoffPaneId}
        renderTerminal={(pane) =>
          pane.restoreFailed ? (
            <RestoreFailedPane
              pane={pane}
              onRetry={() => void respawnPane(pane.id)}
              onClose={() => closePane(pane.id)}
            />
          ) : (
            <TerminalHostSlot key={pane.sessionId} node={terminalHosts.get(pane.sessionId)} />
          )
        }
      />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-chrome-border-subtle px-4 py-6 text-center text-[12px] text-chrome-text-dim">
          {poppedOutShown.length > 0 ? (
            <>
              <p>{t("pane.popout.allPoppedOut")}</p>
              <div className="flex max-w-md flex-col gap-1.5">
                {poppedOutShown.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-2 rounded-lg border border-chrome-border-subtle bg-chrome-surface px-3 py-2 text-left text-[12px] text-chrome-text-secondary"
                  >
                    <ToolLogo tool={p.tool} size={14} />
                    <span className="min-w-0 truncate">{paneLabels[p.id] ?? paneDisplayLabel(p)}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void window.api.paneViewFocus(p.id)}
                        className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-chrome-accent-text hover:bg-chrome-hover-strong"
                      >
                        {t("pane.popout.show")}
                      </button>
                      <button
                        type="button"
                        onClick={() => dockPane(p.id)}
                        className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-chrome-accent-text hover:bg-chrome-hover-strong"
                      >
                        {t("pane.popout.dockHere")}
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <p>{t("chat.allTerminalsMinimized")}</p>
              <p className="text-[11px]">{t("chat.selectTerminalFromSidebar")}</p>
            </>
          )}
          {activeProfile && panes.some((p) => minimizedPaneIds.has(p.id)) && (
            <div className="flex max-w-md flex-col gap-1.5">
              {panes
                .filter((p) => minimizedPaneIds.has(p.id))
                .map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void restorePaneToDisplay(activeProfile, p.id)}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-chrome-border-subtle bg-chrome-surface px-3 py-2 text-left text-[12px] text-chrome-text-secondary transition-colors hover:border-chrome-border-hover hover:bg-chrome-surface-menu hover:text-chrome-text"
                  >
                    <ToolLogo tool={p.tool} size={14} />
                    <span className="min-w-0 truncate">{paneDisplayLabel(p)}</span>
                    <span className="ml-auto shrink-0 text-[11px] text-chrome-accent-text">
                      {t("profile.restoreToDisplay")}
                    </span>
                  </button>
                ))}
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  ) : switchingToLivePanes ? (
    // Switch to a profile with live panes: `layout` is null only while its
    // sessions are checked — stay blank instead of flashing the empty state.
    <div className="flex-1" aria-busy />
  ) : (
    <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-8 py-6">
      {activeProfile ? (
        <EmptyState
          tone="chrome"
          bordered
          icon={
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-chrome-ui-accent-soft">
              <SquareTerminal aria-hidden className="h-7 w-7 text-chrome-ui-accent" />
            </span>
          }
          title={t("chat.emptyPanes.title", { profile: profileLabel ?? activeProfile.name })}
          description={
            restoring || profileBusy ? (
              t("chat.restoring")
            ) : (
              <>
                {t("chat.emptyPanes.desc", { max: maxPanes })}
                {terminalError && (
                  <span className="mt-2 block text-[12px] text-fail">{terminalError}</span>
                )}
              </>
            )
          }
          action={
            <div className="flex flex-col items-center gap-4">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  variant="chromeSolid"
                  disabled={!canAddPane || restoring || profileBusy}
                  onClick={() => void addPane(emptyStateTool)}
                >
                  {isPlainShellTool(emptyStateTool) ? (
                    <SquareTerminal aria-hidden />
                  ) : (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/90">
                      <ToolLogo tool={emptyStateTool} size={12} />
                    </span>
                  )}
                  {isPlainShellTool(emptyStateTool)
                    ? t("chat.emptyPanes.openShell")
                    : t("chat.emptyPanes.openTool", { tool: toolLabel(emptyStateTool) })}
                </Button>
                <Button
                  variant="chromeOutline"
                  disabled={!canAddPane || restoring || profileBusy}
                  onClick={() => void openFolderPane()}
                  title={t("chat.pickFolderPane")}
                >
                  <FolderOpen />
                  {t("chat.emptyPanes.pickFolder")}
                </Button>
                {nextClosedPane && (
                  <Button
                    variant="chromeOutline"
                    disabled={!canAddPane || restoring || profileBusy}
                    onClick={() => reopenClosedPaneRef.current()}
                    title={
                      paneShortcutLabels.reopenClosed
                        ? `${t("shortcuts.pane.reopenClosed")} (${paneShortcutLabels.reopenClosed})`
                        : t("shortcuts.pane.reopenClosed")
                    }
                  >
                    <RotateCcw />
                    {t("pane.reopenClosed.named", { name: paneDisplayLabel(nextClosedPane) })}
                  </Button>
                )}
              </div>
              <dl className="grid grid-cols-[auto_auto] items-center gap-x-4 gap-y-1.5 text-[12px] text-chrome-text-muted">
                {[
                  { keys: paneShortcutLabels.splitRight, label: t("shortcuts.pane.splitHorizontal") },
                  { keys: paneShortcutLabels.focusNext, label: t("shortcuts.pane.focusNext") },
                  {
                    keys: paneShortcutLabels.commandPalette,
                    label: t("shortcuts.general.commandPalette"),
                  },
                ]
                  .filter((row) => row.keys)
                  .map((row) => (
                    <Fragment key={row.label}>
                      <dt className="text-right">
                        <kbd className="rounded border border-chrome-border-subtle bg-chrome-surface-raised px-1.5 py-0.5 font-mono text-[11px] text-chrome-text-secondary">
                          {row.keys}
                        </kbd>
                      </dt>
                      <dd className="text-left">{row.label}</dd>
                    </Fragment>
                  ))}
              </dl>
              <button
                type="button"
                onClick={openShortcutCheatsheet}
                className="cursor-pointer text-[12px] text-chrome-accent-text underline-offset-2 hover:underline"
              >
                {t("shortcuts.openLink")}
              </button>
            </div>
          }
        />
      ) : (
        <EmptyState
          tone="chrome"
          icon={
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-chrome-ui-accent-soft">
              <Hand aria-hidden className="h-7 w-7 text-chrome-ui-accent" />
            </span>
          }
          title={t("chat.pickProfileTitle")}
          description={t("chat.pickProfile")}
        />
      )}
      <div>
        {availableTools.length > 0 && (
          <>
            <p className="mb-2.5 text-[11px] font-medium uppercase tracking-wider text-chrome-text-subtle">
              {t("chat.availableAgents")}

            </p>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {data.filter((e) => e.available).map((e) => (
                <ToolCard
                  key={e.tool}
                  entry={e}
                  onInApp={() => addPane(e.tool)}
                  onExternal={() => openExternal(e.tool)}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
    )}
    {profileStageClass ? (
      <div
        key={profileMotion.epoch}
        aria-hidden
        className="profile-switch-wash pointer-events-none absolute inset-0 z-30"
        style={{
          background: activeProfile?.accentColor
            ? `linear-gradient(100deg, ${activeProfile.accentColor}38, transparent 62%)`
            : "linear-gradient(100deg, color-mix(in srgb, var(--color-chrome-ui-accent) 22%, transparent), transparent 62%)",
        }}
      />
    ) : null}
    </div>
  );

  return (
    <TooltipProvider>
      <div className="flex min-h-0 flex-1 overflow-hidden bg-chrome-bg text-chrome-text" data-surface="chrome">
        {keptTerminals}
        {sidebarDialogs}
        {sidebar}
        <BackgroundAgentToasts
          toasts={backgroundToasts}
          onOpen={openBackgroundToast}
          onDismiss={dismissBackgroundToast}
        />
        <div
          className={`shrink-0 self-stretch overflow-hidden ${
            sidebarCollapsed || sidebarAnimating ? "pointer-events-none" : ""
          }`}
          style={sidebarGutterStyle}
          inert={sidebarCollapsed || sidebarAnimating}
        >
          <ResizeDivider
            mode="delta"
            orientation="horizontal"
            onResize={(delta) => {
              setSidebarMotionEpoch(0);
              setSidebarContentCollapsed(sidebarCollapsedRef.current);
              setSidebarWidth((w) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w + delta)));
            }}
          />
        </div>
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
          {titleBarSlot ? createPortal(topBar, titleBarSlot) : topBar}
          {terminalError && (
            <div className="shrink-0 border-b border-fail/30 bg-fail/15 px-3 py-2 text-[12px] text-fail">
              {terminalError}
            </div>
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {terminalSettingsOpen ? (
              <ViewErrorBoundary
                scope="settings"
                name={t("settings.title")}
                close={{
                  label: t("settings.backToTerminal"),
                  onClose: () => setTerminalSettingsOpen(false),
                }}
              >
                <Suspense fallback={null}>
                  <SettingsWindowApp
                    embedded
                    onClose={() => setTerminalSettingsOpen(false)}
                  />
                </Suspense>
              </ViewErrorBoundary>
            ) : (
              terminalArea
            )}
          </div>
          {!terminalSettingsOpen && (
            <TerminalStatusBar pane={displayLayout ? focusedPane : null} visible={active} />
          )}
        </div>
      </div>
      <PaneHandoffDialog
        source={handoffSource}
        targets={handoffTargets}
        canFillTask={Boolean(onFillTaskPrompt)}
        onClose={() => setHandoffPaneId(null)}
        onPasteToPane={(pane, text) => {
          pasteToTerminalSession(pane.sessionId, text);
          if (activeProfile) focusPaneInDisplay(activeProfile.id, pane.id);
          else setFocusedPaneId(pane.id);
          setHandoffPaneId(null);
        }}
        onFillTask={(taskId, text) => {
          onFillTaskPrompt?.(taskId, text);
          setHandoffPaneId(null);
        }}
      />
    </TooltipProvider>
  );
}

export const ChatTab = memo(ChatTabInner, (prev, next) => {
  return (
    prev.active === next.active &&
    prev.inventoryScanning === next.inventoryScanning &&
    prev.onRegisterCommands === next.onRegisterCommands &&
    prev.onRequestTerminalMode === next.onRequestTerminalMode &&
    prev.onRegisterTaskRunner === next.onRegisterTaskRunner &&
    prev.onTaskPanesChange === next.onTaskPanesChange &&
    prev.onFillTaskPrompt === next.onFillTaskPrompt &&
    inventoryTerminalFingerprint(prev.data) === inventoryTerminalFingerprint(next.data)
  );
});

const PANES_LEFT_HINT_THRESHOLD = 2;
const NO_SLIDE_ITEMS: readonly { id: string }[] = [];

function WarpTopBar({
  profileKey = null,
  profileEnterClass = "",
  profileLabel,
  profileAccentColor = null,
  paneCount,
  maxPanes,
  canAddPane,
  restoring,
  onAddPane,
  onOpenFolder,
  available,
  splitShortcutLabels,
  embedded = false,
  inbox,
  layoutMenu,
}: {
  /** Rendered inside the app title bar instead of as its own row. */
  embedded?: boolean;
  /** Attention inbox entry point (shown first among the right-hand actions). */
  inbox?: ReactNode;
  /** Layout presets dropdown (shown before the pane buttons). */
  layoutMenu?: ReactNode;
  profileKey?: string | null;
  profileEnterClass?: string;
  profileLabel: string | null;
  profileAccentColor?: string | null;
  paneCount: number;
  maxPanes: number;
  canAddPane: boolean;
  restoring: boolean;
  onAddPane: (tool: string) => void;
  onOpenFolder: () => void;
  available: ProviderEntry[];
  splitShortcutLabels: { splitRight: string; splitDown: string };
}) {
  const { t } = useLocale();
  const accent = profileAccentColor;
  const hasAccent = Boolean(accent);
  const panesLeft = Math.max(0, maxPanes - paneCount);
  const limitTitle = t("chat.err.maxPanes", { max: maxPanes });
  // The title bar is 40px tall; the default `sm` button (36px) would crowd it.
  const buttonClass = embedded ? "min-h-7 px-2.5 text-[12px]" : undefined;

  return (
    <div
      className={
        embedded
          ? "flex min-w-0 flex-1 items-center gap-2 pl-1"
          : "relative z-40 flex h-10 shrink-0 items-center gap-2 overflow-visible border-b border-chrome-border bg-chrome-bg/95 px-3 backdrop-blur-sm"
      }
    >
      {profileLabel && (
        <div
          key={profileKey ?? profileLabel}
          className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 ${
            embedded ? "max-w-[220px] py-0.5" : "max-w-[280px] py-1"
          } ${profileEnterClass}`}
          style={profileTopBarBadgeStyle(accent)}
          title={profileLabel}
        >
          {hasAccent && (
            <span
              className="h-2 w-2 shrink-0 rounded-[2px]"
              style={profileAccentMarkerStyle(accent!, "sm")}
              aria-hidden
            />
          )}
          <span
            className="min-w-0 truncate text-[11px] font-medium"
            style={profileTopBarLabelStyle(accent)}
          >
            {profileLabel}
          </span>
        </div>
      )}
      {restoring && <span className="text-[11px] text-chrome-text-subtle">{t("chat.restoringShort")}</span>}

      <div className={`ml-auto flex shrink-0 items-center gap-2 ${embedded ? "app-no-drag" : ""}`}>
        {inbox}
        {panesLeft <= PANES_LEFT_HINT_THRESHOLD && (
          <span
            role="status"
            title={
              canAddPane
                ? t("chat.panesLeftTitle", { count: panesLeft, max: maxPanes })
                : limitTitle
            }
            className={`inline-flex items-center gap-1.5 text-[11px] tabular-nums ${
              canAddPane ? "text-chrome-text-subtle" : "text-chrome-accent-text"
            } ${embedded ? "max-lg:hidden" : ""}`}
          >
            <span
              aria-hidden
              className={`h-1.5 w-1.5 rounded-full ${canAddPane ? "bg-chrome-text-dim" : "bg-chrome-ui-accent"}`}
            />
            {canAddPane
              ? panesLeft === 1
                ? t("chat.panesLeftOne")
                : t("chat.panesLeft", { count: panesLeft })
              : t("chat.panesFull", { max: maxPanes })}
          </span>
        )}
        {layoutMenu}
        <span title={canAddPane ? undefined : limitTitle}>
          <Button
            variant="chromeOutline"
            size="sm"
            className={buttonClass}
            disabled={!canAddPane || restoring}
            onClick={onOpenFolder}
            title={canAddPane ? t("chat.pickFolderPane") : undefined}
          >
            <FolderOpen />
            {/* Narrow title bar: icon only, so "+ Pane" never slides under the caption buttons. */}
            <span className={embedded ? "max-lg:hidden" : undefined}>{t("chat.folderBtn")}</span>
          </Button>
        </span>
        <DropdownMenu>
          <span title={canAddPane ? undefined : limitTitle}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="chromeOutline"
                size="sm"
                className={buttonClass}
                disabled={!canAddPane}
                title={canAddPane ? t("chat.addPaneTitle", splitShortcutLabels) : undefined}
              >
                {t("chat.addPane")}
                <ChevronDown aria-hidden className="opacity-70" />
              </Button>
            </DropdownMenuTrigger>
          </span>
          <DropdownMenuContent align="end" className="min-w-[160px]">
            <DropdownMenuItem
              title={t("chat.plainShellTitle")}
              onSelect={() => onAddPane(PLAIN_SHELL_TOOL_ID)}
            >
              <ToolLogo tool={PLAIN_SHELL_TOOL_ID} size={14} />
              {profileToolLabel(PLAIN_SHELL_TOOL_ID)}
            </DropdownMenuItem>
            {available.length > 0 && <DropdownMenuSeparator />}
            {available.map((e) => (
              <DropdownMenuItem key={e.tool} onSelect={() => onAddPane(e.tool)}>
                <ToolLogo tool={e.tool} size={14} />
                {toolLabel(e.tool)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

function ToolCard({
  entry,
  disabled = false,
  onInApp,
  onExternal,
}: {
  entry: ProviderEntry;
  disabled?: boolean;
  onInApp?: () => void;
  onExternal?: () => Promise<{ success: boolean; error?: string }>;
}) {
  const { t } = useLocale();
  const [extBusy, setExtBusy] = useState(false);
  const [inAppBusy, setInAppBusy] = useState(false);
  const [err, setErr] = useState("");

  async function handleExternal() {
    if (!onExternal) return;
    setExtBusy(true);
    setErr("");
    const r = await onExternal();
    setExtBusy(false);
    if (!r.success) setErr(r.error ?? t("chat.launchFailed"));
  }

  async function handleInApp() {
    setInAppBusy(true);
    setErr("");
    await onInApp?.();
    setInAppBusy(false);
  }

  return (
    <div
      className={`flex flex-col gap-4 rounded-xl border p-6 transition-colors ${
        disabled
          ? "border-chrome-border-subtle bg-chrome-surface opacity-50"
          : "border-chrome-border-subtle bg-chrome-surface-raised hover:border-chrome-border-hover"
      }`}
    >
      <div className="flex items-center gap-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-chrome-border-strong bg-chrome-bg">
          <ToolLogo tool={entry.tool} size={28} />
        </div>
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold">{toolLabel(entry.tool)}</span>
            {entry.version && <span className="text-[11px] text-chrome-text-subtle">v{entry.version}</span>}
          </div>
          <AuthBadge auth={disabled ? "missing" : entry.auth} />
        </div>
      </div>
      <p className="text-[13px] leading-relaxed text-chrome-text-muted">
        {TOOL_DESCRIPTIONS[entry.tool] ?? t("chat.aiAssistant")}
      </p>
      {err && <p className="rounded-md bg-fail/10 px-3 py-2 text-[12px] text-fail">{err}</p>}
      {disabled ? (
        <p className="text-center text-[13px] text-chrome-text-subtle">{t("chat.notInstalled")}</p>

      ) : (
        <div className="mt-auto grid grid-cols-2 gap-3">
          <Button variant="chromeOutline" className="w-full" disabled={extBusy} onClick={handleExternal}>
            {extBusy ? <WarmTypingDots tone="chrome" size="sm" /> : <Monitor />}
            {t("chat.externalBtn")}
          </Button>
          <Button variant="chromeSolid" className="w-full" disabled={inAppBusy} onClick={handleInApp}>
            {inAppBusy ? <WarmTypingDots tone="chrome" size="sm" /> : <Terminal />}
            {t("chat.inAppBtn")}
          </Button>
        </div>
      )}
    </div>
  );
}
