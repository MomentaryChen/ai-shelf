import { readFile } from "node:fs/promises";
import { cpus, freemem, platform, release, arch, totalmem, type CpuInfo } from "node:os";
import { run } from "../utils/exec.js";
import { spawnAgentPrint } from "./agent-print-spawn.js";
import { buildToolLaunchCommand } from "../tool-launch.js";
import { TOOL_LAUNCH_CMD } from "../tools.js";
import { applyClaudeDefaultModel } from "../shared/claude-tool-args.js";
import {
  buildEnvAnalyzePrompt,
  extractReportMarkdown,
  MAX_LISTENERS_IN_SNAPSHOT,
  parseNetstatE,
  parseNetstatIb,
  parseNvidiaSmi,
  parseProcNetDev,
  type HostEnvSnapshot,
  type HostResourceSnapshot,
} from "../shared/host-env.js";
import { filterListeners } from "../shared/port-listeners.js";
import { groupProcesses } from "../shared/host-processes.js";
import { listHostProcesses } from "./host-processes-list.js";
import { listAllListeners, listWslListeners } from "./ports-list.js";

const SAMPLE_MS = 300;
/** A sample older than this no longer describes "now". */
const SAMPLE_MAX_AGE_MS = 30_000;
const TOP_PROCESSES_IN_SNAPSHOT = 12;
const ANALYZE_TIMEOUT_MS = 90_000;

let analyzeInFlight = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function cpuIdleTotal(list: CpuInfo[]): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of list) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function cpuUsageFromDelta(
  a: { idle: number; total: number },
  b: { idle: number; total: number },
): number | null {
  const idle = b.idle - a.idle;
  const total = b.total - a.total;
  if (total <= 0) return null;
  return Math.round((1 - idle / total) * 1000) / 10;
}

async function readNetBytes(): Promise<{ rx: number; tx: number } | null> {
  const os = platform();
  if (os === "win32") {
    const result = await run("netstat.exe", ["-e"], 8_000);
    return parseNetstatE(result.stdout);
  }
  if (os === "linux") {
    try {
      return parseProcNetDev(await readFile("/proc/net/dev", "utf8"));
    } catch {
      return null;
    }
  }
  const result = await run("netstat", ["-ib"], 8_000);
  return parseNetstatIb(result.stdout);
}

let gpuRetryAt = 0;

