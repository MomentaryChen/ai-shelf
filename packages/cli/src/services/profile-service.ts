import type { GroupRepositoryPort, WorkspaceRepositoryPort } from "../core/ports/repositories.js";
import type { GroupLayoutRepository } from "../database/repositories/group-layout-repository.js";
import type { EventBus } from "../runtime/event-bus.js";
import type { GroupModel } from "../models/group.js";
import type { WorkspaceModel } from "../models/workspace.js";
import type { GroupLayoutSnapshot, SavedCommandSnippet } from "../models/group-layout.js";
import { AppError } from "../core/errors/app-error.js";
import { homedir } from "node:os";
import { isProfileAccentColor, pickNextProfileAccentColor } from "../models/profile-colors.js";
import { DEFAULT_PROFILE_GROUP_NAME, type ProfileGroupInfo } from "./profile-group-service.js";
import { normalizeProfileRemote, type ProfileRemoteConfig } from "../runtime/profile-remote.js";

/** @deprecated Use DEFAULT_PROFILE_GROUP_NAME */
export const PROFILES_WORKSPACE_NAME = DEFAULT_PROFILE_GROUP_NAME;
export const DEFAULT_PROFILE_TOOL = "claude";

export interface ProfileInfo {
  id: string;
  workspaceId: string;
  name: string;
  defaultCwd: string;
  defaultTool: string;
  broadcastInput: boolean;
  accentColor: string | null;
  /** SSH remote every pane of this profile connects to; null = local. */
  remote: ProfileRemoteConfig | null;
  paneCount: number;
  terminals: { tool: string; cwd: string; title?: string }[];
  savedCommands: SavedCommandSnippet[];
  updatedAt: string | null;
}

export interface ProfileGroupNode extends ProfileGroupInfo {
  profiles: ProfileInfo[];
}

export interface ProfileForest {
  groups: ProfileGroupNode[];
  lastActiveGroupId: string | null;
  lastActiveProfileId: string | null;
  /** Last opened profile id keyed by profile group id. */
  lastActiveByGroup: Record<string, string>;
}

/** @deprecated Use ProfileForest */
export interface ProfileTree {
  workspaceId: string;
  profiles: ProfileInfo[];
  lastActiveProfileId: string | null;
}

