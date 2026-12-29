import { _electron as electron } from "@playwright/test";
import type { ElectronApplication } from "@playwright/test";
import { join, dirname } from "node:path";
import { fileURLToPath } from "url";
import {
  docsElectronEnv,
  docsElectronUserDataDir,
  resetDocsDemoUserData,
} from "./docs-demo-workspace.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
/** App root so Electron reads this repo's package.json (`app.getVersion()`). */
const APP_ROOT = join(__dirname, "../../..");

/**
 * The app opens on the display under the mouse, and mixed-DPI setups then change its
 * CSS size (1200 → 1000), which switches the title bar to its narrow layout.
 */
const WINDOW_SIZE = { width: 1200, height: 752 };

export async function launchDocsElectron(): Promise<ElectronApplication> {
  const appDataDir = resetDocsDemoUserData();
  const app = await electron.launch({
    cwd: APP_ROOT,
    args: [APP_ROOT, `--user-data-dir=${docsElectronUserDataDir(appDataDir)}`],
    env: docsElectronEnv(appDataDir),
  });
  await app.firstWindow();
  await app.evaluate(({ BrowserWindow, screen }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    // Move first: the size is rescaled when the window changes to a display with another DPI.
    const { x, y } = screen.getPrimaryDisplay().workArea;
    win.setPosition(x, y);
    win.setContentSize(size.width, size.height);
  }, WINDOW_SIZE);
  return app;
}
