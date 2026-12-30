/** The AI environment report lives outside the tab, so switching tools keeps it (and a running one). */

export type EnvReportError = "unavailable" | "no-claude" | "timeout" | "already-running" | "failed";

export type EnvReportState = {
  running: boolean;
  report: string | null;
  error: EnvReportError | null;
};

let state: EnvReportState = { running: false, report: null, error: null };
const listeners = new Set<() => void>();

function update(next: Partial<EnvReportState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function subscribeEnvReport(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getEnvReport(): EnvReportState {
  return state;
}

/** A failed run keeps the previous report. */
export async function runEnvReport(locale: "en" | "zh"): Promise<void> {
  if (state.running) return;
  if (!window.api?.portsAnalyzeEnv) {
    update({ error: "unavailable" });
    return;
  }
  update({ running: true, error: null });
  try {
    const result = await window.api.portsAnalyzeEnv(locale);
    if (result.ok) update({ report: result.report });
    else update({ error: result.code ?? "failed" });
  } catch {
    update({ error: "failed" });
  } finally {
    update({ running: false });
  }
}
