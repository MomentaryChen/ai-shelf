import { homedir } from "node:os";
import type Database from "better-sqlite3";
import { GroupLayoutRepository } from "../database/repositories/group-layout-repository.js";
import { GroupRepository } from "../database/repositories/group-repository.js";
import { WorkspaceRepository } from "../database/repositories/workspace-repository.js";
import type { GroupLayoutSnapshot } from "../models/group-layout.js";
import type { ProfileForest, ProfileGroupNode } from "./profile-service.js";

/** Default profile group name for new installs and legacy data. */
export const DEFAULT_PROFILE_GROUP_NAME = "Profiles";

/**
 * Preference holding what is known about rows of the "Profiles" group:
 * `{ [profileId]: { source, writtenAt } }`. It is a preference rather than a column so
 * that a cloud overwrite, which rewrites the profile rows, does not lose it.
 */
const PREF_LEGACY_COPIES = "legacy_profile_copies";

/** Two rows created this close together were created by one `create()` call. */
const SAME_OPERATION_MS = 1000;

/** Longest profile name the models accept; a longer one would make the row unreadable. */
const MAX_PROFILE_NAME = 128;

interface CopyRecord {
  /** Profile this row is a copy of; null = a real profile whose name only looks like a copy's. */
  source: string | null;
  /** `updated_at` the copy had when this class last wrote it; null = unknown. */
  writtenAt: string | null;
}

type CopyRecords = Map<string, CopyRecord>;

interface ProfileRow {
  id: string;
  workspace_id: string;
  name: string;
  created_at: string;
}

interface Rows {
  groups: Map<string, string>;
  profiles: Map<string, ProfileRow>;
  /** The default "Profiles" group, where the copies are. */
  bucketId: string | null;
}

interface Operation {
  before: Rows;
  /** Copies hidden when the operation started. */
  hidden: Map<string, string>;
  records: CopyRecords;
  /** Recorded copies that hold nothing the user could miss. */
  disposable: Set<string>;
  refresh: Set<string>;
}

/** Name of the copy that builds before 2.1 read from the "Profiles" group. */
export function legacyCopyName(groupName: string, profileName: string): string {
  return `${groupName} / ${profileName}`;
}

/**
 * Compatibility copies of profiles.
 *
 * Builds before 2.1 only read the "Profiles" group, so every profile of another group is
 * also written there as "Group / Profile". A user can give a real profile such a name, so
 * the name alone never decides what happens to a row:
 *
 * - A copy written here is recorded by id. A copy from an older build is recorded once
 *   something besides its name shows that it is one (see `recognise`).
 * - Only recorded copies are written, renamed or removed, and one that may hold the user's
 *   own work is left in place instead of removed.
 * - A row is hidden while a group/profile pair matches its name, but no operation hides a
 *   row that was visible before it.
 */
export class LegacyProfileCopies {
  private readonly workspaces: WorkspaceRepository;
  private readonly groups: GroupRepository;
  private readonly layouts: GroupLayoutRepository;
  private current: Operation | null = null;

  constructor(private readonly db: Database.Database) {
    this.workspaces = new WorkspaceRepository(db);
    this.groups = new GroupRepository(db);
    this.layouts = new GroupLayoutRepository(db);
  }

  /** Hidden copy id → id of the profile it is a copy of. */
  hidden(): Map<string, string> {
    return matchCopies(this.readRows(), this.readRecords());
  }

  /** The "Profiles" group when lists leave it out: only copies in it, and another group exists. */
  hiddenGroupId(): string | null {
    const rows = this.readRows();
    if (rows.bucketId === null || rows.groups.size <= 1) return null;
    const copies = matchCopies(rows, this.readRecords());
    for (const row of rows.profiles.values()) {
      if (row.workspace_id === rows.bucketId && !copies.has(row.id)) return null;
    }
    return rows.bucketId;
  }

  /**
   * Run a change to groups or profiles and bring the copies in step, in one transaction.
   * Nested calls join the outer one.
   */
  track<T>(change: () => T): T {
    if (this.current) return change();
    return this.db
      .transaction(() => {
        const op = this.begin();
        this.current = op;
        try {
          const result = change();
          this.settle(op);
          return result;
        } finally {
          this.current = null;
        }
      })
      .immediate();
  }

  /** Inside `track`: also write this profile's stored settings to its copy. */
  refresh(profileId: string): void {
    this.current?.refresh.add(profileId);
  }

  /**
   * Run a change that brings its own copies (cloud sync). They are stored exactly as they
   * arrive, but a row that was visible stays visible.
   */
  trackImport<T>(change: () => T): T {
    return this.db
      .transaction(() => {
        const before = this.readRows();
        const hidden = matchCopies(before, this.readRecords());
        const result = change();
        const after = this.readRows();
        const records = this.readRecords();
        dropStaleRecords(records, after);
        for (const id of matchCopies(after, records).keys()) {
          if (before.profiles.has(id) && !hidden.has(id)) records.set(id, realProfile());
        }
        this.saveRecords(records);
        return result;
      })
      .immediate();
  }

