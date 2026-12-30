import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  FolderOpen,
  ChevronDown,
  MoreHorizontal,
  Search,
  Plus,
  Minus,
  Settings2,
  X,
} from "lucide-react";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale } from "../i18n/LocaleProvider";
import { useSlideDirection } from "../hooks/useSlideDirection";
import { slideClassName } from "../utils/workspace-slide";
import { AccountSidebar } from "./AccountSidebar";
import { EmptyState } from "./EmptyState";
import { writeProfilePaneDrag } from "../terminal/profile-pane-display";
import { hitPaneDropZone1D } from "../terminal/pane-drop-zone";
import { EditablePaneTitle } from "./EditablePaneTitle";
import { ToolLogo } from "./ToolLogo";
import { BackgroundAttentionBadge } from "./BackgroundAttentionBadge";
import { PaneAgentStatusLight } from "./PaneAgentStatusDot";
import type { PaneAgentStatus } from "../../shared/pane-agent-state.js";
import type { BackgroundAttentionKind } from "../../shared/background-agent-attention.js";
import { profileToolLabel } from "../utils/available-tools";
import {
  profileAccentMarkerStyle,
  profileSidebarProfileActiveStyle,
  profileSidebarTerminalStyle,
} from "../utils/profile-colors";

function tryCloseTerminalOnMiddleClick(
  e: { button: number; preventDefault(): void; stopPropagation(): void },
  canClose: boolean,
  onClose: (() => void) | undefined,
): void {
  if (e.button !== 1 || !canClose || !onClose) return;
  e.preventDefault();
  e.stopPropagation();
  onClose();
}

export interface SidebarGroup {
  id: string;
  name: string;
  icon?: ReactNode;
  profileCount?: number;
  agentAttention?: BackgroundAttentionKind | null;
}

export interface SidebarNavItem {
  id: string;
  label: string;
  icon: ReactNode;
}

export interface SidebarProfile {
  name: string;
  email: string;
  avatarUrl?: string;
}

export interface SidebarProfileItem {
  id: string;
  name: string;
  defaultTool?: string;
  terminalCount: number;
  broadcastInput?: boolean;
  accentColor?: string | null;
  savedCommands?: SidebarSavedCommandItem[];
  terminals?: SidebarTerminalItem[];
  /** Background agent attention summary (non-active profiles only). */
  agentAttention?: { kind: BackgroundAttentionKind; count: number } | null;
  /** Strongest live agent status across this profile's terminals (null = all idle). */
  agentStatus?: PaneAgentStatus | null;
}

export interface SidebarSavedCommandItem {
  id: string;
  name: string;
  command: string;
  broadcast?: boolean;
}

export interface SidebarTerminalItem {
  id: string;
  profileId: string;
  tool?: string;
  label: string;
  description?: string;
  live?: boolean;
  minimized?: boolean;
  /** Background agent attention for this terminal (non-active profiles only). */
  agentAttention?: BackgroundAttentionKind | null;
  /** Live agent status for this terminal (running / waiting / stalled light). */
  agentStatus?: PaneAgentStatus | null;
}

interface SidebarProps {
  groups: SidebarGroup[];
  currentGroupId: string;
  profiles?: SidebarProfileItem[];
  activeProfileId?: string | null;
  activeTerminalId?: string | null;
  navItems?: SidebarNavItem[];
  activeNavId?: string;
  /** When true, render the icon rail. The shell may already be mid-animation. */
  collapsed?: boolean;
  onGroupChange?: (groupId: string) => void;
  onCreateGroup?: () => void;
  onRenameGroup?: (groupId: string) => void;
  onDeleteGroup?: (groupId: string) => void;
  onOpenWeekSheet?: (groupId: string) => void;
  onCreateProfile?: (groupId: string) => void;
  onProfileSelect?: (profileId: string) => void;
  onProfileReorder?: (
    dragProfileId: string,
    dropProfileId: string,
    zone: "above" | "below",
  ) => void;
  onProfileMoveToGroup?: (profileId: string, targetGroupId: string) => void;
  onProfileSettings?: (profileId: string) => void;
  onProfileOpenFolder?: (profileId: string) => void;
  onProfileAddTerminal?: (profileId: string) => void;
  onProfileToggleBroadcast?: (profileId: string, enabled: boolean) => void;
  onTerminalSelect?: (
    profileId: string,
    terminalId: string,
    opts?: { placeBeside?: boolean },
  ) => void;
  onTerminalRename?: (profileId: string, terminalId: string, title: string) => void;
  onTerminalClose?: (profileId: string, terminalId: string) => void;
  onTerminalMinimize?: (profileId: string, terminalId: string) => void;
  onTerminalRestore?: (profileId: string, terminalId: string) => void;
  onTerminalReorder?: (
    profileId: string,
    dragTerminalId: string,
    dropTerminalId: string,
    zone: "above" | "below",
  ) => void;
  onSavedCommandRun?: (
    profileId: string,
    command: string,
    broadcast: boolean,
  ) => void;
  onProfilePaneDragChange?: (active: boolean) => void;
  /** A live terminal row was dragged and released where nothing in this window took it. */
  onTerminalDragOut?: (profileId: string, terminalId: string) => void;
  onNavChange?: (itemId: string) => void;
  /** Terminal settings are showing in place of the terminal column. */
  settingsOpen?: boolean;
  /** Open or close terminal settings in the terminal column. */
  onOpenSettings?: () => void;
}

