/**
 * Strings for the phone page. Kept local on purpose: the desktop message table
 * is far larger than this whole bundle should be.
 */
export type Locale = "en" | "zh";

export interface Messages {
  appName: string;
  loading: string;
  pairing: string;

  pairTitle: string;
  pairIntro: string;
  pairSteps: readonly [string, string, string];
  pairErrorInvalidCode: string;
  pairErrorRateLimited: string;
  pairErrorDisabled: string;
  pairErrorBadRequest: string;
  pairErrorNetwork: string;
  pairRevoked: string;
  pairSignedOut: string;

  unreachableTitle: string;
  unreachableBody: string;
  retry: string;

  outdatedTitle: string;
  outdatedBody: string;
  reload: string;

  statusConnected: string;
  statusConnecting: string;
  statusReconnecting: string;
  statusOffline: string;

  listTitle: string;
  listEmptyTitle: string;
  listEmptyBody: string;
  listWaiting: (count: number) => string;
  listNoneWaiting: string;
  shelfCount: (count: number) => string;
  shelfEmpty: string;
  previewNone: string;
  exitCodeShort: (code: number) => string;
  pairedAs: (name: string) => string;
  signOut: string;
  signOutConfirm: string;

  stateWaiting: string;
  stateRunning: string;
  stateStalled: string;
  stateIdle: string;
  stateExited: string;

  back: string;
  prevTerminal: string;
  nextTerminal: string;
  shelfPosition: (index: number, count: number) => string;
  fitToPhone: string;
  restoreSize: string;
  loadingTerminal: string;
  processExited: (code: number | null) => string;
  terminalGone: string;
  terminalPaused: string;
  jumpToLatest: string;
  paste: string;
  keyboard: string;
  keyBar: string;
  keysExpand: string;
  keysCollapse: string;
}

const en: Messages = {
  appName: "AI Shelf Remote",
  loading: "Connecting…",
  pairing: "Pairing this device…",

  pairTitle: "Pair this phone",
  pairIntro: "This phone is not paired with a computer yet.",
  pairSteps: [
    "Open AI Shelf on your computer.",
    "Go to Settings → Remote access and choose Add device.",
    "Scan the QR code with this phone.",
  ],
  pairErrorInvalidCode:
    "That pairing code has expired or was already used. Create a new one on the computer and scan it again.",
  pairErrorRateLimited: "Too many attempts. Wait a minute, then scan a new code.",
  pairErrorDisabled: "Remote access is turned off on the computer.",
  pairErrorBadRequest: "Pairing failed. Create a new code on the computer and scan it again.",
  pairErrorNetwork:
    "Could not reach the computer. Check that it is on and that this phone can reach it (same VPN or network), then scan a new code.",
  pairRevoked: "This device was removed on the computer. Pair it again to continue.",
  pairSignedOut: "This device is signed out.",

  unreachableTitle: "Can't reach your computer",
  unreachableBody:
    "Check that the computer is on, AI Shelf is running and this phone can reach it (same VPN or network).",
  retry: "Try again",

  outdatedTitle: "Reload needed",
  outdatedBody: "AI Shelf was updated on the computer. Reload this page to keep going.",
  reload: "Reload",

  statusConnected: "Connected",
  statusConnecting: "Connecting…",
  statusReconnecting: "Reconnecting…",
  statusOffline: "Offline",

  listTitle: "Terminals",
  listEmptyTitle: "No open terminals",
  listEmptyBody: "Open a terminal in AI Shelf on your computer and it shows up here.",
  listWaiting: (count) =>
    count === 1 ? "1 terminal needs your input" : `${count} terminals need your input`,
  listNoneWaiting: "No terminal is waiting for you",
  shelfCount: (count) => (count === 1 ? "1 terminal" : `${count} terminals`),
  shelfEmpty: "Nothing on this shelf yet",
  previewNone: "No preview yet",
  exitCodeShort: (code) => `code ${code}`,
  pairedAs: (name) => `Paired as ${name}`,
  signOut: "Sign out this device",
  signOutConfirm: "Tap again to sign out",

  stateWaiting: "Needs input",
  stateRunning: "Running",
  stateStalled: "Stalled",
  stateIdle: "Idle",
  stateExited: "Exited",

  back: "Back to terminals",
  prevTerminal: "Previous terminal on this shelf",
  nextTerminal: "Next terminal on this shelf",
  shelfPosition: (index, count) => `Terminal ${index} of ${count} on this shelf`,
  fitToPhone: "Fit to phone",
  restoreSize: "Desktop size",
  loadingTerminal: "Loading terminal…",
  processExited: (code) => (code === null ? "Process exited" : `Process exited (code ${code})`),
  terminalGone: "This terminal was closed on the computer.",
  terminalPaused: "Not connected. Input is paused.",
  jumpToLatest: "Jump to latest output",
  paste: "Paste",
  keyboard: "Keyboard",
  keyBar: "Terminal keys",
  keysExpand: "Show keys in two rows",
  keysCollapse: "Show keys in one row",
};