  private begin(): Operation {
    const before = this.readRows();
    const records = this.readRecords();
    dropStaleRecords(records, before);
    const hidden = matchCopies(before, records);
    const disposable = new Set<string>();
    for (const [copyId, sourceId] of hidden) {
      const copy = before.profiles.get(copyId);
      const source = before.profiles.get(sourceId);
      if (!copy || !source) continue;
      const copyLayout = this.layouts.findByGroupId(copyId);
      const redundant = addsNothing(copyLayout, this.layouts.findByGroupId(sourceId));
      const record = records.get(copyId) ?? recognise(copy, source, copyLayout, redundant);
      if (!record) continue;
      records.set(copyId, record);
      const untouched = redundant || (copyLayout && copyLayout.updatedAt === record.writtenAt);
      if (untouched && !this.hasSessions(copyId)) disposable.add(copyId);
    }
    return { before, hidden, records, disposable, refresh: new Set() };
  }

  private settle(op: Operation): void {
    this.renameOrRemoveCopies(op);
    for (const id of op.refresh) this.writeCopy(op, id);
    // What is left matching a name without a record was visible, or was just created by the user.
    for (const id of matchCopies(this.readRows(), op.records).keys()) {
      if (!op.records.has(id) && !op.hidden.has(id)) op.records.set(id, realProfile());
    }
    this.saveRecords(op.records);
  }

  private renameOrRemoveCopies(op: Operation): void {
    const { before, records } = op;
    const after = this.readRows();
    const bucketRenamed =
      before.bucketId !== null &&
      after.groups.has(before.bucketId) &&
      after.bucketId !== before.bucketId;
    const moving = new Map<string, string>();
    const obsolete = new Set<string>();

    for (const [copyId, record] of records) {
      if (record.source === null) continue;
      const row = after.profiles.get(copyId);
      const old = before.profiles.get(copyId);
      if (!row || !old) {
        records.delete(copyId);
        continue;
      }
      if (row.name !== old.name || row.workspace_id !== old.workspace_id) {
        // The user renamed or moved the copy itself: it is theirs now.
        records.set(copyId, realProfile());
        continue;
      }
      const source = after.profiles.get(record.source);
      const groupName = source && after.groups.get(source.workspace_id);
      if (!source || groupName === undefined || source.workspace_id === after.bucketId) {
        obsolete.add(copyId);
        continue;
      }
      const name = legacyCopyName(groupName, source.name);
      if (name.length > MAX_PROFILE_NAME) obsolete.add(copyId);
      else if (name !== row.name || bucketRenamed) moving.set(copyId, name);
    }

    if (!bucketRenamed) {
      const oldName = (id: string) => before.profiles.get(id)?.name ?? "";
      const taken = new Set<string>();
      for (const row of after.profiles.values()) {
        if (row.workspace_id !== after.bucketId || moving.has(row.id)) continue;
        if (!obsolete.has(row.id) || !op.disposable.has(row.id)) taken.add(row.name);
      }
      // A copy that cannot take its new name may keep the old one, which can block another.
      for (let settled = false; !settled; ) {
        settled = true;
        const claimed = new Set<string>();
        for (const [copyId, name] of moving) {
          if (!taken.has(name) && !claimed.has(name)) {
            claimed.add(name);
            continue;
          }
          moving.delete(copyId);
          obsolete.add(copyId);
          if (!op.disposable.has(copyId)) taken.add(oldName(copyId));
          settled = false;
        }
      }
    }

    for (const copyId of obsolete) {
      if (op.disposable.has(copyId)) {
        this.forgetLastActive(before.bucketId, copyId);
        this.db.prepare(`DELETE FROM groups WHERE id = ?`).run(copyId);
        records.delete(copyId);
      } else {
        records.set(copyId, realProfile());
      }
    }
    if (moving.size === 0) return;
    const bucketId = this.ensureBucket();
    const setName = this.db.prepare(`UPDATE groups SET name = ? WHERE id = ?`);
    // Names may be swapped between copies, so free all the old ones first.
    for (const copyId of moving.keys()) setName.run(copyId, copyId);
    for (const [copyId, name] of moving) {
      if (bucketRenamed) {
        const wasLast = this.forgetLastActive(before.bucketId, copyId);
        this.groups.moveToWorkspace(copyId, bucketId);
        if (wasLast) this.layouts.setLastActiveGroupKey(bucketId, copyId);
      }
      setName.run(name, copyId);
    }
  }

