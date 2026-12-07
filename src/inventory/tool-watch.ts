/**
 * Files and commands that decide whether a saved inventory entry can be reused.
 * Auth-bearing tools keep their last auth result until one of these config files
 * (or the presence of an auth env var) changes — the auth CLI is not re-run.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { INVENTORY_TOOL_IDS, type InventoryToolId } from "../tools.js";
import {
  claudeConfigDir,
  claudeJsonPath,
  codexHome,
  cwd,
  home,
  opencodeConfigDir,
  xdgConfigHome,
} from "../utils/config.js";
import { copilotPathCandidates } from "./copilot.js";
import { cursorUserSettingsPath } from "./cursor.js";

export type ToolWatch = {
  tool: InventoryToolId;
  /** Command whose resolved binary mtime gates a version rescan. */
  command: string;
  /**
   * When true, auth status is reused across an executable-only change.
   * Tools whose auth is just "is the binary installed" omit this.
   */
  authFromConfig: boolean;
  /** Env vars whose presence counts as an auth input. Values are never stored. */
  authEnv: readonly string[];
  /** Config and credential files. Missing paths are stamped too, so creation is visible. */
  configPaths: () => string[];
};

/** GitHub CLI credential file. Login rewrites this; `gh auth status` does not need to run. */
export function ghHostsPath(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === "win32") {
    const appData = env["APPDATA"] ?? join(homedir(), "AppData", "Roaming");
    return join(appData, "GitHub CLI", "hosts.yml");
  }
  const configHome = env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config");
  return join(configHome, "gh", "hosts.yml");
}

function copilotConfigPaths(): string[] {
  const paths = copilotPathCandidates({
    platform: process.platform,
    env: process.env,
    homeDir: homedir(),
    cwd: process.cwd(),
  });
  return [...paths.config, ...paths.mcp, ghHostsPath()];
}

function cursorConfigPaths(): string[] {
  return [
    home(".cursor", "mcp.json"),
    cursorUserSettingsPath({
      platform: process.platform,
      env: process.env,
      homeDir: homedir(),
    }),
    cwd(".cursor", "mcp.json"),
  ];
}

export const TOOL_WATCHES: readonly ToolWatch[] = [
  {
    tool: "claude",
    command: "claude",
    authFromConfig: true,
    authEnv: ["ANTHROPIC_API_KEY"],
    configPaths: () => [
      claudeConfigDir("settings.json"),
      claudeJsonPath(),
      cwd(".claude", "settings.json"),
      cwd(".claude", "settings.local.json"),
      cwd(".mcp.json"),
      claudeConfigDir(".credentials.json"),
    ],
  },
  {
    tool: "copilot",
    command: "copilot",
    authFromConfig: true,
    authEnv: ["GH_TOKEN", "GITHUB_TOKEN"],
    configPaths: copilotConfigPaths,
  },
  {
    tool: "cursor",
    command: "agent",
    authFromConfig: false,
    authEnv: [],
    configPaths: cursorConfigPaths,
  },
  {
    tool: "codex",
    command: "codex",
    authFromConfig: true,
    authEnv: ["OPENAI_API_KEY"],
    configPaths: () => [
      codexHome("config.toml"),
      cwd(".codex", "config.toml"),
      codexHome("auth.json"),
    ],
  },
  {
    tool: "gemini",
    command: "gemini",
    authFromConfig: true,
    authEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION"],
    configPaths: () => [
      home(".gemini", "settings.json"),
      cwd(".gemini", "settings.json"),
      home(".gemini", "oauth_creds.json"),
    ],
  },
  {
    tool: "aider",
    command: "aider",
    authFromConfig: true,
    authEnv: [
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "DEEPSEEK_API_KEY",
      "GEMINI_API_KEY",
      "OPENROUTER_API_KEY",
    ],
    configPaths: () => [
      home(".aider.conf.yml"),
      home(".aider.conf.yaml"),
      cwd(".aider.conf.yml"),
      cwd(".aider.conf.yaml"),
      cwd(".aider.conf"),
    ],
  },
  {
    tool: "opencode",
    command: "opencode",
    authFromConfig: false,
    authEnv: [],
    configPaths: () => [
      opencodeConfigDir("opencode.json"),
      opencodeConfigDir("opencode.jsonc"),
      cwd("opencode.json"),
      cwd("opencode.jsonc"),
    ],
  },
  {
    tool: "crush",
    command: "crush",
    authFromConfig: false,
    authEnv: [],
    configPaths: () => [
      cwd(".crush.json"),
      cwd("crush.json"),
      xdgConfigHome("crush", "crush.json"),
    ],
  },
  {
    tool: "goose",
    command: "goose",
    authFromConfig: false,
    authEnv: [],
    configPaths: () => [xdgConfigHome("goose", "config.yaml"), home(".goose", "config.yaml")],
  },
];

const WATCH_BY_TOOL = new Map(TOOL_WATCHES.map((watch) => [watch.tool, watch]));

export function toolWatch(tool: string): ToolWatch | undefined {
  return WATCH_BY_TOOL.get(tool as InventoryToolId);
}

/** Tools whose auth result follows config mtime / auth-env presence, not a fresh CLI probe. */
export function authFollowsConfig(tool: string): boolean {
  return toolWatch(tool)?.authFromConfig === true;
}

function watchesCoverInventory(): boolean {
  return INVENTORY_TOOL_IDS.every((id) => WATCH_BY_TOOL.has(id));
}

if (!watchesCoverInventory()) {
  throw new Error("TOOL_WATCHES is missing an inventory tool id");
}
