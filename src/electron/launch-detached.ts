import { spawn } from "node:child_process";

/**
 * Start a program that outlives the app. Resolves false when it cannot be started:
 * a missing program is reported by an `error` event, not by `spawn` throwing.
 */
export function launchDetached(command: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
    child.on("error", () => {
      resolve(false);
    });
  });
}

/** Start the first program that exists. Returns its name, or null when none could be started. */
export async function launchFirst(
  candidates: readonly (readonly [string, ...string[]])[],
): Promise<string | null> {
  for (const [command, ...args] of candidates) {
    if (await launchDetached(command, args)) return command;
  }
  return null;
}
