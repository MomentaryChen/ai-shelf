const { contextBridge, ipcRenderer, webUtils } = require("electron");

/**
 * One "pty-data" ipc listener per window, fanned out in the preload. Each
 * listener call copies the chunk across the contextBridge, so per-subscriber
 * ipcRenderer.on (one per EmbeddedTerminal, incl. parked ones) multiplied the
 * cost of every chunk. Per-session subscribers only see their own session.
 */
const ptyDataAll = new Set();
const ptyDataBySession = new Map();
let ptyDataListening = false;

function callPtyDataSubscriber(cb, payload) {
  try {
    cb(payload);
  } catch (err) {
    console.error("[pty-data]", err);
  }
}

function onPtyDataMessage(_e, payload) {
  if (ptyDataAll.size > 0) {
    for (const cb of [...ptyDataAll]) callPtyDataSubscriber(cb, payload);
  }
  const sid = payload && payload.sessionId;
  const subs = sid != null ? ptyDataBySession.get(sid) : undefined;
  if (subs) {
    for (const cb of [...subs]) callPtyDataSubscriber(cb, payload);
  }
}

function syncPtyDataListener() {
  const want = ptyDataAll.size > 0 || ptyDataBySession.size > 0;
  if (want && !ptyDataListening) {
    ipcRenderer.on("pty-data", onPtyDataMessage);
    ptyDataListening = true;
  } else if (!want && ptyDataListening) {
    ipcRenderer.off("pty-data", onPtyDataMessage);
    ptyDataListening = false;
  }
}

