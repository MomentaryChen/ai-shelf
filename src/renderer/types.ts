/** Types mirroring the inventory data from the main process. */

import type { AuthSessionReport, AuthStatePublic } from "../shared/auth-types.js";
import type {
  GitCwdInfo,
  GitWorktreeAddRequest,
  GitWorktreeAddResult,
} from "../shared/git-worktree.js";
import type {
  ChangeReviewActionResult,
  ChangeReviewDiffResult,
  ChangeReviewListResult,
  ChangeReviewRequest,
} from "../shared/git-change-review.js";
import type { ShipCommitResult, ShipPrResult, ShipPushResult } from "../shared/git-ship.js";
import type {
  RemoteAccessState,
  RemoteCloseTerminalReply,
  RemoteCloseTerminalRequest,
  RemoteCreateTerminalReply,
  RemoteCreateTerminalRequest,
  RemoteLaunchProfileInfo,
  RemotePairingConfirmResult,
  RemotePairingOffer,
  RemoteTerminalInfo,
} from "../shared/remote-protocol.js";
import type { PtySessionSearchResult } from "../shared/pty-output-search.js";
import type { CloudSyncStateDoc, SyncBundle, SyncMeta, SyncStatus } from "../shared/sync-types.js";

import type { TaskDef, TaskInput, TaskSaveResult } from "../shared/task-types.js";
import type { TaskRunOutput, TaskRunRecord, TaskRunStart } from "../shared/task-run-types.js";
import type {
  PortKillRequest,
  PortKillResult,
  PortListenerRow,
  WslPortScan,
} from "../shared/port-listeners.js";
import type { HostProcessRow, ProcessKillRequest } from "../shared/host-processes.js";
import type { WslDistroStatus } from "../shared/wsl-paths.js";
import type { HostResourceSnapshot } from "../shared/host-env.js";
import type { AgentSessionUsage } from "../shared/agent-session-usage.js";
import type {
  ConversationDetail,
  ConversationProviderId,
  ConversationSearchResult,
  ConversationSummary,
} from "../shared/conversation-history.js";
import type { WeekSheet } from "../shared/week-sheet.js";
import type {
  InstructionApplyResultItem,
  InstructionPreviewResult,
  InstructionRef,
  InstructionScanResult,
} from "../shared/instruction-files.js";
import type { ClaudeSettingsDraft, ClaudeSettingsScope } from "../shared/claude-settings.js";

export type { AuthSessionReport, AuthStatePublic, AuthUserPublic } from "../shared/auth-types.js";
export type { SyncBundle, SyncMeta, SyncStatus } from "../shared/sync-types.js";
export type {
  RunTaskRequest,
  RunTaskResult,
  TaskDef,
  TaskInput,
  TaskSaveResult,
} from "../shared/task-types.js";
export type {
  TaskRunMessage,
  TaskRunOutput,
  TaskRunRecord,
  TaskRunStart,
  TaskRunStatus,
  TaskRunUsage,
} from "../shared/task-run-types.js";

export type AuthStatus = "ok" | "missing" | "expired" | "unknown";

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
  skills: string[];
  skillDetails?: SkillEntry[];
  mcp: MCPInfo;
  capabilities: Capabilities;
  config: ConfigInfo;
  recommendation?: string;
}

export interface DoctorCheck {
  name: string;
  status: "pass" | "fail" | "warn";
  detail: string;
}

export interface DoctorResult {
  tool: string;
  checks: DoctorCheck[];
}

export interface ToolUpdateInfo {
  tool: string;
  label: string;
  currentVersion: string | null;
  latestVersion: string | null;
  available: boolean;
  updateCommand: string;
  desktopUpdate?: boolean;
}

export interface AppUpdateChannelInfo {
  isPackaged: boolean;
  desktopAutoUpdate: boolean;
}

export interface AppUpdateAvailablePayload {
  version: string | null;
  releaseNotes: string | null;
}

export interface AppUpdateProgressPayload {
  percent: number;
  transferred?: number;
  total?: number;
}

export interface AppUpdateStatePayload {
  status: string;
  currentVersion: string;
  latestVersion: string | null;
  releaseNotes: string | null;
  error: string | null;
  downloadPercent: number;
}

export interface UpdateCheckResult {
  tools: ToolUpdateInfo[];
}

export interface UpdateRunResult {
  success: boolean;
  message: string;
}

export interface McpRawData {
  [tool: string]: {
    servers: Record<string, Record<string, unknown>>;
    configPath: string;
  };
}

export interface McpSyncResult {
  tool: string;
  added: string[];
  skipped: string[];
  error?: string;
}

export type McpSyncPreviewAction = "add" | "skip" | "conflict" | "blocked";

export interface McpSyncPreviewItem {
  serverName: string;
  targetTool: string;
  action: McpSyncPreviewAction;
  sourceTool?: string;
  incomingJson?: string;
  existingJson?: string;
  reason?: string;
}

export interface TeamPolicy {
  version: 1;
  name?: string;
  sourceOfTruth?: {
    mcp?: string;
    skills?: string;
  };
  mcp?: {
    required?: string[];
    forbidden?: string[];
  };
  skills?: {
    required?: string[];
    forbidden?: string[];
  };
}

export type PolicyViolationKind =
  | "mcp-forbidden"
  | "mcp-required"
  | "skill-forbidden"
  | "skill-required";

export interface PolicyViolation {
  kind: PolicyViolationKind;
  name: string;
  tool: string;
}

export interface ConfigAlignGap {
  kind: "mcp" | "skill";
  name: string;
  sourceTool: string;
  missingIn: string[];
}

export type HealthAlertKind = "update" | "doctor-fail" | "doctor-warn" | "auth";

export interface HealthAlert {
  id: string;
  kind: HealthAlertKind;
  severity: "warn" | "fail";
  tool?: string;
  message: string;
}

export interface HealthMonitorPrefs {
  backgroundChecksEnabled: boolean;
  trayBadgeEnabled: boolean;
  weeklyDoctorSummary: boolean;
  /** Minutes between background checks (main clamps to 15 min – 7 days). */
  checkIntervalMinutes: number;
}

export interface PtyLogRetentionPrefs {
  /** 0 = no age limit. */
  maxAgeDays: number;
  /** 0 = no size limit. */
  maxTotalMb: number;
  /** 0 = no per-tool count limit. */
  maxFilesPerTool: number;
}

export interface PtyLogGcResult {
  scanned: number;
  deleted: number;
  freedBytes: number;
}

export interface HealthMonitorState {
  lastCheckAt: string | null;
  lastWeeklySummaryAt: string | null;
  checking: boolean;
  alerts: HealthAlert[];
  outdatedTools: { tool: string; current: string; latest: string }[];
  doctorSummary: { failCount: number; warnCount: number; tools: string[] };
  prefs: HealthMonitorPrefs;
}

export interface SkillsRawData {
  [tool: string]: {
    skills: Record<string, { name: string; description?: string; path: string; scope: string }>;
    writeRoot: string | null;
  };
}

