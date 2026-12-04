import { useEffect, useState } from "react";

/** How often a visible pane re-reads the session transcript for a worktree. */
const REFRESH_INTERVAL_MS = 15_000;

/**
 * Windows path of the linked worktree this Claude session is in, or null.
 * Panes without a session id never ask — picking the newest transcript in a
 * shared folder would open another pane's worktree.
 */
export function useAgentWorktreeFolder(input: {
  cwd: string;
  agentSessionId: string | undefined;
  shell: string | null;
  enabled: boolean;
}): string | null {
  const { cwd, agentSessionId, shell, enabled } = input;
  const [path, setPath] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !cwd || !agentSessionId || !window.api?.agentWorktreeFolder) {
      setPath(null);
      return;
    }
    let cancelled = false;
    const load = () => {
      void window.api
        .agentWorktreeFolder({ cwd, agentSessionId, shell })
        .then((result) => {
          if (!cancelled) setPath(result.path);
        })
        .catch(() => {
          if (!cancelled) setPath(null);
        });
    };
    load();
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, REFRESH_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [enabled, cwd, agentSessionId, shell]);

  return path;
}