  private writeCopy(op: Operation, sourceId: string): void {
    const rows = this.readRows();
    const source = rows.profiles.get(sourceId);
    const groupName = source && rows.groups.get(source.workspace_id);
    if (!source || groupName === undefined || source.workspace_id === rows.bucketId) return;
    const snapshot = this.layouts.findByGroupId(sourceId);
    const name = legacyCopyName(groupName, source.name);
    if (!snapshot || name.length > MAX_PROFILE_NAME) return;

    const bucketId = this.ensureBucket();
    let copyId = [...op.records].find(([, record]) => record.source === sourceId)?.[0];
    if (copyId === undefined) {
      // The name belongs to a row that is not known to be this profile's copy: leave it alone.
      if (this.groups.findByName(bucketId, name)) return;
      copyId = this.groups.create({ workspace_id: bucketId, name }).id;
    }
    const writtenAt = new Date().toISOString();
    this.layouts.upsert(copyId, bucketId, { ...snapshot, updatedAt: writtenAt });
    op.records.set(copyId, { source: sourceId, writtenAt });
  }

  private ensureBucket(): string {
    const existing = this.workspaces.findByName(DEFAULT_PROFILE_GROUP_NAME);
    if (existing) return existing.id;
    return this.workspaces.create({ name: DEFAULT_PROFILE_GROUP_NAME, root_path: homedir() }).id;
  }

  /** Returns whether the profile was the last one opened. */
  private forgetLastActive(groupId: string | null, profileId: string): boolean {
    if (groupId === null) return false;
    const wasLast = this.layouts.getLastActiveGroupKey() === `${groupId}:${profileId}`;
    if (wasLast) this.layouts.clearLastActiveGroupKey();
    this.layouts.clearLastActiveForProfile(groupId, profileId);
    return wasLast;
  }

  private hasSessions(profileId: string): boolean {
    return (
      this.db.prepare(`SELECT 1 FROM sessions WHERE group_id = ? LIMIT 1`).get(profileId) !==
      undefined
    );
  }

  private readRows(): Rows {
    const groups = this.db
      .prepare(`SELECT id, name FROM workspaces ORDER BY sort_order, name COLLATE NOCASE`)
      .all() as { id: string; name: string }[];
    const profiles = this.db
      .prepare(
        `SELECT id, workspace_id, name, created_at FROM groups ORDER BY sort_order, name COLLATE NOCASE`,
      )
      .all() as ProfileRow[];
    return {
      groups: new Map(groups.map((g) => [g.id, g.name])),
      profiles: new Map(profiles.map((p) => [p.id, p])),
      bucketId: groups.find((g) => g.name === DEFAULT_PROFILE_GROUP_NAME)?.id ?? null,
    };
  }

  private readRecords(): CopyRecords {
    const records: CopyRecords = new Map();
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.layouts.getPreference(PREF_LEGACY_COPIES) ?? "{}");
    } catch {
      return records;
    }
    if (!parsed || typeof parsed !== "object") return records;
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const { source, writtenAt } = value as Record<string, unknown>;
      if (source !== null && typeof source !== "string") continue;
      records.set(id, { source, writtenAt: typeof writtenAt === "string" ? writtenAt : null });
    }
    return records;
  }

  private saveRecords(records: CopyRecords): void {
    const json = JSON.stringify(Object.fromEntries(records));
    if (json === (this.layouts.getPreference(PREF_LEGACY_COPIES) ?? "{}")) return;
    this.layouts.setPreference(PREF_LEGACY_COPIES, json);
  }
}

function realProfile(): CopyRecord {
  return { source: null, writtenAt: null };
}

/** Rows of the "Profiles" group that a group/profile pair matches → that profile's id. */
function matchCopies(rows: Rows, records: CopyRecords): Map<string, string> {
  const matches = new Map<string, string>();
  if (rows.bucketId === null) return matches;
  // "A" + "B / C" and "A / B" + "C" give the same name, so one name can have two sources.
  const sources = new Map<string, string[]>();
  for (const row of rows.profiles.values()) {
    const groupName = rows.groups.get(row.workspace_id);
    if (row.workspace_id === rows.bucketId || groupName === undefined) continue;
    const name = legacyCopyName(groupName, row.name);
    sources.set(name, [...(sources.get(name) ?? []), row.id]);
  }
  for (const row of rows.profiles.values()) {
    if (row.workspace_id !== rows.bucketId) continue;
    const record = records.get(row.id);
    if (record?.source === null) continue;
    const candidates = sources.get(row.name) ?? [];
    const source = candidates.find((id) => id === record?.source) ?? candidates[0];
    if (source !== undefined) matches.set(row.id, source);
  }
  return matches;
}

/**
 * Forget records that no longer describe the data, for example after an older build changed
 * it. A recorded copy that lost its match has become visible and may be in use, so it counts
 * as a real profile from then on.
 */