contextBridge.exposeInMainWorld("api", {
  getInventory: () => ipcRenderer.invoke("get-inventory"),
  startInventoryScan: (opts) => ipcRenderer.invoke("start-inventory-scan", opts ?? {}),
  clearInventoryCache: () => ipcRenderer.invoke("clear-inventory-cache"),
  onInventoryEntry: (cb) => ipcRenderer.on("inventory-entry", (_e, data) => cb(data)),
  onInventoryEnriched: (cb) => ipcRenderer.on("inventory-enriched", (_e, data) => cb(data)),
  onInventoryComplete: (cb) => ipcRenderer.on("inventory-complete", (_e, payload) => cb(payload)),
  offInventoryListeners: () => {
    ipcRenderer.removeAllListeners("inventory-entry");
    ipcRenderer.removeAllListeners("inventory-enriched");
    ipcRenderer.removeAllListeners("inventory-complete");
  },
  runDoctor: () => ipcRenderer.invoke("run-doctor"),
  runDoctorTool: (tool) => ipcRenderer.invoke("doctor-tool", tool),
  checkUpdate: () => ipcRenderer.invoke("check-update"),
  getSelfInfo: () => ipcRenderer.invoke("get-self-info"),
  setTitleBarOverlay: (opts) => ipcRenderer.send("set-title-bar-overlay", opts),
  getToolsList: () => ipcRenderer.invoke("get-tools-list"),
  checkToolLatest: (tool) => ipcRenderer.invoke("refresh-tool-update-info", tool),
  refreshToolUpdateInfo: (tool) => ipcRenderer.invoke("refresh-tool-update-info", tool),
  startUpdateScan: () => ipcRenderer.invoke("start-update-scan"),
  onToolDetected: (cb) => ipcRenderer.on("tool-detected", (_e, data) => cb(data)),
  onToolLatest: (cb) => ipcRenderer.on("tool-latest", (_e, data) => cb(data)),
  onScanComplete: (cb) => ipcRenderer.on("scan-complete", () => cb()),
  offScanListeners: () => {
    ipcRenderer.removeAllListeners("tool-detected");
    ipcRenderer.removeAllListeners("tool-latest");
    ipcRenderer.removeAllListeners("scan-complete");
  },
  runUpdate: (tool) => ipcRenderer.invoke("run-update", tool),
  runInstall: (tool) => ipcRenderer.invoke("run-install", tool),
  getAppUpdateChannel: () => ipcRenderer.invoke("get-app-update-channel"),
  checkAppUpdate: () => ipcRenderer.invoke("check-app-update"),
  getAppUpdateState: () => ipcRenderer.invoke("get-app-update-state"),
  confirmAppUpdateDownload: () => ipcRenderer.invoke("confirm-app-update-download"),
  quitAndInstallAppUpdate: () => ipcRenderer.invoke("quit-and-install-app-update"),
  getAppUpdateImpact: () => ipcRenderer.invoke("get-app-update-impact"),
  onAppUpdateAvailable: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("app-update-available", handler);
    return () => ipcRenderer.off("app-update-available", handler);
  },
  onAppUpdateNotAvailable: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("app-update-not-available", handler);
    return () => ipcRenderer.off("app-update-not-available", handler);
  },
  onAppUpdateProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("app-update-progress", handler);
    return () => ipcRenderer.off("app-update-progress", handler);
  },
  onAppUpdateDownloaded: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("app-update-downloaded", handler);
    return () => ipcRenderer.off("app-update-downloaded", handler);
  },
  onAppUpdateInstalling: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("app-update-installing", handler);
    return () => ipcRenderer.off("app-update-installing", handler);
  },
  onAppUpdateError: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("app-update-error", handler);
    return () => ipcRenderer.off("app-update-error", handler);
  },
  getMcpRaw: () => ipcRenderer.invoke("get-mcp-raw"),
  syncMcp: (opts) => ipcRenderer.invoke("sync-mcp", opts),
  previewMcpSync: (opts) => ipcRenderer.invoke("preview-mcp-sync", opts),
  getTeamPolicy: () => ipcRenderer.invoke("get-team-policy"),
  setTeamPolicy: (policy) => ipcRenderer.invoke("set-team-policy", policy),
  evaluateTeamPolicy: () => ipcRenderer.invoke("evaluate-team-policy"),
  getConfigAlignGaps: (opts) => ipcRenderer.invoke("get-config-align-gaps", opts),
  alignConfigFromSource: (opts) => ipcRenderer.invoke("align-config-from-source", opts),
  importTeamPolicy: () => ipcRenderer.invoke("import-team-policy"),
  exportTeamPolicy: () => ipcRenderer.invoke("export-team-policy"),
  getHealthMonitorState: () => ipcRenderer.invoke("get-health-monitor-state"),
  runHealthCheck: () => ipcRenderer.invoke("run-health-check"),
  setHealthMonitorPrefs: (partial) => ipcRenderer.invoke("set-health-monitor-prefs", partial),
  getPtyLogRetention: () => ipcRenderer.invoke("get-pty-log-retention"),
  setPtyLogRetention: (partial) => ipcRenderer.invoke("set-pty-log-retention", partial),
  runPtyLogGc: () => ipcRenderer.invoke("run-pty-log-gc"),
  onHealthMonitorState: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("health-monitor-state", handler);
    return () => ipcRenderer.off("health-monitor-state", handler);
  },
  getSkillsRaw: () => ipcRenderer.invoke("get-skills-raw"),
  syncSkills: (opts) => ipcRenderer.invoke("sync-skills", opts),
  readConfigFile: (filePath) => ipcRenderer.invoke("read-config-file", filePath),
  writeConfigFile: (filePath, content) => ipcRenderer.invoke("write-config-file", filePath, content),
  instructionsDefaultProject: () => ipcRenderer.invoke("instructions-default-project"),
  instructionsScan: (projectDir) => ipcRenderer.invoke("instructions-scan", projectDir),
  instructionsRead: (projectDir, ref) => ipcRenderer.invoke("instructions-read", projectDir, ref),
  instructionsWrite: (projectDir, ref, content) =>
    ipcRenderer.invoke("instructions-write", projectDir, ref, content),
  instructionsPreviewSync: (projectDir, opts) =>
    ipcRenderer.invoke("instructions-preview-sync", projectDir, opts),
  instructionsApplySync: (projectDir, opts) =>
    ipcRenderer.invoke("instructions-apply-sync", projectDir, opts),
  claudeSettingsListFiles: (projectDir) => ipcRenderer.invoke("claude-settings-list-files", projectDir),
  claudeSettingsRead: (scope, projectDir) => ipcRenderer.invoke("claude-settings-read", scope, projectDir),
  claudeSettingsWrite: (scope, projectDir, expectedContent, draft) =>
    ipcRenderer.invoke("claude-settings-write", scope, projectDir, expectedContent, draft),
  mcpListServers: (tool) => ipcRenderer.invoke("mcp-list-servers", tool),
  mcpUpsertServer: (tool, name, entry, enabled) =>
    ipcRenderer.invoke("mcp-upsert-server", tool, name, entry, enabled),
  mcpDeleteServer: (tool, name) => ipcRenderer.invoke("mcp-delete-server", tool, name),
  mcpSetServerEnabled: (tool, name, enabled) =>
    ipcRenderer.invoke("mcp-set-server-enabled", tool, name, enabled),
  mcpRegistryList: (opts) => ipcRenderer.invoke("mcp-registry-list", opts),
  mcpRegistryPreview: (tool, registryId, values) =>
    ipcRenderer.invoke("mcp-registry-preview", tool, registryId, values),
  mcpPingTool: (tool) => ipcRenderer.invoke("mcp-ping-tool", tool),
  openPath: (filePath) => ipcRenderer.invoke("open-path", filePath),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  openPathAt: (req) => ipcRenderer.invoke("open-path-at", req),
  pathsExist: (paths) => ipcRenderer.invoke("paths-exist", paths),
  // File.path was removed in Electron 32; dropped OS files resolve here.
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  launchInTerminal: (tool, terminal, cwd, extraArgs) =>
    ipcRenderer.invoke("launch-in-terminal", tool, terminal, cwd, extraArgs),
  ptySpawn: (tool, cwd, extraArgs, shell, options) =>
    ipcRenderer.invoke("pty-spawn", tool, cwd, extraArgs, shell, options),
  sshClientStatus: ()                      => ipcRenderer.invoke("ssh-client-status"),
  pickSshKey: (defaultPath)                => ipcRenderer.invoke("pick-ssh-key", defaultPath),
  sshTestConnection: (remote)              => ipcRenderer.invoke("ssh-test-connection", remote),
  ptyAttach: (sessionId, opts)              => ipcRenderer.invoke("pty-attach", sessionId, opts),
  ptyGetOutputBuffer: (sessionId)           => ipcRenderer.invoke("pty-get-output-buffer", sessionId),
  ptyExportOutput: (sessionId, defaultName) => ipcRenderer.invoke("pty-export-output", sessionId, defaultName),
  ptySearchOutput: (sessionId, query, opts)  => ipcRenderer.invoke("pty-search-output", sessionId, query, opts),
  ptySearchOutputs: (sessionIds, query, opts) => ipcRenderer.invoke("pty-search-outputs", sessionIds, query, opts),
  ptyGetLogPath: (sessionId)                => ipcRenderer.invoke("pty-get-log-path", sessionId),
  pickFolder: (defaultPath)                 => ipcRenderer.invoke("pick-folder", defaultPath),
  pickFile: (defaultPath)                   => ipcRenderer.invoke("pick-file", defaultPath),
  clipboardReadText: ()                     => ipcRenderer.invoke("clipboard-read-text"),
  clipboardWriteText: (text)                => ipcRenderer.invoke("clipboard-write-text", text),
  ptyWrite:  (sessionId, data)          => ipcRenderer.send("pty-write",  sessionId, data),
  ptyResize: (sessionId, cols, rows)    => ipcRenderer.invoke("pty-resize", sessionId, cols, rows),
  ptyKill:   (sessionId)                => ipcRenderer.send("pty-kill",   sessionId),
  ptyCommandStates: (sessionIds)        => ipcRenderer.invoke("pty-command-states", sessionIds),
  /** Every session's output. Prefer onPtyDataFor when only one session matters. */
  onPtyData: (cb) => {
    const sub = (p) => cb(p);
    ptyDataAll.add(sub);
    syncPtyDataListener();
    return () => {
      ptyDataAll.delete(sub);
      syncPtyDataListener();
    };
  },
  /** Output of one session only — other sessions' chunks never cross the bridge. */
  onPtyDataFor: (sessionId, cb) => {
    const sub = (p) => cb(p);
    let subs = ptyDataBySession.get(sessionId);
    if (!subs) {
      subs = new Set();
      ptyDataBySession.set(sessionId, subs);
    }
    subs.add(sub);
    syncPtyDataListener();
    return () => {
      const current = ptyDataBySession.get(sessionId);
      if (current) {
        current.delete(sub);
        if (current.size === 0) ptyDataBySession.delete(sessionId);
      }
      syncPtyDataListener();
    };
  },
  onPtyExit: (cb) => {
    const handler = (_e, p) => cb(p);
    ipcRenderer.on("pty-exit", handler);
    return () => ipcRenderer.off("pty-exit", handler);
  },
  onPtyAgentSession: (cb) => {
    const handler = (_e, p) => cb(p);
    ipcRenderer.on("pty-agent-session", handler);
    return () => ipcRenderer.off("pty-agent-session", handler);
  },
  onPtyMeta: (cb) => {
    const handler = (_e, p) => cb(p);
    ipcRenderer.on("pty-meta", handler);
    return () => ipcRenderer.off("pty-meta", handler);
  },
  onOsResume: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("os-resume", handler);
    return () => ipcRenderer.off("os-resume", handler);
  },
  setDefaultModel: (tool, model) => ipcRenderer.invoke("set-default-model", tool, model),
  getEnvVars: () => ipcRenderer.invoke("get-env-vars"),
  wsGetTree: () => ipcRenderer.invoke("ws-get-tree"),
  wsWorkspaceCreate: (name, rootPath) => ipcRenderer.invoke("ws-workspace-create", name, rootPath),
  wsGroupCreate: (workspace, group) => ipcRenderer.invoke("ws-group-create", workspace, group),
  wsSessionCreate: (workspace, group, name, opts) =>
    ipcRenderer.invoke("ws-session-create", workspace, group, name, opts),
  wsSessionStop: (workspace, group, name) =>
    ipcRenderer.invoke("ws-session-stop", workspace, group, name),
  wsGroupLayoutGet: (workspaceId, groupId) =>
    ipcRenderer.invoke("ws-group-layout-get", workspaceId, groupId),
  wsGroupLayoutSave: (workspaceId, groupId, snapshot) =>
    ipcRenderer.invoke("ws-group-layout-save", workspaceId, groupId, snapshot),
  wsGroupLayoutSetActive: (workspaceId, groupId) =>
    ipcRenderer.invoke("ws-group-layout-set-active", workspaceId, groupId),
  profileGetTree: () => ipcRenderer.invoke("profile-get-tree"),
  profileGroupGetForest: () => ipcRenderer.invoke("profile-group-get-forest"),
  getOnboardingCompleted: () => ipcRenderer.invoke("get-onboarding-completed"),
  setOnboardingCompleted: () => ipcRenderer.invoke("set-onboarding-completed"),
  profileGroupCreate: (name) => ipcRenderer.invoke("profile-group-create", name),
  profileGroupUpdate: (idOrName, newName) =>
    ipcRenderer.invoke("profile-group-update", idOrName, newName),
  profileGroupDelete: (idOrName) => ipcRenderer.invoke("profile-group-delete", idOrName),
  profileGroupReorder: (orderedGroupIds) =>
    ipcRenderer.invoke("profile-group-reorder", orderedGroupIds),
  profileCreate: (name, input) => ipcRenderer.invoke("profile-create", name, input),
  profileUpdate: (profileId, patch) => ipcRenderer.invoke("profile-update", profileId, patch),
  profileSetSavedCommands: (profileId, savedCommands) =>
    ipcRenderer.invoke("profile-set-saved-commands", profileId, savedCommands),
  profileDelete: (profileId) => ipcRenderer.invoke("profile-delete", profileId),
  profileReorder: (groupIdOrName, orderedProfileIds) =>
    ipcRenderer.invoke("profile-reorder", groupIdOrName, orderedProfileIds),
  exportBackup: (localStorage) => ipcRenderer.invoke("export-backup", localStorage),
  importBackup: () => ipcRenderer.invoke("import-backup"),
  configSnapshotList: () => ipcRenderer.invoke("config-snapshot-list"),
  configSnapshotCreate: (label) => ipcRenderer.invoke("config-snapshot-create", label),
  configSnapshotRestore: (id) => ipcRenderer.invoke("config-snapshot-restore", id),
  configSnapshotDelete: (id) => ipcRenderer.invoke("config-snapshot-delete", id),
  configSnapshotDiff: (idA, idB) => ipcRenderer.invoke("config-snapshot-diff", idA, idB),
  configSnapshotExport: (id) => ipcRenderer.invoke("config-snapshot-export", id),
  configSnapshotImport: (label) => ipcRenderer.invoke("config-snapshot-import", label),
  relaunchApp: () => ipcRenderer.invoke("relaunch-app"),
  setSystemTrayEnabled: (enabled) => ipcRenderer.invoke("set-system-tray-enabled", enabled),
  getSystemTrayEnabled: () => ipcRenderer.invoke("get-system-tray-enabled"),
  setPtyBufferMaxChars: (chars) => ipcRenderer.invoke("set-pty-buffer-max-chars", chars),
  getPtyBufferMaxChars: () => ipcRenderer.invoke("get-pty-buffer-max-chars"),
  showPaneAgentNotification: (payload) => ipcRenderer.invoke("show-pane-agent-notification", payload),
  setTrayPaneAttention: (count) => ipcRenderer.invoke("set-tray-pane-attention", count),
  openChatWindow: () => ipcRenderer.invoke("open-chat-window"),
  notifySettingsChanged: () => ipcRenderer.invoke("notify-settings-changed"),
  toggleDevTools: () => ipcRenderer.invoke("toggle-devtools"),
  onTrayActivateProfile: (cb) => {
    const handler = (_e, profileId) => cb(profileId);
    ipcRenderer.on("tray-activate-profile", handler);
    return () => ipcRenderer.off("tray-activate-profile", handler);
  },
  onPaneAgentFocus: (cb) => {
    const handler = (_e, paneId) => cb(paneId);
    ipcRenderer.on("pane-agent-focus", handler);
    return () => ipcRenderer.off("pane-agent-focus", handler);
  },
  onProfileLayoutFlush: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("profile-layout-flush", handler);
    return () => ipcRenderer.off("profile-layout-flush", handler);
  },
  sendProfileLayoutFlushDone: () => ipcRenderer.send("profile-layout-flush-done"),
  paneViewSync: (views) => ipcRenderer.send("pane-view-sync", views),
  paneViewDragEnd: (req) => ipcRenderer.invoke("pane-view-drag-end", req),
  paneViewFocus: (paneId) => ipcRenderer.invoke("pane-view-focus", paneId),
  paneViewGetState: () => ipcRenderer.invoke("pane-view-get-state"),
  paneViewAction: (action) => ipcRenderer.send("pane-view-action", action),
  paneViewNotify: (viewId, text) => ipcRenderer.send("pane-view-notify", viewId, text),
  paneViewStoreGet: (key) => ipcRenderer.invoke("pane-view-store-get", key),
  paneViewStoreSave: (key, views) => ipcRenderer.invoke("pane-view-store-save", key, views),
  onPaneViewIntent: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("pane-view-intent", handler);
    return () => ipcRenderer.off("pane-view-intent", handler);
  },
  onPaneViewState: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("pane-view-state", handler);
    return () => ipcRenderer.off("pane-view-state", handler);
  },
  onPaneViewConfirmClose: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("pane-view-confirm-close", handler);
    return () => ipcRenderer.off("pane-view-confirm-close", handler);
  },
  onPaneViewNotice: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on("pane-view-notice", handler);
    return () => ipcRenderer.off("pane-view-notice", handler);
  },
  onPaneViewFocusPane: (cb) => {
    const handler = (_e, paneId) => cb(paneId);
    ipcRenderer.on("pane-view-focus-pane", handler);
    return () => ipcRenderer.off("pane-view-focus-pane", handler);
  },
  agentSessionUsage: (sessionId) => ipcRenderer.invoke("agent-session-usage", sessionId),
  usageGetProviders: () => ipcRenderer.invoke("usage-get-providers"),
  usageGetCredentialStatus: () => ipcRenderer.invoke("usage-get-credential-status"),
  usageSetCredential: (tool, fieldKey, value) =>
    ipcRenderer.invoke("usage-set-credential", tool, fieldKey, value),
  usageClearCredential: (tool) => ipcRenderer.invoke("usage-clear-credential", tool),
  usageTestCredential: (tool, fieldKey) => ipcRenderer.invoke("usage-test-credential", tool, fieldKey),
  usageFetchDashboard: (opts) => ipcRenderer.invoke("usage-fetch-dashboard", opts),
  usageGetBudget: () => ipcRenderer.invoke("usage-get-budget"),
  usageSetBudget: (partial) => ipcRenderer.invoke("usage-set-budget", partial),
  authReportSession: (report) => ipcRenderer.invoke("auth-report-session", report),
  authClearSession: () => ipcRenderer.invoke("auth-clear-session"),
  authGetState: (configured) => ipcRenderer.invoke("auth-get-state", configured),
  authGetIdToken: () => ipcRenderer.invoke("auth-get-id-token"),
  authNotifyTokenRefreshFailed: () => ipcRenderer.invoke("auth-notify-token-refresh-failed"),
  authOpenGoogleWindow: () => ipcRenderer.invoke("auth-open-google-window"),
  authFinishGoogleWindow: (result) => ipcRenderer.invoke("auth-finish-google-window", result),
  onAuthStateChanged: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on("auth-state-changed", handler);
    return () => ipcRenderer.off("auth-state-changed", handler);
  },
  onAuthRefreshTokenRequest: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("auth-refresh-token-request", handler);
    return () => ipcRenderer.off("auth-refresh-token-request", handler);
  },
  onAuthOAuthNavigated: (cb) => {
    const handler = (_e, url) => cb(url);
    ipcRenderer.on("auth-oauth-navigated", handler);
    return () => ipcRenderer.off("auth-oauth-navigated", handler);
  },
  syncExportLocal: () => ipcRenderer.invoke("sync-export-local"),
  syncApplyBundle: (bundle, options) => ipcRenderer.invoke("sync-apply-bundle", bundle, options),
  syncGetMeta: () => ipcRenderer.invoke("sync-get-meta"),
  syncSetMeta: (partial) => ipcRenderer.invoke("sync-set-meta", partial),
  syncPullRemote: () => ipcRenderer.invoke("sync-pull-remote"),
  syncPushRemote: (payload) => ipcRenderer.invoke("sync-push-remote", payload),
  onSyncDataApplied: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("sync-data-applied", handler);
    return () => ipcRenderer.off("sync-data-applied", handler);
  },
  onSettingsChanged: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("settings-changed", handler);
    return () => ipcRenderer.off("settings-changed", handler);
  },
  tasksList: () => ipcRenderer.invoke("tasks-list"),
  tasksSave: (input) => ipcRenderer.invoke("tasks-save", input),
  tasksDelete: (id) => ipcRenderer.invoke("tasks-delete", id),
  tasksOpenDir: () => ipcRenderer.invoke("tasks-open-dir"),
  tasksRunsList: (taskId) => ipcRenderer.invoke("tasks-runs-list", taskId),
  tasksRunsLatest: () => ipcRenderer.invoke("tasks-runs-latest"),
  tasksRunOutput: (taskId, runId) => ipcRenderer.invoke("tasks-run-output", taskId, runId),
  tasksRunDelete: (taskId, runId) => ipcRenderer.invoke("tasks-run-delete", taskId, runId),
  tasksRunsClear: (taskId) => ipcRenderer.invoke("tasks-runs-clear", taskId),
  portsList: (fresh) => ipcRenderer.invoke("ports-list", fresh),
  portsKill: (request) => ipcRenderer.invoke("ports-kill", request),
  hostProcesses: () => ipcRenderer.invoke("host-processes"),
  hostProcessKill: (request, force) => ipcRenderer.invoke("host-process-kill", request, force),
  portsAnalyzeEnv: (locale) => ipcRenderer.invoke("ports-analyze-env", locale),
  portsHostStats: () => ipcRenderer.invoke("ports-host-stats"),
  wslListDistros: () => ipcRenderer.invoke("wsl-list-distros"),
  wslDistroIp: (distro) => ipcRenderer.invoke("wsl-distro-ip", distro),
  wslTerminate: (distro) => ipcRenderer.invoke("wsl-terminate", distro),
  wslOpenShell: (distro) => ipcRenderer.invoke("wsl-open-shell", distro),
  gitCwdInfo: (cwd) => ipcRenderer.invoke("git-cwd-info", cwd),
  gitWorktreeAdd: (req) => ipcRenderer.invoke("git-worktree-add", req),
  agentWorktreeFolder: (req) => ipcRenderer.invoke("agent-worktree-folder", req),
  conversationsList: (opts) => ipcRenderer.invoke("conversations-list", opts),
  conversationsRead: (provider, sessionId) => ipcRenderer.invoke("conversations-read", provider, sessionId),
  conversationsLastAssistant: (provider, sessionId) =>
    ipcRenderer.invoke("conversations-last-assistant", provider, sessionId),
  conversationsSearch: (query) => ipcRenderer.invoke("conversations-search", query),
  weekSheetGet: (groupId) => ipcRenderer.invoke("week-sheet-get", groupId),
  gitChangeReviewEnsure: (req) => ipcRenderer.invoke("git-change-review-ensure", req),
  gitChangeReviewList: (req) => ipcRenderer.invoke("git-change-review-list", req),
  gitChangeReviewDiff: (req) => ipcRenderer.invoke("git-change-review-diff", req),
  gitChangeReviewRevert: (req) => ipcRenderer.invoke("git-change-review-revert", req),
  gitChangeReviewReset: (req) => ipcRenderer.invoke("git-change-review-reset", req),
  gitShipCommit: (req) => ipcRenderer.invoke("git-ship-commit", req),
  gitShipPush: (req) => ipcRenderer.invoke("git-ship-push", req),
  gitShipPr: (req) => ipcRenderer.invoke("git-ship-pr", req),
  // Channel names mirror REMOTE_IPC in src/shared/remote-protocol.ts.
  remoteAccessGetState: () => ipcRenderer.invoke("remote-access-get-state"),
  remoteAccessSetEnabled: (enabled) => ipcRenderer.invoke("remote-access-set-enabled", enabled),
  remoteAccessSetBaseUrl: (baseUrl) => ipcRenderer.invoke("remote-access-set-base-url", baseUrl),
  remoteAccessSetLanEnabled: (enabled) =>
    ipcRenderer.invoke("remote-access-set-lan-enabled", enabled),
  remoteAccessCreatePairing: (via) => ipcRenderer.invoke("remote-access-create-pairing", via),
  remoteAccessCancelPairing: () => ipcRenderer.invoke("remote-access-cancel-pairing"),
  remoteAccessConfirmPairing: (code) => ipcRenderer.invoke("remote-access-confirm-pairing", code),
  remoteAccessRevokeDevice: (deviceId) =>
    ipcRenderer.invoke("remote-access-revoke-device", deviceId),
  remoteAccessDisconnectDevice: (deviceId) =>
    ipcRenderer.invoke("remote-access-disconnect-device", deviceId),
  remoteAccessAllowDevice: (deviceId) =>
    ipcRenderer.invoke("remote-access-allow-device", deviceId),
  remoteAccessResetIdentity: () => ipcRenderer.invoke("remote-access-reset-identity"),
  onRemoteAccessState: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on("remote-access-state", handler);
    return () => ipcRenderer.off("remote-access-state", handler);
  },
  remoteTerminalsSync: (terminals) => ipcRenderer.send("remote-terminals-sync", terminals),
  remoteLaunchOptionsSync: (profiles) => ipcRenderer.send("remote-launch-options-sync", profiles),
  onRemoteCreateTerminal: (cb) => {
    const handler = (_e, request) => cb(request);
    ipcRenderer.on("remote-create-terminal", handler);
    return () => ipcRenderer.off("remote-create-terminal", handler);
  },
  remoteCreateTerminalConfirm: (requestId) =>
    ipcRenderer.invoke("remote-create-terminal-confirm", requestId),
  remoteCreateTerminalResult: (reply) => ipcRenderer.send("remote-create-terminal-result", reply),
  onRemoteCloseTerminal: (cb) => {
    const handler = (_event, request) => cb(request);
    ipcRenderer.on("remote-close-terminal", handler);
    return () => ipcRenderer.off("remote-close-terminal", handler);
  },
  remoteCloseTerminalConfirm: (requestId) =>
    ipcRenderer.invoke("remote-close-terminal-confirm", requestId),
  remoteCloseTerminalResult: (reply) => ipcRenderer.send("remote-close-terminal-result", reply),
});
