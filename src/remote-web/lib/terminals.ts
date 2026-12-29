import type { RemoteTerminalState } from "../../shared/remote-protocol.js";

export interface TerminalGroup {
  profileKey: string;
  profileName: string;
  accentColor: string | null;
  terminals: RemoteTerminalState[];
}

/**
 * Group terminals by profile, keeping the order the desktop sent them in so
 * rows do not jump around between list updates.
 */
export function groupTerminals(terminals: readonly RemoteTerminalState[]): TerminalGroup[] {
  const groups = new Map<string, TerminalGroup>();
  for (const terminal of terminals) {
    // Two profiles can share a name; the key tells them apart.
    const key = terminal.profileKey || terminal.profileName;
    let group = groups.get(key);
    if (!group) {
      group = {
        profileKey: key,
        profileName: terminal.profileName,
        accentColor: terminal.accentColor,
        terminals: [],
      };
      groups.set(key, group);
    }
    group.terminals.push(terminal);
  }
  return [...groups.values()];
}

/** What the status dot shows. `exited` wins over whatever the agent last reported. */
export type TerminalStatusKind = "exited" | "waiting" | "running" | "stalled" | "idle";

export function terminalStatusKind(terminal: RemoteTerminalState): TerminalStatusKind {
  if (!terminal.alive) return "exited";
  switch (terminal.agentStatus) {
    case "waiting_input":
      return "waiting";
    case "running":
      return "running";
    case "stalled":
      return "stalled";
    case "idle":
      return "idle";
    default:
      // No agent in the pane: fall back to the shell's own command state.
      return terminal.commandRunning ? "running" : "idle";
  }
}

export function countWaiting(terminals: readonly RemoteTerminalState[]): number {
  let count = 0;
  for (const terminal of terminals) {
    if (terminalStatusKind(terminal) === "waiting") count += 1;
  }
  return count;
}

/**
 * Shorten a working directory to its last segments for a narrow row:
 * `C:\Users\me\projects\app\src` → `…\app\src`. Keeps the path's own separator.
 */
export function shortenCwd(cwd: string, keepSegments = 2): string {
  const trimmed = cwd.trim();
  if (!trimmed) return "";
  const separator = trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
  const parts = trimmed.split(/[\\/]+/).filter((part) => part.length > 0);
  if (parts.length === 0) return trimmed;
  const keep = Math.max(1, Math.floor(keepSegments));
  // Drive root or a short path reads fine as it is.
  if (parts.length <= keep) return trimmed;
  return `…${separator}${parts.slice(-keep).join(separator)}`;
}