export interface CreateProfileInput {
  defaultCwd?: string;
  defaultTool?: string;
  accentColor?: string | null;
  broadcastInput?: boolean;
  /** null / omitted = local profile (copies the source's remote when copying). */
  remote?: ProfileRemoteConfig | null;
  copyFromProfileId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ProfileService {
  constructor(
    private readonly workspaces: WorkspaceRepositoryPort,
    private readonly groups: GroupRepositoryPort,
    private readonly layouts: GroupLayoutRepository,
    private readonly eventBus: EventBus,
  ) {}

  ensureDefaultGroup() {
    const first = this.workspaces.list()[0];
    if (first) return first;
    return this.workspaces.create({
      name: DEFAULT_PROFILE_GROUP_NAME,
      root_path: homedir(),
    });
  }

  private requireWorkspace(workspaceId: string): WorkspaceModel {
    const ws = this.workspaces.findById(workspaceId);
    if (!ws) throw new AppError("Profile group not found", "PROFILE_GROUP_NOT_FOUND");
    return ws;
  }

  private ensureLegacyWorkspace() {
    const byName = this.workspaces.findByName(DEFAULT_PROFILE_GROUP_NAME);
    if (byName) return byName;
    return this.workspaces.create({
      name: DEFAULT_PROFILE_GROUP_NAME,
      root_path: homedir(),
    });
  }

  private legacyMirrorName(sourceWorkspaceName: string, profileName: string): string {
    return `${sourceWorkspaceName} / ${profileName}`;
  }

  private upsertLegacyMirror(
    sourceWorkspaceName: string,
    profileName: string,
    snapshot: GroupLayoutSnapshot,
  ): void {
    if (sourceWorkspaceName === DEFAULT_PROFILE_GROUP_NAME) return;
    const legacyWs = this.ensureLegacyWorkspace();
    const mirrorName = this.legacyMirrorName(sourceWorkspaceName, profileName);
    const existing = this.groups.findByName(legacyWs.id, mirrorName);
    const mirror = existing ?? this.groups.create({ workspace_id: legacyWs.id, name: mirrorName });
    this.layouts.upsert(mirror.id, legacyWs.id, {
      ...snapshot,
      updatedAt: new Date().toISOString(),
    });
  }

  private deleteLegacyMirror(sourceWorkspaceName: string, profileName: string): void {
    if (sourceWorkspaceName === DEFAULT_PROFILE_GROUP_NAME) return;
    const legacyWs = this.workspaces.findByName(DEFAULT_PROFILE_GROUP_NAME);
    if (!legacyWs) return;
    const mirrorName = this.legacyMirrorName(sourceWorkspaceName, profileName);
    const existing = this.groups.findByName(legacyWs.id, mirrorName);
    if (!existing) return;
    this.groups.deleteByName(legacyWs.id, mirrorName);
  }

  getForest(): ProfileForest {
    const workspaceList = this.workspaces.list();
    if (workspaceList.length === 0) {
      this.ensureDefaultGroup();
    }
    const metaMap = this.layouts.listMetaByWorkspace();
    const lastKey = this.layouts.getLastActiveGroupKey();
    let lastActiveGroupId: string | null = null;
    let lastActiveProfileId: string | null = null;
    if (lastKey) {
      const colon = lastKey.indexOf(":");
      if (colon > 0) {
        lastActiveGroupId = lastKey.slice(0, colon);
        lastActiveProfileId = lastKey.slice(colon + 1);
      }
    }
    const lastActiveByGroup = this.layouts.getLastActiveByGroup();

    const groups: ProfileGroupNode[] = this.workspaces.list().map((ws) => {
      const groupRows = this.groups.listByWorkspace(ws.id);
      const profiles = groupRows.map((g) => this.toProfileInfo(g, ws.id, metaMap));
      let updatedAt: string | null = null;
      for (const p of profiles) {
        if (p.updatedAt && (!updatedAt || p.updatedAt > updatedAt)) updatedAt = p.updatedAt;
      }
      return {
        id: ws.id,
        name: ws.name,
        profileCount: profiles.length,
        updatedAt,
        profiles,
      };
    });

    return { groups, lastActiveGroupId, lastActiveProfileId, lastActiveByGroup };
  }

  /** @deprecated Use getForest() */
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- legacy API kept for existing callers
  getTree(): ProfileTree {
    const forest = this.getForest();
    const defaultGroup =
      forest.groups.find((g) => g.name === DEFAULT_PROFILE_GROUP_NAME) ?? forest.groups[0];
    if (!defaultGroup) {
      const ws = this.ensureDefaultGroup();
      return { workspaceId: ws.id, profiles: [], lastActiveProfileId: null };
    }
    const lastActiveProfileId =
      defaultGroup.id === forest.lastActiveGroupId ? forest.lastActiveProfileId : null;
    return {
      workspaceId: defaultGroup.id,
      profiles: defaultGroup.profiles,
      lastActiveProfileId,
    };
  }

  create(groupIdOrName: string, name: string, input: CreateProfileInput = {}): ProfileInfo {
    const ws = this.resolveGroup(groupIdOrName);
    const existing = this.groups.findByName(ws.id, name);
    if (existing) {
      throw new AppError(`Profile "${name}" already exists`, "PROFILE_EXISTS");
    }

    let source: ProfileInfo | null = null;
    if (input.copyFromProfileId) {
      const resolved = this.resolve(input.copyFromProfileId);
      source = this.toProfileInfo(resolved.group, resolved.workspaceId);
    }

    const group = this.groups.create({ workspace_id: ws.id, name });
    this.eventBus.publish({ type: "GroupCreated", payload: group });

    const cwd = input.defaultCwd ?? source?.defaultCwd ?? ws.root_path ?? homedir();
    const tool = input.defaultTool ?? source?.defaultTool ?? DEFAULT_PROFILE_TOOL;
    const broadcastInput = input.broadcastInput ?? source?.broadcastInput ?? false;
    const accentColor = input.accentColor !== undefined ? input.accentColor : source?.accentColor;

    const existingProfiles = this.groups.listByWorkspace(ws.id);
    const usedColors = existingProfiles.map(
      (g) => this.layouts.findByGroupId(g.id)?.accentColor ?? null,
    );
    const resolvedAccent =
      accentColor === null
        ? null
        : accentColor && isProfileAccentColor(accentColor)
          ? accentColor
          : pickNextProfileAccentColor(usedColors);
    const snapshot: GroupLayoutSnapshot = {
      defaultCwd: cwd,
      defaultTool: tool,
      panes: [],
      layout: null,
      broadcastInput,
      accentColor: resolvedAccent,
      savedCommands: source?.savedCommands ? [...source.savedCommands] : [],
      remote: resolveRemoteInput(input.remote !== undefined ? input.remote : source?.remote),
      updatedAt: new Date().toISOString(),
    };
    this.layouts.upsert(group.id, ws.id, snapshot);
    this.upsertLegacyMirror(ws.name, name, snapshot);

    return this.toProfileInfo(group, ws.id);
  }

  update(
    profileId: string,
    patch: {
      name?: string;
      defaultCwd?: string;
      defaultTool?: string;
      broadcastInput?: boolean;
      accentColor?: string | null;
      savedCommands?: SavedCommandSnippet[];
      /** null clears (local profile); undefined keeps the stored remote. */
      remote?: ProfileRemoteConfig | null;
      groupId?: string;
    },
  ): ProfileInfo {
    const { workspaceId, group } = this.resolve(profileId);
    const ws = this.requireWorkspace(workspaceId);
    const previousName = group.name;
    let updatedGroup = group;

    const nextName = patch.name !== undefined ? patch.name.trim() : group.name;
    if (patch.groupId && patch.groupId !== workspaceId) {
      const target = this.resolveGroup(patch.groupId);
      const conflictName = nextName || group.name;
      const conflict = this.groups.findByName(target.id, conflictName);
      if (conflict) {
        throw new AppError(
          `Profile "${conflictName}" already exists in "${target.name}"`,
          "PROFILE_EXISTS",
        );
      }
    }

    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new AppError("Profile name is required", "INVALID_PROFILE_NAME");
      if (trimmed !== group.name) {
        updatedGroup = this.groups.rename(workspaceId, profileId, trimmed);
      }
    }

    const snap =
      this.layouts.findByGroupId(profileId) ??
      ({
        defaultCwd: patch.defaultCwd ?? ws.root_path ?? homedir(),
        defaultTool: patch.defaultTool ?? DEFAULT_PROFILE_TOOL,
        panes: [],
        layout: null,
        broadcastInput: false,
        accentColor: null,
        savedCommands: [],
        updatedAt: new Date().toISOString(),
      } satisfies GroupLayoutSnapshot);

    let nextAccent = snap.accentColor ?? null;
    if (patch.accentColor !== undefined) {
      nextAccent =
        patch.accentColor === null
          ? null
          : isProfileAccentColor(patch.accentColor)
            ? patch.accentColor
            : nextAccent;
    }

    const prevDefaultCwd = snap.defaultCwd;
    const nextDefaultCwd = patch.defaultCwd !== undefined ? patch.defaultCwd : snap.defaultCwd;
    const defaultCwdChanged = patch.defaultCwd !== undefined && patch.defaultCwd !== prevDefaultCwd;
    const prevRemote = snap.remote ?? null;
    const nextRemote = patch.remote !== undefined ? resolveRemoteInput(patch.remote) : prevRemote;
    // Pane cwds belong to one machine; switching local ↔ remote (or host) resets them.
    const remoteChanged = JSON.stringify(prevRemote) !== JSON.stringify(nextRemote);
    const panes = remoteChanged
      ? snap.panes.map((slot) => ({ ...slot, cwd: "" }))
      : defaultCwdChanged
        ? snap.panes.map((slot) => ({
            ...slot,
            cwd: !slot.cwd || slot.cwd === prevDefaultCwd ? "" : slot.cwd,
          }))
        : snap.panes;

    const next: GroupLayoutSnapshot = {
      ...snap,
      defaultCwd: nextDefaultCwd,
      defaultTool:
        patch.defaultTool !== undefined
          ? patch.defaultTool
          : snap.defaultTool,
      broadcastInput:
        patch.broadcastInput !== undefined ? patch.broadcastInput : snap.broadcastInput,
      accentColor: nextAccent,
      savedCommands: patch.savedCommands !== undefined ? patch.savedCommands : snap.savedCommands,
      remote: nextRemote,
      panes,
      updatedAt: new Date().toISOString(),
    };
    this.layouts.upsert(profileId, workspaceId, next);
    if (ws.name !== DEFAULT_PROFILE_GROUP_NAME) {
      if (previousName !== updatedGroup.name) {
        this.deleteLegacyMirror(ws.name, previousName);
      }
      this.upsertLegacyMirror(ws.name, updatedGroup.name, next);
    }

    if (patch.groupId && patch.groupId !== workspaceId) {
      return this.move(profileId, patch.groupId);
    }

    return this.toProfileInfo(updatedGroup, workspaceId);
  }

