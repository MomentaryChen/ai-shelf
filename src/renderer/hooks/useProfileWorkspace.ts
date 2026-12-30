import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ProfileForest, ProfileInfo, ProfileRemoteConfig, TaskRunStart } from "../types";
import {
  collectPanes,
  findPane,
  mapPanesInTree,
  movePaneInTree,
  type LayoutNode,
  type PaneInfo,
  type SplitDirection,
} from "../terminal/split-tree";
import type { PaneDropZone } from "../terminal/pane-drop-zone";
import {
  buildHorizontalLayout,
  deserializeLayout,
  serializeLayout,
} from "../terminal/layout-serialize";
import { canPersistLiveLayout, reconcileDeadPanes, restoreSavedSlot } from "../terminal/restore-panes";
import type { LayoutUpdate, PaneSpawnHost } from "../terminal/pane-spawn-commit";
import { normalizePaneTitle } from "../utils/pane-label";
import {
  loadGroupSnapshot,
  MAX_GROUP_PANES,
  migrateLocalStorageToSqlite,
  saveGroupSnapshot,
  saveLastActiveGroupKey,
  type GroupLayoutSnapshot,
} from "../terminal/group-layout-storage";
import {
  buildDisplayLayout,
  minimizedSet,
  unminimizePaneIds,
} from "../terminal/profile-pane-display";
import {
  collectBackgroundProfilePanes,
  LayoutChangeNotifyingMap,
  parseProfileCacheKey,
} from "../terminal/background-profile-panes";
import { forestWithoutDefaultProfilesMirror } from "../terminal/default-profiles-workspace";
import { isValidAgentSessionId } from "../../shared/agent-session-resume.js";
import { removePaneFromCachedLayout, splitNextToPane } from "../terminal/popout-panes";

export interface SpawnPaneOptions {
  /** Saved agent conversation id to resume (ignored unless the tool / setting supports it). */
  resumeAgentSessionId?: string;
  /** Task prompt typed into the agent once it starts; never stored with the pane. */
  initialInput?: string;
  /** Resume even when the "Resume agent conversations" setting is off (explicit user action). */
  forceAgentSession?: boolean;
  /** Tasks: record this spawn in the task's run history (only with `initialInput`). */
  taskRun?: TaskRunStart;
}

/** Lets the caller keep extra per-profile state (view windows) in step with save / restore. */
export interface ProfileWorkspaceViewHooks {
  /** A profile is being saved from `layout` (same tree, after the stale-save check). */
  onPersist?: (profile: ProfileInfo, layout: LayoutNode | null) => void;
  /**
   * A profile was restored from its snapshot. `slotPanes[i]` is the pane for saved
   * slot i (null when it failed to start; its placeholder stays in the main window).
   * The returned commit runs in the same tick as the layout is applied, so hidden
   * panes never mount in between.
   */
  prepareRestoredViews?: (
    profile: ProfileInfo,
    slotPanes: (PaneInfo | null)[],
  ) => Promise<(() => void) | null>;
}

interface ProfileLiveState {
  layout: LayoutNode;
  focusedPaneId: string | null;
  minimizedPaneIds: string[];
}

/** What an activation left on screen; undefined when a later one superseded it. */
type ActivationResult = { cwd: string; broadcastInput: boolean; paneCount: number } | undefined;

function teardownPtys(node: LayoutNode | null) {
  for (const p of collectPanes(node)) {
    window.api.ptyKill(p.sessionId);
  }
}

function applyLayout(
  setLayout: Dispatch<SetStateAction<LayoutNode | null>>,
  setFocusedPaneId: Dispatch<SetStateAction<string | null>>,
  layoutRef: { current: LayoutNode | null },
  next: LayoutNode | null,
  focusId: string | null,
) {
  layoutRef.current = next;
  setLayout(next);
  setFocusedPaneId(focusId);
}

/**
 * Spawns one pane. `remote` is the owning profile's SSH config (null = local);
 * it is passed explicitly so a pane never inherits another profile's target.
 */
type SpawnPaneFn = (
  tool: string,
  cwd: string,
  remote: ProfileRemoteConfig | null,
  opts?: SpawnPaneOptions,
) => Promise<PaneInfo | null>;

