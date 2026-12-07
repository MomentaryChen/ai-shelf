/**
 * Inventory scan that paints the previous result first, then re-detects only
 * tools whose executable or config files changed. Concurrent callers share one
 * scan. Electron-free so it can be unit tested.
 */
import type { DetectOptions, ProviderEntry } from "./types.js";
import { canonicalToolId } from "../tools.js";
import { sortProviderEntries } from "../tool-sort.js";
import type { ToolFingerprint } from "./fingerprint.js";
import { planInventoryRefresh } from "./refresh-plan.js";
import { type InventorySnapshot, type StoredTool } from "./snapshot-store.js";

export type { InventorySnapshot, StoredTool };

type SharedScan = {
  force: boolean;
  found: ProviderEntry[];
  listeners: Set<(entry: ProviderEntry) => void>;
  promise: Promise<ProviderEntry[]>;
};

export type PersistedInventoryDeps = {
  ttlMs: number;
  now?: () => number;
  readSnapshot: () => InventorySnapshot | null;
  writeSnapshot: (snapshot: InventorySnapshot) => void;
  fingerprints: (extraPaths: ReadonlyMap<string, readonly string[]>) => ToolFingerprint[];
  detect: (tool: string, opts: DetectOptions) => Promise<ProviderEntry>;
};

export type PersistedInventory = {
  /** Fresh in-memory entries, or null when the TTL has elapsed. */
  get(): ProviderEntry[] | null;
  /** Replace the memory cache and copy matching entries onto the saved snapshot. */
  set(entries: ProviderEntry[]): void;
  /** Drop the memory cache. The saved snapshot stays so the next open still paints it. */
  invalidate(): void;
  /**
   * Stream one scan. `force` re-detects every tool; otherwise unchanged tools
   * are reused and only their saved entries are emitted.
   */
  scan(
    onEntry?: (entry: ProviderEntry) => void,
    opts?: { force?: boolean },
  ): Promise<ProviderEntry[]>;
  load(): Promise<ProviderEntry[]>;
};

function notify(cb: (entry: ProviderEntry) => void, entry: ProviderEntry): void {
  try {
    cb(entry);
  } catch {
    /* a listener must not break the scan */
  }
}

function extraFromSnapshot(snapshot: InventorySnapshot | null): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const tool of snapshot?.tools ?? []) {
    map.set(
      tool.fingerprint.tool,
      tool.fingerprint.configs.map((stamp) => stamp.path),
    );
  }
  return map;
}

function extraFromEntries(entries: readonly ProviderEntry[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const entry of entries) {
    const id = canonicalToolId(entry.tool);
    const paths = [...entry.config.paths, ...entry.mcp.configPaths];
    const prev = map.get(id);
    map.set(id, prev ? [...prev, ...paths] : paths);
  }
  return map;
}

function snapshotFrom(
  entries: readonly ProviderEntry[],
  stamped: readonly ToolFingerprint[],
): InventorySnapshot {
  const byTool = new Map(entries.map((entry) => [canonicalToolId(entry.tool), entry]));
  const tools: StoredTool[] = [];
  for (const fingerprint of stamped) {
    const entry = byTool.get(fingerprint.tool);
    if (!entry) continue;
    tools.push({ fingerprint, entry });
  }
  return { version: 1, tools };
}

export function createPersistedInventory(deps: PersistedInventoryDeps): PersistedInventory {
  const now = deps.now ?? Date.now;
  let memory: { at: number; entries: ProviderEntry[] } | null = null;
  let inflight: SharedScan | null = null;
  let generation = 0;

  const get = () => (memory && now() - memory.at < deps.ttlMs ? memory.entries : null);

  const set = (entries: ProviderEntry[]) => {
    const sorted = sortProviderEntries(entries);
    memory = { at: now(), entries: sorted };
    const snap = deps.readSnapshot();
    if (!snap) return;
    const incoming = new Map(sorted.map((entry) => [canonicalToolId(entry.tool), entry]));
    const tools: StoredTool[] = [];
    let changed = false;
    for (const tool of snap.tools) {
      const next = incoming.get(tool.fingerprint.tool);
      if (!next) {
        tools.push(tool);
        continue;
      }
      changed = true;
      tools.push({ ...tool, entry: next });
    }
    if (changed) deps.writeSnapshot({ version: 1, tools });
  };

  function attach(
    shared: SharedScan,
    onEntry?: (entry: ProviderEntry) => void,
  ): Promise<ProviderEntry[]> {
    if (onEntry) {
      for (const entry of shared.found) notify(onEntry, entry);
      shared.listeners.add(onEntry);
    }
    return shared.promise;
  }

  function start(force: boolean): SharedScan {
    const gen = generation;
    const shared: SharedScan = {
      force,
      found: [],
      listeners: new Set(),
      promise: Promise.resolve([]),
    };

    const emit = (entry: ProviderEntry) => {
      shared.found.push(entry);
      for (const cb of [...shared.listeners]) notify(cb, entry);
    };

    if (force) memory = null;

    shared.promise = (async () => {
      const previous = deps.readSnapshot();
      const current = deps.fingerprints(extraFromSnapshot(previous));
      const plan = planInventoryRefresh(previous, current, { force });
      for (const entry of plan.show) emit(entry);

      const byTool = new Map<string, ProviderEntry>();
      for (const entry of plan.show) byTool.set(canonicalToolId(entry.tool), entry);
      for (const item of plan.reuse) byTool.set(item.fingerprint.tool, item.entry);

      await Promise.all(
        plan.rescan.map(async (job) => {
          try {
            const opts: DetectOptions = { quick: true };
            if (job.reuseAuth) opts.reuseAuth = job.reuseAuth;
            const entry = await deps.detect(job.tool, opts);
            byTool.set(canonicalToolId(entry.tool), entry);
            emit(entry);
          } catch {
            /* keep the previous entry when a detector fails */
          }
        }),
      );

      const entries = sortProviderEntries([...byTool.values()]);
      if (gen === generation) {
        memory = { at: now(), entries };
        const stamped = deps.fingerprints(extraFromEntries(entries));
        deps.writeSnapshot(snapshotFrom(entries, stamped));
      }
      return entries;
    })().finally(() => {
      shared.listeners.clear();
      if (inflight === shared) inflight = null;
    });

    return shared;
  }

  function scan(
    onEntry?: (entry: ProviderEntry) => void,
    opts?: { force?: boolean },
  ): Promise<ProviderEntry[]> {
    const force = opts?.force === true;
    if (inflight && force && !inflight.force) {
      generation += 1;
      inflight = null;
    }
    if (!force && !inflight) {
      const cached = get();
      if (cached) {
        if (onEntry) for (const entry of cached) notify(onEntry, entry);
        return Promise.resolve(cached);
      }
    }
    if (!inflight) inflight = start(force);
    return attach(inflight, onEntry);
  }

  return {
    get,
    set,
    invalidate() {
      memory = null;
      generation += 1;
      inflight = null;
    },
    scan,
    load() {
      return scan();
    },
  };
}