  move(profileId: string, targetGroupIdOrName: string): ProfileInfo {
    const { workspaceId, group } = this.resolve(profileId);
    const sourceWs = this.workspaces.findById(workspaceId);
    const target = this.resolveGroup(targetGroupIdOrName);
    if (target.id === workspaceId) {
      return this.toProfileInfo(group, workspaceId);
    }

    const conflict = this.groups.findByName(target.id, group.name);
    if (conflict) {
      throw new AppError(
        `Profile "${group.name}" already exists in "${target.name}"`,
        "PROFILE_EXISTS",
      );
    }

    const lastKey = this.layouts.getLastActiveGroupKey();
    const wasGlobalActive = lastKey === `${workspaceId}:${profileId}`;

    const updated = this.groups.moveToWorkspace(profileId, target.id);
    this.layouts.clearLastActiveForProfile(workspaceId, profileId);
    if (wasGlobalActive) {
      this.layouts.setLastActiveGroupKey(target.id, profileId);
    }

    const snap = this.layouts.findByGroupId(profileId);
    if (sourceWs && snap) {
      this.deleteLegacyMirror(sourceWs.name, updated.name);
      this.upsertLegacyMirror(target.name, updated.name, snap);
    }

    return this.toProfileInfo(updated, target.id);
  }

