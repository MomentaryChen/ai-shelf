import { openDatabase } from "../database/db.js";
import { WorkspaceRepository } from "../database/repositories/workspace-repository.js";
import { GroupRepository } from "../database/repositories/group-repository.js";
import { SessionRepository } from "../database/repositories/session-repository.js";
import { CommandHistoryRepository } from "../database/repositories/command-history-repository.js";
import { GroupLayoutRepository } from "../database/repositories/group-layout-repository.js";
import { EventBus } from "../runtime/event-bus.js";
import { ProcessRegistry } from "../runtime/process-registry.js";
import { OutputBuffer } from "../runtime/output-buffer.js";
import { PtyRuntime } from "../runtime/pty-runtime.js";
import { SessionRuntime } from "../runtime/session-runtime.js";
import { WorkspaceRuntime } from "../runtime/workspace-runtime.js";
import { WorkspaceService } from "../services/workspace-service.js";
import { GroupService } from "../services/group-service.js";
import { SessionService } from "../services/session-service.js";
import { ExecService } from "../services/exec-service.js";
import { GroupLayoutService } from "../services/group-layout-service.js";
import { ProfileService } from "../services/profile-service.js";
import { ProfileGroupService } from "../services/profile-group-service.js";
import { LegacyProfileCopies } from "../services/legacy-profile-copies.js";
import { loadConfig } from "../config/loader.js";
import { createLogger, type Logger } from "../shared/logger.js";

export interface AppContext {
  config: ReturnType<typeof loadConfig>;
  logger: Logger;
  eventBus: EventBus;
  ptyRuntime: PtyRuntime;
  sessionRuntime: SessionRuntime;
  workspaceService: WorkspaceService;
  groupService: GroupService;
  sessionService: SessionService;
  groupLayoutService: GroupLayoutService;
  profileService: ProfileService;
  profileGroupService: ProfileGroupService;
  execService: ExecService;
  /** Close the database only; PTYs started by this process keep running. */
  close: () => void;
  /**
   * Kill PTYs started by this process, mark their sessions stopped, then close the
   * database. Idempotent; used by the CLI/TUI when the process is about to exit.
   */
  shutdown: () => void;
}

export function bootstrap(): AppContext {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const db = openDatabase();

  const workspaces = new WorkspaceRepository(db);
  const groups = new GroupRepository(db);
  const sessions = new SessionRepository(db);
  const commandHistory = new CommandHistoryRepository(db);
  const groupLayouts = new GroupLayoutRepository(db);
  const legacyCopies = new LegacyProfileCopies(db);

  const eventBus = new EventBus();
  const processRegistry = new ProcessRegistry();
  const outputBuffer = new OutputBuffer();
  const ptyRuntime = new PtyRuntime(outputBuffer);
  const sessionRuntime = new SessionRuntime(
    processRegistry,
    ptyRuntime,
    eventBus,
    sessions,
    undefined,
    (groupId) => groupLayouts.findByGroupId(groupId)?.remote ?? null,
  );
  const workspaceRuntime = new WorkspaceRuntime();

  const workspaceService = new WorkspaceService(
    workspaces,
    eventBus,
    workspaceRuntime,
    legacyCopies,
  );
  const groupService = new GroupService(workspaces, groups, eventBus, legacyCopies);
  const sessionService = new SessionService(
    workspaces,
    groups,
    sessions,
    eventBus,
    sessionRuntime,
    config.defaultShell,
  );
  const groupLayoutService = new GroupLayoutService(workspaces, groups, groupLayouts);
  const profileService = new ProfileService(
    workspaces,
    groups,
    groupLayouts,
    eventBus,
    legacyCopies,
  );
  const profileGroupService = new ProfileGroupService(
    workspaces,
    groupLayouts,
    eventBus,
    legacyCopies,
  );
  const execService = new ExecService(sessionService, sessionRuntime, commandHistory);

  eventBus.onAll((event) => {
    logger.debug({ event: event.type }, "domain event");
  });

  logger.info("ai-shelf runtime initialized");

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    db.close();
  };
  const shutdown = (): void => {
    if (closed) return;
    try {
      sessionRuntime.stopAllOwned();
    } finally {
      close();
    }
  };

  return {
    config,
    logger,
    eventBus,
    ptyRuntime,
    sessionRuntime,
    workspaceService,
    groupService,
    sessionService,
    groupLayoutService,
    profileService,
    profileGroupService,
    execService,
    close,
    shutdown,
  };
}
