/**
 * The folder Claude is in, when that folder is a linked worktree of the pane's
 * repo. The session id picks the transcript (one file per conversation), so
 * two panes in the same checkout cannot see each other's worktree.
 */
import { open } from "node:fs/promises";
import { platform } from "node:os";
import { isValidAgentSessionId } from "../shared/agent-session-resume.js";
import { isRemoteCwd } from "../shared/git-change-review.js";
import { confirmedWorktreeDisplay, lastCwdInTranscript } from "../shared/open-folder-targets.js";
import { findNewestSessionTranscript } from "./wsl-claude-session.js";

const TAIL_BYTES = 512 * 1024;

export type WorktreeProbe = {
  toplevel: string;
  mainRoot: string;
  isLinkedWorktree: boolean;
};

/** Read the end of a transcript. Drops a torn first line when the file is longer than `maxBytes`. */
export async function readTranscriptTail(path: string, maxBytes = TAIL_BYTES): Promise<string> {
  const fh = await open(path, "r");
  try {
    const size = (await fh.stat()).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    if (buf.length === 0) return "";
    await fh.read(buf, 0, buf.length, start);
    let text = buf.toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
    return text;
  } finally {
    await fh.close();
  }
}

export async function lookupAgentWorktreeFolder(
  input: {
    cwd: string;
    agentSessionId: string;
    projectsDir: string;
    distro: string | null;
  },
  probe: (cwd: string, distro: string | null) => Promise<WorktreeProbe | null>,
): Promise<string | null> {
  if (!isValidAgentSessionId(input.agentSessionId)) return null;
  if (isRemoteCwd(input.cwd)) return null;
  const found = await findNewestSessionTranscript(input.projectsDir, input.agentSessionId);
  if (found.state !== "found") return null;
  let text: string;
  try {
    text = await readTranscriptTail(found.path);
  } catch {
    return null;
  }
  const agentCwd = lastCwdInTranscript(text);
  if (!agentCwd) return null;
  const [pane, agent] = await Promise.all([
    probe(input.cwd, input.distro),
    probe(agentCwd, input.distro),
  ]);
  if (!pane || !agent) return null;
  return confirmedWorktreeDisplay({
    paneMainRoot: pane.mainRoot,
    agentToplevel: agent.toplevel,
    agentMainRoot: agent.mainRoot,
    agentIsLinked: agent.isLinkedWorktree,
    distro: input.distro,
    hostPlatform: platform(),
  });
}