async function readGpu() {
  if (Date.now() < gpuRetryAt) return null;
  const result = await run(
    "nvidia-smi",
    ["--query-gpu=name,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
    2_500,
  );
  if (!result.ok || !result.stdout.trim()) {
    gpuRetryAt = Date.now() + 30_000;
    return null;
  }
  const parsed = parseNvidiaSmi(result.stdout);
  if (!parsed) gpuRetryAt = Date.now() + 30_000;
  return parsed;
}

function rate(before: number, after: number, elapsedMs: number): number | null {
  if (elapsedMs <= 0) return null;
  const delta = after - before;
  if (!Number.isFinite(delta) || delta < 0) return null;
  return Math.round((delta * 1000) / elapsedMs);
}

type LoadSample = {
  at: number;
  cpu: { idle: number; total: number };
  net: { rx: number; tx: number } | null;
};

let lastSample: LoadSample | null = null;

async function takeSample(): Promise<LoadSample> {
  const net = await readNetBytes();
  return { at: Date.now(), cpu: cpuIdleTotal(cpus()), net };
}

/** Rates since the previous poll, so a poll costs one reading instead of two and a sleep. */
async function sampleLoad(): Promise<{ before: LoadSample; after: LoadSample }> {
  let before = lastSample;
  const age = before ? Date.now() - before.at : Infinity;
  if (!before || age < SAMPLE_MS || age > SAMPLE_MAX_AGE_MS) {
    before = await takeSample();
    await sleep(SAMPLE_MS);
  }
  const after = await takeSample();
  lastSample = after;
  return { before, after };
}

export async function collectHostResources(): Promise<HostResourceSnapshot> {
  const cpuList = cpus();
  const [{ before, after }, gpu] = await Promise.all([sampleLoad(), readGpu()]);
  const elapsedMs = Math.max(1, after.at - before.at);

  const total = totalmem();
  const free = freemem();

  return {
    capturedAt: new Date().toISOString(),
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: {
      model: cpuList[0]?.model.trim() || "unknown",
      cores: cpuList.length,
      usagePercent: cpuUsageFromDelta(before.cpu, after.cpu),
    },
    memory: {
      totalBytes: total,
      usedBytes: Math.max(0, total - free),
    },
    network: {
      rxBytesPerSec: before.net && after.net ? rate(before.net.rx, after.net.rx, elapsedMs) : null,
      txBytesPerSec: before.net && after.net ? rate(before.net.tx, after.net.tx, elapsedMs) : null,
    },
    gpu,
  };
}

export async function collectHostEnvSnapshot(): Promise<HostEnvSnapshot> {
  const [resources, hostRows, wsl, processes] = await Promise.all([
    collectHostResources(),
    listAllListeners(),
    listWslListeners().catch(() => ({ listeners: [] })),
    listHostProcesses().catch(() => []),
  ]);
  const listeners = filterListeners([...wsl.listeners, ...hostRows], null).slice(
    0,
    MAX_LISTENERS_IN_SNAPSHOT,
  );
  const rows = processes.map((row) => ({ ...row, canKill: false }));
  const half = TOP_PROCESSES_IN_SNAPSHOT / 2;
  const top = new Set(
    [
      ...groupProcesses(rows, "cpu").slice(0, half),
      ...groupProcesses(rows, "memory").slice(0, half),
    ].map((group) => group.name),
  );
  const topProcesses = groupProcesses(rows, "memory")
    .filter((group) => top.has(group.name))
    .map(({ name, cpuPercent, memoryBytes, processes: members }) => ({
      name,
      cpuPercent,
      memoryBytes,
      count: members.length,
    }));
  return { ...resources, listeners, topProcesses };
}

export type AnalyzeEnvResult =
  | { ok: true; report: string }
  | { ok: false; error: string; code: "no-claude" | "timeout" | "already-running" | "failed" };

function isMissingClaude(err: string): boolean {
  return /ENOENT|not recognized|not found|cannot find/iu.test(err);
}

function stopChildTree(child: { pid?: number; kill: () => void }): void {
  if (platform() === "win32" && child.pid) {
    void run("taskkill", ["/PID", String(child.pid), "/T", "/F"], 8_000);
    return;
  }
  child.kill();
}

export async function analyzeHostEnv(locale: "en" | "zh"): Promise<AnalyzeEnvResult> {
  if (analyzeInFlight) {
    return { ok: false, error: "already running", code: "already-running" };
  }
  analyzeInFlight = true;

  try {
    const snapshot = await collectHostEnvSnapshot();
    const prompt = buildEnvAnalyzePrompt(snapshot, locale);
    const launchCommand = buildToolLaunchCommand(
      TOOL_LAUNCH_CMD.claude ?? "claude",
      applyClaudeDefaultModel(""),
    );

    return await new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const child = spawnAgentPrint({ launchCommand, prompt });

      const finish = (result: AnalyzeEnvResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        stopChildTree(child);
        finish({ ok: false, error: "timed out", code: "timeout" });
      }, ANALYZE_TIMEOUT_MS);

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (err) => {
        const message = err.message;
        finish({
          ok: false,
          error: message,
          code: isMissingClaude(message) ? "no-claude" : "failed",
        });
      });
      child.on("close", (code) => {
        const raw = stdout.trim();
        if (code !== 0) {
          const err = stderr.trim() || `claude exited with code ${String(code ?? "unknown")}`;
          finish({
            ok: false,
            error: err,
            code: isMissingClaude(err) ? "no-claude" : "failed",
          });
          return;
        }
        const report = extractReportMarkdown(raw);
        if (!report) {
          finish({ ok: false, error: "empty report", code: "failed" });
          return;
        }
        finish({ ok: true, report });
      });
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      code: "failed",
    };
  } finally {
    analyzeInFlight = false;
  }
}
