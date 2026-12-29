import type { SettingsCategoryId } from "./components/ChatSettingsPanel";

/**
 * Lets the title bar open the terminal settings on a given category. The
 * terminal view registers how to show the panel; the panel, while mounted,
 * registers how to switch category. A category asked for before the panel
 * exists waits here until it mounts.
 */
let show: (() => void) | null = null;
let select: ((category: SettingsCategoryId) => void) | null = null;
let pending: SettingsCategoryId | null = null;

export function registerSettingsOpener(fn: (() => void) | null): void {
  show = fn;
}

export function registerSettingsCategorySelector(
  fn: ((category: SettingsCategoryId) => void) | null,
): void {
  select = fn;
}

export function takePendingSettingsCategory(): SettingsCategoryId | null {
  const category = pending;
  pending = null;
  return category;
}

export function openSettings(category: SettingsCategoryId): void {
  if (select) select(category);
  else pending = category;
  show?.();
}
