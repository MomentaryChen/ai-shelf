export { APP_NAME, APP_TITLE } from "./config/config.js";
export { getAppDataDir, getDatabasePath } from "./config/loader.js";
export { openDatabase } from "./database/db.js";
export {
  detachDatabaseWal,
  prepareDatabaseFile,
  serializeDatabase,
} from "./database/database-file.js";
export { bootstrap, type AppContext } from "./infra/bootstrap.js";
export type { BroadcastExecResult, ExecResult } from "./services/exec-service.js";
export { PtyRuntime, TOOL_LAUNCH_CMD } from "./runtime/pty-runtime.js";
export {
  DEFAULT_PTY_SHELL,
  DEFAULT_PTY_WT_SESSION,
  NO_SUITABLE_SHELL_ERROR,
  NO_SUITABLE_UNIX_SHELL_ERROR,
  NO_SUITABLE_WINDOWS_SHELL_ERROR,
  PTY_SHELL_PREFERENCE_VALUES,
  buildPtyEnv,
  buildUnixPtyCandidates,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- public API kept for compatibility
  buildUnixPtySpawn,
  buildWindowsPtyCandidates,
  buildWslPtyArgs,
  isValidWslDistroName,
  effectiveUnixShellPref,
  effectiveWindowsShellPref,
  normalizePtyShellPreference,
  orderWindowsPtyCandidates,
  ptyShellFromExternalTerminal,
  resolvePtySpawnPlan,
  shellBasename,
  unixShellArgs,
  type PtyShellCandidate,
  type PtyShellPreference,
  type ResolvedPtySpawnPlan,
  type UnixShellFamily,
  type WindowsShellFamily,
} from "./runtime/pty-shell.js";
export {
  SSH_CLIENT_NOT_FOUND_ERROR,
  buildRemoteSshCommand,
  buildSshArgs,
  buildSshJumpConfig,
  prepareSshJumpConfig,
  describeRemoteSsh,
  normalizeRemoteSshConfig,
  resolveSshExecutable,
  sshExecutableCandidates,
  type RemoteSshConfig,
  type SshHop,
} from "./runtime/ssh-remote.js";
export {
  normalizeProfileRemote,
  type ProfileRemoteConfig,
  type WslTargetConfig,
} from "./runtime/profile-remote.js";
export {
  parseRemoteJson,
  serializeRemoteJson,
} from "./database/repositories/group-layout-repository.js";
export type { WorkspaceModel } from "./models/workspace.js";
export type { GroupModel } from "./models/group.js";
export type { SessionModel } from "./models/session.js";
export { MAX_LAYOUT_PANES } from "./models/group-layout.js";
export type {
  GroupLayoutSnapshot,
  GroupLayoutMeta,
  SerializedLayoutNode,
  SavedCommandSnippet,
} from "./models/group-layout.js";
export type {
  ProfileInfo,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- public API kept for compatibility
  ProfileTree,
  ProfileForest,
  ProfileGroupNode,
  CreateProfileInput,
} from "./services/profile-service.js";
// eslint-disable-next-line @typescript-eslint/no-deprecated -- public API kept for compatibility
export { PROFILES_WORKSPACE_NAME, DEFAULT_PROFILE_TOOL } from "./services/profile-service.js";
export { LegacyProfileCopies } from "./services/legacy-profile-copies.js";
export type { ProfileGroupInfo } from "./services/profile-group-service.js";
export {
  DEFAULT_PROFILE_GROUP_NAME,
  ProfileGroupService,
} from "./services/profile-group-service.js";
