import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthStatus, DetectOptions, ProviderEntry } from "./types.js";
import type { ToolFingerprint } from "./fingerprint.js";
import { createPersistedInventory } from "./persisted-scan.js";
import type { InventorySnapshot } from "./snapshot-store.js";

function entry(tool: string, auth: AuthStatus = "ok"): ProviderEntry {
  return {
    tool,
    provider: tool,
    available: true,
    auth,
    skills: [],
    mcp: { supported: true, servers: [], configPaths: [] },
    capabilities: { streaming: true, toolCalls: true },
    config: { paths: [`/cfg/${tool}`], instructionFiles: [] },
  };
}

function fp(tool: string, exeMtime: number, configMtime: number): ToolFingerprint {
  return {
    tool,
    executable: { command: tool, path: `/bin/${tool}`, mtimeMs: exeMtime, size: 4 },
    configs: [{ path: `/cfg/${tool}`, mtimeMs: configMtime, size: 2 }],
    authEnv: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function harness(opts?: { ttlMs?: number }) {
  let t = 0;
  let snapshot: InventorySnapshot | null = null;
  let current: ToolFingerprint[] = [];
  const calls: { tool: string; reuseAuth?: AuthStatus }[] = [];
  const gates = new Map<string, ReturnType<typeof deferred<ProviderEntry>>>();
  const inventory = createPersistedInventory({
    ttlMs: opts?.ttlMs ?? 30_000,
    now: () => t,
    readSnapshot: () => snapshot,
    writeSnapshot: (next) => {
      snapshot = next;
    },
    fingerprints: () => current,
    detect: (tool, detectOpts: DetectOptions) => {
      calls.push({ tool, reuseAuth: detectOpts.reuseAuth });
      const gate = gates.get(tool);
      if (gate) return gate.promise;
      return Promise.resolve(entry(tool, detectOpts.reuseAuth ?? "ok"));
    },
  });
  return {
    inventory,
    calls,
    gate(tool: string) {
      const gate = deferred<ProviderEntry>();
      gates.set(tool, gate);
      return gate;
    },
    setCurrent(next: ToolFingerprint[]) {
      current = next;
    },
    setSnapshot(next: InventorySnapshot | null) {
      snapshot = next;
    },
    snapshot: () => snapshot,
    advance(ms: number) {
      t += ms;
    },
  };
}

describe("persisted inventory scan", () => {
  it("paints the previous round before rescanning only the changed tool", async () => {
    const h = harness();
    h.setSnapshot({
      version: 1,
      tools: [
        { fingerprint: fp("claude", 1, 1), entry: entry("claude", "ok") },
        { fingerprint: fp("codex", 1, 1), entry: entry("codex", "missing") },
      ],
    });
    h.setCurrent([fp("claude", 1, 1), fp("codex", 2, 1)]);
    const gate = h.gate("codex");
    const seen: string[] = [];
    const pending = h.inventory.scan((item) => seen.push(`${item.tool}:${item.auth}`));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(seen, ["claude:ok", "codex:missing"]);
    assert.deepEqual(h.calls, [{ tool: "codex", reuseAuth: "missing" }]);
    gate.resolve(entry("codex", "ok"));
    const entries = await pending;
    assert.deepEqual(
      entries.map((item) => `${item.tool}:${item.auth}`),
      ["claude:ok", "codex:ok"],
    );
    assert.equal(
      h.snapshot()?.tools.find((tool) => tool.fingerprint.tool === "codex")?.entry.auth,
      "ok",
    );
  });

  it("does not detect again when stamps are unchanged, including across the TTL", async () => {
    const h = harness({ ttlMs: 1000 });
    h.setCurrent([fp("claude", 1, 1)]);
    assert.equal((await h.inventory.load())[0]?.tool, "claude");
    assert.equal(h.calls.length, 1);
    h.advance(1000);
    h.calls.length = 0;
    await h.inventory.load();
    assert.equal(h.calls.length, 0);
    assert.equal(h.inventory.get()?.length, 1);
  });

  it("shares one scan between concurrent callers", async () => {
    const h = harness();
    h.setCurrent([fp("aider", 1, 1)]);
    const gate = h.gate("aider");
    const a = h.inventory.load();
    const b = h.inventory.scan();
    gate.resolve(entry("aider"));
    assert.deepEqual(await a, await b);
    assert.equal(h.calls.length, 1);
  });

  it("keeps the previous entry when a detector fails", async () => {
    const h = harness();
    h.setSnapshot({
      version: 1,
      tools: [{ fingerprint: fp("claude", 1, 1), entry: entry("claude", "ok") }],
    });
    h.setCurrent([fp("claude", 1, 2)]);
    h.inventory = createPersistedInventory({
      ttlMs: 30_000,
      readSnapshot: () => h.snapshot(),
      writeSnapshot: (next) => h.setSnapshot(next),
      fingerprints: () => [fp("claude", 1, 2)],
      detect: () => Promise.reject(new Error("boom")),
    });
    const entries = await h.inventory.scan();
    assert.equal(entries[0]?.auth, "ok");
    assert.equal(h.snapshot()?.tools[0]?.entry.auth, "ok");
  });

  it("force re-detects every tool and drops a scan invalidated mid-flight", async () => {
    const h = harness();
    h.setSnapshot({
      version: 1,
      tools: [{ fingerprint: fp("claude", 1, 1), entry: entry("claude", "expired") }],
    });
    h.setCurrent([fp("claude", 1, 2)]);
    const gate = h.gate("claude");
    const stale = h.inventory.scan();
    h.inventory.invalidate();
    const fresh = h.inventory.scan(undefined, { force: true });
    assert.equal(h.calls.filter((call) => call.tool === "claude").length, 2);
    gate.resolve(entry("claude", "ok"));
    await stale;
    const entries = await fresh;
    assert.equal(entries[0]?.auth, "ok");
    assert.equal(h.calls.at(-1)?.reuseAuth, undefined);
    assert.equal(h.snapshot()?.tools[0]?.entry.auth, "ok");
  });

  it("writes enriched entries back onto the saved snapshot", async () => {
    const h = harness();
    h.setCurrent([fp("claude", 1, 1)]);
    await h.inventory.load();
    const enriched = { ...entry("claude"), model: "opus" };
    h.inventory.set([enriched]);
    assert.equal(h.snapshot()?.tools[0]?.entry.model, "opus");
    assert.equal(h.snapshot()?.tools[0]?.fingerprint.executable.mtimeMs, 1);
  });
});
