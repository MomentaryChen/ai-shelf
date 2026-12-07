import { createElement, useMemo } from "react";
import {
  AppWindow,
  Columns3,
  FolderGit2,
  History,
  MessagesSquare,
  Search,
  Inbox,
  LayoutGrid,
  LayoutPanelLeft,
  Monitor,
  Radio,
  Rows3,
  RotateCcw,
  Terminal,
  User,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { Command } from "../components/CommandPalette";
import type { ProfileForest, ProviderEntry, SavedCommandSnippet } from "../types";
import { findProviderEntry } from "../utils/claude-cursor-diff";
import { digitShortcutKeys, shortcutKeys } from "../shortcuts/shortcut-registry";
import { toolLabel } from "../utils";
import type { LayoutPreset } from "../terminal/layout-presets";

export interface TerminalCommandActions {
  addPane: (tool: string) => void | Promise<void>;
  openExternal: (tool: string) => void | Promise<void>;
  activateProfile: (profileId: string) => void | Promise<void>;
  /** Send a command line to every open pane (always all, regardless of broadcast toggle). */
  broadcastCommand: (text: string) => void;
  /** Run a saved snippet on a profile (focused pane or broadcast when flagged). */
  runSavedCommand: (profileId: string, command: string, broadcast: boolean) => void | Promise<void>;
  /** Create a git worktree from the focused pane's repo and open a pane there. */
  newWorktreePane: () => void;
  /** Open the OSC 133 command history panel. */
  openCommandHistory?: () => void;
  /** Search terminal output across every profile. */
  openOutputSearch?: () => void;
  /** Open the past agent conversations (Claude Code) browser. */
  openConversationHistory?: () => void;
  /** Jump to the next pane in the attention inbox (any profile). */
  jumpNextAttention?: () => void;
  /** Rearrange the panes on screen into a preset. */
  applyLayoutPreset?: (preset: LayoutPreset) => void;
  /** Reopen the most recently closed pane (Ctrl+Shift+T). */
  reopenClosedPane?: () => void;
}

export interface TerminalCommandOptions {
  /** Group whose profiles map to the Ctrl+1–9 quick-switch shortcuts. */
  currentGroupId: string | null;
  /** Number of open panes; the broadcast command is hidden when there are none. */
  paneCount: number;
  /** Saved snippets for the active profile (palette quick-run). */
  savedCommands: SavedCommandSnippet[];
  /** Panes in the attention inbox (waiting on the user, any profile). */
  attentionCount?: number;
  /** Panes on screen (minimized / popped-out excluded); layout presets need two. */
  shownPaneCount?: number;
  /** Label of the pane "reopen closed pane" would bring back; null hides the command. */
  reopenClosedLabel?: string | null;
}

/** Plain .ts file — build lucide icon elements without JSX. */
const icon = (Icon: LucideIcon) => createElement(Icon, { className: "h-4 w-4" });

export function useTerminalCommands(
  t: (key: import("../i18n/messages/en").MessageKey, params?: Record<string, string | number>) => string,
  data: ProviderEntry[],
  forest: ProfileForest | null,
  activeProfileId: string | null,
  options: TerminalCommandOptions,
  actions: TerminalCommandActions,
): Command[] {
  const { addPane, openExternal, activateProfile, broadcastCommand, runSavedCommand, newWorktreePane } =
    actions;
  const {
    openCommandHistory,
    openOutputSearch,
    openConversationHistory,
    jumpNextAttention,
    applyLayoutPreset,
    reopenClosedPane,
  } = actions;
  const {
    currentGroupId,
    paneCount,
    savedCommands,
    attentionCount = 0,
    shownPaneCount = 0,
    reopenClosedLabel = null,
  } = options;

  return useMemo(() => {
    const available = data.filter((e) => e.available);
    const claude = findProviderEntry(data, "claude");
    const cursor = findProviderEntry(data, "cursor");
    const cmds: Command[] = [];

    if (paneCount > 0) {
      cmds.push({
        id: "broadcast-command",
        title: t("cmd.terminal.broadcast"),
        group: t("cmd.group.agents"),
        icon: icon(Radio),
        keywords: "broadcast send all panes command run",
        input: {
          placeholder: t("cmd.input.broadcastPlaceholder"),
          onSubmit: (value) => broadcastCommand(value),
        },
      });
    }

    if (reopenClosedLabel !== null && reopenClosedPane) {
      cmds.push({
        id: "reopen-closed-pane",
        title: t("pane.reopenClosed.named", { name: reopenClosedLabel }),
        group: t("cmd.group.agents"),
        icon: icon(RotateCcw),
        keywords: "reopen closed pane terminal undo close restore last recently",
        shortcut: shortcutKeys("reopenClosedPane"),
        run: () => reopenClosedPane(),
      });
    }

    if (paneCount > 0) {
      cmds.push({
        id: "new-worktree-pane",
        title: t("git.worktree.cmd"),
        group: t("cmd.group.agents"),
        icon: icon(FolderGit2),
        keywords: "git worktree branch new pane split parallel agent",
        run: () => newWorktreePane(),
      });
    }

    if (openOutputSearch) {
      cmds.push({
        id: "output-search",
        title: t("outputSearch.open"),
        group: t("cmd.group.agents"),
        icon: icon(Search),
        keywords: "search output terminal profile pane find across all scrollback",
        shortcut: shortcutKeys("searchOutput"),
        run: () => openOutputSearch(),
      });
    }

    if (paneCount > 0 && openCommandHistory) {
      cmds.push({
        id: "command-history",
        title: t("terminal.history.open"),
        group: t("cmd.group.agents"),
        icon: icon(History),
        keywords: "command history recent commands rerun search osc 133 shell",
        shortcut: shortcutKeys("commandHistory"),
        run: () => openCommandHistory(),
      });
    }

    if (openConversationHistory) {
      cmds.push({
        id: "conversation-history",
        title: t("conversations.open"),
        group: t("cmd.group.agents"),
        icon: icon(MessagesSquare),
        keywords: "conversation history resume past session claude transcript search chat",
        run: () => openConversationHistory(),
      });
    }

    if (jumpNextAttention) {
      cmds.push({
        id: "attention-next",
        title:
          attentionCount > 0
            ? t("pane.agent.inbox.jumpNextCount", { count: attentionCount })
            : t("pane.agent.inbox.jumpNext"),
        group: t("cmd.group.agents"),
        icon: icon(Inbox),
        keywords: "attention inbox waiting input next pane agent permission finished jump",
        shortcut: shortcutKeys("nextAttentionPane"),
        run: () => jumpNextAttention(),
      });
    }

    if (shownPaneCount > 1 && applyLayoutPreset) {
      const presets = [
        ["columns", "layoutColumns", Columns3, "columns side by side horizontal"],
        ["rows", "layoutRows", Rows3, "rows stacked vertical"],
        ["grid", "layoutGrid", LayoutGrid, "grid tile square"],
        ["main-side", "layoutMainSide", LayoutPanelLeft, "main side master focus large"],
      ] as const;
      for (const [preset, shortcutId, Icon, keywords] of presets) {
        cmds.push({
          id: `layout-preset-${preset}`,
          title: t(`shortcuts.pane.${shortcutId}`),
          group: t("pane.layout.menu"),
          icon: icon(Icon),
          keywords: `layout preset arrange panes split ${keywords}`,
          shortcut: shortcutKeys(shortcutId),
          run: () => applyLayoutPreset(preset),
        });
      }
    }

    if (paneCount > 0 && savedCommands.length > 0) {
      for (const snippet of savedCommands) {
        cmds.push({
          id: `saved-cmd-${snippet.id}`,
          title: snippet.broadcast
            ? t("cmd.terminal.runSavedBroadcast", { name: snippet.name })
            : t("cmd.terminal.runSaved", { name: snippet.name }),
          group: t("cmd.group.savedCommands"),
          icon: snippet.broadcast ? "📡" : "⚡",
          keywords: `${snippet.name} ${snippet.command} saved snippet command`,
          run: () => {
            if (!activeProfileId) return;
            void runSavedCommand(activeProfileId, snippet.command, snippet.broadcast ?? false);
          },
        });
      }
    }

    if (claude?.available && cursor?.available) {
      cmds.push({
        id: "open-claude-cursor",
        title: t("cmd.terminal.openClaudeCursor"),
        group: t("cmd.group.agents"),
        icon: icon(Zap),
        keywords: "claude cursor agent",
        run: () => {
          void (async () => {
            await addPane("claude");
            await addPane(cursor.tool);
          })();
        },
      });
    }

    for (const entry of available) {
      cmds.push({
        id: `open-inapp-${entry.tool}`,
        title: t("cmd.terminal.openInApp", { tool: toolLabel(entry.tool) }),
        group: t("cmd.group.agents"),
        icon: icon(Monitor),
        keywords: `${entry.tool} in-app terminal`,
        run: () => void addPane(entry.tool),
      });
    }

    const profiles =
      forest?.groups.flatMap((g) =>
        g.profiles.map((p, idx) => ({
          ...p,
          groupName: g.name,
          // Ctrl+1–9 only switch within the currently displayed group.
          shortcut:
            g.id === currentGroupId && idx < 9
              ? digitShortcutKeys("profileByIndex", idx)
              : undefined,
        })),
      ) ?? [];

    for (const profile of profiles) {
      const active = profile.id === activeProfileId;
      cmds.push({
        id: `profile-${profile.id}`,
        title: active
          ? t("cmd.terminal.switchProfileActive", { name: profile.name })
          : t("cmd.terminal.switchProfile", { name: profile.name }),
        group: t("cmd.group.profiles"),
        icon: icon(User),
        keywords: `${profile.name} ${profile.groupName} profile`,
        shortcut: profile.shortcut,
        run: () => void activateProfile(profile.id),
      });
    }

    for (const entry of available) {
      cmds.push({
        id: `open-external-${entry.tool}`,
        title: t("cmd.terminal.openExternal", { tool: toolLabel(entry.tool) }),
        group: t("cmd.group.external"),
        icon: icon(AppWindow),
        keywords: `${entry.tool} external terminal`,
        run: () => void openExternal(entry.tool),
      });
    }

    cmds.push({
      id: "open-external-shell",
      title: t("cmd.terminal.openExternalShell"),
      group: t("cmd.group.external"),
      icon: icon(Terminal),
      keywords: "shell external terminal plain",
      run: () => void openExternal("shell"),
    });

    return cmds;
  }, [
    t,
    data,
    forest,
    activeProfileId,
    currentGroupId,
    paneCount,
    savedCommands,
    attentionCount,
    shownPaneCount,
    reopenClosedLabel,
    addPane,
    openExternal,
    activateProfile,
    broadcastCommand,
    runSavedCommand,
    newWorktreePane,
    openCommandHistory,
    openOutputSearch,
    openConversationHistory,
    jumpNextAttention,
    applyLayoutPreset,
    reopenClosedPane,
  ]);
}
