import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthStatus, ProviderEntry } from "./types.js";
import type { ToolFingerprint } from "./fingerprint.js";
import { planInventoryRefresh } from "./refresh-plan.js";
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
    config: { paths: [], instructionFiles: [] },
  };
}

function fp(
  tool: string,
  exeMtime: number | null,
  configMtime: number | null,
  authEnv: string[] = [],
): ToolFingerprint {
  return {
    tool,
    executable: {
      command: tool === "cursor" ? "agent" : tool,
      path: exeMtime == null ? null : `/bin/${tool}`,
      mtimeMs: exeMtime,
      size: exeMtime == null ? null : 8,
    },
    configs: [{ path: `/cfg/${tool}`, mtimeMs: configMtime, size: configMtime == null ? null : 3 }],
    authEnv,
  };
}

function snapshot(
  tools: {
    tool: string;
    exe: number | null;
    config: number | null;
    auth?: AuthStatus;
    entryTool?: string;
  }[],
): InventorySnapshot {
  return {
    version: 1,
    tools: tools.map((tool) => ({
      fingerprint: fp(tool.tool, tool.exe, tool.config),
      entry: entry(tool.entryTool ?? tool.tool, tool.auth ?? "ok"),
    })),
  };
}

describe("planInventoryRefresh", () => {
  it("reuses a tool when the executable and config stamps match", () => {
    const current = [fp("claude", 1, 1), fp("codex", 1, 1)];
    const plan = planInventoryRefresh(
      snapshot([
        { tool: "claude", exe: 1, config: 1 },
        { tool: "codex", exe: 1, config: 1, auth: "missing" },
      ]),
      current,
    );
    assert.deepEqual(
      plan.reuse.map((item) => item.entry.tool),
      ["claude", "codex"],
    );
    assert.deepEqual(plan.rescan, []);
    assert.deepEqual(
      plan.show.map((item) => item.tool),
      ["claude", "codex"],
    );
  });

  it("rescans on config change without reusing auth, and on exe change with cached auth", () => {
    const plan = planInventoryRefresh(
      snapshot([
        { tool: "claude", exe: 1, config: 1, auth: "ok" },
        { tool: "codex", exe: 1, config: 1, auth: "missing" },
        { tool: "cursor", exe: 1, config: 1, entryTool: "agent" },
      ]),
      [fp("claude", 1, 2), fp("codex", 2, 1), fp("cursor", 2, 1)],
    );
    assert.deepEqual(
      plan.rescan.map((job) => ({ tool: job.tool, reuseAuth: job.reuseAuth ?? null })),
      [
        { tool: "claude", reuseAuth: null },
        { tool: "codex", reuseAuth: "missing" },
        { tool: "cursor", reuseAuth: null },
      ],
    );
    assert.equal(plan.show.find((item) => item.tool === "agent")?.tool, "agent");
  });

  it("treats a changed auth env var as a config change", () => {
    const previous = snapshot([{ tool: "aider", exe: 1, config: 1, auth: "missing" }]);
    const plan = planInventoryRefresh(previous, [fp("aider", 1, 1, ["OPENAI_API_KEY"])]);
    assert.equal(plan.rescan[0]?.reuseAuth, undefined);
    assert.equal(plan.reuse.length, 0);
  });

  it("force rescans every tool and does not reuse auth", () => {
    const plan = planInventoryRefresh(
      snapshot([{ tool: "claude", exe: 1, config: 1, auth: "ok" }]),
      [fp("claude", 1, 1)],
      { force: true },
    );
    assert.equal(plan.reuse.length, 0);
    assert.equal(plan.rescan[0]?.reuseAuth, undefined);
    assert.equal(plan.show[0]?.tool, "claude");
  });
});