export type SkillSyncResult = McpSyncResult;

export interface ConfigAlignResult {
  mcpSource: string;
  skillsSource: string;
  mcpResults: McpSyncResult[];
  skillResults: SkillSyncResult[];
}

export type McpConfigFormat = "json" | "toml" | "unknown";

export interface McpServerRecord {
  name: string;
  entry: Record<string, unknown>;
  enabled: boolean;
}

export interface McpListResult {
  tool: string;
  configPath: string;
  format: McpConfigFormat;
  supported: boolean;
  servers: McpServerRecord[];
  error?: string;
}

export interface McpEditResult {
  success: boolean;
  error?: string;
}

export type McpRegistryTransport = "stdio" | "remote";

export interface McpRegistryServerItem {
  id: string;
  title?: string;
  description?: string;
  version: string;
  transport: McpRegistryTransport;
  websiteUrl?: string;
  repositoryUrl?: string;
}

export interface McpRegistryListResult {
  servers: McpRegistryServerItem[];
  nextCursor?: string;
  error?: string;
}

export interface McpRegistryEnvVar {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
}

export interface McpRegistryArg {
  name: string;
  description?: string;
  isRequired?: boolean;
  default?: string;
  type?: string;
}

export interface McpRegistryInstallPreview {
  registryId: string;
  suggestedName: string;
  title?: string;
  description?: string;
  transport: McpRegistryTransport;
  entry: Record<string, unknown>;
  envVars: McpRegistryEnvVar[];
  packageArgs: McpRegistryArg[];
}

export type McpTransport = "stdio" | "http" | "unknown";

export interface McpPingResult {
  name: string;
  ok: boolean;
  transport: McpTransport;
  serverName?: string;
  serverVersion?: string;
  error?: string;
  durationMs: number;
}

export interface McpPingToolResult {
  tool: string;
  configPath: string;
  results: McpPingResult[];
}

export interface ConfigFileReadResult {
  success: boolean;
  content: string;
  exists: boolean;
  error?: string;
}

export interface ClaudeSettingsFileInfo {
  scope: ClaudeSettingsScope;
  path: string;
  exists: boolean;
}

export interface ClaudeSettingsReadResult extends ClaudeSettingsFileInfo {
  ok: boolean;
  content: string;
  error?: string;
}

export interface ClaudeSettingsWriteResult {
  ok: boolean;
  path?: string;
  content?: string;
  backupPath?: string | null;
  conflict?: boolean;
  error?: string;
}

export interface ConfigSnapshotSummary {
  id: string;
  label: string;
  createdAt: string;
  appVersion: string;
  fileCount: number;
  skillCount: number;
}

export type ConfigSnapshotDiffStatus = "added" | "removed" | "modified" | "unchanged";

export interface ConfigSnapshotDiffItem {
  archiveKey: string;
  kind: "file" | "skill";
  status: ConfigSnapshotDiffStatus;
  absolutePathA?: string;
  absolutePathB?: string;
  skillName?: string;
  preview?: string;
}

export interface ConfigSnapshotDiffResult {
  snapshotA: ConfigSnapshotSummary;
  snapshotB: ConfigSnapshotSummary;
  items: ConfigSnapshotDiffItem[];
}

export interface ConfigSnapshotManifest extends ConfigSnapshotSummary {
  formatVersion: number;
  sourceHome?: string;
  entries: unknown[];
}

export interface EnvVar {
  key: string;
  set: boolean;
  value?: string;
}

export interface EnvVarGroup {
  provider: string;
  vars: EnvVar[];
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  root_path: string | null;
}

export interface GroupInfo {
  id: string;
  workspace_id: string;
  name: string;
}

export interface SessionInfo {
  id: string;
  workspace_id: string;
  group_id: string;
  name: string;
  cwd: string;
  shell: string;
  tool: string | null;
  pid: number | null;
  status: string;
}

export interface GroupLayoutMeta {
  paneCount: number;
  defaultCwd: string;
  updatedAt: string;
}

export interface GroupLayoutSnapshot {
  defaultCwd: string;
  panes: { tool: string; cwd: string; title?: string }[];
  layout: unknown;
  broadcastInput?: boolean;
  accentColor?: string | null;
  savedCommands?: SavedCommandSnippet[];
  updatedAt: string;
}

export interface SavedCommandSnippet {
  id: string;
  name: string;
  command: string;
  broadcast?: boolean;
}

/** One SSH endpoint (jump host or target); mirrors SshHop in packages/cli runtime/ssh-remote. */
export interface SshHop {
  /** Hostname, IP, or a Host alias from ~/.ssh/config. */
  host: string;
  user?: string;
  port?: number;
  /** Local private key path; never key material. */
  identityFile?: string;
}

/** SSH remote for a profile (mirrors RemoteSshConfig in packages/cli runtime/ssh-remote). */
export interface RemoteSshConfig extends SshHop {
  kind: "ssh";
  /** Jump hosts in connection order (this computer → [0] → … → target); empty = direct. */
  jumpHosts?: SshHop[];
  /** Remote start directory; empty = remote login directory. */
  cwd?: string;
}

/** WSL profile (mirrors WslTargetConfig in packages/cli runtime/profile-remote). */
export interface WslTargetConfig {
  kind: "wsl";
  /** Distro name; omitted = WSL default distro. */
  distro?: string;
}

export type ProfileRemoteConfig = RemoteSshConfig | WslTargetConfig;

export interface ProfileTerminal {
  tool: string;
  cwd: string;
  title?: string;
}

export interface ProfileInfo {
  id: string;
  workspaceId: string;
  name: string;
  defaultCwd: string;
  defaultTool: string;
  broadcastInput: boolean;
  accentColor: string | null;
  /** WSL distro or SSH remote every pane opens in; null = this computer. */
  remote: ProfileRemoteConfig | null;
  paneCount: number;
  terminals: ProfileTerminal[];
  savedCommands: SavedCommandSnippet[];
  updatedAt: string | null;
}

export interface ProfileTree {
  workspaceId: string;
  profiles: ProfileInfo[];
  lastActiveProfileId: string | null;
}

export interface ProfileGroupInfo {
  id: string;
  name: string;
  profileCount: number;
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
  /** Compatibility copies left out of `groups` → the profile each one copies. */
  copySources?: Record<string, string>;
}

export interface ProfileCreateInput {
  groupId?: string;
  groupName?: string;
  defaultCwd?: string;
  defaultTool?: string;
  accentColor?: string | null;
  broadcastInput?: boolean;
  remote?: ProfileRemoteConfig | null;
  copyFromProfileId?: string;
}

export interface WorkspaceTree {
  workspaces: WorkspaceInfo[];
  groups: Record<string, GroupInfo[]>;
  sessions: Record<string, SessionInfo[]>;
  groupLayouts?: Record<string, GroupLayoutMeta>;
  lastActiveGroupKey?: string | null;
}

export interface PtySearchHit {
  line: number;
  col: number;
  size: number;
  lineText: string;
  before: string;
  after: string;
}