const zh: Messages = {
  appName: "AI Shelf 遠端",
  loading: "連線中…",
  pairing: "正在配對這台裝置…",

  pairTitle: "配對這支手機",
  pairIntro: "這支手機尚未與電腦配對。",
  pairSteps: [
    "在電腦上開啟 AI Shelf。",
    "前往「設定 → 遠端存取」，選擇「新增裝置」。",
    "用這支手機掃描 QR Code。",
  ],
  pairErrorInvalidCode: "這組配對碼已過期或已使用過。請在電腦上重新產生，再掃描一次。",
  pairErrorRateLimited: "嘗試次數過多。請等一分鐘後，再掃描新的配對碼。",
  pairErrorDisabled: "電腦上的遠端存取已關閉。",
  pairErrorBadRequest: "配對失敗。請在電腦上重新產生配對碼，再掃描一次。",
  pairErrorNetwork:
    "無法連上電腦。請確認電腦已開機，且這支手機連得到它（同一個 VPN 或網路），再掃描新的配對碼。",
  pairRevoked: "這台裝置已在電腦上被移除。請重新配對。",
  pairSignedOut: "這台裝置已登出。",

  unreachableTitle: "無法連上電腦",
  unreachableBody: "請確認電腦已開機、AI Shelf 正在執行，且這支手機連得到它（同一個 VPN 或網路）。",
  retry: "再試一次",

  outdatedTitle: "需要重新載入",
  outdatedBody: "電腦上的 AI Shelf 已更新。請重新載入此頁面以繼續使用。",
  reload: "重新載入",

  statusConnected: "已連線",
  statusConnecting: "連線中…",
  statusReconnecting: "重新連線中…",
  statusOffline: "離線",

  listTitle: "終端機",
  listEmptyTitle: "沒有開啟的終端機",
  listEmptyBody: "在電腦的 AI Shelf 開啟終端機後，就會顯示在這裡。",
  listWaiting: (count) => `${count} 個終端機正在等你輸入`,
  listNoneWaiting: "現在沒有終端機在等你",
  shelfCount: (count) => `${count} 個`,
  shelfEmpty: "這一層還是空的",
  previewNone: "還沒有預覽畫面",
  exitCodeShort: (code) => `代碼 ${code}`,
  pairedAs: (name) => `已配對：${name}`,
  signOut: "登出這台裝置",
  signOutConfirm: "再點一次以登出",

  stateWaiting: "等待輸入",
  stateRunning: "執行中",
  stateStalled: "停滯",
  stateIdle: "閒置",
  stateExited: "已結束",

  back: "返回終端機列表",
  prevTerminal: "同一層的上一個終端機",
  nextTerminal: "同一層的下一個終端機",
  shelfPosition: (index, count) => `這一層第 ${index} 個，共 ${count} 個`,
  fitToPhone: "符合手機",
  restoreSize: "桌面尺寸",
  loadingTerminal: "正在載入終端機…",
  processExited: (code) => (code === null ? "程序已結束" : `程序已結束（代碼 ${code}）`),
  terminalGone: "這個終端機已在電腦上關閉。",
  terminalPaused: "尚未連線，暫停輸入。",
  jumpToLatest: "跳到最新輸出",
  paste: "貼上",
  keyboard: "鍵盤",
  keyBar: "終端機按鍵",
  keysExpand: "按鍵列展開成兩排",
  keysCollapse: "按鍵列收成一排",
};

const MESSAGES: Record<Locale, Messages> = { en, zh };

/** First supported language in the browser's preference list; English otherwise. */
export function pickLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const tag = language.toLowerCase();
    if (tag === "zh" || tag.startsWith("zh-")) return "zh";
    if (tag === "en" || tag.startsWith("en-")) return "en";
  }
  return "en";
}

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale];
}

/** BCP 47 tag for `<html lang>`, so the browser picks Traditional Chinese glyphs. */
export function htmlLang(locale: Locale): string {
  return locale === "zh" ? "zh-Hant" : "en";
}
