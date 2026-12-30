import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  CircleHelp,
  ListChecks,
  FileText,
  Monitor,
  Package,
  Plug,
  RefreshCw,
  Stethoscope,
  Wrench,
  Zap,
} from "lucide-react";
import { Spinner } from "./components/Spinner";
import { RemoteConnectedIndicator } from "./components/RemoteConnectedIndicator";
import { openSettings } from "./open-settings";
import { WarmTypingDots } from "./components/WarmTypingDots";
import {
  AppModeSwitch,
  matchModeSwitchShortcut,
  type AppMode,
} from "./components/AppModeSwitch";
import { InventoryNav, type NavItem } from "./components/InventoryNav";
import type { Command } from "./components/CommandPalette";
import type { TaskPromptFill } from "./components/TasksTab";
import {
  DialogErrorBoundary,
  ViewErrorBoundary,
} from "./components/ErrorBoundaries";
import { ViewTransition } from "./components/ViewTransition";
import { UsageBillingAlertToast } from "./components/UsageBillingAlertToast";
import { AppUpdatedToast } from "./components/AppUpdatedToast";
import { useInventoryScan } from "./hooks/useInventoryScan";
import { useHealthMonitor } from "./hooks/useHealthMonitor";
import { useLocale } from "./i18n/LocaleProvider";
import type { MessageKey } from "./i18n/messages/en";
import {
  TITLE_BAR_TERMINAL_SLOT_ID,
  TitleBarBrand,
  useTitleBarOverlaySync,
  type TitleBarTone,
} from "./components/TitleBarBrand";
import type { ProviderEntry, RunTaskRequest, RunTaskResult } from "./types";
import type { TaskRunner } from "./components/ChatTab";
import { toolIdsFromInventory } from "./utils/available-tools";
import { registerShortcutCheatsheetOpener } from "./shortcuts/open-shortcuts";
import { cheatsheetToggleKeys } from "./shortcuts/shortcut-registry";
import { getActiveKeybindings } from "./shortcuts/active-keybindings";
import { matchShortcut } from "./shortcuts/keybindings";
import {
  buildGlobalSearchCommands,
  mergePaletteCommands,
} from "./commands/build-global-search-commands";
import { lazyView } from "./utils/lazy-view";
import { shouldIgnoreShortcutForIme } from "./terminal/ime-keys";

const OverviewTab = lazyView(() => import("./components/OverviewTab"), (m) => m.OverviewTab);
const ModelsTab = lazyView(() => import("./components/ModelsTab"), (m) => m.ModelsTab);
const SkillsTab = lazyView(() => import("./components/SkillsTab"), (m) => m.SkillsTab);
const McpTab = lazyView(() => import("./components/McpTab"), (m) => m.McpTab);
const InstructionsTab = lazyView(
  () => import("./components/InstructionsTab"),
  (m) => m.InstructionsTab,
);
const ConfigTab = lazyView(() => import("./components/ConfigTab"), (m) => m.ConfigTab);
const DoctorTab = lazyView(() => import("./components/DoctorTab"), (m) => m.DoctorTab);
const UpdateTab = lazyView(() => import("./components/UpdateTab"), (m) => m.UpdateTab);
const UsageTab = lazyView(() => import("./components/UsageTab"), (m) => m.UsageTab);
const CodecToolsTab = lazyView(() => import("./components/CodecToolsTab"), (m) => m.CodecToolsTab);
const CryptoToolsTab = lazyView(
  () => import("./components/CryptoToolsTab"),
  (m) => m.CryptoToolsTab,
);
const TimeToolsTab = lazyView(() => import("./components/TimeToolsTab"), (m) => m.TimeToolsTab);
const CronToolsTab = lazyView(() => import("./components/CronToolsTab"), (m) => m.CronToolsTab);
const RegexToolsTab = lazyView(() => import("./components/RegexToolsTab"), (m) => m.RegexToolsTab);
const JsonToolsTab = lazyView(() => import("./components/JsonToolsTab"), (m) => m.JsonToolsTab);
const MarkdownToolsTab = lazyView(
  () => import("./components/MarkdownToolsTab"),
  (m) => m.MarkdownToolsTab,
);
const MermaidToolsTab = lazyView(
  () => import("./components/MermaidToolsTab"),
  (m) => m.MermaidToolsTab,
);
const YamlJsonToolsTab = lazyView(
  () => import("./components/YamlJsonToolsTab"),
  (m) => m.YamlJsonToolsTab,
);
const JwtToolsTab = lazyView(() => import("./components/JwtToolsTab"), (m) => m.JwtToolsTab);
const UuidToolsTab = lazyView(() => import("./components/UuidToolsTab"), (m) => m.UuidToolsTab);
const DiffToolsTab = lazyView(() => import("./components/DiffToolsTab"), (m) => m.DiffToolsTab);
const PortsToolsTab = lazyView(() => import("./components/PortsToolsTab"), (m) => m.PortsToolsTab);
const SystemToolsTab = lazyView(
  () => import("./components/SystemToolsTab"),
  (m) => m.SystemToolsTab,
);
const WslToolsTab = lazyView(() => import("./components/WslToolsTab"), (m) => m.WslToolsTab);
const AppUpdateModal = lazyView(
  () => import("./components/AppUpdateModal"),
  (m) => m.AppUpdateModal,
);
const OnboardingModal = lazyView(
  () => import("./components/OnboardingModal"),
  (m) => m.OnboardingModal,
);
const ChatTab = lazyView(() => import("./components/ChatTab"), (m) => m.ChatTab);
const TasksTab = lazyView(() => import("./components/TasksTab"), (m) => m.TasksTab);
const HelpDialog = lazyView(() => import("./components/HelpDialog"), (m) => m.HelpDialog);
const CommandPalette = lazyView(
  () => import("./components/CommandPalette"),
  (m) => m.CommandPalette,
);
const ShortcutCheatsheet = lazyView(
  () => import("./components/ShortcutCheatsheet"),
  (m) => m.ShortcutCheatsheet,
);