const defaultNavItems: SidebarNavItem[] = [];

export function Sidebar({
  groups,
  currentGroupId,
  profiles = [],
  activeProfileId = null,
  activeTerminalId = null,
  navItems = defaultNavItems,
  activeNavId = navItems[0]?.id,
  collapsed = false,
  onGroupChange,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onOpenWeekSheet,
  onCreateProfile,
  onProfileSelect,
  onProfileReorder,
  onProfileMoveToGroup,
  onProfileSettings,
  onProfileOpenFolder,
  onProfileAddTerminal,
  onProfileToggleBroadcast,
  onTerminalSelect,
  onTerminalRename,
  onTerminalClose,
  onTerminalMinimize,
  onTerminalRestore,
  onTerminalReorder,
  onSavedCommandRun,
  onProfilePaneDragChange,
  onTerminalDragOut,
  onNavChange,
  settingsOpen = false,
  onOpenSettings,
}: SidebarProps) {
  const { t } = useLocale();
  const [expandedProfiles, setExpandedProfiles] = useState<Set<string>>(new Set());
  const [draggingProfileId, setDraggingProfileId] = useState<string | null>(null);
  const [dragOverProfile, setDragOverProfile] = useState<{ id: string; zone: "above" | "below" } | null>(null);
  const profileDragTimerRef = useRef<number | undefined>(undefined);
  const [dragOverGroupId, setDragOverGroupId] = useState<string | null>(null);
  const [draggingTerminal, setDraggingTerminal] = useState<{ profileId: string; terminalId: string } | null>(null);
  const [dragOverTerminal, setDragOverTerminal] = useState<{ profileId: string; terminalId: string; zone: "above" | "below" } | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [profileMenuOpenId, setProfileMenuOpenId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
  }, [searchOpen]);

  const endProfileDrag = () => {
    window.clearTimeout(profileDragTimerRef.current);
    setDraggingProfileId(null);
    setDragOverProfile(null);
    setDragOverGroupId(null);
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setQuery("");
  };

  const currentGroup = useMemo(
    () => groups.find((g) => g.id === currentGroupId) ?? groups[0],
    [groups, currentGroupId],
  );

  useEffect(() => {
    if (!activeProfileId) return;
    setExpandedProfiles((prev) => new Set(prev).add(activeProfileId));
  }, [activeProfileId]);

  const filteredProfiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p) => {
      if (p.name.toLowerCase().includes(q)) return true;
      return (p.terminals ?? []).some((t) => {
        const label = t.label?.toLowerCase() ?? "";
        const desc = t.description?.toLowerCase() ?? "";
        return label.includes(q) || desc.includes(q);
      });
    });
  }, [profiles, query]);

  const collapsedTerminals = useMemo(() => {
    if (!collapsed) return [];
    const active = profiles.find((p) => p.id === activeProfileId);
    if (active) return (active.terminals ?? []).slice(0, 24);
    return profiles.flatMap((p) => p.terminals ?? []).slice(0, 24);
  }, [collapsed, profiles, activeProfileId]);

  const groupMotion = useSlideDirection(currentGroup?.id ?? null, groups);
  const groupEnterClass = slideClassName(groupMotion.direction, "profile-slide", groupMotion.epoch);
  const profileListRef = useRef<HTMLDivElement>(null);
  const activeListedProfile = filteredProfiles.find((p) => p.id === activeProfileId) ?? null;
  const [activeIndicator, setActiveIndicator] = useState<{
    groupId: string;
    top: number;
    height: number;
  } | null>(null);

  useLayoutEffect(() => {
    const root = profileListRef.current;
    const groupId = currentGroup?.id ?? "";
    if (!root || !activeListedProfile) {
      setActiveIndicator(null);
      return;
    }
    const row = root.querySelector<HTMLElement>(
      `[data-profile-header="${CSS.escape(activeListedProfile.id)}"]`,
    );
    if (!row) {
      setActiveIndicator(null);
      return;
    }
    const measure = () => {
      const top = Math.round((row.getBoundingClientRect().top - root.getBoundingClientRect().top) * 10) / 10;
      const height = Math.round(row.getBoundingClientRect().height * 10) / 10;
      setActiveIndicator((prev) =>
        prev && prev.groupId === groupId && prev.top === top && prev.height === height
          ? prev
          : { groupId, top, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(row);
    return () => observer.disconnect();
  }, [activeListedProfile, currentGroup?.id, expandedProfiles, filteredProfiles, collapsed, query]);

  const shownIndicator =
    activeListedProfile && activeIndicator && activeIndicator.groupId === (currentGroup?.id ?? "")
      ? activeIndicator
      : null;

  return (
    <aside
      className="flex h-full w-full flex-col border-r border-chrome-border bg-chrome-bg transition-all duration-200"
    >
      <div className="flex h-12 items-center border-b border-chrome-border/80 pl-2 pr-12">
        {!collapsed && (
          <span className="min-w-0 flex-1 truncate px-1 text-xs font-medium text-chrome-text-muted">
            {t("workspace.title")}
          </span>
        )}
      </div>

      <div className="p-2">
        <div className={collapsed ? "flex justify-center" : undefined}>
          <WorkspaceSwitcher
            groups={groups}
            currentGroupId={currentGroupId}
            collapsed={collapsed}
            onGroupChange={onGroupChange}
            onCreateGroup={onCreateGroup}
            onRenameGroup={onRenameGroup}
            onDeleteGroup={onDeleteGroup}
            onOpenWeekSheet={onOpenWeekSheet}
          />
        </div>
      </div>

      <nav className="flex-1 min-h-0 space-y-1 overflow-y-auto px-2 py-1">
        {collapsed && (
          <div className="space-y-1">
            {collapsedTerminals.map((terminal) => {
              const terminalActive = terminal.id === activeTerminalId;
              const profileActive = terminal.profileId === activeProfileId;
              const canMiddleClose = profileActive && terminal.live === true;
              const collapsedTitle = terminal.description
                ? `${terminal.label}\n${terminal.description}`
                : terminal.label;
              return (
                <button
                  key={terminal.id}
                  type="button"
                  draggable={terminal.live === true}
                  onDragStart={(e) => {
                    if (terminal.live !== true) return;
                    writeProfilePaneDrag(e.dataTransfer, {
                      profileId: terminal.profileId,
                      paneId: terminal.id,
                    });
                    onProfilePaneDragChange?.(true);
                  }}
                  onDragEnd={(e) => {
                    onProfilePaneDragChange?.(false);
                    if (e.dataTransfer.dropEffect === "none") {
                      onTerminalDragOut?.(terminal.profileId, terminal.id);
                    }
                  }}
                  title={
                    canMiddleClose
                      ? `${collapsedTitle} · ${t("profile.middleClickClose")}`
                      : collapsedTitle
                  }
                  onMouseDown={(e) =>
                    tryCloseTerminalOnMiddleClick(e, canMiddleClose, () =>
                      onTerminalClose?.(terminal.profileId, terminal.id),
                    )
                  }
                  onClick={() => onTerminalSelect?.(terminal.profileId, terminal.id)}
                  className={`flex h-8 w-full items-center justify-center rounded-md transition-colors ${
                    terminalActive
                      ? "bg-chrome-hover text-chrome-text"
                      : "text-chrome-text-muted hover:bg-chrome-hover hover:text-chrome-text"
                  }`}
                >
                  <span className="relative inline-flex">
                    <ToolLogo tool={terminal.tool ?? "shell"} size={14} />
                    {terminal.agentAttention ? (
                      <BackgroundAttentionBadge
                        kind={terminal.agentAttention}
                        className="absolute -right-1 -top-1 ring-2 ring-chrome-surface"
                      />
                    ) : (
                      <PaneAgentStatusLight
                        status={terminal.agentStatus}
                        className="absolute -right-1 -top-1 ring-2 ring-chrome-surface"
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {navItems.map((item) => {
          const active = item.id === activeNavId;
          return (
            <button
              key={item.id}
              type="button"
              className={`flex w-full items-center rounded-lg px-2.5 py-2 text-sm transition-all duration-200 ${
                active
                  ? "bg-chrome-hover text-chrome-text"
                  : "text-chrome-text-muted hover:bg-chrome-hover hover:text-chrome-text"
              } ${collapsed ? "justify-center px-0" : "gap-2.5"}`}
              onClick={() => onNavChange?.(item.id)}
              title={collapsed ? item.label : undefined}
            >
              <span>{item.icon}</span>
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}

        {!collapsed && (
          <>
            <div className="mt-3 flex items-center gap-1 px-1">
              <div className="min-w-0 flex-1 px-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-chrome-text-muted">
                {t("profile.title")}
              </div>
              {currentGroup && (
                <IconAction
                  title={t("profile.new")}
                  onClick={() => onCreateProfile?.(currentGroup.id)}
                >
                  <Plus className="h-3.5 w-3.5" />
                </IconAction>
              )}
              <IconAction
                title={searchOpen ? t("profile.hideSearch") : t("profile.showSearch")}
                onClick={() => {
                  if (searchOpen) {
                    closeSearch();
                    return;
                  }
                  setSearchOpen(true);
                }}
              >
                <Search
                  className={`h-3.5 w-3.5 ${searchOpen || query.trim() ? "text-chrome-accent-text" : ""}`}
                />
              </IconAction>
              <IconAction
                title={
                  filteredProfiles.length > 0 &&
                  filteredProfiles.every((p) => expandedProfiles.has(p.id))
                    ? t("profile.collapseAll")
                    : t("profile.expandAll")
                }
                onClick={() => {
                  const allExpanded =
                    filteredProfiles.length > 0 &&
                    filteredProfiles.every((p) => expandedProfiles.has(p.id));
                  if (allExpanded) {
                    setExpandedProfiles(new Set());
                    return;
                  }
                  setExpandedProfiles(new Set(filteredProfiles.map((p) => p.id)));
                }}
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${
                    filteredProfiles.length > 0 &&
                    filteredProfiles.every((p) => expandedProfiles.has(p.id))
                      ? "rotate-180"
                      : ""
                  }`}
                />
              </IconAction>
            </div>
            {searchOpen && (
              <div className="mt-1 flex items-center gap-1 px-1">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-chrome-text-dim" />
                  <Input
                    ref={searchInputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        closeSearch();
                      }
                    }}
                    placeholder={t("profile.search")}
                    aria-label={t("profile.search")}
                    className="h-7 border-chrome-border-input bg-chrome-surface pl-7 pr-7 text-[11px] text-chrome-text placeholder:text-chrome-text-dim focus-visible:border-chrome-border-focus"
                  />
                  {query.trim() ? (
                    <button
                      type="button"
                      title={t("profile.clearSearch")}
                      onClick={() => {
                        setQuery("");
                        searchInputRef.current?.focus();
                      }}
                      className="absolute right-1.5 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-chrome-text-dim transition-colors hover:bg-chrome-hover hover:text-chrome-text"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
              </div>
            )}
            <div
              key={currentGroup?.id ?? "profiles"}
              ref={profileListRef}
              className={`relative mt-0.5 ${groupEnterClass}`}
            >
              {shownIndicator && (
                <div
                  aria-hidden
                  className="profile-active-indicator pointer-events-none absolute inset-x-0 z-0 rounded-md"
                  style={{
                    top: shownIndicator.top,
                    height: shownIndicator.height,
                    ...profileSidebarProfileActiveStyle(activeListedProfile?.accentColor),
                  }}
                />
              )}
              <div className="relative z-[1] space-y-0.5">
              {filteredProfiles.length === 0 && (
                <EmptyState
                  tone="chrome"
                  compact
                  className="items-start px-1 py-2 text-left"
                  title={
                    query.trim() ? t("sidebar.noMatchingProfiles") : t("profile.empty")
                  }
                  description={query.trim() ? undefined : t("profile.emptyHint")}
                  action={
                    !query.trim() && currentGroup ? (
                      <button
                        type="button"
                        onClick={() => onCreateProfile?.(currentGroup.id)}
                        className="mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-chrome-border-input bg-chrome-surface px-2.5 py-1.5 text-[12px] font-medium text-chrome-text transition-colors duration-200 hover:bg-chrome-hover"
                      >
                        <Plus aria-hidden className="h-3.5 w-3.5" />
                        {t("profile.new")}
                      </button>
                    ) : undefined
                  }
                />
              )}
              {filteredProfiles.map((item) => {
                const active = item.id === activeProfileId;
                const expanded = expandedProfiles.has(item.id);
                const accent = item.accentColor;
                const menuOpen = profileMenuOpenId === item.id;
                const addTerminalLabel = item.defaultTool
                  ? t("profile.addTerminal", { tool: profileToolLabel(item.defaultTool) })
                  : t("profile.addTerminalPlain");
                return (
                  <div
                    key={item.id}
                    className={`relative rounded-md transition-opacity ${
                      draggingProfileId === item.id ? "opacity-50" : ""
                    }`}
                    onDragOver={(e) => {
                      if (!draggingProfileId) return;
                      if (draggingProfileId === item.id) {
                        setDragOverProfile(null);
                        return;
                      }
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      const zone = hitPaneDropZone1D(
                        e.clientY,
                        e.currentTarget.getBoundingClientRect(),
                      );
                      setDragOverProfile((prev) =>
                        prev?.id === item.id && prev.zone === zone ? prev : { id: item.id, zone },
                      );
                    }}
                    onDragLeave={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      setDragOverProfile((prev) => (prev?.id === item.id ? null : prev));
                    }}
                    onDrop={(e) => {
                      if (!draggingProfileId || draggingProfileId === item.id) return;
                      e.preventDefault();
                      onProfileReorder?.(
                        draggingProfileId,
                        item.id,
                        hitPaneDropZone1D(e.clientY, e.currentTarget.getBoundingClientRect()),
                      );
                      endProfileDrag();
                    }}
                  >
                    {dragOverProfile?.id === item.id && (
                      <span
                        aria-hidden
                        className={`pointer-events-none absolute left-1 right-1 z-20 h-0.5 rounded-full bg-chrome-ui-accent ${
                          dragOverProfile.zone === "above" ? "-top-0.5" : "-bottom-0.5"
                        }`}
                      />
                    )}
                    <div
                      data-profile-header={item.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        // Changing layout inside dragstart makes Chromium cancel the drag.
                        profileDragTimerRef.current = window.setTimeout(
                          () => setDraggingProfileId(item.id),
                          0,
                        );
                      }}
                      onDragEnd={endProfileDrag}
                      className={`group/profile relative flex h-7 items-center gap-1 rounded-md pl-1.5 pr-0.5 transition-colors duration-200 ${
                        active
                          ? "text-chrome-text"
                          : "text-chrome-text-muted hover:bg-chrome-hover hover:text-chrome-text"
                      }`}
                    >
                      <button
                        type="button"
                        title={`${item.name}\n${t("profile.dragHint")}`}
                        onClick={() => onProfileSelect?.(item.id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] leading-tight"
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-[3px]"
                          style={
                            accent
                              ? profileAccentMarkerStyle(accent, "sm")
                              : { backgroundColor: "var(--color-chrome-text-dim)" }
                          }
                        />
                        <span className="truncate font-medium">{item.name}</span>
                        {!active && item.agentAttention ? (
                          <BackgroundAttentionBadge
                            kind={item.agentAttention.kind}
                            count={item.agentAttention.count}
                          />
                        ) : (
                          <PaneAgentStatusLight status={item.agentStatus} />
                        )}
                      </button>
                      <span
                        className={`inline-flex shrink-0 items-center gap-0.5 text-[10px] tabular-nums text-chrome-text-dim transition-opacity ${
                          menuOpen
                            ? "opacity-0"
                            : "opacity-100 group-hover/profile:opacity-0 group-focus-within/profile:opacity-0"
                        }`}
                      >
                        {item.terminalCount}
                      </span>
                      <div
                        className={`absolute right-5 top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 ${
                          menuOpen
                            ? "opacity-100"
                            : "opacity-0 pointer-events-none group-hover/profile:pointer-events-auto group-hover/profile:opacity-100 group-focus-within/profile:pointer-events-auto group-focus-within/profile:opacity-100"
                        }`}
                      >
                        <IconAction
                          title={addTerminalLabel}
                          onClick={() => onProfileAddTerminal?.(item.id)}
                        >
                          <Plus className="h-3 w-3" />
                        </IconAction>
                        <DropdownMenu
                          open={menuOpen}
                          onOpenChange={(open) =>
                            setProfileMenuOpenId(open ? item.id : null)
                          }
                        >
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              title={t("profile.moreActions")}
                              aria-label={t("profile.moreActions")}
                              className="flex h-5 w-5 items-center justify-center rounded text-chrome-text-muted transition-colors hover:bg-chrome-hover hover:text-chrome-text"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            side="bottom"
                            className="min-w-[168px] border-chrome-border bg-chrome-surface text-chrome-text"
                          >
                            <DropdownMenuItem
                              className="gap-2 text-[12px] focus:bg-chrome-hover focus:text-chrome-text"
                              onSelect={() => onProfileAddTerminal?.(item.id)}
                            >
                              <ToolLogo tool={item.defaultTool ?? "shell"} size={12} />
                              {addTerminalLabel}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="gap-2 text-[12px] focus:bg-chrome-hover focus:text-chrome-text"
                              onSelect={() => onProfileOpenFolder?.(item.id)}
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                              {t("profile.openFolder")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="gap-2 text-[12px] focus:bg-chrome-hover focus:text-chrome-text"
                              onSelect={() => onProfileSettings?.(item.id)}
                            >
                              <Settings2 className="h-3.5 w-3.5" />
                              {t("profile.settings")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator className="bg-chrome-border-subtle" />
                            <DropdownMenuCheckboxItem
                              checked={item.broadcastInput ?? false}
                              className="text-[12px] focus:bg-chrome-hover focus:text-chrome-text"
                              title={t("profile.syncBroadcastTitle")}
                              onCheckedChange={(checked) =>
                                onProfileToggleBroadcast?.(item.id, checked === true)
                              }
                              onSelect={(e) => e.preventDefault()}
                            >
                              {t("profile.syncBroadcast")}
                            </DropdownMenuCheckboxItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                      <button
                        type="button"
                        title={expanded ? t("profile.collapse") : t("profile.expand")}
                        aria-label={expanded ? t("profile.collapse") : t("profile.expand")}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-chrome-text-dim transition-colors hover:bg-chrome-hover hover:text-chrome-text"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedProfiles((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          });
                        }}
                      >
                        <ChevronDown
                          className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
                        />
                      </button>
                    </div>
                    {expanded && (
                      <div className="ml-2 space-y-0.5 border-l border-chrome-border-subtle py-0.5 pl-1.5">
                        {(item.terminals ?? []).length === 0 && (
                          <button
                            type="button"
                            onClick={() => onProfileAddTerminal?.(item.id)}
                            title={t("terminal.empty")}
                            className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-[12px] text-chrome-text-muted transition-colors duration-200 hover:bg-chrome-hover hover:text-chrome-text"
                          >
                            <Plus aria-hidden className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">{addTerminalLabel}</span>
                          </button>
                        )}
                        {(item.terminals ?? []).map((terminal) => {
                          const terminalActive = terminal.id === activeTerminalId;
                          const profileActive = item.id === activeProfileId;
                          const canMiddleClose = profileActive && terminal.live === true;
                          const pathTitle = terminal.description ?? "";
                          const terminalTitle = terminal.description
                            ? `${terminal.label}\n${terminal.description}`
                            : terminal.label;
                          const statusLabel = terminal.agentAttention
                            ? t(`pane.agent.bg.kind.${terminal.agentAttention}` as const)
                            : terminal.agentStatus && terminal.agentStatus !== "idle"
                              ? t(`pane.agent.status.${terminal.agentStatus}` as const)
                              : null;
                          return (
                            <div
                              key={terminal.id}
                              draggable={terminal.live === true}
                              onDragStart={(e) => {
                                if (terminal.live !== true) return;
                                writeProfilePaneDrag(e.dataTransfer, {
                                  profileId: terminal.profileId,
                                  paneId: terminal.id,
                                });
                                onProfilePaneDragChange?.(true);
                                setDraggingTerminal({
                                  profileId: terminal.profileId,
                                  terminalId: terminal.id,
                                });
                              }}
                              onDragEnd={(e) => {
                                onProfilePaneDragChange?.(false);
                                setDraggingTerminal(null);
                                setDragOverTerminal(null);
                                if (e.dataTransfer.dropEffect === "none") {
                                  onTerminalDragOut?.(terminal.profileId, terminal.id);
                                }
                              }}
                              onDragOver={(e) => {
                                if (
                                  !draggingTerminal ||
                                  draggingTerminal.profileId !== terminal.profileId ||
                                  draggingTerminal.terminalId === terminal.id
                                ) {
                                  return;
                                }
                                e.preventDefault();
                                const rect = e.currentTarget.getBoundingClientRect();
                                const zone =
                                  e.clientY < rect.top + rect.height / 2 ? "above" : "below";
                                setDragOverTerminal({
                                  profileId: terminal.profileId,
                                  terminalId: terminal.id,
                                  zone,
                                });
                              }}
                              onDrop={(e) => {
                                if (
                                  !draggingTerminal ||
                                  draggingTerminal.profileId !== terminal.profileId ||
                                  draggingTerminal.terminalId === terminal.id ||
                                  !dragOverTerminal
                                ) {
                                  return;
                                }
                                e.preventDefault();
                                onTerminalReorder?.(
                                  terminal.profileId,
                                  draggingTerminal.terminalId,
                                  terminal.id,
                                  dragOverTerminal.zone,
                                );
                                setDraggingTerminal(null);
                                setDragOverTerminal(null);
                              }}
                              className={`group/term relative flex w-full select-none items-start gap-1.5 rounded-md px-1.5 py-1 text-left transition-[background-color,box-shadow,color] duration-200 ${
                                terminalActive
                                  ? "text-chrome-text"
                                  : "text-chrome-text-muted hover:bg-chrome-hover hover:text-chrome-text"
                              }`}
                              style={profileSidebarTerminalStyle(accent, terminalActive)}
                              title={
                                canMiddleClose
                                  ? `${terminalTitle}\n${t("profile.middleClickClose")}`
                                  : terminalTitle
                              }
                              onMouseDown={(e) =>
                                tryCloseTerminalOnMiddleClick(e, canMiddleClose, () =>
                                  onTerminalClose?.(terminal.profileId, terminal.id),
                                )
                              }
                              onClick={(e) =>
                                onTerminalSelect?.(terminal.profileId, terminal.id, {
                                  placeBeside: e.shiftKey,
                                })
                              }
                            >
                              {/* Fills the row as its keyboard target; its click bubbles to the row. The
                                  content is `relative` so the title and actions stay above it. */}
                              <button
                                type="button"
                                className="absolute inset-0 rounded-md"
                                aria-label={[terminal.label, terminal.description, statusLabel]
                                  .filter(Boolean)
                                  .join(", ")}
                              />
                              {dragOverTerminal?.profileId === terminal.profileId &&
                                dragOverTerminal.terminalId === terminal.id && (
                                  <span
                                    className={`pointer-events-none absolute left-1 right-1 h-0.5 rounded-full bg-chrome-ui-accent ${
                                      dragOverTerminal.zone === "above" ? "top-0" : "bottom-0"
                                    }`}
                                  />
                                )}
                              <span className="relative mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center">
                                <ToolLogo tool={terminal.tool ?? "shell"} size={12} />
                              </span>
                              <span className="relative min-w-0 flex-1">
                                <span className="flex items-center gap-1">
                                  {terminal.live && onTerminalRename ? (
                                    <EditablePaneTitle
                                      label={terminal.label}
                                      onRename={(title) =>
                                        onTerminalRename(terminal.profileId, terminal.id, title)
                                      }
                                      className="truncate text-[11px] leading-tight"
                                      inputClassName="text-[11px]"
                                    />
                                  ) : (
                                    <span className="truncate text-[11px] leading-tight">
                                      {terminal.label}
                                    </span>
                                  )}
                                  {terminal.agentAttention ? (
                                    <BackgroundAttentionBadge kind={terminal.agentAttention} />
                                  ) : (
                                    <PaneAgentStatusLight status={terminal.agentStatus} />
                                  )}
                                  {terminal.live && (
                                    <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/term:opacity-100 group-has-[button:focus-visible]/term:opacity-100">
                                      {/* Minimizing only means something for the profile on screen. */}
                                      {!profileActive ? null : terminal.minimized ? (
                                        <IconAction
                                          title={t("profile.restoreToDisplay")}
                                          label={`${t("profile.restoreToDisplay")}: ${terminal.label}`}
                                          onClick={() =>
                                            onTerminalRestore?.(terminal.profileId, terminal.id)
                                          }
                                        >
                                          <ArrowUpRight className="h-3 w-3" />
                                        </IconAction>
                                      ) : (
                                        <IconAction
                                          title={t("pane.minimize")}
                                          label={`${t("pane.minimize")}: ${terminal.label}`}
                                          onClick={() =>
                                            onTerminalMinimize?.(terminal.profileId, terminal.id)
                                          }
                                        >
                                          <Minus className="h-3 w-3" />
                                        </IconAction>
                                      )}
                                      <IconAction
                                        title={t("pane.close")}
                                        label={`${t("pane.close")}: ${terminal.label}`}
                                        onClick={() =>
                                          onTerminalClose?.(terminal.profileId, terminal.id)
                                        }
                                      >
                                        <X className="h-3 w-3" />
                                      </IconAction>
                                    </span>
                                  )}
                                </span>
                                {terminal.description ? (
                                  <span
                                    className="mt-px block truncate text-[10px] leading-tight text-chrome-text-dim"
                                    title={pathTitle}
                                  >
                                    {terminal.description}
                                  </span>
                                ) : null}
                              </span>
                            </div>
                          );
                        })}
                        {(item.savedCommands ?? []).length > 0 && (
                          <div className="mt-0.5 space-y-0.5 border-t border-chrome-border-subtle/60 pt-0.5">
                            <p className="px-1.5 text-[9px] font-medium uppercase tracking-wide text-chrome-text-dim">
                              {t("sidebar.savedCommands")}
                            </p>
                            {(item.savedCommands ?? []).map((snippet) => (
                              <button
                                key={snippet.id}
                                type="button"
                                className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-[11px] text-chrome-text-muted transition-colors hover:bg-chrome-hover hover:text-chrome-text"
                                title={snippet.command}
                                onClick={() =>
                                  onSavedCommandRun?.(
                                    item.id,
                                    snippet.command,
                                    snippet.broadcast ?? false,
                                  )
                                }
                              >
                                <span className="shrink-0 text-[10px]" aria-hidden>
                                  {snippet.broadcast ? "📡" : "⚡"}
                                </span>
                                <span className="truncate">{snippet.name}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              </div>
            </div>
          </>
        )}
      </nav>

      {/* Below the list: anything inserted above it would shift the dragged row and cancel the drag. */}
      {draggingProfileId && onProfileMoveToGroup && !collapsed && groups.length > 1 && (
        <div className="mx-2 mb-1 max-h-40 shrink-0 space-y-1 overflow-y-auto rounded-lg border border-chrome-border-input bg-chrome-surface p-1">
          <div className="px-2 py-1 text-[11px] text-chrome-text-muted">{t("profile.dialog.groupHint")}</div>
          {groups
            .filter((group) => group.id !== currentGroup?.id)
            .map((group) => (
              <div
                key={group.id}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-chrome-text-muted ${
                  dragOverGroupId === group.id ? "bg-chrome-hover text-chrome-text ring-2 ring-chrome-ui-accent/35" : ""
                }`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDragOverGroupId(group.id);
                }}
                onDragLeave={() => {
                  if (dragOverGroupId === group.id) setDragOverGroupId(null);
                }}
                onDrop={(e) => {
                  if (!draggingProfileId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onProfileMoveToGroup(draggingProfileId, group.id);
                  endProfileDrag();
                }}
              >
                {group.icon}
                <span className="truncate">{group.name}</span>
              </div>
            ))}
        </div>
      )}

      <div className="border-t border-chrome-border p-2 space-y-1">
        <button
          type="button"
          aria-pressed={settingsOpen}
          className={`flex w-full items-center rounded-lg px-2.5 py-2 text-sm transition-all duration-200 ${
            collapsed ? "justify-center px-0" : "gap-2.5"
          } ${
            settingsOpen
              ? "bg-chrome-hover text-chrome-text"
              : "text-chrome-text-muted hover:bg-chrome-hover hover:text-chrome-text"
          }`}
          onClick={() => onOpenSettings?.()}
          title={collapsed ? t("sidebar.settings") : undefined}
        >
          <Settings2 className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="truncate">{t("sidebar.settings")}</span>}
        </button>
        <AccountSidebar collapsed={collapsed} />
      </div>
    </aside>
  );
}

function IconAction({
  title,
  label = title,
  onClick,
  children,
}: {
  title: string;
  /** Accessible name, when `title` does not say which row the action is for. */
  label?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      className="flex h-5 w-5 items-center justify-center rounded text-chrome-text-muted transition-colors hover:bg-chrome-hover hover:text-chrome-text"
    >
      {children}
    </button>
  );
}

