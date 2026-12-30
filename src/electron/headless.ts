/**
 * Headless mode for E2E runs (`AISHELF_HEADLESS=1`): windows are created and
 * rendered but never shown, and desktop notifications are skipped, so tests don't
 * pop up or steal focus. Electron has no real headless mode; Linux without a
 * display still needs xvfb.
 */
export function isHeadless(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AISHELF_HEADLESS === "1";
}