export function useProfileWorkspace(
  layout: LayoutNode | null,
  setLayout: Dispatch<SetStateAction<LayoutNode | null>>,
  focusedPaneId: string | null,
  setFocusedPaneId: Dispatch<SetStateAction<string | null>>,
  spawnPane: SpawnPaneFn,
  workingDir: string,
  broadcastInput: boolean,
  viewHooks?: ProfileWorkspaceViewHooks,
  /** Panes the caller is restarting right now; a profile switch must not restart them too. */
  respawningPaneIdsRef?: { readonly current: ReadonlySet<string> },
) {
  const viewHooksRef = useRef(viewHooks);
  viewHooksRef.current = viewHooks;
  const [activeProfile, setActiveProfile] = useState<ProfileInfo | null>(null);
  const [minimizedPaneIds, setMinimizedPaneIds] = useState<Set<string>>(() => new Set());
  const [restoring, setRestoring] = useState(false);
  /** Synced with setRestoringFlag — avoids stale `restoring` after await activateProfile. */
  const restoringRef = useRef(false);
  const setRestoringFlag = useCallback((value: boolean) => {
    restoringRef.current = value;
    setRestoring(value);
  }, []);
  const isRestoring = useCallback(() => restoringRef.current, []);
  const [migrationDone, setMigrationDone] = useState(false);
  const layoutRef = useRef(layout);
  const focusedPaneIdRef = useRef(focusedPaneId);
  const activeProfileRef = useRef(activeProfile);
  const workingDirRef = useRef(workingDir);
  const broadcastRef = useRef(broadcastInput);
  /** Bumps when a cached profile layout is added / removed / replaced (background pane list). */
  const [liveCacheVersion, setLiveCacheVersion] = useState(0);
  /** Live PTY + layout per profile — survives sidebar profile switches. */
  const [profileLiveCache] = useState(
    () => new LayoutChangeNotifyingMap<ProfileLiveState>(() => setLiveCacheVersion((v) => v + 1)),
  );
  const profileLiveCacheRef = useRef(profileLiveCache);
  const cacheKey = useCallback((workspaceId: string, profileId: string) => `${workspaceId}:${profileId}`, []);
  /** True while activateProfile clears layout between profiles (avoids wiping stashed cache). */
  const profileSwitchInProgressRef = useRef(false);
  /** Bumps on every activate so superseded async switches skip layout writes. */
  const activateGenerationRef = useRef(0);
  /** Latest unfinished activation per profile id (superseded ones still run for a while). */
  const activationsRef = useRef(new Map<string, Promise<ActivationResult>>());
  /** Deleted profiles: async work that ends later must not bring their panes back. */
  const discardedProfileIdsRef = useRef(new Set<string>());

  layoutRef.current = layout;
  focusedPaneIdRef.current = focusedPaneId;
  activeProfileRef.current = activeProfile;
  workingDirRef.current = workingDir;
  broadcastRef.current = broadcastInput;

  useEffect(() => {
    void migrateLocalStorageToSqlite().finally(() => setMigrationDone(true));
  }, []);

  const persistGenerationRef = useRef(new Map<string, number>());

  /** Persist the given profile using an explicit layout tree (or the live layout). */
  const persistProfile = useCallback(async (profile?: ProfileInfo | null, node?: LayoutNode | null) => {
    const target = profile ?? activeProfileRef.current;
    if (!target || discardedProfileIdsRef.current.has(target.id)) return;
    if (
      node === undefined &&
      !canPersistLiveLayout(
        layoutRef.current,
        restoringRef.current || profileSwitchInProgressRef.current,
      )
    ) {
      return;
    }
    const key = `${target.workspaceId}:${target.id}`;
    const generation = (persistGenerationRef.current.get(key) ?? 0) + 1;
    persistGenerationRef.current.set(key, generation);
    const layoutNode = node !== undefined ? node : layoutRef.current;
    // The switch on screen belongs to the active profile; a stashed one keeps its own.
    const liveBroadcast =
      activeProfileRef.current?.id === target.id ? broadcastRef.current : undefined;
    const collected = layoutNode ? collectPanes(layoutNode).slice(0, MAX_GROUP_PANES) : [];
    const existing = await loadGroupSnapshot(target.workspaceId, target.id);
    if (persistGenerationRef.current.get(key) !== generation) return;
    viewHooksRef.current?.onPersist?.(target, layoutNode);
    const serialized =
      layoutNode && collected.length > 0 ? serializeLayout(layoutNode) : { layout: null, panes: [] };
    const snapshot: GroupLayoutSnapshot = {
      defaultCwd: existing?.defaultCwd ?? target.defaultCwd ?? "",
      defaultTool: existing?.defaultTool ?? target.defaultTool ?? "claude",
      panes: collected.length > 0 ? serialized.panes : [],
      layout: collected.length > 1 ? serialized.layout : null,
      broadcastInput:
        liveBroadcast ?? existing?.broadcastInput ?? target.broadcastInput ?? false,
      accentColor: existing?.accentColor ?? target.accentColor ?? null,
      savedCommands: existing?.savedCommands ?? target.savedCommands ?? [],
      updatedAt: new Date().toISOString(),
    };
    await saveGroupSnapshot(target.workspaceId, target.id, snapshot);
  }, []);

  const persistCurrentProfile = useCallback(async () => {
    await persistProfile();
  }, [persistProfile]);

  const persistTimerRef = useRef<number | null>(null);
  const persistInFlightRef = useRef<Promise<void> | null>(null);
  const persistPaneCountRef = useRef(0);
  const persistProfileIdRef = useRef<string | null>(null);

  const runPersist = useCallback(async () => {
    if (persistInFlightRef.current) {
      await persistInFlightRef.current;
      return;
    }
    const run = persistCurrentProfile().finally(() => {
      if (persistInFlightRef.current === run) persistInFlightRef.current = null;
    });
    persistInFlightRef.current = run;
    await run;
  }, [persistCurrentProfile]);

  const flushPersistCurrentProfile = useCallback(async () => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    while (persistInFlightRef.current) {
      await persistInFlightRef.current;
    }
    await runPersist();
  }, [runPersist]);

  const minimizedPaneIdsRef = useRef(minimizedPaneIds);
  minimizedPaneIdsRef.current = minimizedPaneIds;

  const applyMinimizedPaneIds = useCallback((next: Set<string>) => {
    // Skip the state update when the set is unchanged — unminimizePaneIds and
    // friends always return a fresh Set, so without this guard every pane focus
    // re-renders (rebuilding the layout tree) and refits terminals → flicker.
    const prev = minimizedPaneIdsRef.current;
    if (prev.size === next.size && [...prev].every((id) => next.has(id))) return;
    minimizedPaneIdsRef.current = next;
    setMinimizedPaneIds(next);
  }, []);

  /** The profile was deleted: end its terminals, and leave it when it is on screen. */
  const discardProfileSessions = useCallback((profileId: string) => {
    discardedProfileIdsRef.current.add(profileId);
    // The profile may be stashed under any workspace (not necessarily the active
    // one) — tear down every matching cache entry.
    const keys = Array.from(profileLiveCacheRef.current.keys()).filter(
      (k) => parseProfileCacheKey(k).profileId === profileId,
    );
    for (const key of keys) {
      const cached = profileLiveCacheRef.current.get(key);
      if (!cached) continue;
      teardownPtys(cached.layout);
      profileLiveCacheRef.current.delete(key);
    }
    if (activeProfileRef.current?.id === profileId) {
      teardownPtys(layoutRef.current);
      // Supersedes an activation in flight; it kills what it started.
      activateGenerationRef.current++;
      profileSwitchInProgressRef.current = false;
      setRestoringFlag(false);
      activeProfileRef.current = null;
      setActiveProfile(null);
      applyMinimizedPaneIds(new Set());
      applyLayout(setLayout, setFocusedPaneId, layoutRef, null, null);
    }
  }, [applyMinimizedPaneIds, setFocusedPaneId, setLayout, setRestoringFlag]);

  /** Restart the dead panes of a layout on its profile's own target. */
  const reconcileLayoutPtys = useCallback(
    (read: () => LayoutNode | null, remote: ProfileRemoteConfig | null) =>
      reconcileDeadPanes(read, {
        spawn: (tool, cwd, resumeAgentSessionId) =>
          spawnPane(tool, cwd, remote, { resumeAgentSessionId }),
        kill: (sessionId) => window.api.ptyKill(sessionId),
        isAlive: async (sessionId) =>
          (await window.api.ptyAttach(sessionId, { includeBuffer: false })).alive,
        isRespawning: (paneId) => respawningPaneIdsRef?.current.has(paneId) ?? false,
      }),
    [spawnPane, respawningPaneIdsRef],
  );

  /** Cache key holding a profile now; its workspace part changes when it moves to another group. */
  const cachedKeyOf = useCallback(
    (profileId: string | null) =>
      Array.from(profileLiveCacheRef.current.keys()).find(
        (k) => parseProfileCacheKey(k).profileId === profileId,
      ),
    [],
  );

  /**
   * Restart the dead panes of a stashed profile and stash the result. Null when the
   * profile was deleted, or its last pane closed, meanwhile.
   */
  const reconcileCached = useCallback(
    async (profile: ProfileInfo) => {
      const read = () => {
        const key = cachedKeyOf(profile.id);
        return key ? (profileLiveCacheRef.current.get(key) ?? null) : null;
      };
      const layoutNow = await reconcileLayoutPtys(
        () => read()?.layout ?? null,
        profile.remote ?? null,
      );
      const key = cachedKeyOf(profile.id);
      const entry = read();
      if (!layoutNow || !entry || !key) return null;
      const panes = collectPanes(layoutNow);
      const focusId =
        entry.focusedPaneId && panes.some((p) => p.id === entry.focusedPaneId)
          ? entry.focusedPaneId
          : panes[0]?.id ?? null;
      const next = { ...entry, layout: layoutNow, focusedPaneId: focusId };
      profileLiveCacheRef.current.set(key, next);
      return { ...next, panes };
    },
    [reconcileLayoutPtys, cachedKeyOf],
  );

  const restoreSnapshot = useCallback(
    async (
      snapshot: GroupLayoutSnapshot,
      profile: ProfileInfo,
      stillActive: () => boolean = () => true,
    ) => {
      setRestoringFlag(true);
      // Only replace this profile's previous PTYs — never kill another profile's stashed sessions.
      const staleCached = profileLiveCacheRef.current.get(cacheKey(profile.workspaceId, profile.id));
      if (staleCached) teardownPtys(staleCached.layout);

      const cwdDefault =
        profile.defaultCwd || snapshot.defaultCwd || workingDirRef.current || "";
      const slots = snapshot.panes.slice(0, MAX_GROUP_PANES);
      /** Pane per saved slot, in slot order (a placeholder where the slot could not start). */
      const spawned: PaneInfo[] = [];
      const spawner = {
        spawn: (tool: string, cwd: string, resumeAgentSessionId?: string) =>
          spawnPane(tool, cwd, profile.remote ?? null, { resumeAgentSessionId }),
        kill: (sessionId: string) => window.api.ptyKill(sessionId),
      };

      for (const slot of slots) {
        if (!stillActive()) {
          for (const p of spawned) window.api.ptyKill(p.sessionId);
          setRestoringFlag(false);
          return {
            cwd: cwdDefault,
            broadcastInput: snapshot.broadcastInput ?? false,
            paneCount: 0,
          };
        }
        spawned.push(await restoreSavedSlot(slot, cwdDefault, spawner));
      }

      if (!stillActive()) {
        for (const p of spawned) window.api.ptyKill(p.sessionId);
        setRestoringFlag(false);
        return {
          cwd: cwdDefault,
          broadcastInput: snapshot.broadcastInput ?? false,
          paneCount: 0,
        };
      }

      if (spawned.length === 0) {
        applyLayout(setLayout, setFocusedPaneId, layoutRef, null, null);
        setRestoringFlag(false);
        return {
          cwd: cwdDefault,
          broadcastInput: snapshot.broadcastInput ?? false,
          paneCount: 0,
        };
      }

      let next: LayoutNode | null = null;
      if (snapshot.layout && spawned.length > 1) {
        next = deserializeLayout(snapshot.layout, spawned);
      }
      if (!next) next = buildHorizontalLayout(spawned);

      // spawned is non-empty (guarded above), so next is always a layout here.
      const reconciled = (await reconcileLayoutPtys(() => next, profile.remote ?? null))!;
      if (!stillActive()) {
        teardownPtys(reconciled);
        setRestoringFlag(false);
        return {
          cwd: cwdDefault,
          broadcastInput: snapshot.broadcastInput ?? false,
          paneCount: 0,
        };
      }
      const commitViews = viewHooksRef.current?.prepareRestoredViews
        ? await viewHooksRef.current.prepareRestoredViews(
            profile,
            spawned.map((p) => {
              const pane = findPane(reconciled, p.id);
              return pane?.restoreFailed ? null : pane;
            }),
          )
        : null;
      if (!stillActive()) {
        teardownPtys(reconciled);
        setRestoringFlag(false);
        return {
          cwd: cwdDefault,
          broadcastInput: snapshot.broadcastInput ?? false,
          paneCount: 0,
        };
      }
      const restoredPanes = collectPanes(reconciled);
      const focusId = (restoredPanes.find((p) => !p.restoreFailed) ?? restoredPanes[0])?.id ?? null;
      commitViews?.();
      applyLayout(setLayout, setFocusedPaneId, layoutRef, reconciled, focusId);
      // Restore full layout visibility from snapshot; do not auto-minimize sibling panes.
      const minimized: string[] = [];
      applyMinimizedPaneIds(minimizedSet(minimized));
      profileLiveCacheRef.current.set(cacheKey(profile.workspaceId, profile.id), {
        layout: reconciled,
        focusedPaneId: focusId,
        minimizedPaneIds: minimized,
      });
      setRestoringFlag(false);
      return {
        cwd: profile.defaultCwd || cwdDefault,
        broadcastInput: snapshot.broadcastInput ?? false,
        paneCount: spawned.length,
      };
    },
    [
      setLayout,
      setFocusedPaneId,
      spawnPane,
      reconcileLayoutPtys,
      setRestoringFlag,
      applyMinimizedPaneIds,
      cacheKey,
    ],
  );

  const runActivation = useCallback(
    async (
      profile: ProfileInfo,
      previous: Promise<unknown> | undefined,
    ): Promise<ActivationResult> => {
      const generation = ++activateGenerationRef.current;
      profileSwitchInProgressRef.current = true;
      const isCurrent = () => generation === activateGenerationRef.current;
      try {
        const prev = activeProfileRef.current;
        const sameProfile =
          prev?.id === profile.id && prev.workspaceId === profile.workspaceId;

        if (sameProfile) {
          if (layoutRef.current && collectPanes(layoutRef.current).length > 0) {
            return {
              cwd: profile.defaultCwd || workingDirRef.current,
              broadcastInput: profile.broadcastInput,
              paneCount: collectPanes(layoutRef.current).length,
            };
          }

          const sameCached = profileLiveCacheRef.current.get(cacheKey(profile.workspaceId, profile.id));
          const sameCachedPanes = sameCached ? collectPanes(sameCached.layout).length : 0;
          if (sameCached && sameCachedPanes > 0) {
            const live = await reconcileCached(profile);
            if (!isCurrent()) return undefined;
            const panes = live?.panes ?? [];
            applyLayout(
              setLayout,
              setFocusedPaneId,
              layoutRef,
              live?.layout ?? null,
              live?.focusedPaneId ?? null,
            );
            applyMinimizedPaneIds(minimizedSet(live?.minimizedPaneIds ?? []));
            return {
              cwd: profile.defaultCwd || panes[0]?.cwd || workingDirRef.current,
              broadcastInput: profile.broadcastInput,
              paneCount: panes.length,
            };
          }

          // Already active with no live panes — user closed them. Do not respawn
          // from a stale snapshot (that would put a terminal back on the display).
          if (!isCurrent()) return undefined;
          applyMinimizedPaneIds(new Set());
          applyLayout(setLayout, setFocusedPaneId, layoutRef, null, null);
          return {
            cwd: profile.defaultCwd || workingDirRef.current || "",
            broadcastInput: profile.broadcastInput,
            paneCount: 0,
          };
        }

        // Sync handoff before any await: stash/clear outgoing so concurrent activates
        // cannot persist mixed (new profile + old layout) state, then paint selection.
        let outgoingPersist: Promise<void> | null = null;
        if (prev) {
          const outgoingLayout = layoutRef.current;
          if (outgoingLayout && collectPanes(outgoingLayout).length > 0) {
            profileLiveCacheRef.current.set(cacheKey(prev.workspaceId, prev.id), {
              layout: outgoingLayout,
              focusedPaneId: focusedPaneIdRef.current,
              minimizedPaneIds: [...minimizedPaneIdsRef.current],
            });
            outgoingPersist = persistProfile(prev, outgoingLayout);
          }
          layoutRef.current = null;
          setLayout(null);
          setFocusedPaneId(null);
          applyMinimizedPaneIds(new Set());
        } else {
          // Terminals opened without a profile have nowhere to be kept: the layout below
          // replaces them, so end their processes instead of leaving them unseen.
          teardownPtys(layoutRef.current);
        }

        setActiveProfile(profile);
        activeProfileRef.current = profile;
        void saveLastActiveGroupKey(profile.workspaceId, profile.id);
        // Disk persist can finish in the background — live cache already holds the tree.
        if (outgoingPersist) void outgoingPersist;

        // A superseded activation of this profile may still be starting its panes. Let it
        // finish (keep or kill them) before starting any, or a conversation runs twice.
        if (previous) {
          await previous.catch(() => undefined);
          if (!isCurrent()) return undefined;
        }

        const cached = profileLiveCacheRef.current.get(cacheKey(profile.workspaceId, profile.id));
        const cachedPaneCount = cached ? collectPanes(cached.layout).length : 0;
        if (cached && cachedPaneCount > 0) {
          const live = await reconcileCached(profile);
          if (!isCurrent()) return undefined;
          const panes = live?.panes ?? [];
          applyLayout(
            setLayout,
            setFocusedPaneId,
            layoutRef,
            live?.layout ?? null,
            live?.focusedPaneId ?? null,
          );
          applyMinimizedPaneIds(minimizedSet(live?.minimizedPaneIds ?? []));
          return {
            cwd: profile.defaultCwd || panes[0]?.cwd || workingDirRef.current,
            broadcastInput: profile.broadcastInput,
            paneCount: panes.length,
          };
        }

        const snapshot = await loadGroupSnapshot(profile.workspaceId, profile.id);
        if (!isCurrent()) return undefined;
        if (snapshot && snapshot.panes.length > 0) {
          const restored = await restoreSnapshot(snapshot, profile, isCurrent);
          if (!isCurrent()) return undefined;
          if (restored.paneCount > 0) return restored;
        }

        if (!isCurrent()) return undefined;
        applyMinimizedPaneIds(new Set());
        applyLayout(setLayout, setFocusedPaneId, layoutRef, null, null);
        return {
          cwd: profile.defaultCwd || workingDirRef.current || "",
          broadcastInput: profile.broadcastInput,
          paneCount: 0,
        };
      } finally {
        // Let layout effects run while the switch guard is still set (avoids wiping stashed cache).
        // Only the latest activation may clear the guard.
        queueMicrotask(() => {
          if (generation === activateGenerationRef.current) {
            profileSwitchInProgressRef.current = false;
          }
        });
      }
    },
    [
      persistProfile,
      restoreSnapshot,
      setLayout,
      setFocusedPaneId,
      applyMinimizedPaneIds,
      reconcileCached,
      cacheKey,
    ],
  );

  const activateProfile = useCallback(
    (profile: ProfileInfo): Promise<ActivationResult> => {
      const inFlight = activationsRef.current.get(profile.id);
      // Already opening this profile: join it, a second run would start its panes again.
      if (inFlight && activeProfileRef.current?.id === profile.id) return inFlight;
      discardedProfileIdsRef.current.delete(profile.id);
      const run: Promise<ActivationResult> = runActivation(profile, inFlight).finally(() => {
        if (activationsRef.current.get(profile.id) === run) {
          activationsRef.current.delete(profile.id);
        }
      });
      activationsRef.current.set(profile.id, run);
      return run;
    },
    [runActivation],
  );

  /**
   * The live layout of the profile a PTY is being started for (null = no profile open),
   * for async spawns that may end after a switch. `focusPaneId` gets the focus and
   * `showPaneIds` are un-minimized together with the layout edit.
   */
  const paneSpawnHost = useCallback(
    (
      profile: ProfileInfo | null,
      show: { focusPaneId?: string; showPaneIds?: string[] } = {},
    ): PaneSpawnHost => {
      const profileId = profile?.id ?? null;
      const { focusPaneId, showPaneIds = [] } = show;
      const onScreen = () => (activeProfileRef.current?.id ?? null) === profileId;
      const kill = (sessionId: string) => window.api.ptyKill(sessionId);
      return {
        kill,
        settle: async () => {
          for (;;) {
            const inFlight = profileId ? activationsRef.current.get(profileId) : undefined;
            if (!inFlight) return;
            await inFlight.catch(() => undefined);
          }
        },
        read: () => {
          if (onScreen()) return layoutRef.current;
          if (!profileId || discardedProfileIdsRef.current.has(profileId)) return undefined;
          const key = cachedKeyOf(profileId);
          return (key && profileLiveCacheRef.current.get(key)?.layout) || null;
        },
        write: (update: LayoutUpdate, sessionId: string) => {
          if (onScreen()) {
            // The ref too: a switch before the next render stashes it.
            layoutRef.current = update(layoutRef.current) ?? layoutRef.current;
            setLayout((prev) => {
              const next = update(prev);
              if (!next) kill(sessionId);
              return next ?? prev;
            });
            if (focusPaneId) {
              focusedPaneIdRef.current = focusPaneId;
              setFocusedPaneId(focusPaneId);
            }
            if (showPaneIds.length > 0) {
              applyMinimizedPaneIds(unminimizePaneIds(minimizedPaneIdsRef.current, showPaneIds));
            }
            return;
          }
          if (!profile) return;
          const key = cachedKeyOf(profileId) ?? cacheKey(profile.workspaceId, profile.id);
          const entry = profileLiveCacheRef.current.get(key);
          const next = update(entry?.layout ?? null);
          if (!next) return;
          profileLiveCacheRef.current.set(key, {
            layout: next,
            focusedPaneId: focusPaneId ?? entry?.focusedPaneId ?? null,
            minimizedPaneIds: (entry?.minimizedPaneIds ?? []).filter(
              (id) => !showPaneIds.includes(id),
            ),
          });
          const { workspaceId } = parseProfileCacheKey(key);
          void persistProfile({ ...profile, workspaceId }, next);
        },
      };
    },
    [applyMinimizedPaneIds, cacheKey, cachedKeyOf, persistProfile, setFocusedPaneId, setLayout],
  );

  /** The profile being shown, up to date right after `await activateProfile` (before a render). */
  const getActiveProfile = useCallback(() => activeProfileRef.current, []);

  const restoreLastProfile = useCallback(
    async (forest: ProfileForest) => {
      if (!migrationDone) return;
      const visible = forestWithoutDefaultProfilesMirror(forest);
      const group =
        visible.groups.find((g) => g.id === visible.lastActiveGroupId) ?? visible.groups[0];
      if (!group || group.profiles.length === 0) return;
      const profile =
        group.profiles.find((p) => p.id === visible.lastActiveProfileId) ?? group.profiles[0]!;
      const r = await activateProfile(profile);
      return { profile, ...r };
    },
    [activateProfile, migrationDone],
  );

  useEffect(() => {
    if (!activeProfile || restoringRef.current || profileSwitchInProgressRef.current) return;
    const paneCount = layout ? collectPanes(layout).length : 0;
    const sameProfile = persistProfileIdRef.current === activeProfile.id;
    const prevCount = sameProfile ? persistPaneCountRef.current : 0;
    persistProfileIdRef.current = activeProfile.id;
    persistPaneCountRef.current = paneCount;

    const schedulePersist = () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
      persistTimerRef.current = window.setTimeout(() => {
        persistTimerRef.current = null;
        void runPersist();
      }, 400);
    };

    if (paneCount > 0) {
      profileLiveCacheRef.current.set(cacheKey(activeProfile.workspaceId, activeProfile.id), {
        layout: layout!,
        focusedPaneId: focusedPaneIdRef.current,
        minimizedPaneIds: [...minimizedPaneIdsRef.current],
      });
      schedulePersist();
      return () => {
        if (persistTimerRef.current !== null) {
          window.clearTimeout(persistTimerRef.current);
          persistTimerRef.current = null;
        }
      };
    }
    profileLiveCacheRef.current.delete(cacheKey(activeProfile.workspaceId, activeProfile.id));
    // Persist empty only after the user closed the last live pane — not when
    // restore produced zero panes (spawn failure must keep the snapshot).
    if (sameProfile && prevCount > 0) {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      void persistProfile(activeProfile, null);
    }
  }, [layout, focusedPaneId, activeProfile, workingDir, broadcastInput, restoring, runPersist, persistProfile, cacheKey]);

  useEffect(() => {
    const subscribe = window.api?.onPtyAgentSession;
    if (!subscribe) return;
    return subscribe(({ sessionId, agentSessionId }) => {
      if (!sessionId || !isValidAgentSessionId(agentSessionId)) return;
      const stamp = (node: LayoutNode): LayoutNode | null => {
        let changed = false;
        const next = mapPanesInTree(node, (pane) => {
          if (pane.sessionId !== sessionId || pane.agentSessionId === agentSessionId) return pane;
          changed = true;
          return { ...pane, agentSessionId };
        });
        return changed ? next : null;
      };
      const active = layoutRef.current;
      if (active) {
        const next = stamp(active);
        if (next) setLayout(next);
      }
      for (const [key, entry] of profileLiveCacheRef.current.entries()) {
        const next = stamp(entry.layout);
        if (!next) continue;
        profileLiveCacheRef.current.set(key, { ...entry, layout: next });
      }
    });
  }, [setLayout]);

  const getProfilePanes = useCallback(
    (profileId: string): PaneInfo[] => {
      if (activeProfileRef.current?.id === profileId) {
        return layoutRef.current ? collectPanes(layoutRef.current) : [];
      }
      const cached =
        Array.from(profileLiveCacheRef.current.entries()).find(([key]) =>
          key.endsWith(`:${profileId}`),
        )?.[1] ?? null;
      return cached ? collectPanes(cached.layout) : [];
    },
    [activeProfile],
  );

  /** True when the profile has live panes in the cache (a switch to it only re-shows them). */
  const hasLiveCachedPanes = useCallback(
    (profile: { workspaceId: string; id: string }): boolean => {
      const cached = profileLiveCacheRef.current.get(cacheKey(profile.workspaceId, profile.id));
      return cached ? collectPanes(cached.layout).length > 0 : false;
    },
    [cacheKey],
  );

  const getProfileFocusedPaneId = useCallback(
    (profileId: string): string | null => {
      if (activeProfileRef.current?.id === profileId) return focusedPaneIdRef.current;
      const cached =
        Array.from(profileLiveCacheRef.current.entries()).find(([key]) =>
          key.endsWith(`:${profileId}`),
        )?.[1] ?? null;
      return cached?.focusedPaneId ?? null;
    },
    [activeProfile, focusedPaneId],
  );

  const hasLiveSessions = useCallback(
    (profileId: string) => getProfilePanes(profileId).length > 0,
    [getProfilePanes],
  );

  const isPaneLive = useCallback(
    (workspaceId: string, profileId: string, paneId: string): boolean => {
      const key = cacheKey(workspaceId, profileId);
      let panes: PaneInfo[];
      if (
        activeProfile?.id === profileId &&
        activeProfile.workspaceId === workspaceId
      ) {
        panes = layout ? collectPanes(layout) : [];
      } else {
        const cached = profileLiveCacheRef.current.get(key);
        panes = cached ? collectPanes(cached.layout) : [];
      }
      return panes.some((p) => p.id === paneId);
    },
    [activeProfile, layout, cacheKey],
  );

  // Flush on unmount — do not ptyKill here (breaks Strict Mode / profile switch cache).
  useEffect(() => {
    return () => {
      void flushPersistCurrentProfile();
    };
  }, [flushPersistCurrentProfile]);

  const syncActiveProfile = useCallback((profile: ProfileInfo) => {
    if (activeProfileRef.current?.id !== profile.id) return;
    activeProfileRef.current = profile;
    setActiveProfile(profile);
  }, []);

  /** Keep live PTY cache when a profile is moved to another workspace (group). */
  const remapProfileWorkspace = useCallback(
    (profileId: string, fromWorkspaceId: string, toWorkspaceId: string) => {
      if (!fromWorkspaceId || !toWorkspaceId || fromWorkspaceId === toWorkspaceId) return;
      const fromKey = cacheKey(fromWorkspaceId, profileId);
      const toKey = cacheKey(toWorkspaceId, profileId);
      const cached = profileLiveCacheRef.current.get(fromKey);
      if (cached) {
        profileLiveCacheRef.current.delete(fromKey);
        profileLiveCacheRef.current.set(toKey, cached);
      }
      const active = activeProfileRef.current;
      if (active?.id === profileId) {
        const next = { ...active, workspaceId: toWorkspaceId };
        activeProfileRef.current = next;
        setActiveProfile(next);
      }
    },
    [cacheKey],
  );

  const getProfileDefaultCwd = useCallback((): string => {
    return activeProfileRef.current?.defaultCwd?.trim() ?? "";
  }, []);

  const canAddPane = !layout || collectPanes(layout).length < MAX_GROUP_PANES;

  const getProfileMinimizedPaneIds = useCallback(
    (profileId: string): Set<string> => {
      if (activeProfile?.id === profileId) return minimizedPaneIdsRef.current;
      const cached =
        Array.from(profileLiveCacheRef.current.entries()).find(([key]) =>
          key.endsWith(`:${profileId}`),
        )?.[1] ?? null;
      return minimizedSet(cached?.minimizedPaneIds ?? []);
    },
    [activeProfile],
  );

  const isPaneMinimized = useCallback(
    (profileId: string, paneId: string): boolean => {
      return getProfileMinimizedPaneIds(profileId).has(paneId);
    },
    [getProfileMinimizedPaneIds],
  );

  const syncLiveCacheDisplay = useCallback(
    (profileId: string, focusId: string | null, minimized: string[]) => {
      const active = activeProfileRef.current;
      if (!active || active.id !== profileId) return;
      const key = cacheKey(active.workspaceId, profileId);
      const cached = profileLiveCacheRef.current.get(key);
      if (!cached) {
        if (!layoutRef.current) return;
        profileLiveCacheRef.current.set(key, {
          layout: layoutRef.current,
          focusedPaneId: focusId,
          minimizedPaneIds: minimized,
        });
        return;
      }
      profileLiveCacheRef.current.set(key, {
        ...cached,
        focusedPaneId: focusId,
        minimizedPaneIds: minimized,
      });
    },
    [cacheKey],
  );

  /** Focus a pane and show it without hiding other visible panes (preserves split layout). */
  const focusPaneInDisplay = useCallback(
    (profileId: string, paneId: string) => {
      if (activeProfileRef.current?.id !== profileId) return;
      const node = layoutRef.current;
      if (!node || !findPane(node, paneId)) return;
      // Already the focused, visible pane → nothing to change. Without this,
      // every mousedown inside the focused pane churns state and flickers.
      if (
        focusedPaneIdRef.current === paneId &&
        !minimizedPaneIdsRef.current.has(paneId)
      ) {
        return;
      }
      const nextMinimized = unminimizePaneIds(minimizedPaneIdsRef.current, [paneId]);
      applyMinimizedPaneIds(nextMinimized);
      setFocusedPaneId(paneId);
      syncLiveCacheDisplay(profileId, paneId, [...nextMinimized]);
    },
    [applyMinimizedPaneIds, setFocusedPaneId, syncLiveCacheDisplay],
  );

  const minimizePane = useCallback(
    (profileId: string, paneId: string) => {
      if (activeProfileRef.current?.id !== profileId) return;
      const node = layoutRef.current;
      if (!node || !findPane(node, paneId)) return;
      const next = new Set(minimizedPaneIdsRef.current);
      next.add(paneId);
      applyMinimizedPaneIds(next);
      const visible = collectPanes(node).filter((p) => !next.has(p.id));
      const nextFocus =
        visible.length > 0
          ? next.has(focusedPaneIdRef.current ?? "")
            ? visible[0]!.id
            : focusedPaneIdRef.current
          : null;
      setFocusedPaneId(nextFocus);
      syncLiveCacheDisplay(profileId, nextFocus, [...next]);
    },
    [applyMinimizedPaneIds, setFocusedPaneId, syncLiveCacheDisplay],
  );

  const unminimizePanes = useCallback(
    (profileId: string, paneIds: string[]) => {
      if (activeProfileRef.current?.id !== profileId) return;
      const next = unminimizePaneIds(minimizedPaneIdsRef.current, paneIds);
      applyMinimizedPaneIds(next);
      syncLiveCacheDisplay(profileId, focusedPaneIdRef.current, [...next]);
    },
    [applyMinimizedPaneIds, syncLiveCacheDisplay],
  );

  /** Show a pane next to a target (edge drop / Shift+click) without hiding other visible panes. */
  const placePaneInDisplay = useCallback(
    (profileId: string, dragPaneId: string, targetPaneId: string, zone: PaneDropZone) => {
      if (activeProfileRef.current?.id !== profileId) return;
      let node = layoutRef.current;
      if (!node || !findPane(node, dragPaneId) || !findPane(node, targetPaneId)) return;

      if (dragPaneId !== targetPaneId) {
        node = movePaneInTree(node, dragPaneId, targetPaneId, zone);
        layoutRef.current = node;
        setLayout(node);
      }

      const nextMinimized = new Set(minimizedPaneIdsRef.current);
      nextMinimized.delete(dragPaneId);
      nextMinimized.delete(targetPaneId);
      applyMinimizedPaneIds(nextMinimized);
      setFocusedPaneId(dragPaneId);
      syncLiveCacheDisplay(profileId, dragPaneId, [...nextMinimized]);
    },
    [setLayout, applyMinimizedPaneIds, setFocusedPaneId, syncLiveCacheDisplay],
  );

  const forgetMinimizedPane = useCallback(
    (profileId: string, paneId: string) => {
      if (activeProfileRef.current?.id !== profileId) return;
      const next = new Set(minimizedPaneIdsRef.current);
      next.delete(paneId);
      applyMinimizedPaneIds(next);
    },
    [applyMinimizedPaneIds],
  );

  /**
   * Close a pane that lives in a stashed (non-active) profile — its pop-out window
   * was closed after the origin switched profiles. Kills the PTY, drops the pane
   * from the live cache and saves that profile so it does not come back on restart.
   * Returns false when no stashed profile holds the pane.
   */
  /** Live layout of a profile: the active one, else its stashed cache entry. */
  const getProfileLayoutByKey = useCallback(
    (key: string): LayoutNode | null => {
      const active = activeProfileRef.current;
      const isActive = active ? cacheKey(active.workspaceId, active.id) === key : false;
      if (isActive && layoutRef.current) return layoutRef.current;
      // Mid profile switch the active layout is briefly null while the cache still holds it.
      return profileLiveCacheRef.current.get(key)?.layout ?? null;
    },
    [cacheKey],
  );

  const closePaneInStashedProfile = useCallback(
    (paneId: string, resolveProfile: (workspaceId: string, profileId: string) => ProfileInfo | null) => {
      const active = activeProfileRef.current;
      // Mid switch the open profile's panes are still only in the cache.
      const activeKey =
        active && layoutRef.current ? cacheKey(active.workspaceId, active.id) : null;
      for (const [key, entry] of profileLiveCacheRef.current.entries()) {
        if (key === activeKey) continue;
        const victim = findPane(entry.layout, paneId);
        if (!victim) continue;
        window.api.ptyKill(victim.sessionId);
        const next = removePaneFromCachedLayout(entry, paneId);
        if (next) profileLiveCacheRef.current.set(key, next);
        else profileLiveCacheRef.current.delete(key);
        const { workspaceId, profileId } = parseProfileCacheKey(key);
        const profile = resolveProfile(workspaceId, profileId);
        if (profile) void persistProfile(profile, next?.layout ?? null);
        return true;
      }
      return false;
    },
    [cacheKey, persistProfile],
  );

  /**
   * Add a pane next to `anchorPaneId` in a stashed (non-active) profile's live
   * layout: a terminal created in a view window of that profile. Saves the
   * profile. False when no stashed profile holds the anchor or it is full.
   */
  const insertPaneInStashedProfile = useCallback(
    (
      anchorPaneId: string,
      pane: PaneInfo,
      resolveProfile: (workspaceId: string, profileId: string) => ProfileInfo | null,
      direction: SplitDirection = "horizontal",
    ): boolean => {
      const active = activeProfileRef.current;
      // Mid switch the open profile's panes are still only in the cache.
      const activeKey =
        active && layoutRef.current ? cacheKey(active.workspaceId, active.id) : null;
      for (const [key, entry] of profileLiveCacheRef.current.entries()) {
        if (key === activeKey || !findPane(entry.layout, anchorPaneId)) continue;
        const layoutNext = splitNextToPane(
          entry.layout,
          anchorPaneId,
          pane,
          MAX_GROUP_PANES,
          direction,
        );
        if (!layoutNext) return false;
        profileLiveCacheRef.current.set(key, { ...entry, layout: layoutNext });
        const { workspaceId, profileId } = parseProfileCacheKey(key);
        const profile = resolveProfile(workspaceId, profileId);
        if (profile) void persistProfile(profile, layoutNext);
        return true;
      }
      return false;
    },
    [cacheKey, persistProfile],
  );

  /**
   * Set a pane's user title in a stashed (non-active) profile: a rename from a view
   * window or the sidebar after the origin switched profiles. Saves the profile.
   * False when no stashed profile holds the pane.
   */
  const renamePaneInStashedProfile = useCallback(
    (
      paneId: string,
      title: string,
      resolveProfile: (workspaceId: string, profileId: string) => ProfileInfo | null,
    ): boolean => {
      const active = activeProfileRef.current;
      // Mid switch the open profile's panes are still only in the cache.
      const activeKey =
        active && layoutRef.current ? cacheKey(active.workspaceId, active.id) : null;
      const normalized = normalizePaneTitle(title);
      for (const [key, entry] of profileLiveCacheRef.current.entries()) {
        if (key === activeKey || !findPane(entry.layout, paneId)) continue;
        const layoutNext = mapPanesInTree(entry.layout, (p) =>
          p.id === paneId ? { ...p, title: normalized } : p,
        );
        profileLiveCacheRef.current.set(key, { ...entry, layout: layoutNext });
        const { workspaceId, profileId } = parseProfileCacheKey(key);
        const profile = resolveProfile(workspaceId, profileId);
        if (profile) void persistProfile(profile, layoutNext);
        return true;
      }
      return false;
    },
    [cacheKey, persistProfile],
  );

  // Memoized so it only rebuilds when layout / minimized / focus actually change
  // references — a fresh tree every render would remount-reconcile every pane.
  const displayLayout = useMemo(
    () => (layout ? buildDisplayLayout(layout, minimizedPaneIds, focusedPaneId) : null),
    [layout, minimizedPaneIds, focusedPaneId],
  );

  /** Live panes of stashed (non-active) profiles — tracked for background agent attention. */
  const backgroundProfilePanes = useMemo(
    () =>
      collectBackgroundProfilePanes(
        profileLiveCache.entries(),
        activeProfile ? cacheKey(activeProfile.workspaceId, activeProfile.id) : null,
      ),
    // liveCacheVersion: the cache is a mutable map; the version is the change signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profileLiveCache, liveCacheVersion, activeProfile, cacheKey],
  );

  /**
   * Live panes of every cached profile, the active one included. Unlike
   * `backgroundProfilePanes` this does not drop the incoming profile mid-switch
   * (while `layout` is briefly null), so kept terminals survive the handoff.
   */
  const liveProfilePanes = useMemo(
    () => collectBackgroundProfilePanes(profileLiveCache.entries(), null).map((b) => b.pane),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profileLiveCache, liveCacheVersion],
  );

  return {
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
    persistCurrentProfile: runPersist,
    flushPersistCurrentProfile,
    syncActiveProfile,
    remapProfileWorkspace,
    getProfileDefaultCwd,
    discardProfileSessions,
    getProfilePanes,
    getProfileFocusedPaneId,
    getProfileMinimizedPaneIds,
    hasLiveSessions,
    isPaneLive,
    canAddPane,
    maxPanes: MAX_GROUP_PANES,
    minimizedPaneIds,
    displayLayout,
    isPaneMinimized,
    focusPaneInDisplay,
    placePaneInDisplay,
    minimizePane,
    unminimizePanes,
    forgetMinimizedPane,
    closePaneInStashedProfile,
    getProfileLayoutByKey,
    insertPaneInStashedProfile,
    renamePaneInStashedProfile,
  };
}