type TabId =
  | "overview"
  | "models"
  | "skills"
  | "mcp"
  | "instructions"
  | "config"
  | "doctor"
  | "update"
  | "usage";

type ToolId =
  | "codec"
  | "crypto"
  | "time"
  | "cron"
  | "regex"
  | "json"
  | "markdown"
  | "mermaid"
  | "yaml"
  | "jwt"
  | "uuid"
  | "diff"
  | "system"
  | "ports"
  | "wsl";

const EMPTY_COMMANDS: Command[] = [];

function buildGlobalCommands(
  data: ProviderEntry[],
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
  goTo: (tab: TabId) => void,
): Command[] {
  const basename = (p: string) => p.split(/[\\/]/).pop() || p;

  const configSeen = new Set<string>();
  const configCommands: Command[] = [];
  for (const entry of data) {
    const paths = [...entry.config.paths, ...entry.config.instructionFiles, ...entry.mcp.configPaths];
    for (const path of paths) {
      if (configSeen.has(path)) continue;
      configSeen.add(path);
      configCommands.push({
        id: `open-config-${path}`,
        title: t("cmd.openConfig", { name: basename(path) }),
        group: t("cmd.group.config"),
        icon: <FileText className="h-4 w-4" />,
        keywords: `${entry.tool} config ${path}`,
        hideWhenEmpty: true,
        run: () => void window.api.openPath(path),
      });
    }
  }

  const skillSeen = new Set<string>();
  const skillCommands: Command[] = [];
  for (const entry of data) {
    for (const skill of entry.skills) {
      if (skillSeen.has(skill)) continue;
      skillSeen.add(skill);
      skillCommands.push({
        id: `find-skill-${skill}`,
        title: t("cmd.skillSearch", { name: skill }),
        group: t("cmd.group.skills"),
        icon: <Zap className="h-4 w-4" />,
        keywords: `skill ${skill}`,
        hideWhenEmpty: true,
        run: () => goTo("skills"),
      });
    }
  }

  const mcpSeen = new Set<string>();
  const mcpCommands: Command[] = [];
  for (const entry of data) {
    for (const server of entry.mcp.servers) {
      if (mcpSeen.has(server)) continue;
      mcpSeen.add(server);
      mcpCommands.push({
        id: `find-mcp-${server}`,
        title: t("cmd.mcpSearch", { name: server }),
        group: t("cmd.group.mcp"),
        icon: <Plug className="h-4 w-4" />,
        keywords: `mcp server ${server}`,
        hideWhenEmpty: true,
        run: () => goTo("mcp"),
      });
    }
  }

  return [...configCommands, ...skillCommands, ...mcpCommands];
}
const TAB_ICONS: Record<TabId, string> = {
  overview: "📋",
  models: "🧠",
  skills: "⚡",
  mcp: "🔌",
  instructions: "📜",
  config: "⚙️",
  doctor: "🩺",
  update: "🔄",
  usage: "📊",
};

function navEmoji(glyph: string) {
  return <span className="text-[14px] leading-none">{glyph}</span>;
}

const TAB_LABEL_KEYS: Record<TabId, MessageKey> = {
  overview: "app.tab.overview",
  models: "app.tab.models",
  skills: "app.tab.skills",
  mcp: "app.tab.mcp",
  instructions: "app.tab.instructions",
  config: "app.tab.config",
  doctor: "app.tab.doctor",
  update: "app.tab.update",
  usage: "app.tab.usage",
};

const TAB_IDS = Object.keys(TAB_LABEL_KEYS) as TabId[];
const TABS: NavItem<TabId>[] = TAB_IDS.map((id) => ({
  id,
  icon: navEmoji(TAB_ICONS[id]),
  labelKey: TAB_LABEL_KEYS[id],
}));

const TOOL_ICONS: Record<ToolId, string> = {
  codec: "🔐",
  crypto: "🗝️",
  time: "🕒",
  cron: "⏰",
  regex: "🔤",
  json: "{}",
  markdown: "📝",
  mermaid: "🧜",
  yaml: "📄",
  jwt: "🪪",
  uuid: "🆔",
  diff: "≠",
  system: "💻",
  ports: "🔌",
  wsl: "🐧",
};

