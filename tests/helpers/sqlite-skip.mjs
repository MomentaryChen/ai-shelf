import { createRequire } from "node:module";

/**
 * Why database tests cannot run here, or false when they can. `pnpm install` builds
 * better-sqlite3 for Electron, which plain Node cannot load, so they are skipped in a normal
 * checkout. CI installs the Node build and never skips.
 */
export function sqliteSkipReason() {
  if (process.env.CI) return false;
  try {
    const require = createRequire(new URL("../../packages/cli/package.json", import.meta.url));
    const Sqlite = require("better-sqlite3");
    new Sqlite(":memory:").close();
    return false;
  } catch (err) {
    if (err.code !== "ERR_DLOPEN_FAILED") throw err;
    return "better-sqlite3 is built for Electron, not for this Node";
  }
}