  setSavedCommands(profileId: string, savedCommands: SavedCommandSnippet[]): ProfileInfo {
    const { workspaceId, group } = this.resolve(profileId);
    const ws = this.requireWorkspace(workspaceId);
    const snap =
      this.layouts.findByGroupId(profileId) ??
      ({
        defaultCwd: ws.root_path ?? homedir(),
        defaultTool: DEFAULT_PROFILE_TOOL,
        panes: [],
        layout: null,
        broadcastInput: false,
        accentColor: null,
        savedCommands: [],
        updatedAt: new Date().toISOString(),
      } satisfies GroupLayoutSnapshot);

    const next: GroupLayoutSnapshot = {
      ...snap,
      savedCommands,
      updatedAt: new Date().toISOString(),
    };
    this.layouts.upsert(profileId, workspaceId, next);
    if (ws.name !== DEFAULT_PROFILE_GROUP_NAME) {
      this.upsertLegacyMirror(ws.name, group.name, next);
    }
    return this.toProfileInfo(group, workspaceId);
  }

  reorder(groupIdOrName: string, orderedProfileIds: string[]): ProfileForest {
    const ws = this.resolveGroup(groupIdOrName);
    const groupRows = this.groups.listByWorkspace(ws.id);
    if (orderedProfileIds.length !== groupRows.length) {
      throw new AppError("Reorder list must include every profile", "INVALID_PROFILE_ORDER");
    }
    const known = new Set(groupRows.map((g) => g.id));
    for (const id of orderedProfileIds) {
      if (!known.has(id)) {
        throw new AppError("Unknown profile in reorder list", "INVALID_PROFILE_ORDER");
      }
    }
    this.groups.reorder(ws.id, orderedProfileIds);
    return this.getForest();
  }

  delete(profileId: string): void {
    const { workspaceId, group } = this.resolve(profileId);
    const ws = this.requireWorkspace(workspaceId);

    const lastKey = this.layouts.getLastActiveGroupKey();
    if (lastKey === `${workspaceId}:${profileId}`) {
      this.layouts.clearLastActiveGroupKey();
    }
    this.layouts.clearLastActiveForProfile(workspaceId, profileId);

    this.groups.deleteByName(workspaceId, group.name);
    this.deleteLegacyMirror(ws.name, group.name);
  }