function dropStaleRecords(records: CopyRecords, rows: Rows): void {
  const matches = matchCopies(rows, records);
  for (const [id, record] of records) {
    if (rows.profiles.get(id)?.workspace_id !== rows.bucketId) records.delete(id);
    else if (record.source === null || matches.get(id) === record.source) continue;
    else if (matches.has(id)) records.delete(id);
    else records.set(id, realProfile());
  }
}

/** Whether everything stored in the copy is also stored in its source. */
function addsNothing(
  copy: GroupLayoutSnapshot | null,
  source: GroupLayoutSnapshot | null,
): boolean {
  if (!copy || !source) return false;
  const settings = (s: GroupLayoutSnapshot) =>
    JSON.stringify([
      s.defaultCwd,
      s.defaultTool,
      s.broadcastInput,
      s.accentColor ?? null,
      s.savedCommands ?? [],
      s.remote ?? null,
    ]);
  const terminals = (s: GroupLayoutSnapshot) => JSON.stringify([s.panes, s.layout]);
  return (
    settings(copy) === settings(source) &&
    (copy.panes.length === 0 || terminals(copy) === terminals(source))
  );
}

/**
 * Record for a hidden row without one, or null when nothing but its name says it is a copy.
 * A copy is created after its source: right after it by `create()`, or later by a settings
 * change, in which case only identical content shows what it is.
 */
function recognise(
  copy: ProfileRow,
  source: ProfileRow,
  copyLayout: GroupLayoutSnapshot | null,
  redundant: boolean,
): CopyRecord | null {
  const within = (ms: number) => ms >= 0 && ms <= SAME_OPERATION_MS;
  const age = Date.parse(copy.created_at) - Date.parse(source.created_at);
  const createdTogether = within(age);
  if (!createdTogether && !(redundant && age > 0)) return null;
  const neverSaved =
    copyLayout !== null && within(Date.parse(copyLayout.updatedAt) - Date.parse(copy.created_at));
  const untouched = redundant || (createdTogether && neverSaved);
  return { source: source.id, writtenAt: untouched ? (copyLayout?.updatedAt ?? null) : null };
}

/**
 * The forest as every list shows it: without the compatibility copies, and without the
 * "Profiles" group when nothing else is in it and another group exists. If the last opened
 * profile was a copy, its source takes its place.
 */
export function withoutLegacyCopies(
  forest: ProfileForest,
  copies: ReadonlyMap<string, string>,
): ProfileForest {
  const bucket = forest.groups.find((group) => group.name === DEFAULT_PROFILE_GROUP_NAME);
  if (!bucket) return forest;

  const profiles = bucket.profiles.filter((profile) => !copies.has(profile.id));
  const hideBucket = profiles.length === 0 && forest.groups.length > 1;
  if (copies.size === 0 && !hideBucket) return forest;

  const groups: ProfileGroupNode[] = forest.groups
    .filter((group) => group.id !== bucket.id || !hideBucket)
    .map((group) =>
      group.id === bucket.id ? { ...group, profiles, profileCount: profiles.length } : group,
    );

  let { lastActiveGroupId, lastActiveProfileId } = forest;
  const groupVisible = groups.some((group) => group.id === lastActiveGroupId);
  const profileVisible =
    lastActiveProfileId === null ||
    groups.some((group) => group.profiles.some((profile) => profile.id === lastActiveProfileId));
  if (!groupVisible || !profileVisible) {
    const sourceId = lastActiveProfileId === null ? undefined : copies.get(lastActiveProfileId);
    const sourceGroup = groups.find((group) => group.profiles.some((p) => p.id === sourceId));
    if (sourceGroup && sourceId !== undefined) {
      lastActiveGroupId = sourceGroup.id;
      lastActiveProfileId = sourceId;
    } else {
      const fallback = groups.find((group) => group.profiles.length > 0) ?? groups[0];
      const remembered = fallback && forest.lastActiveByGroup[fallback.id];
      lastActiveGroupId = fallback?.id ?? null;
      lastActiveProfileId =
        (fallback?.profiles.find((p) => p.id === remembered) ?? fallback?.profiles[0])?.id ?? null;
    }
  }

  const lastActiveByGroup: Record<string, string> = {};
  for (const [groupId, profileId] of Object.entries(forest.lastActiveByGroup)) {
    const visible = groups.find((group) => group.id === groupId)?.profiles;
    const profile = visible?.find((p) => p.id === profileId) ?? visible?.[0];
    if (profile) lastActiveByGroup[groupId] = profile.id;
  }

  return {
    ...forest,
    groups,
    lastActiveGroupId,
    lastActiveProfileId,
    lastActiveByGroup,
    copySources: Object.fromEntries(copies),
  };
}