/** Rail order — grouped so related tools sit together. */
const TOOL_GROUPS: { groupKey: MessageKey; ids: ToolId[] }[] = [
  { groupKey: "tools.group.encode", ids: ["codec", "crypto", "jwt", "uuid"] },
  {
    groupKey: "tools.group.text",
    ids: ["json", "yaml", "markdown", "mermaid", "regex", "diff"],
  },
  { groupKey: "tools.group.time", ids: ["time", "cron"] },
  { groupKey: "tools.group.system", ids: ["system", "ports", "wsl"] },
];

const TOOL_LABEL_KEYS: Record<ToolId, MessageKey> = {
  codec: "tools.tab.codec",
  crypto: "tools.tab.crypto",
  time: "tools.tab.time",
  cron: "tools.tab.cron",
  regex: "tools.tab.regex",
  json: "tools.tab.json",
  markdown: "tools.tab.markdown",
  mermaid: "tools.tab.mermaid",
  yaml: "tools.tab.yaml",
  jwt: "tools.tab.jwt",
  uuid: "tools.tab.uuid",
  diff: "tools.tab.diff",
  system: "tools.tab.system",
  ports: "tools.tab.ports",
  wsl: "tools.tab.wsl",
};

const TOOL_KEYWORDS: Record<ToolId, string> = {
  codec: "codec hash base64 image md5 sha url hex tools",
  crypto: "crypto aes rsa ecdsa encrypt decrypt sign verify key pem",
  time: "time timestamp unix timezone utc epoch ms us ns iso",
  cron: "cron schedule expression timezone preset",
  regex: "regex regexp match replace flags capture preset pattern",
  json: "json format minify pretty beautify validate sort keys",
  markdown: "markdown md preview mermaid flowchart diagram gfm",
  mermaid:
    "mermaid flowchart sequence class state er gantt pie mindmap diagram svg preview generate",
  yaml: "yaml yml json convert config indent sort keys minify pretty",
  jwt: "jwt token decode verify encode hs256 rs256 es256 bearer claim",
  uuid: "uuid nanoid ulid generate validate v4 v7",
  diff: "diff compare text unified patch lines whitespace",
  system: "system info cpu memory ram network gpu nvidia host meter usage analyze report",
  ports: "port ports listen listener netstat lsof pid kill occupy 3000",
  wsl: "wsl linux distro path windows ubuntu",
};

const TOOLS: NavItem<ToolId>[] = TOOL_GROUPS.flatMap(({ groupKey, ids }) =>
  ids.map((id) => ({
    id,
    icon: navEmoji(TOOL_ICONS[id]),
    labelKey: TOOL_LABEL_KEYS[id],
    groupKey,
    keywords: TOOL_KEYWORDS[id],
  })),
);

const IS_MAC =
  typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac");

