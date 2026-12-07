import type { AuthStatus, DetectOptions, ProviderEntry } from "./types.js";
import { claudeSkillRoots, withScannedSkills } from "./skills-scan.js";
import { run } from "../utils/exec.js";
import { scanClaudeMcp } from "./claude-mcp.js";
import {
  cwd,
  findExistingPaths,
  tryReadJson,
  claudeConfigDir,
  claudeJsonPath,
} from "../utils/config.js";
import { parseCliVersionLine } from "../utils/version.js";

const CLAUDE_MODELS = [
  "claude-opus-4-5",
  "claude-sonnet-4-5",
  "claude-haiku-4-5",
  "claude-opus-4",
  "claude-sonnet-4",
  "claude-3-7-sonnet-20250219",
  "claude-3-5-sonnet-20241022",
  "claude-3-5-haiku-20241022",
  "claude-3-opus-20240229",
];

function resolveClaudeModelAlias(model: string, models: string[]): string {
  if (model.startsWith("claude-")) return model;
  const lc = model.toLowerCase();
  return models.find((m) => m.toLowerCase().includes(lc)) ?? model;
}

async function listClaudeModels(): Promise<string[]> {
  const apiKey = process.env["ANTHROPIC_API_KEY"];
  if (!apiKey) return [];

  const baseUrl = (process.env["ANTHROPIC_BASE_URL"] ?? "https://api.anthropic.com").replace(
    /\/$/,
    "",
  );

  try {
    const res = await fetch(`${baseUrl}/v1/models?limit=100`, {
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data: { id: string }[] };
    return data.data.map((m) => m.id).filter((id) => id.startsWith("claude-"));
  } catch {
    return [];
  }
}

export async function detectClaude(opts: DetectOptions = {}): Promise<ProviderEntry> {
  const versionResult = await run("claude", ["--version"], 5_000);
  const available = versionResult.ok;
  const version = available
    ? parseCliVersionLine(versionResult.stdout.split("\n")[0] ?? "")
    : undefined;

  // Auth follows the credentials file mtime. A rescan that only saw the
  // executable change reuses the saved status and does not spawn `claude auth`.
  const authProbe: Promise<AuthStatus> = opts.reuseAuth
    ? Promise.resolve(opts.reuseAuth)
    : available
      ? run("claude", ["auth", "status", "--text"]).then((r) => (r.ok ? "ok" : "missing"))
      : Promise.resolve(process.env["ANTHROPIC_API_KEY"] ? "ok" : "missing");
  const [auth, cliModels] = await Promise.all([
    authProbe,
    opts.quick ? Promise.resolve([]) : listClaudeModels(),
  ]);

  // Detect current default model from settings. Current Claude Code has no
  // `config` subcommand: `claude config get model` is sent to the model as a
  // prompt (a paid request that runs until the 10s timeout), so don't call it.
  let model: string | undefined;
  const settings =
    tryReadJson<Record<string, unknown>>(claudeConfigDir("settings.json")) ??
    tryReadJson<Record<string, unknown>>(claudeJsonPath());
  const settingsModel = settings?.["model"];
  if (typeof settingsModel === "string" && settingsModel.length > 0) model = settingsModel;

  // Config paths
  // Claude Code merges user, project (shared) and local (gitignored) settings.
  const configCandidates = [
    claudeConfigDir("settings.json"),
    claudeJsonPath(),
    cwd(".claude", "settings.json"),
    cwd(".claude", "settings.local.json"),
  ];
  const instructionCandidates = [
    claudeConfigDir("CLAUDE.md"),
    cwd("CLAUDE.md"),
    cwd(".claude", "CLAUDE.md"),
    cwd("CLAUDE.local.md"),
  ];
  // MCP servers: user + local (per-project) scopes from ~/.claude.json, and
  // project-scoped `.mcp.json` at the cwd and every known project root.
  const mcp = scanClaudeMcp();

  const models = cliModels.length > 0 ? cliModels : CLAUDE_MODELS;
  if (model) model = resolveClaudeModelAlias(model, models);

  const scanned = withScannedSkills(claudeSkillRoots());

  return {
    tool: "claude",
    provider: "Anthropic Claude",
    version,
    available,
    auth,
    models,
    model,
    ...scanned,
    mcp,
    capabilities: {
      contextTokens: 200_000,
      streaming: true,
      toolCalls: true,
      vision: true,
    },
    config: {
      paths: findExistingPaths(configCandidates),
      instructionFiles: findExistingPaths(instructionCandidates),
    },
  };
}

/** Lightweight enrich: remote model list only (no version/auth/fs scan). */
export async function fetchClaudeModelsForEntry(
  entry: ProviderEntry,
): Promise<Pick<ProviderEntry, "models" | "model">> {
  const cliModels = await listClaudeModels();
  const models =
    cliModels.length > 0 ? cliModels : entry.models?.length ? entry.models : CLAUDE_MODELS;
  const model = entry.model ? resolveClaudeModelAlias(entry.model, models) : entry.model;
  return { models, model };
}