  resolve(profileId: string): { workspaceId: string; group: GroupModel } {
    for (const ws of this.workspaces.list()) {
      const group = this.groups.listByWorkspace(ws.id).find((g) => g.id === profileId);
      if (group) return { workspaceId: ws.id, group };
    }
    throw new AppError("Profile not found", "PROFILE_NOT_FOUND");
  }

  resolveByName(groupIdOrName: string, profileName: string): ProfileInfo {
    const ws = this.resolveGroup(groupIdOrName);
    const group = this.groups.findByName(ws.id, profileName);
    if (!group) {
      throw new AppError(`Profile "${profileName}" not found`, "PROFILE_NOT_FOUND");
    }
    return this.toProfileInfo(group, ws.id);
  }

  findProfile(idOrName: string, groupIdOrName?: string): ProfileInfo {
    if (UUID_RE.test(idOrName)) {
      const { workspaceId, group } = this.resolve(idOrName);
      return this.toProfileInfo(group, workspaceId);
    }
    if (!groupIdOrName) {
      const matches: ProfileInfo[] = [];
      for (const ws of this.workspaces.list()) {
        const g = this.groups.findByName(ws.id, idOrName);
        if (g) matches.push(this.toProfileInfo(g, ws.id));
      }
      const [only, ...rest] = matches;
      if (only && rest.length === 0) return only;
      if (rest.length > 0) {
        throw new AppError(
          `Profile "${idOrName}" exists in multiple groups; use --group`,
          "PROFILE_AMBIGUOUS",
        );
      }
      throw new AppError(`Profile "${idOrName}" not found`, "PROFILE_NOT_FOUND");
    }
    return this.resolveByName(groupIdOrName, idOrName);
  }

  resolveGroup(idOrName: string) {
    if (UUID_RE.test(idOrName)) {
      const ws = this.workspaces.findById(idOrName);
      if (ws) return ws;
    }
    const byName = this.workspaces.findByName(idOrName);
    if (byName) return byName;
    throw new AppError(`Profile group "${idOrName}" not found`, "PROFILE_GROUP_NOT_FOUND");
  }

  defaultGroupIdOrName(): string {
    const forest = this.getForest();
    if (forest.lastActiveGroupId) {
      const active = forest.groups.find((g) => g.id === forest.lastActiveGroupId);
      if (active) return active.id;
    }
    const named = forest.groups.find((g) => g.name === DEFAULT_PROFILE_GROUP_NAME);
    return named?.id ?? forest.groups[0]?.id ?? DEFAULT_PROFILE_GROUP_NAME;
  }

  private toProfileInfo(
    group: GroupModel,
    workspaceId: string,
    metaMap?: Map<string, import("../models/group-layout.js").GroupLayoutMeta>,
  ): ProfileInfo {
    const key = `${workspaceId}:${group.id}`;
    const meta = metaMap?.get(key) ?? this.layouts.listMetaByWorkspace().get(key);
    const snap = this.layouts.findByGroupId(group.id);
    const ws = this.workspaces.findById(workspaceId);
    return {
      id: group.id,
      workspaceId,
      name: group.name,
      defaultCwd: snap?.defaultCwd ?? meta?.defaultCwd ?? ws?.root_path ?? homedir(),
      defaultTool: snap?.defaultTool ?? meta?.defaultTool ?? DEFAULT_PROFILE_TOOL,
      broadcastInput: snap?.broadcastInput ?? false,
      accentColor: snap?.accentColor ?? meta?.accentColor ?? null,
      remote: snap?.remote ?? null,
      paneCount: meta?.paneCount ?? 0,
      terminals: snap?.panes ?? [],
      savedCommands: snap?.savedCommands ?? [],
      updatedAt: meta?.updatedAt ?? null,
    };
  }
}

/** Validate a remote from callers; a non-null value that fails validation is rejected loudly. */
function resolveRemoteInput(remote: ProfileRemoteConfig | null | undefined): ProfileRemoteConfig | null {
  if (remote === undefined || remote === null) return null;
  const safe = normalizeProfileRemote(remote);
  if (!safe) throw new AppError("Invalid WSL / SSH configuration", "INVALID_REMOTE");
  return safe;
}
