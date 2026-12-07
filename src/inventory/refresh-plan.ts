/**
 * Decide which saved entries can be shown as-is and which tools need a rescan.
 * Auth is reused when the config stamps match, even if the executable changed.
 */
import { canonicalToolId } from "../tools.js";
import { sortProviderEntries } from "../tool-sort.js";
import type { AuthStatus, ProviderEntry } from "./types.js";
import { configUnchanged, fingerprintsMatch, type ToolFingerprint } from "./fingerprint.js";
import { authFollowsConfig } from "./tool-watch.js";
import type { InventorySnapshot, StoredTool } from "./snapshot-store.js";

export type RescanJob = {
  tool: string;
  fingerprint: ToolFingerprint;
  /** Set when config files are unchanged, so the detector must not re-run auth. */
  reuseAuth?: AuthStatus;
};

export type RefreshPlan = {
  /** Previous round, painted immediately — including tools that will be rescanned. */
  show: ProviderEntry[];
  reuse: StoredTool[];
  rescan: RescanJob[];
};

export function planInventoryRefresh(
  previous: InventorySnapshot | null,
  current: readonly ToolFingerprint[],
  opts: { force?: boolean } = {},
): RefreshPlan {
  const force = opts.force === true;
  const prev = new Map<string, StoredTool>();
  for (const tool of previous?.tools ?? []) {
    prev.set(tool.fingerprint.tool || canonicalToolId(tool.entry.tool), tool);
  }

  const show: ProviderEntry[] = [];
  const reuse: StoredTool[] = [];
  const rescan: RescanJob[] = [];

  for (const fp of current) {
    const stored = prev.get(fp.tool);
    if (stored) show.push(stored.entry);
    if (!force && stored && fingerprintsMatch(stored.fingerprint, fp)) {
      reuse.push({ fingerprint: fp, entry: stored.entry });
      continue;
    }
    const job: RescanJob = { tool: fp.tool, fingerprint: fp };
    if (!force && stored && configUnchanged(stored.fingerprint, fp) && authFollowsConfig(fp.tool)) {
      job.reuseAuth = stored.entry.auth;
    }
    rescan.push(job);
  }

  return { show: sortProviderEntries(show), reuse, rescan };
}