export interface PtySearchResult {
  matches: PtySearchHit[];
  total: number;
  capped: boolean;
}

export type UsageToolId =
  | "claude"
  | "codex"
  | "cursor"
  | "gemini"
  | "copilot"
  | "opencode"
  | "crush"
  | "goose"
  | "aider";

export interface UsageCredentialFieldMeta {
  key: string;
  label: string;
  labelKey?: string;
  groupKey?: string;
  groupLabelKey?: string;
  noteKey?: string;
  placeholder?: string;
  helpUrl?: string;
  helpLinkKey?: string;
}

export interface UsageProviderMeta {
  toolId: UsageToolId;
  label: string;
  supported: boolean;
  dataSource?: "api" | "local";
  unsupportedReason?: string;
  unsupportedReasonKey?: string;
  credentialNoteKey?: string;
  docsUrl?: string;
  fields: UsageCredentialFieldMeta[];
}

export interface UsageCredentialStatus {
  toolId: UsageToolId;
  configured: boolean;
  maskedHint?: string;
  methods?: Array<{ fieldKey: string; labelKey: string; maskedHint?: string }>;
}

export interface UsageDayBucket {
  date: string;
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface UsageDailyToolSlice {
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface UsageDailyUnifiedRow {
  date: string;
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
  byTool: Partial<Record<UsageToolId, UsageDailyToolSlice>>;
}

export interface UsageModelBreakdown {
  model: string;
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface UsageQuotaWindow {
  key: string;
  labelKey: string;
  label?: string;
  usedPercent: number;
  resetAt?: string;
  usedUsd?: number;
  limitUsd?: number;
  remainingUsd?: number;
  usedCount?: number;
  limitCount?: number;
}

export interface UsageToolSnapshot {
  toolId: UsageToolId;
  label: string;
  status: "ok" | "not_configured" | "unsupported" | "error";
  error?: string;
  authSourceKey?: string;
  messageKey?: string;
  statusKey?: string;
  quotaHintKey?: string;
  totalCostUsd?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  /** Provider-measured spend for the last 7 UTC days, when daily rows have no dollars. */
  weekCostUsd?: number;
  /** "billingCycle" = totalCostUsd covers the provider billing cycle, not the selected range. */
  costScope?: "period" | "billingCycle";
  daily: UsageDayBucket[];
  byModel?: UsageModelBreakdown[];
  quotas?: UsageQuotaWindow[];
}

export interface UsageAttributionRow {
  id: string;
  label: string;
  costUsd: number;
  runCount: number;
  estimated: boolean;
  toolId?: UsageToolId;
  durationMs: number;
}

export interface UsageBudgetAlert {
  level: "ok" | "warn" | "over";
  weekSpendUsd: number;
  weeklyBudgetUsd: number | null;
  alertAtPercent: number;
  usedPercent: number;
  messageKey: "usage.budget.ok" | "usage.budget.warn" | "usage.budget.over" | "usage.budget.quotaWarn";
  quotaAlerts: Array<{
    toolId: UsageToolId;
    labelKey: string;
    label?: string;
    usedPercent: number;
  }>;
}

export interface UsageBudgetPrefs {
  weeklyBudgetUsd: number | null;
  alertAtPercent: number;
}

export interface UsageCostInsights {
  byTool: UsageAttributionRow[];
  weekSpendUsd: number;
  /** Tokens on daily rows inside the same 7-day window as `weekSpendUsd`. */
  weekInputTokens: number;
  weekOutputTokens: number;
  budget: UsageBudgetPrefs;
  alert: UsageBudgetAlert;
}

export interface UsageDashboardResult {
  rangeDays: number;
  fetchedAt: string;
  encryptionAvailable: boolean;
  tools: UsageToolSnapshot[];
  summary: {
    totalCostUsd: number;
    billingCycleCostUsd: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    configuredCount: number;
    supportedCount: number;
    activeCount: number;
    dailyUnified: UsageDailyUnifiedRow[];
  };
  insights: UsageCostInsights;
}

export interface ElectronAPI {
  getInventory: () => Promise<ProviderEntry[]>;
  startInventoryScan: (opts?: { force?: boolean }) => Promise<void>;
  clearInventoryCache: () => Promise<void>;
  onInventoryEntry: (cb: (entry: ProviderEntry) => void) => void;
  onInventoryEnriched: (cb: (entry: ProviderEntry) => void) => void;
  onInventoryComplete: (cb: (payload: { count: number }) => void) => void;
  offInventoryListeners: () => void;
  runDoctor: () => Promise<DoctorResult[]>;
  runDoctorTool: (tool: string) => Promise<DoctorResult>;
  checkUpdate: () => Promise<UpdateCheckResult>;
  getSelfInfo: () => Promise<{
    version: string;
    updateCommand: string;
    desktopUpdate?: boolean;
    branch: string | null;
    commitShort: string | null;
    dirty: boolean;
  }>;
  /** Recolor the native window caption buttons (Windows/Linux); no-op on macOS. */
  setTitleBarOverlay?: (opts: { color?: string; symbolColor?: string }) => void;
  getAppUpdateChannel: () => Promise<AppUpdateChannelInfo>;
  checkAppUpdate: () => Promise<AppUpdateStatePayload>;
  getAppUpdateState: () => Promise<AppUpdateStatePayload>;
  confirmAppUpdateDownload: () => Promise<{ ok: boolean }>;
  quitAndInstallAppUpdate: () => Promise<{ ok: boolean }>;
  /** Open terminals that a restart-to-install would close. */
  getAppUpdateImpact: () => Promise<{ terminals: number }>;
  onAppUpdateAvailable: (cb: (payload: AppUpdateAvailablePayload) => void) => () => void;
  onAppUpdateNotAvailable: (cb: (payload: { version: string | null }) => void) => () => void;
  onAppUpdateProgress: (cb: (payload: AppUpdateProgressPayload) => void) => () => void;
  onAppUpdateDownloaded: (cb: (payload: { version: string | null }) => void) => () => void;
  onAppUpdateInstalling: (cb: (payload: { version: string | null }) => void) => () => void;
  onAppUpdateError: (cb: (payload: { message: string }) => void) => () => void;
  getToolsList: () => Promise<UpdateCheckResult>;
  checkToolLatest: (tool: string) => Promise<ToolUpdateInfo | null>;
  refreshToolUpdateInfo: (tool: string) => Promise<ToolUpdateInfo | null>;
  startUpdateScan: () => Promise<void>;
  onToolDetected: (cb: (data: ToolUpdateInfo) => void) => void;
  onToolLatest: (cb: (data: { tool: string; latestVersion: string | null }) => void) => void;
  onScanComplete: (cb: () => void) => void;
  offScanListeners: () => void;
  runUpdate: (tool: string) => Promise<UpdateRunResult>;
  runInstall: (tool: string) => Promise<UpdateRunResult>;
  getMcpRaw: () => Promise<McpRawData>;
  syncMcp: (opts: {
    serverNames: string[];
    targetTools: string[];
    sourceTool?: string;
  }) => Promise<McpSyncResult[]>;
  previewMcpSync: (opts: {
    serverNames: string[];
    targetTools: string[];
    sourceTool?: string;
  }) => Promise<McpSyncPreviewItem[]>;
  getTeamPolicy: () => Promise<{ policy: TeamPolicy; path: string }>;
  setTeamPolicy: (
    policy: TeamPolicy,
  ) => Promise<{ ok: boolean; policy: TeamPolicy; path: string; error?: string }>;
  evaluateTeamPolicy: () => Promise<{
    policy: TeamPolicy;
    path: string;
    violations: PolicyViolation[];
  }>;
  getConfigAlignGaps: (opts?: {
    mcpSourceTool?: string;
    skillsSourceTool?: string;
    mcpTargets?: string[];
    skillTargets?: string[];
  }) => Promise<{
    policy: TeamPolicy;
    gaps: ConfigAlignGap[];
    mcpSource: string;
    skillsSource: string;
  }>;
  alignConfigFromSource: (opts?: {
    mcpSourceTool?: string;
    skillsSourceTool?: string;
    mcpTargets?: string[];
    skillTargets?: string[];
    syncMcp?: boolean;
    syncSkills?: boolean;
  }) => Promise<ConfigAlignResult>;
  importTeamPolicy: () => Promise<{
    ok: boolean;
    policy: TeamPolicy;
    path: string;
    canceled?: boolean;
    error?: string;
  }>;
  exportTeamPolicy: () => Promise<{ ok: boolean; canceled?: boolean; error?: string }>;
  getHealthMonitorState: () => Promise<HealthMonitorState>;
  runHealthCheck: () => Promise<HealthMonitorState>;
  setHealthMonitorPrefs: (
    partial: Partial<HealthMonitorPrefs>,
  ) => Promise<{ ok: boolean; prefs: HealthMonitorPrefs }>;
  onHealthMonitorState: (cb: (state: HealthMonitorState) => void) => () => void;
  getPtyLogRetention: () => Promise<PtyLogRetentionPrefs>;
  setPtyLogRetention: (
    partial: Partial<PtyLogRetentionPrefs>,
  ) => Promise<{ ok: boolean; prefs: PtyLogRetentionPrefs }>;
  runPtyLogGc: () => Promise<PtyLogGcResult>;
  getSkillsRaw: () => Promise<SkillsRawData>;
  syncSkills: (opts: {
    skillNames: string[];
    targetTools: string[];
    sourceTool?: string;
  }) => Promise<SkillSyncResult[]>;
  readConfigFile: (filePath: string) => Promise<ConfigFileReadResult>;
  writeConfigFile: (filePath: string, content: string) => Promise<McpEditResult>;
  instructionsDefaultProject: () => Promise<string | null>;
  instructionsScan: (projectDir: string | null) => Promise<InstructionScanResult>;
  instructionsRead: (projectDir: string | null, ref: InstructionRef) => Promise<ConfigFileReadResult>;
  instructionsWrite: (
    projectDir: string | null,
    ref: InstructionRef,
    content: string,
  ) => Promise<{ success: boolean; error?: string; backupPath?: string | null }>;
  instructionsPreviewSync: (
    projectDir: string | null,
    opts: { source: InstructionRef; targets: InstructionRef[] },
  ) => Promise<InstructionPreviewResult>;
  instructionsApplySync: (
    projectDir: string | null,
    opts: {
      source: InstructionRef;
      sourceFingerprint: string;
      targets: { ref: InstructionRef; fingerprint: string }[];
    },
  ) => Promise<{ ok: boolean; error?: string; results: InstructionApplyResultItem[] }>;
  claudeSettingsListFiles: (
    projectDir?: string,
  ) => Promise<{ files: ClaudeSettingsFileInfo[]; knownProjects: string[] }>;
  claudeSettingsRead: (
    scope: ClaudeSettingsScope,
    projectDir?: string,
  ) => Promise<ClaudeSettingsReadResult>;
  claudeSettingsWrite: (
    scope: ClaudeSettingsScope,
    projectDir: string | undefined,
    expectedContent: string,
    draft: ClaudeSettingsDraft,
  ) => Promise<ClaudeSettingsWriteResult>;
  mcpListServers: (tool: string) => Promise<McpListResult>;
  mcpUpsertServer: (
    tool: string,
    name: string,
    entry: Record<string, unknown>,
    enabled: boolean,
  ) => Promise<McpEditResult>;
  mcpDeleteServer: (tool: string, name: string) => Promise<McpEditResult>;
  mcpSetServerEnabled: (tool: string, name: string, enabled: boolean) => Promise<McpEditResult>;
  mcpRegistryList: (opts: {
    search?: string;
    cursor?: string;
    limit?: number;
  }) => Promise<McpRegistryListResult>;
  mcpRegistryPreview: (
    tool: string,
    registryId: string,
    values?: { env?: Record<string, string>; packageArgs?: Record<string, string> },
  ) => Promise<McpRegistryInstallPreview | { error: string }>;
  mcpPingTool: (tool: string) => Promise<McpPingToolResult>;
  openPath: (filePath: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  /** Open a file at a line (VS Code when available, else the OS handler). */
  openPathAt?: (req: { path: string; line?: number; col?: number }) => Promise<void>;
  /** Which absolute paths exist (terminal relative-path link filter). */
  pathsExist?: (paths: string[]) => Promise<boolean[]>;
  /** Absolute path of a File dropped from the OS ("" when it has none). */
  getPathForFile?: (file: File) => string;
  launchInTerminal: (
    tool: string,
    terminal?: string,
    cwd?: string,
    extraArgs?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  ptySpawn: (
    tool: string,
    cwd?: string,
    extraArgs?: string,
    /** Embedded PTY shell preference: auto | pwsh | powershell | cmd | wsl | bash | zsh | fish | sh. */
    shell?: string,
    /**
     * `wslDistro` applies when shell is `wsl` (Windows only); empty = default distro.
     * `remote` runs the pane over ssh (no local fallback); `code: "SSH_NOT_FOUND"` when no client.
     * `agentSession` opts into conversation resume for Claude Code, Codex, and
     * Cursor agent: resume `resumeId` when its transcript exists. Claude starts
     * a new id otherwise. Cursor agent creates a chat first. Codex reports the
     * id later, once the session file appears.
     */
    options?: {
      wslDistro?: string;
      remote?: RemoteSshConfig | null;
      agentSession?: { resumeId?: string };
      /** Prompt typed into the agent once its TUI is ready (Tasks); ignored for plain shells. */
      initialInput?: string;
      /** Tasks: record this spawn in the task's run history. */
      taskRun?: TaskRunStart;
    },
  ) => Promise<{
    success: boolean;
    sessionId?: string;
    cwd?: string;
    error?: string;
    code?: string;
    /** Agent conversation id the pane now holds (resume on next launch). */
    agentSessionId?: string;
    agentSessionResumed?: boolean;
  }>;
  /** Local ssh client used by remote (SSH) profiles; `path` null when none is installed. */
  sshClientStatus: () => Promise<{ found: boolean; path: string | null }>;
  /** File picker for an SSH private key (opens in ~/.ssh); null when canceled. */
  pickSshKey: (defaultPath?: string) => Promise<string | null>;
  /** Connect through the route non-interactively and run `exit 0`. */
  sshTestConnection: (remote: RemoteSshConfig) => Promise<
    | { ok: true; durationMs: number; client: string }
    | {
        ok: false;
        reason: "invalid" | "no-client" | "failed" | "timeout";
        exitCode: number | null;
        output: string;
        durationMs: number;
        client: string | null;
      }
  >;
  ptyAttach: (
    sessionId: string,
    opts?: { includeBuffer?: boolean },
  ) => Promise<{
    success: boolean;
    alive: boolean;
    /** Units appended for this session. The included `buffer` is the tail of this cursor. */
    endSeq: number;
    buffer: string;
    pid: number | null;
    shell: string | null;
    cols: number | null;
    rows: number | null;
    exitCode: number | null;
    /** A paired phone fitted the PTY to its screen. */
    phoneSized?: boolean;
  }>;
  ptyGetOutputBuffer: (sessionId: string)                            => Promise<{ buffer: string }>;
  ptyExportOutput: (
    sessionId: string,
    defaultName?: string,
  ) => Promise<
    | { success: true; path: string }
    | { success: false; canceled?: true; error?: string }
  >;
  ptySearchOutput: (
    sessionId: string,
    query: string,
    opts?: {
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      maxMatches?: number;
      contextChars?: number;
    },
  ) => Promise<PtySearchResult>;
  /** Search output records for many sessions (cross-profile). */
  ptySearchOutputs: (
    sessionIds: string[],
    query: string,
    opts?: {
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      maxMatches?: number;
      contextChars?: number;
    },
  ) => Promise<PtySessionSearchResult>;
  ptyGetLogPath: (sessionId: string)                                => Promise<{ path: string }>;
  pickFolder: (defaultPath?: string)                                => Promise<string | null>;
  pickFile: (defaultPath?: string)                                  => Promise<string | null>;
  clipboardReadText: ()                                             => Promise<string>;
  clipboardWriteText: (text: string)                                => Promise<boolean>;
  ptyWrite:  (sessionId: string, data: string)             => void;
  ptyResize: (sessionId: string, cols: number, rows: number) => Promise<{ success: boolean; error?: string }>;
  ptyKill:   (sessionId: string)                           => void;
  /** OSC 133 command state per live session (true running, false at prompt, null unknown). */
  ptyCommandStates: (sessionIds: string[]) => Promise<Record<string, boolean | null>>;
  /** Output of every session (one shared ipc listener per window). */
  onPtyData: (
    cb: (p: { sessionId: string; data: string; endSeq?: number }) => void,
  ) => () => void;
  /** Output of a single session; other sessions' chunks are not delivered. */
  onPtyDataFor: (
    sessionId: string,
    cb: (p: { sessionId: string; data: string; endSeq?: number }) => void,
  ) => () => void;
  onPtyExit: (cb: (p: { sessionId: string; exitCode: number }) => void) => (() => void);
  /** Codex learned its conversation id after the pane had already started. */
  onPtyAgentSession: (
    cb: (p: { sessionId: string; agentSessionId: string }) => void,
  ) => () => void;
  onPtyMeta: (
    cb: (p: {
      sessionId: string;
      alive: boolean;
      pid: number | null;
      shell: string;
      cols: number;
      rows: number;
      exitCode: number | null;
      /** OSC 133: true while a shell command executes, null when unknown. */
      commandRunning?: boolean | null;
      /** A paired phone fitted the PTY to its screen. */
      phoneSized?: boolean;
    }) => void,
  ) => (() => void);
  /** Main process recovered from sleep, unlock, a stuck window, or a GPU reset. */
  onOsResume: (cb: () => void) => () => void;
  setDefaultModel: (tool: string, model: string) => Promise<{ success: boolean; error?: string }>;
  getEnvVars: () => Promise<EnvVarGroup[]>;
  wsGetTree: () => Promise<WorkspaceTree>;
  wsWorkspaceCreate: (name: string, rootPath?: string) => Promise<{ success: boolean; error?: string }>;
  wsGroupCreate: (workspace: string, group: string) => Promise<{ success: boolean; error?: string }>;
  wsSessionCreate: (
    workspace: string,
    group: string,
    name: string,
    opts?: { cwd?: string; tool?: string },
  ) => Promise<{ success: boolean; error?: string }>;
  wsSessionStop: (
    workspace: string,
    group: string,
    name: string,
  ) => Promise<{ success: boolean; error?: string }>;
  wsGroupLayoutGet: (
    workspaceId: string,
    groupId: string,
  ) => Promise<{ success: boolean; snapshot?: GroupLayoutSnapshot | null; error?: string }>;
  wsGroupLayoutSave: (
    workspaceId: string,
    groupId: string,
    snapshot: GroupLayoutSnapshot,
  ) => Promise<{ success: boolean; snapshot?: GroupLayoutSnapshot; error?: string }>;
  wsGroupLayoutSetActive: (
    workspaceId: string,
    groupId: string,
  ) => Promise<{ success: boolean; error?: string }>;
  profileGetTree: () => Promise<{ success: boolean; tree?: ProfileTree; error?: string }>;
  profileGroupGetForest: () => Promise<{ success: boolean; forest?: ProfileForest; error?: string }>;
  getOnboardingCompleted: () => Promise<{ success: boolean; completed?: boolean; error?: string }>;
  setOnboardingCompleted: () => Promise<{ success: boolean; error?: string }>;
  profileGroupCreate: (
    name: string,
  ) => Promise<{ success: boolean; group?: ProfileGroupInfo; error?: string }>;
  profileGroupUpdate: (
    idOrName: string,
    newName: string,
  ) => Promise<{ success: boolean; group?: ProfileGroupInfo; error?: string }>;
  profileGroupDelete: (idOrName: string) => Promise<{ success: boolean; error?: string }>;
  profileGroupReorder: (
    orderedGroupIds: string[],
  ) => Promise<{ success: boolean; groups?: ProfileGroupInfo[]; error?: string }>;
  profileCreate: (
    name: string,
    input?: ProfileCreateInput,
  ) => Promise<{ success: boolean; profile?: ProfileInfo; error?: string }>;
  profileUpdate: (
    profileId: string,
    patch: {
      name?: string;
      defaultCwd?: string;
      defaultTool?: string;
      broadcastInput?: boolean;
      accentColor?: string | null;
      savedCommands?: SavedCommandSnippet[];
      /** null clears (local); omitted keeps the stored remote. */
      remote?: ProfileRemoteConfig | null;
      groupId?: string;
    },
  ) => Promise<{ success: boolean; profile?: ProfileInfo; error?: string }>;
  profileSetSavedCommands: (
    profileId: string,
    savedCommands: SavedCommandSnippet[],
  ) => Promise<{ success: boolean; profile?: ProfileInfo; error?: string }>;
  profileDelete: (profileId: string) => Promise<{ success: boolean; error?: string }>;
  profileReorder: (
    groupIdOrName: string,
    orderedProfileIds: string[],
  ) => Promise<{ success: boolean; forest?: ProfileForest; error?: string }>;
  exportBackup: (
    localStorage: Record<string, string>,
  ) => Promise<
    | { success: true; path: string }
    | { success: false; canceled?: true; error?: string }
  >;
  importBackup: () => Promise<
    | {
        success: true;
        localStorage: Record<string, string>;
        exportedAt: string;
        appVersion: string;
      }
    | { success: false; canceled?: true; error?: string }
  >;
  configSnapshotList: () => Promise<
    { success: true; snapshots: ConfigSnapshotSummary[] } | { success: false; error?: string; snapshots: [] }
  >;
  configSnapshotCreate: (
    label: string,
  ) => Promise<
    { success: true; snapshot: ConfigSnapshotManifest } | { success: false; error?: string }
  >;
  configSnapshotRestore: (
    id: string,
  ) => Promise<
    { success: true; snapshot: ConfigSnapshotManifest } | { success: false; error?: string }
  >;
  configSnapshotDelete: (id: string) => Promise<{ success: boolean; error?: string }>;
  configSnapshotDiff: (
    idA: string,
    idB: string,
  ) => Promise<
    { success: true; diff: ConfigSnapshotDiffResult } | { success: false; error?: string }
  >;
  configSnapshotExport: (
    id: string,
  ) => Promise<
    | { success: true; path: string }
    | { success: false; canceled?: true; error?: string }
  >;
  configSnapshotImport: (
    label?: string,
  ) => Promise<
    { success: true; snapshot: ConfigSnapshotManifest } | { success: false; canceled?: true; error?: string }
  >;
  relaunchApp: () => Promise<{ ok: boolean }>;
  setSystemTrayEnabled: (enabled: boolean) => Promise<{ ok: boolean; systemTrayEnabled: boolean }>;
  getSystemTrayEnabled: () => Promise<{ systemTrayEnabled: boolean }>;
  setPtyBufferMaxChars: (chars: number) => Promise<{ ok: boolean; terminalPtyBufferChars: number }>;
  getPtyBufferMaxChars: () => Promise<{ terminalPtyBufferChars: number }>;
  showPaneAgentNotification: (payload: {
    title: string;
    body: string;
    paneId?: string;
    silent?: boolean;
  }) => Promise<{ ok: boolean }>;
  setTrayPaneAttention: (count: number) => Promise<{ ok: boolean; count: number }>;
  openChatWindow: () => Promise<void>;
  notifySettingsChanged: () => Promise<{ ok: true }>;
  toggleDevTools: () => Promise<void>;
  onTrayActivateProfile: (cb: (profileId: string) => void) => () => void;
  onPaneAgentFocus: (cb: (paneId: string) => void) => () => void;
  onProfileLayoutFlush: (cb: () => void) => () => void;
  sendProfileLayoutFlushDone: () => void;
  /** Origin window: declare every view window it owns (main opens / updates / closes windows to match). */
  paneViewSync: (views: PaneViewDecl[]) => void;
  /**
   * A pane header drag ended outside any drop target ("drag"), or "Open in new window" ("menu").
   * Main resolves where it landed and sends the origin a `move` intent (or a notice to a
   * rejecting window). Works from the origin window and from view windows.
   */
  paneViewDragEnd: (req: PaneViewDragEndRequest) => Promise<{ ok: boolean; result: string }>;
  /** Bring up the view window showing this pane and focus the pane there. */
  paneViewFocus: (paneId: string) => Promise<{ ok: boolean }>;
  /** View window: its current declaration (null when this window is not a view). */
  paneViewGetState: () => Promise<PaneViewDecl | null>;
  /** View window: ask the origin to change the view (forwarded as an intent). */
  paneViewAction: (action: PaneViewAction) => void;
  /** Origin window: show a (localized) message in one of its view windows. */
  paneViewNotify: (viewId: string, text: string) => void;
  /** Per-machine saved views, keyed by `${originKind}|${workspaceId}:${profileId}`. */
  paneViewStoreGet: (key: string) => Promise<unknown[]>;
  paneViewStoreSave: (key: string, views: unknown[]) => Promise<{ ok: boolean }>;
  onPaneViewIntent: (cb: (intent: PaneViewIntent) => void) => () => void;
  onPaneViewState: (cb: (state: PaneViewDecl) => void) => () => void;
  onPaneViewConfirmClose: (cb: () => void) => () => void;
  onPaneViewNotice: (cb: (notice: PaneViewNotice) => void) => () => void;
  onPaneViewFocusPane: (cb: (paneId: string) => void) => () => void;
  /** Token / cost totals of the agent conversation in a PTY (Claude panes); null when unknown. */
  agentSessionUsage: (ptySessionId: string) => Promise<AgentSessionUsage | null>;
  usageGetProviders: () => Promise<{
    providers: UsageProviderMeta[];
    encryptionAvailable: boolean;
  }>;
  usageGetCredentialStatus: () => Promise<{
    statuses: UsageCredentialStatus[];
    encryptionAvailable: boolean;
  }>;
  usageSetCredential: (
    tool: UsageToolId,
    fieldKey: string,
    value: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  usageClearCredential: (tool: UsageToolId) => Promise<{ ok: boolean; error?: string }>;
  usageTestCredential: (tool: UsageToolId, fieldKey?: string) => Promise<{ ok: boolean; error?: string }>;
  usageFetchDashboard: (opts?: { days?: number }) => Promise<
    | { ok: true; dashboard: UsageDashboardResult }
    | { ok: false; error: string }
  >;
  usageGetBudget: () => Promise<{ budget: UsageBudgetPrefs }>;
  usageSetBudget: (partial: {
    weeklyBudgetUsd?: number | null;
    alertAtPercent?: number;
  }) => Promise<{ ok: true; budget: UsageBudgetPrefs } | { ok: false; error: string }>;
  authReportSession: (
    report: AuthSessionReport,
  ) => Promise<{ ok: true; state: AuthStatePublic } | { ok: false; error: string }>;
  authClearSession: () => Promise<{ ok: true; state: AuthStatePublic }>;
  authGetState: (configured: boolean) => Promise<AuthStatePublic>;
  authGetIdToken: () => Promise<{ ok: boolean; token: string | null }>;
  authNotifyTokenRefreshFailed: () => Promise<{ ok: true }>;
  authOpenGoogleWindow: () => Promise<{ ok: boolean; error?: string; state?: AuthStatePublic }>;
  authFinishGoogleWindow: (result: {
    ok: boolean;
    error?: string;
    state?: AuthStatePublic;
  }) => Promise<{ ok: true }>;
  onAuthStateChanged: (cb: (state: AuthStatePublic) => void) => () => void;
  onAuthRefreshTokenRequest: (cb: () => void) => () => void;
  onAuthOAuthNavigated: (cb: (url: string) => void) => () => void;
  syncExportLocal: () => Promise<{ ok: true; bundle: SyncBundle } | { ok: false; error: string }>;
  syncApplyBundle: (
    bundle: SyncBundle,
    options?: { replace?: boolean },
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  syncGetMeta: () => Promise<SyncMeta>;
  syncSetMeta: (partial: Partial<SyncMeta>) => Promise<{ ok: true; meta: SyncMeta } | { ok: false; error: string }>;
  syncPullRemote: () => Promise<
    { ok: true; state: CloudSyncStateDoc | null } | { ok: false; error: string }
  >;
  syncPushRemote: (payload: {
    bundle: SyncBundle;
    revision: number;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  onSyncDataApplied: (cb: () => void) => () => void;
  onSettingsChanged: (cb: () => void) => () => void;
  tasksList: () => Promise<TaskDef[]>;
  /** Creates the task when `input.id` is empty. */
  tasksSave: (input: TaskInput) => Promise<TaskSaveResult>;
  tasksDelete: (id: string) => Promise<{ ok: boolean; error?: string }>;
  /** Returns shell.openPath's error string (empty on success). */
  tasksOpenDir: () => Promise<string>;
  /** Run history of a task, newest first. */
  tasksRunsList: (taskId: string) => Promise<TaskRunRecord[]>;
  /** Latest run per task id. */
  tasksRunsLatest: () => Promise<Record<string, TaskRunRecord>>;
  tasksRunOutput: (taskId: string, runId: string) => Promise<TaskRunOutput | null>;
  tasksRunDelete: (taskId: string, runId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Deletes every finished run of the task. */
  tasksRunsClear: (taskId: string) => Promise<{ ok: boolean; error?: string }>;
  /** TCP and UDP listeners. `fresh` rescans WSL instead of reusing a recent scan. */
  portsList: (fresh?: boolean) => Promise<
    | {
        ok: true;
        listeners: PortListenerRow[];
        /** Running WSL distros that were scanned (Windows only; stopped distros are skipped). */
        wslDistros?: WslPortScan[];
      }
    | { ok: false; error: string }
  >;
  /** Refused with `changed` unless that process still owns that port. */
  portsKill: (request: PortKillRequest) => Promise<PortKillResult>;
  hostProcesses: () => Promise<
    { ok: true; processes: HostProcessRow[] } | { ok: false; error: string }
  >;
  hostProcessKill: (request: ProcessKillRequest, force?: boolean) => Promise<PortKillResult>;
  portsAnalyzeEnv: (
    locale?: "en" | "zh",
  ) => Promise<
    | { ok: true; report: string }
    | { ok: false; error: string; code?: "no-claude" | "timeout" | "already-running" | "failed" }
  >;
  portsHostStats: () => Promise<
    { ok: true; stats: HostResourceSnapshot } | { ok: false; error: string }
  >;
  wslListDistros: () => Promise<
    | { ok: true; distros: WslDistroRow[]; platformSupported: true }
    | {
        ok: false;
        error: string;
        code?: "unsupported" | "missing" | "failed";
        platformSupported: boolean;
      }
  >;
  wslDistroIp: (
    distro: string,
  ) => Promise<
    | { ok: true; ip: string; distro: string }
    | { ok: false; error: string; code?: "unsupported" | "missing" | "failed" | "invalid" }
  >;
  /** Ends every process in the distro. */
  wslTerminate: (
    distro: string,
  ) => Promise<
    | { ok: true }
    | { ok: false; error: string; code: "unsupported" | "missing" | "failed" | "invalid" }
  >;
  /** Opens the distro's home in an external terminal window. */
  wslOpenShell: (
    distro: string,
  ) => Promise<
    | { ok: true }
    | { ok: false; error: string; code: "unsupported" | "missing" | "failed" | "invalid" }
  >;
  /** Branch / worktree / dirty state for a pane cwd; null when not a repo or git is unavailable. */
  gitCwdInfo: (cwd: string) => Promise<GitCwdInfo | null>;
  /** `git worktree add` next to the main checkout of the repo at `req.cwd`. */
  gitWorktreeAdd: (req: GitWorktreeAddRequest) => Promise<GitWorktreeAddResult>;
  /**
   * Windows path of the linked worktree this Claude session has entered, or
   * null when it is still on the pane folder (or the session cannot be read).
   */
  agentWorktreeFolder: (req: {
    cwd: string;
    agentSessionId?: string;
    shell?: string | null;
  }) => Promise<{ path: string | null }>;
  /** Past agent conversations (Claude Code transcripts), newest first. */
  conversationsList: (opts?: {
    /** Re-check cached facts such as whether each session's folder still exists. */
    refresh?: boolean;
  }) => Promise<{ success: boolean; sessions?: ConversationSummary[]; error?: string }>;
  /** One conversation with its messages (capped for preview). */
  conversationsRead: (
    provider: ConversationProviderId,
    sessionId: string,
  ) => Promise<{ success: boolean; detail?: ConversationDetail; error?: string }>;
  /** Latest assistant reply in one conversation. Empty text when the session has none. */
  conversationsLastAssistant: (
    provider: ConversationProviderId,
    sessionId: string,
  ) => Promise<{
    success: boolean;
    message?: { text: string; truncated: boolean };
    error?: string;
  }>;
  /** Full-text search across conversations; a newer call cancels an older one. */
  conversationsSearch: (
    query: string,
  ) => Promise<{ success: boolean; result?: ConversationSearchResult; error?: string }>;
  /** This calendar week for one profile group: repos, what ran, local cost. */
  weekSheetGet: (
    groupId: string,
  ) => Promise<{ success: true; sheet: WeekSheet } | { success: false; error?: string }>;
  /** Take a pane's change-review baseline unless it already has one. */
  gitChangeReviewEnsure: (req: ChangeReviewRequest) => Promise<ChangeReviewActionResult>;
  /** Files changed in the pane's repo since its baseline (takes the baseline on first call). */
  gitChangeReviewList: (req: ChangeReviewRequest) => Promise<ChangeReviewListResult>;
  /** Unified diff of one file, baseline vs the `snapshot` tree from the last list. */
  gitChangeReviewDiff: (
    req: ChangeReviewRequest & { path: string; snapshot: string },
  ) => Promise<ChangeReviewDiffResult>;
  /** Put one file back as it was at the baseline (deleted when it did not exist then). */
  gitChangeReviewRevert: (
    req: ChangeReviewRequest & { path: string },
  ) => Promise<ChangeReviewActionResult>;
  /** Make the working tree as it is now the new baseline. */
  gitChangeReviewReset: (req: ChangeReviewRequest) => Promise<ChangeReviewListResult>;
  /** Stage the reviewed paths and commit them. Other staged paths block this. */
  gitShipCommit: (
    req: ChangeReviewRequest & { message: string; paths: string[] },
  ) => Promise<ShipCommitResult>;
  /** Push the current branch. Sets origin as upstream when the branch has none. */
  gitShipPush: (req: ChangeReviewRequest) => Promise<ShipPushResult>;
  /** Open a pull request, or return the URL of the one that already exists. */
  gitShipPr: (
    req: ChangeReviewRequest & { message?: string; base?: string },
  ) => Promise<ShipPrResult>;
  remoteAccessGetState: () => Promise<RemoteAccessState>;
  remoteAccessSetEnabled: (enabled: boolean) => Promise<RemoteAccessState>;
  /** Null goes back to the address detected from Tailscale. */
  remoteAccessSetBaseUrl: (baseUrl: string | null) => Promise<RemoteAccessState>;
  remoteAccessSetLanEnabled: (enabled: boolean) => Promise<RemoteAccessState>;
  /** Replaces any pairing code already on screen. */
  /** `via`: one of the state's `lanUrls`, to pair over the local network instead of the HTTPS address. */
  remoteAccessCreatePairing: (via?: string) => Promise<RemotePairingOffer | { error: string }>;
  /** Also rejects a device that is waiting for its code to be typed. */
  remoteAccessCancelPairing: () => Promise<void>;
  /** The six digits the phone shows, typed by the user. */
  remoteAccessConfirmPairing: (code: string) => Promise<RemotePairingConfirmResult>;
  remoteAccessRevokeDevice: (deviceId: string) => Promise<RemoteAccessState>;
  /** Ends the device's connections and refuses new ones; it stays paired. */
  remoteAccessDisconnectDevice: (deviceId: string) => Promise<RemoteAccessState>;
  /** Lifts `remoteAccessDisconnectDevice`. */
  remoteAccessAllowDevice: (deviceId: string) => Promise<RemoteAccessState>;
  /** New desktop key; every paired device has to pair again. */
  remoteAccessResetIdentity: () => Promise<RemoteAccessState>;
  onRemoteAccessState: (cb: (state: RemoteAccessState) => void) => () => void;
  /** Declare every terminal this window has open, so paired devices can list them. */
  remoteTerminalsSync: (terminals: RemoteTerminalInfo[]) => void;
  /** Declare which profiles this window can open a terminal in, and with what, for paired devices. */
  remoteLaunchOptionsSync: (profiles: RemoteLaunchProfileInfo[]) => void;
  /** A paired device chose one of the declared options; main has checked the choice. */
  onRemoteCreateTerminal: (cb: (request: RemoteCreateTerminalRequest) => void) => () => void;
  /** Asked just before the terminal starts: false once the request timed out or its device left. */
  remoteCreateTerminalConfirm: (requestId: number) => Promise<boolean>;
  remoteCreateTerminalResult: (reply: RemoteCreateTerminalReply) => void;
  /** A paired device asked to close a terminal this window declared. */
  onRemoteCloseTerminal: (cb: (request: RemoteCloseTerminalRequest) => void) => () => void;
  /** Asked just before the pane closes: false once the request timed out or its connection closed. */
  remoteCloseTerminalConfirm: (requestId: number) => Promise<boolean>;
  remoteCloseTerminalResult: (reply: RemoteCloseTerminalReply) => void;
}

export type WslDistroRow = WslDistroStatus;

declare global {
  interface Window {
    api: ElectronAPI;
  }
}

export interface PaneViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One extra view window of a profile, as declared by its origin window. */
export interface PaneViewDecl {
  viewId: string;
  /** `${workspaceId}:${profileId}` */
  profileKey: string;
  profileName: string;
  accentColor: string | null;
  /** Split tree of the view's panes (full pane info, resolved from the profile layout). */
  layout: import("./terminal/split-tree").LayoutNode;
  focusedPaneId: string | null;
  labels: Record<string, string>;
  busy: Record<string, boolean>;
  /** Pane id → live agent status light (non-idle panes only; older builds omit it). */
  agentStatus?: Record<string, import("../shared/pane-agent-state.js").PaneAgentStatus>;
  bounds: PaneViewRect | null;
  /** Installed tool ids a new terminal here can launch (plain shell is always offered). */
  tools: string[];
  /** Panes closed in this view that "reopen closed pane" can bring back (older builds omit it). */
  closedPaneCount?: number;
}

export interface PaneViewDragEndRequest {
  paneId: string;
  /** Origin window only (a view window's profile is known to main). */
  profileKey?: string;
  profileName?: string;
  trigger: "drag" | "menu";
  /** Pane size in CSS px — a new view opens at about this size. */
  width?: number;
  height?: number;
}

/** Shown in a view window: a refused drop (from main) or a message from its origin. */
export type PaneViewNotice =
  | { kind: "other-profile"; profileName: string }
  | { kind: "message"; text: string };

/** View window → origin, forwarded by main. */
export type PaneViewAction =
  | { type: "focus"; paneId: string }
  /**
   * New terminal in this view, beside `anchorPaneId` (the origin spawns it in the view's profile).
   * `tool` defaults to the anchor's tool; `direction` defaults to "horizontal" (split right).
   */
  | {
      type: "new-pane";
      anchorPaneId: string;
      tool?: string;
      direction?: import("./terminal/split-tree").SplitDirection;
    }
  /** A sidebar terminal of the origin window was dropped on `targetPaneId` here. */
  | { type: "adopt-pane"; paneId: string; targetPaneId: string; zone: import("./terminal/pane-drop-zone").PaneDropZone }
  | { type: "close-pane"; paneId: string }
  /** Bring back the newest pane closed in this view; `anchorPaneId` (focused pane) is the fallback spot. */
  | { type: "reopen-closed-pane"; anchorPaneId?: string }
  | { type: "dock-pane"; paneId: string }
  | { type: "dock-all" }
  | { type: "close-view" }
  | { type: "move-in-view"; dragPaneId: string; targetPaneId: string; zone: import("./terminal/pane-drop-zone").PaneDropZone }
  | { type: "resize"; splitId: string; ratio: number }
  /** Divider double-click / Enter: even out the row or column split `splitId` belongs to. */
  | { type: "equalize-split"; splitId: string }
  /** Rearrange every pane of the view into a preset (columns / rows / grid / main + side). */
  | { type: "apply-layout-preset"; preset: import("./terminal/layout-presets").LayoutPreset }
  | { type: "cwd"; sessionId: string; cwd: string }
  | { type: "title"; sessionId: string; title: string }
  /** User title for a pane ("" clears it back to the auto / tool label). */
  | { type: "rename"; paneId: string; title: string }
  | { type: "bounds"; bounds: PaneViewRect };

/** Main → origin window. */
export type PaneViewIntent =
  | {
      type: "move";
      paneId: string;
      profileKey: string;
      fromViewId: string | null;
      target:
        | { kind: "new-view"; bounds: PaneViewRect }
        | { kind: "into-view"; viewId: string }
        | { kind: "dock" };
    }
  | { type: "action"; viewId: string; action: PaneViewAction };