export function App() {
  const { t } = useLocale();
  const [appMode, setAppMode] = useState<AppMode>("terminal");
  const [taskPromptFill, setTaskPromptFill] = useState<TaskPromptFill | null>(null);
  const taskFillNonce = useRef(0);
  const titleBarTone: TitleBarTone = appMode === "terminal" ? "chrome" : "default";
  useTitleBarOverlaySync(titleBarTone);
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [activeTool, setActiveTool] = useState<ToolId>("codec");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [cheatsheetOpen, setCheatsheetOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  /** Bumped when the palette opens so `commands` re-reads the latest terminal ref. */
  const [paletteCommandsRev, setPaletteCommandsRev] = useState(0);
  const paletteOpenRef = useRef(false);
  paletteOpenRef.current = paletteOpen;
  const terminalCommandsRef = useRef<Command[]>([]);
  const registerTerminalCommands = useCallback((cmds: Command[]) => {
    terminalCommandsRef.current = cmds;
    if (paletteOpenRef.current) setPaletteCommandsRev((r) => r + 1);
  }, []);
  /** Set by ChatTab: opens a pane in a profile and types the task prompt into the agent. */
  const taskRunnerRef = useRef<TaskRunner | null>(null);
  const registerTaskRunner = useCallback((runner: TaskRunner | null) => {
    taskRunnerRef.current = runner;
  }, []);
  /** Tasks that have a live terminal; their cards switch to it instead of running again. */
  const [openTaskIds, setOpenTaskIds] = useState<string[]>([]);
  const [, startTransition] = useTransition();

  const openPalette = useCallback(() => {
    setCheatsheetOpen(false);
    setPaletteCommandsRev((r) => r + 1);
    setPaletteOpen(true);
  }, []);

  const togglePalette = useCallback(() => {
    setPaletteOpen((open) => {
      if (!open) {
        setCheatsheetOpen(false);
        setPaletteCommandsRev((r) => r + 1);
      }
      return !open;
    });
  }, []);

  const openCheatsheet = useCallback(() => {
    setPaletteOpen(false);
    setCheatsheetOpen(true);
  }, []);

  const closeCheatsheet = useCallback(() => setCheatsheetOpen(false), []);

  const openHelp = useCallback(() => {
    setPaletteOpen(false);
    setCheatsheetOpen(false);
    setHelpOpen(true);
  }, []);

  const closeHelp = useCallback(() => setHelpOpen(false), []);

  const openShortcutsFromHelp = useCallback(() => {
    setHelpOpen(false);
    setCheatsheetOpen(true);
  }, []);

  const handleModeChange = useCallback((mode: AppMode) => {
    startTransition(() => setAppMode(mode));
  }, []);

  const openRemoteSettings = useCallback(() => {
    // The settings panel lives in the terminal view.
    handleModeChange("terminal");
    openSettings("remote");
  }, [handleModeChange]);

  const fillTaskPrompt = useCallback((taskId: string | null, prompt: string) => {
    taskFillNonce.current += 1;
    setTaskPromptFill({ nonce: taskFillNonce.current, taskId, prompt });
    handleModeChange("tasks");
  }, [handleModeChange]);

  const {
    data,
    scanning,
    enriching,
    error,
    hasData,
    ready,
    modelOverrides,
    setModelOverrides,
    reload,
  } = useInventoryScan();
  const inventoryDataRef = useRef(data);
  inventoryDataRef.current = data;

  const { state: healthState, refresh: refreshHealth } = useHealthMonitor();

  const navBadges = useMemo(() => {
    if (!healthState?.prefs.backgroundChecksEnabled) return undefined;
    const badges: Partial<Record<TabId, number>> = {};
    const doctorCount =
      healthState.doctorSummary.failCount + healthState.doctorSummary.warnCount;
    if (doctorCount > 0) badges.doctor = doctorCount;
    if (healthState.outdatedTools.length > 0) {
      badges.update = healthState.outdatedTools.length;
    }
    return Object.keys(badges).length > 0 ? badges : undefined;
  }, [healthState]);

  const tabsEnabled = ready;
  const showSpinner = scanning && !hasData && !error;

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void window.api.getOnboardingCompleted().then((res) => {
      if (cancelled) return;
      if (res.success && !res.completed) setOnboardingOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  const dismissOnboarding = useCallback(() => setOnboardingOpen(false), []);

  // Configurable (defaults: Cmd/Ctrl+K palette, Cmd/Ctrl+/ cheatsheet, Alt+1–4 modes).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shouldIgnoreShortcutForIme(e)) return;
      const keymap = getActiveKeybindings();
      const targetMode = matchModeSwitchShortcut(e, keymap);
      if (targetMode) {
        e.preventDefault();
        e.stopPropagation();
        handleModeChange(targetMode);
        return;
      }
      const m = matchShortcut(e, keymap, ["commandPalette", "cheatsheet"]);
      if (m?.id === "commandPalette") {
        e.preventDefault();
        e.stopPropagation();
        togglePalette();
        return;
      }
      if (m?.id === "cheatsheet") {
        e.preventDefault();
        e.stopPropagation();
        openCheatsheet();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [togglePalette, openCheatsheet, handleModeChange]);

  useEffect(() => {
    registerShortcutCheatsheetOpener(openCheatsheet);
    return () => registerShortcutCheatsheetOpener(null);
  }, [openCheatsheet]);

  useEffect(() => {
    if (appMode === "terminal") {
      document.documentElement.dataset.surfaceContext = "chrome";
    } else {
      delete document.documentElement.dataset.surfaceContext;
    }
    return () => {
      delete document.documentElement.dataset.surfaceContext;
    };
  }, [appMode]);

  const goTo = (tab: TabId) => {
    handleModeChange("inventory");
    startTransition(() => setActiveTab(tab));
  };

  const goToTool = (tool: ToolId) => {
    handleModeChange("tools");
    startTransition(() => setActiveTool(tool));
  };

  const selectTab = (tab: TabId) => {
    startTransition(() => setActiveTab(tab));
  };

  const selectTool = (tool: ToolId) => {
    startTransition(() => setActiveTool(tool));
  };

  const inventoryCommands = useMemo<Command[]>(() => {
    const navigate: Command[] = TABS.map((it) => ({
      id: `go-${it.id}`,
      title: `${t("cmd.go")} ${t(it.labelKey)}`,
      group: t("cmd.group.navigate"),
      icon: it.icon,
      keywords: it.id,
      run: () => goTo(it.id),
    }));
    const actions: Command[] = [
      {
        id: "mode-terminal",
        title: t("cmd.action.terminal"),
        group: t("cmd.group.actions"),
        icon: <Monitor className="h-4 w-4" />,
        run: () => handleModeChange("terminal"),
      },
      {
        id: "mode-inventory",
        title: t("cmd.action.inventory"),
        group: t("cmd.group.actions"),
        icon: <Package className="h-4 w-4" />,
        run: () => handleModeChange("inventory"),
      },
      {
        id: "mode-tools",
        title: t("cmd.action.tools"),
        group: t("cmd.group.actions"),
        icon: <Wrench className="h-4 w-4" />,
        keywords:
          "tools codec crypto time cron regex json markdown mermaid yaml yml jwt uuid nanoid diff compare text hash base64 image aes rsa ecdsa md5 timestamp unix timezone schedule regexp match replace format minify pretty beautify flowchart sequence diagram preview convert ports listen system cpu memory gpu",
        run: () => handleModeChange("tools"),
      },
      {
        id: "mode-tasks",
        title: t("cmd.action.tasks"),
        group: t("cmd.group.actions"),
        icon: <ListChecks className="h-4 w-4" />,
        keywords: "tasks prompts run saved prompt agent flow",
        run: () => handleModeChange("tasks"),
      },
      {
        id: "refresh",
        title: t("cmd.action.refresh"),
        group: t("cmd.group.actions"),
        icon: <RefreshCw className="h-4 w-4" />,
        run: () => reload(),
      },
      {
        id: "run-doctor",
        title: t("cmd.action.doctor"),
        group: t("cmd.group.actions"),
        icon: <Stethoscope className="h-4 w-4" />,
        keywords: "doctor health check",
        run: () => goTo("doctor"),
      },
      {
        id: "mcp-sync",
        title: t("cmd.action.mcpSync"),
        group: t("cmd.group.actions"),
        icon: <Plug className="h-4 w-4" />,
        keywords: "mcp sync servers",
        run: () => goTo("mcp"),
      },
      {
        id: "show-shortcuts",
        title: t("cmd.action.shortcuts"),
        group: t("cmd.group.actions"),
        icon: "⌨️",
        keywords: "keyboard shortcuts cheatsheet help",
        shortcut: cheatsheetToggleKeys(),
        run: () => openCheatsheet(),
      },
      {
        id: "show-help",
        title: t("cmd.action.help"),
        group: t("cmd.group.actions"),
        icon: <CircleHelp className="h-4 w-4" />,
        keywords: "help about author version github momentary",
        run: () => openHelp(),
      },
    ];
    return [...navigate, ...actions];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, openCheatsheet, openHelp]);

  const toolsCommands = useMemo<Command[]>(() => {
    const navigate: Command[] = TOOLS.map((it) => ({
      id: `go-tool-${it.id}`,
      title: `${t("cmd.go")} ${t(it.labelKey)}`,
      group: t("cmd.group.navigate"),
      icon: it.icon,
      keywords: it.keywords,
      run: () => goToTool(it.id),
    }));
    const actions: Command[] = [
      {
        id: "mode-terminal",
        title: t("cmd.action.terminal"),
        group: t("cmd.group.actions"),
        icon: <Monitor className="h-4 w-4" />,
        run: () => handleModeChange("terminal"),
      },
      {
        id: "mode-inventory",
        title: t("cmd.action.inventory"),
        group: t("cmd.group.actions"),
        icon: <Package className="h-4 w-4" />,
        run: () => handleModeChange("inventory"),
      },
      {
        id: "mode-tools",
        title: t("cmd.action.tools"),
        group: t("cmd.group.actions"),
        icon: <Wrench className="h-4 w-4" />,
        keywords:
          "tools codec crypto time cron regex json markdown mermaid yaml yml jwt uuid nanoid diff compare text hash base64 image aes rsa ecdsa md5 timestamp unix timezone schedule regexp match replace format minify pretty beautify flowchart sequence diagram preview convert token decode verify ports listen system cpu memory gpu",
        run: () => handleModeChange("tools"),
      },
      {
        id: "mode-tasks",
        title: t("cmd.action.tasks"),
        group: t("cmd.group.actions"),
        icon: <ListChecks className="h-4 w-4" />,
        keywords: "tasks prompts run saved prompt agent flow",
        run: () => handleModeChange("tasks"),
      },
      {
        id: "show-shortcuts",
        title: t("cmd.action.shortcuts"),
        group: t("cmd.group.actions"),
        icon: "⌨️",
        keywords: "keyboard shortcuts cheatsheet help",
        shortcut: cheatsheetToggleKeys(),
        run: () => openCheatsheet(),
      },
      {
        id: "show-help",
        title: t("cmd.action.help"),
        group: t("cmd.group.actions"),
        icon: <CircleHelp className="h-4 w-4" />,
        keywords: "help about author version github momentary",
        run: () => openHelp(),
      },
    ];
    return [...navigate, ...actions];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, openCheatsheet, openHelp]);

  const sharedModeCommands = useMemo<Command[]>(
    () => [
      {
        id: "mode-terminal",
        title: t("cmd.action.terminal"),
        group: t("cmd.group.actions"),
        icon: <Monitor className="h-4 w-4" />,
        run: () => handleModeChange("terminal"),
      },
      {
        id: "mode-inventory",
        title: t("cmd.action.inventory"),
        group: t("cmd.group.actions"),
        icon: <Package className="h-4 w-4" />,
        run: () => handleModeChange("inventory"),
      },
      {
        id: "mode-tools",
        title: t("cmd.action.tools"),
        group: t("cmd.group.actions"),
        icon: <Wrench className="h-4 w-4" />,
        keywords:
          "tools codec crypto time cron regex json markdown mermaid yaml yml jwt uuid nanoid diff compare text hash base64 image aes rsa ecdsa md5 timestamp unix timezone schedule regexp match replace format minify pretty beautify flowchart sequence diagram preview convert ports listen system cpu memory gpu",
        run: () => handleModeChange("tools"),
      },
      {
        id: "mode-tasks",
        title: t("cmd.action.tasks"),
        group: t("cmd.group.actions"),
        icon: <ListChecks className="h-4 w-4" />,
        keywords: "tasks prompts run saved prompt agent flow",
        run: () => handleModeChange("tasks"),
      },
      {
        id: "show-shortcuts",
        title: t("cmd.action.shortcuts"),
        group: t("cmd.group.actions"),
        icon: "⌨️",
        keywords: "keyboard shortcuts cheatsheet help",
        shortcut: cheatsheetToggleKeys(),
        run: () => openCheatsheet(),
      },
      {
        id: "show-help",
        title: t("cmd.action.help"),
        group: t("cmd.group.actions"),
        icon: <CircleHelp className="h-4 w-4" />,
        keywords: "help about author version github momentary",
        run: () => openHelp(),
      },
    ],
    [t, openCheatsheet, openHelp],
  );

  const requestTerminalMode = useCallback(() => {
    handleModeChange("terminal");
  }, []);

  const taskTools = useMemo(() => toolIdsFromInventory(data), [data]);

  const runTask = useCallback(
    async (request: RunTaskRequest): Promise<RunTaskResult> => {
      const runner = taskRunnerRef.current;
      if (!runner) return { ok: false, reason: "busy" };
      // Show the terminal while the pane opens (xterm needs a visible host to size itself);
      // a failed run returns to Tasks, where the page shows why.
      handleModeChange("terminal");
      const result = await runner(request);
      if (!result.ok) handleModeChange("tasks");
      return result;
    },
    [handleModeChange],
  );

  // Built only while the palette is open — inventory search + profiles in every mode.
  const commands = useMemo<Command[]>(() => {
    if (!paletteOpen) return EMPTY_COMMANDS;

    const globalSearch = buildGlobalSearchCommands(inventoryDataRef.current, t, goTo);
    const terminalCommands = terminalCommandsRef.current;
    const modeBase =
      appMode === "terminal"
        ? mergePaletteCommands(
            terminalCommands,
            sharedModeCommands.filter(
              (c) => !terminalCommands.some((tc) => tc.id === c.id),
            ),
          )
        : appMode === "tools"
          ? mergePaletteCommands(toolsCommands, terminalCommands)
          : mergePaletteCommands(inventoryCommands, terminalCommands);

    return mergePaletteCommands(modeBase, globalSearch);
  }, [
    paletteOpen,
    paletteCommandsRev,
    appMode,
    sharedModeCommands,
    inventoryCommands,
    toolsCommands,
    t,
  ]);

  const closePalette = useCallback(() => setPaletteOpen(false), []);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bg-primary text-text-primary">
      <DialogErrorBoundary scope="app update dialog">
        <Suspense fallback={null}>
          <AppUpdateModal />
        </Suspense>
      </DialogErrorBoundary>
      <UsageBillingAlertToast onOpenUsage={() => goTo("usage")} />
      <AppUpdatedToast />
      {onboardingOpen && (
        <DialogErrorBoundary scope="onboarding dialog" onClose={dismissOnboarding}>
          <Suspense fallback={null}>
            <OnboardingModal
              open
              data={data}
              onComplete={dismissOnboarding}
              onSwitchMode={handleModeChange}
            />
          </Suspense>
        </DialogErrorBoundary>
      )}
      {paletteOpen && (
        <DialogErrorBoundary scope="command palette" onClose={closePalette}>
          <Suspense fallback={null}>
            <CommandPalette open commands={commands} onClose={closePalette} />
          </Suspense>
        </DialogErrorBoundary>
      )}
      {cheatsheetOpen && (
        <DialogErrorBoundary scope="shortcut cheatsheet" onClose={closeCheatsheet}>
          <Suspense fallback={null}>
            <ShortcutCheatsheet
              open
              tone={appMode === "terminal" ? "chrome" : "default"}
              onClose={closeCheatsheet}
            />
          </Suspense>
        </DialogErrorBoundary>
      )}
      {helpOpen && (
        <DialogErrorBoundary scope="help dialog" onClose={closeHelp}>
          <Suspense fallback={null}>
            <HelpDialog
              open
              tone={appMode === "terminal" ? "chrome" : "default"}
              onClose={closeHelp}
              onOpenShortcuts={openShortcutsFromHelp}
            />
          </Suspense>
        </DialogErrorBoundary>
      )}

      <header
        className={`app-title-bar app-drag flex h-10 shrink-0 items-center gap-2 border-b transition-colors duration-300 ${
          IS_MAC ? "pl-[78px]" : "pl-2.5"
        } ${
          appMode === "terminal"
            ? "border-chrome-border bg-chrome-bg text-chrome-text"
            : "border-border bg-bg-primary text-text-primary"
        }`}
      >
        <TitleBarBrand tone={titleBarTone} />
        <span
          aria-hidden
          className={`h-4 w-px shrink-0 ${
            appMode === "terminal" ? "bg-chrome-border-strong" : "bg-border"
          }`}
        />
        <div className="app-no-drag shrink-0">
          <AppModeSwitch mode={appMode} onChange={handleModeChange} />
        </div>

        {/* Wide windows only: at the default 1200px it pushes "+ Pane" under the buttons on the right. */}
        {appMode === "terminal" && (scanning || enriching) && (
          <span className="shrink-0 px-3 text-[11px] text-text-secondary max-2xl:hidden">
            {scanning && t("app.detectingShort")}
            {scanning && enriching && " · "}
            {enriching && t("app.loadingModels")}
          </span>
        )}

        {/* Terminal mode's profile chip and pane actions portal in here (see ChatTab). */}
        <div
          id={TITLE_BAR_TERMINAL_SLOT_ID}
          data-surface="chrome"
          className={appMode === "terminal" ? "flex min-w-0 flex-1 items-center" : "hidden"}
        />

        <div className="app-no-drag ml-auto flex shrink-0 items-center gap-1.5 pl-2">
          <RemoteConnectedIndicator onOpenSettings={openRemoteSettings} />
          <button
            type="button"
            onClick={openPalette}
            title={t("app.cmdk")}
            className={`flex cursor-pointer items-center gap-1.5 rounded-[22px] border px-2 py-1 text-[11px] transition-colors duration-150 ${
              appMode === "terminal"
                ? "border-chrome-border-strong bg-chrome-surface text-chrome-text-secondary hover:border-chrome-border-hover hover:bg-chrome-hover hover:text-chrome-text"
                : "border-border bg-bg-secondary text-text-secondary hover:border-border-strong hover:text-text-primary"
            }`}
          >
            <span>{t("app.cmdk")}</span>
            <kbd
              className={`rounded border px-1 text-[10px] ${
                appMode === "terminal"
                  ? "border-chrome-border-subtle bg-chrome-surface-raised text-chrome-text-faint"
                  : "border-border-subtle bg-bg-card text-text-tertiary"
              }`}
            >
              {IS_MAC ? "⌘K" : "Ctrl K"}
            </kbd>
          </button>

          <button
            type="button"
            onClick={openHelp}
            title={t("app.help")}
            aria-label={t("app.help")}
            className={`flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-full border transition-colors duration-150 ${
              appMode === "terminal"
                ? "border-chrome-border-strong bg-chrome-surface text-chrome-text-secondary hover:border-chrome-border-hover hover:bg-chrome-hover hover:text-chrome-text"
                : "border-border bg-bg-secondary text-text-secondary hover:border-border-strong hover:text-text-primary"
            }`}
          >
            <CircleHelp aria-hidden className="h-3.5 w-3.5" />
          </button>

          {appMode === "inventory" && (
            <button
              type="button"
              onClick={reload}
              disabled={scanning && !hasData}
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-bg-secondary px-2.5 py-1 text-[11px] text-text-primary transition-colors duration-150 hover:border-accent hover:bg-bg-card disabled:opacity-50"
            >
              {scanning && hasData ? (
                <WarmTypingDots tone="warm" size="sm" />
              ) : (
                <RefreshCw aria-hidden className="h-3 w-3 text-text-secondary" />
              )}
              {t("app.refresh")}
            </button>
          )}
        </div>
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <main
          data-active={appMode === "terminal"}
          className="ui-mode-panel absolute inset-0 flex h-full min-h-0 flex-col overflow-hidden"
        >
          {/* No resetKey: mounting ChatTab again starts new sessions, so only the user does that. */}
          <ViewErrorBoundary
            scope="terminal mode"
            name={t("app.mode.terminal")}
            tone="chrome"
            note={t("errorBoundary.view.terminalNote")}
          >
            <Suspense fallback={<Spinner label={t("profile.loading")} />}>
              <ChatTab
                data={data}
                active={appMode === "terminal"}
                inventoryScanning={scanning}
                onRegisterCommands={registerTerminalCommands}
                onRequestTerminalMode={requestTerminalMode}
                onRegisterTaskRunner={registerTaskRunner}
                onTaskPanesChange={setOpenTaskIds}
                onFillTaskPrompt={fillTaskPrompt}
              />
            </Suspense>
          </ViewErrorBoundary>
        </main>

        <div
          data-active={appMode === "inventory"}
          className="ui-mode-panel absolute inset-0 flex overflow-hidden"
        >
          <InventoryNav
            items={TABS}
            active={activeTab}
            onSelect={selectTab}
            disabled={!tabsEnabled && activeTab !== "usage"}
            badges={navBadges}
          />
          <main className="@container min-w-0 flex-1 overflow-y-auto px-3 pt-4 pb-8 sm:px-5 sm:pt-5 sm:pb-10 lg:px-6">
            <div className="mx-auto w-full max-w-[1400px]">
              <ViewTransition viewKey={activeTab}>
                {showSpinner && activeTab !== "usage" && <Spinner label={t("app.detecting")} />}
                {error && !hasData && activeTab !== "usage" && (
                  <p className="py-10 text-center text-text-secondary">
                    {t("app.loadInventoryFailed")}
                  </p>
                )}
                {hasData && (
                  <ViewErrorBoundary
                    scope={`inventory tab ${activeTab}`}
                    name={t(TAB_LABEL_KEYS[activeTab])}
                    resetKey={appMode}
                  >
                    <Suspense fallback={<Spinner label={t("profile.loading")} />}>
                      {activeTab === "overview" && (
                        <OverviewTab
                          data={data}
                          modelOverrides={modelOverrides}
                          healthState={healthState}
                          onGoDoctor={() => goTo("doctor")}
                          onGoUpdate={() => goTo("update")}
                          onRefreshHealth={refreshHealth}
                          onRefresh={reload}
                        />
                      )}
                      {activeTab === "models" && <ModelsTab data={data} />}
                      {activeTab === "skills" && (
                        <SkillsTab data={data} onOpenMcpSync={() => selectTab("mcp")} />
                      )}
                      {activeTab === "mcp" && <McpTab data={data} />}
                      {activeTab === "instructions" && <InstructionsTab />}
                      {activeTab === "config" && <ConfigTab data={data} onRefresh={reload} />}
                      {activeTab === "doctor" && <DoctorTab data={data} onRefresh={reload} />}
                      {activeTab === "update" && <UpdateTab data={data} onRefresh={reload} />}
                    </Suspense>
                  </ViewErrorBoundary>
                )}
                {activeTab === "usage" && (
                  <ViewErrorBoundary
                    scope={`inventory tab ${activeTab}`}
                    name={t(TAB_LABEL_KEYS[activeTab])}
                    resetKey={appMode}
                  >
                    <Suspense fallback={<Spinner label={t("profile.loading")} />}>
                      <UsageTab />
                    </Suspense>
                  </ViewErrorBoundary>
                )}
              </ViewTransition>
            </div>
          </main>
        </div>

        <div
          data-active={appMode === "tools"}
          className="ui-mode-panel absolute inset-0 flex overflow-hidden"
        >
          <InventoryNav
            items={TOOLS}
            active={activeTool}
            onSelect={selectTool}
            sectionLabelKey="app.nav.tools"
            filterable
          />
          <main className="@container min-w-0 flex-1 overflow-y-auto px-3 pt-4 pb-8 sm:px-5 sm:pt-5 sm:pb-10 lg:px-6">
            <div className="mx-auto w-full max-w-[1400px]">
              <ViewTransition viewKey={activeTool}>
                <ViewErrorBoundary
                  scope={`tool ${activeTool}`}
                  name={t(TOOL_LABEL_KEYS[activeTool])}
                  resetKey={appMode}
                >
                  <Suspense fallback={<Spinner label={t("profile.loading")} />}>
                    {activeTool === "codec" && <CodecToolsTab />}
                    {activeTool === "crypto" && <CryptoToolsTab />}
                    {activeTool === "time" && <TimeToolsTab />}
                    {activeTool === "cron" && <CronToolsTab />}
                    {activeTool === "regex" && <RegexToolsTab />}
                    {activeTool === "json" && <JsonToolsTab />}
                    {activeTool === "markdown" && <MarkdownToolsTab />}
                    {activeTool === "mermaid" && <MermaidToolsTab />}
                    {activeTool === "yaml" && <YamlJsonToolsTab />}
                    {activeTool === "jwt" && <JwtToolsTab />}
                    {activeTool === "uuid" && <UuidToolsTab />}
                    {activeTool === "diff" && <DiffToolsTab />}
                    {activeTool === "system" && <SystemToolsTab active={appMode === "tools"} />}
                    {activeTool === "ports" && <PortsToolsTab active={appMode === "tools"} />}
                    {activeTool === "wsl" && <WslToolsTab active={appMode === "tools"} />}
                  </Suspense>
                </ViewErrorBoundary>
              </ViewTransition>
            </div>
          </main>
        </div>

        <div
          data-active={appMode === "tasks"}
          className="ui-mode-panel absolute inset-0 flex h-full min-h-0 flex-col overflow-hidden"
        >
          <ViewErrorBoundary
            scope="tasks mode"
            name={t("app.mode.tasks")}
            resetKey={appMode}
          >
            <Suspense fallback={<Spinner label={t("tasks.loading")} />}>
              <TasksTab
                active={appMode === "tasks"}
                onRunTask={runTask}
                openTaskIds={openTaskIds}
                availableTools={taskTools}
                promptFill={taskPromptFill}
                onPromptFillConsumed={() => setTaskPromptFill(null)}
              />
            </Suspense>
          </ViewErrorBoundary>
        </div>
      </div>
    </div>
  );
}
