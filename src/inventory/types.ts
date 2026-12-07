export type AuthStatus = "ok" | "missing" | "expired" | "unknown";

/** Detection options — `quick` skips remote model list fetches for faster first paint. */
export interface DetectOptions {
  quick?: boolean;
  /**
   * Keep this auth status and skip auth CLIs. Set when config files are unchanged
   * and only the executable needs a rescan.
   */
  reuseAuth?: AuthStatus;
}

/**
 * Where an MCP server is defined. Mirrors Claude Code scopes:
 * `user` (global), `local` (per-project entry in the user config),
 * `project` (checked-in `.mcp.json` at a project root).
 */
export type McpServerScope = "user" | "local" | "project";

export interface McpServerDetail {
  name: string;
  scope: McpServerScope;
  /** Config file the server was read from. */
  source: string;
  /** Project root for `local` / `project` scoped servers. */
  project?: string;
}

export interface MCPInfo {
  supported: boolean;
  servers: string[];
  configPaths: string[];
  /** Per-server scope metadata; omitted for tools without scoped MCP configs. */
  serverDetails?: McpServerDetail[];
}

export interface Capabilities {
  contextTokens?: number;
  streaming: boolean;
  toolCalls: boolean;
  vision?: boolean;
}

export interface ConfigInfo {
  paths: string[];
  instructionFiles: string[];
}

export type SkillScope = "global" | "project" | "config";

/** A discovered agent skill from a SKILL.md file on disk. */
export interface SkillEntry {
  name: string;
  description?: string;
  path: string;
  scope: SkillScope;
}

export interface ProviderEntry {
  tool: string;
  provider: string;
  version?: string;
  available: boolean;
  model?: string;
  models?: string[];
  auth: AuthStatus;
  /** Skill names from scanned SKILL.md files (empty when none found). */
  skills: string[];
  /** Full scan metadata; omitted when identical to `skills` only. */
  skillDetails?: SkillEntry[];
  mcp: MCPInfo;
  capabilities: Capabilities;
  config: ConfigInfo;
  recommendation?: string;
}
