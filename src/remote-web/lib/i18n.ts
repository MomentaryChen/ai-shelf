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
  pairErrorInvalidLink: string;
  pairErrorExpired: string;
  pairErrorRejected: string;
  pairErrorRateLimited: string;
  pairErrorBusy: string;
  pairErrorWrongDesktop: string;
  pairErrorDisabled: string;
  pairErrorStorage: string;
  pairErrorFailed: string;
  pairErrorNetwork: string;
  pairRevoked: string;
  pairSignedOut: string;
  pairUnpairedHere: string;

  pairCodeTitle: string;
  pairCodeLead: string;
  pairCodeLabel: string;
  /** For screen readers: the digits one by one. */
  pairCodeSpoken: (code: string) => string;
  pairCodeWaiting: string;
  pairCodeHint: string;
  pairCodeName: (name: string) => string;
  pairCancel: string;

  replaceTitle: string;
  replaceBody: string;
  replaceHint: string;
  replaceKeep: string;
  replaceConfirm: string;

  keyMissingTitle: string;
  keyMissingBody: string;
  cookieRejectedTitle: string;
  cookieRejectedBody: string;
  insecureTitle: string;
  insecureBody: string;
  pairAgain: string;
  unpair: string;
  unpairConfirm: string;
  insecureContextNote: string;
  inputNotSent: string;
  dismiss: string;

  unreachableTitle: string;
  unreachableBody: string;
  retry: string;

  crashedTitle: string;
  crashedBody: string;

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
  shelfEmpty: string;
  /** Under a profile heading that has no terminal. */
  profileEmpty: string;
  workspaceSwitcher: string;
  workspaceAll: string;
  /** Terminals whose window named no workspace. */
  workspaceUnnamed: string;
  /** For screen readers, on a switcher entry with terminals waiting. */
  workspaceWaiting: (count: number) => string;
  workspaceEmptyTitle: (name: string) => string;
  workspaceEmptyBody: string;
  waitingElsewhere: (count: number) => string;
  exitCodeShort: (code: number) => string;
  pairedAs: (name: string) => string;
  themeLabel: string;
  settings: string;
  settingsPairing: string;
  themeWarm: string;
  themeClassicDark: string;
  themeClassicLight: string;
  themeSystem: string;

  stateWaiting: string;
  stateRunning: string;
  stateStalled: string;
  stateIdle: string;
  stateExited: string;

  back: string;
  terminalPosition: (index: number, count: number) => string;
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

  newTerminal: string;
  newTerminalIn: (profile: string) => string;
  newTerminalPickProfile: string;
  newTerminalPickLauncher: string;
  newTerminalDefault: string;
  newTerminalNoChoices: string;
  newTerminalStarting: (launcher: string, profile: string) => string;
  newTerminalOpening: string;
  newTerminalOtherProfile: string;
  newTerminalPickAgain: string;
  close: string;
  newTerminalErrUnavailable: string;
  newTerminalErrDesktopBusy: string;
  newTerminalErrInFlight: string;
  newTerminalErrRateLimited: string;
  newTerminalErrTooMany: string;
  newTerminalErrProfileFull: string;
  newTerminalErrUnknown: string;
  newTerminalErrStale: string;
  newTerminalErrFailed: string;
  newTerminalErrTimeout: string;
  newTerminalErrOffline: string;

  cancel: string;
  closeTerminal: string;
  closeTerminalNamed: (name: string) => string;
  closeTitle: (name: string) => string;
  closeFailedTitle: (name: string) => string;
  closeWarnRunning: string;
  closeWarnWaiting: string;
  closeWarnQuiet: string;
  closeWarnExited: string;
  closeReopenHint: string;
  closeSending: string;
  closeErrUnknown: string;
  closeErrStale: string;
  closeErrInFlight: string;
  closeErrRateLimited: string;
  closeErrUnavailable: string;
  closeErrDesktopBusy: string;
  closeErrFailed: string;
  closeErrTimeout: string;
  closeErrOffline: string;
}

const en: Messages = {
  appName: "AI Shelf Remote",
  loading: "Connecting…",
  pairing: "Pairing this phone…",

  pairTitle: "Pair this phone",
  pairIntro: "This phone is not paired with a computer yet.",
  pairSteps: [
    "Open AI Shelf on your computer.",
    "Go to Settings → Remote access and choose Add device.",
    "Scan the QR code with this phone.",
  ],
  pairErrorInvalidLink: "That pairing link is incomplete. Scan the QR code on the computer again.",
  pairErrorExpired:
    "That QR code has expired or was already used. Make a new one on the computer and scan it again.",
  pairErrorRejected:
    "Pairing was cancelled on the computer, or the wrong code was typed three times. Make a new QR code and try again.",
  pairErrorRateLimited: "Too many attempts. Wait a few minutes, then scan a new QR code.",
  pairErrorBusy:
    "Another device is already pairing with that QR code. Make a new one on the computer and scan it with this phone.",
  pairErrorWrongDesktop:
    "The computer that answered is not the one whose QR code you scanned, so nothing was saved. Check which network this phone is on, then scan a new QR code.",
  pairErrorDisabled: "Remote access is turned off on the computer.",
  pairErrorStorage:
    "This browser would not save the pairing key, which private browsing can cause. Open this page in a normal tab and scan a new QR code. If this phone is already in the computer's device list, remove it there.",
  pairErrorFailed: "Pairing failed. Make a new QR code on the computer and scan it again.",
  pairErrorNetwork:
    "Could not reach the computer. Check that it is on and that this phone can reach it (same VPN or network), then scan a new QR code.",
  pairRevoked: "This phone was removed on the computer. Pair it again to continue.",
  pairSignedOut: "This phone is unpaired.",
  pairUnpairedHere:
    "This phone's key was deleted. The computer could not be told, so remove this phone from its device list as well.",

  pairCodeTitle: "Type this code on your computer",
  pairCodeLead: "AI Shelf is asking for it there now.",
  pairCodeLabel: "Pairing code",
  pairCodeSpoken: (code) => `Pairing code: ${code.split("").join(" ")}`,
  pairCodeWaiting: "Waiting for the computer…",
  pairCodeHint:
    "Type it only into AI Shelf on your own computer. The code stops working two minutes after the QR code appeared.",
  pairCodeName: (name) => `The computer lists this phone as ${name}.`,
  pairCancel: "Cancel",

  replaceTitle: "Already paired",
  replaceBody: "This phone is already paired with a computer. Pair with a new one?",
  replaceHint:
    "Once the new pairing is complete, this phone can no longer connect to the computer it is paired with now. Only continue if you scanned the code on your own computer just now.",
  replaceKeep: "Keep the current pairing",
  replaceConfirm: "Pair with a new computer",

  keyMissingTitle: "This phone lost its key",
  keyMissingBody:
    "The computer still knows this browser, but the encryption key that was stored here is gone. Clearing site data does that. Pair again to make a new one.",
  cookieRejectedTitle: "Pair again to continue",
  cookieRejectedBody:
    "The computer no longer accepts this phone. Its pairing may have expired or been removed there. The key stored on this phone was left alone.",
  insecureTitle: "Can't connect securely",
  insecureBody:
    "The encrypted connection to your computer could not be set up, so nothing was sent. The network in between may be interfering, or the pairing no longer matches the computer. Try again, or pair this phone again.",
  pairAgain: "Pair again",
  unpair: "Unpair this phone",
  unpairConfirm: "Tap again to unpair",
  insecureContextNote: "Plain HTTP: this connection is only protected against eavesdropping.",
  inputNotSent: "Your last input was not sent because the connection lagged. Try it again.",
  dismiss: "Dismiss",

  unreachableTitle: "Can't reach your computer",
  unreachableBody:
    "Check that the computer is on, AI Shelf is running and this phone can reach it (same VPN or network).",
  retry: "Try again",

  crashedTitle: "Something went wrong",
  crashedBody:
    "This page ran into a problem. Reload it to keep going. Terminals on the computer keep running.",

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
  shelfEmpty: "Nothing on this shelf yet",
  profileEmpty: "No terminal open",
  workspaceSwitcher: "Workspace",
  workspaceAll: "All",
  workspaceUnnamed: "No workspace",
  workspaceWaiting: (count) =>
    count === 1 ? "1 terminal needs your input" : `${count} terminals need your input`,
  workspaceEmptyTitle: (name) => `No open terminals in ${name}`,
  workspaceEmptyBody: "Start one here, or pick another workspace above.",
  waitingElsewhere: (count) =>
    count === 1
      ? "1 terminal in another workspace needs your input"
      : `${count} terminals in other workspaces need your input`,
  exitCodeShort: (code) => `code ${code}`,
  pairedAs: (name) => `Paired as ${name}`,
  themeLabel: "Theme",
  settings: "Settings",
  settingsPairing: "This phone",
  themeWarm: "Warm dark",
  themeClassicDark: "Classic dark",
  themeClassicLight: "Classic light",
  themeSystem: "Match system",

  stateWaiting: "Needs input",
  stateRunning: "Running",
  stateStalled: "Stalled",
  stateIdle: "Idle",
  stateExited: "Exited",

  back: "Back to terminals",
  terminalPosition: (index, count) => `Terminal ${index} of ${count}`,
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

  newTerminal: "New terminal",
  newTerminalIn: (profile) => `New terminal in ${profile}`,
  newTerminalPickProfile: "Where should it open?",
  newTerminalPickLauncher: "What should it start?",
  newTerminalDefault: "Default",
  newTerminalNoChoices:
    "The computer is not offering anything to start right now. Open AI Shelf there and look again.",
  newTerminalStarting: (launcher, profile) => `Starting ${launcher} in ${profile}…`,
  newTerminalOpening: "Started. Opening it…",
  newTerminalOtherProfile: "Choose another profile",
  newTerminalPickAgain: "Pick again",
  close: "Close",
  newTerminalErrUnavailable:
    "Open AI Shelf on the computer, then try again. No window there can start a terminal right now.",
  newTerminalErrDesktopBusy:
    "AI Shelf on the computer is busy switching or restoring terminals. Try again in a moment.",
  newTerminalErrInFlight:
    "Another new terminal from this phone is still being started. Wait for it, then try again.",
  newTerminalErrRateLimited:
    "Too many new terminals in a short time. Wait a minute, then try again.",
  newTerminalErrTooMany:
    "This phone has started as many terminals as it may keep open. Close one on the computer first.",
  newTerminalErrProfileFull: "That profile already holds as many terminals as it can.",
  newTerminalErrUnknown: "That choice is no longer offered by the computer. Pick again.",
  newTerminalErrStale: "The connection lagged, so nothing was started. Try again.",
  newTerminalErrFailed: "The computer could not start that terminal.",
  newTerminalErrTimeout:
    "The computer did not answer in time. Check whether the terminal appeared before trying again.",
  newTerminalErrOffline: "Not connected to the computer, so nothing was started.",

  cancel: "Cancel",
  closeTerminal: "Close terminal",
  closeTerminalNamed: (name) => `Close ${name}`,
  closeTitle: (name) => `Close ${name}?`,
  closeFailedTitle: (name) => `${name} was not closed`,
  closeWarnRunning: "A program is still running in it. Closing the terminal stops it.",
  closeWarnWaiting:
    "It is waiting for your input. Closing the terminal stops it without an answer.",
  closeWarnQuiet:
    "Nothing is reported as running in it. Anything that was started there stops when it closes.",
  closeWarnExited: "Its program has already exited. Closing only removes it from the list.",
  closeReopenHint: "It can be brought back on the computer with “Reopen closed pane”.",
  closeSending: "Closing…",
  closeErrUnknown: "That terminal is no longer open on the computer.",
  closeErrStale: "The connection lagged, so nothing was closed. Try again.",
  closeErrInFlight:
    "Another terminal is still being closed from this phone. Try again in a moment.",
  closeErrRateLimited: "Too many terminals closed in a short time. Wait a minute, then try again.",
  closeErrUnavailable:
    "Open AI Shelf on the computer, then try again. The window with that terminal cannot act right now.",
  closeErrDesktopBusy:
    "AI Shelf on the computer is busy switching or restoring terminals. Try again in a moment.",
  closeErrFailed: "The computer did not close that terminal.",
  closeErrTimeout:
    "The computer did not answer in time. Check whether the terminal is still listed before trying again.",
  closeErrOffline: "Not connected to the computer, so nothing was closed.",
};

const zh: Messages = {
  appName: "AI Shelf 遠端",
  loading: "連線中…",
  pairing: "正在配對這支手機…",

  pairTitle: "配對這支手機",
  pairIntro: "這支手機尚未與電腦配對。",
  pairSteps: [
    "在電腦上開啟 AI Shelf。",
    "前往「設定 → 遠端存取」，選擇「新增裝置」。",
    "用這支手機掃描 QR Code。",
  ],
  pairErrorInvalidLink: "這個配對連結不完整。請重新掃描電腦上的 QR Code。",
  pairErrorExpired: "這個 QR Code 已過期或已使用過。請在電腦上重新產生，再掃描一次。",
  pairErrorRejected: "電腦上取消了配對，或配對碼輸入錯誤已達三次。請重新產生 QR Code 再試一次。",
  pairErrorRateLimited: "嘗試次數過多。請等幾分鐘後，再掃描新的 QR Code。",
  pairErrorBusy: "已有另一台裝置正在用這個 QR Code 配對。請在電腦上重新產生，再用這支手機掃描。",
  pairErrorWrongDesktop:
    "回應的電腦不是你掃描 QR Code 的那一台，因此沒有儲存任何資料。請確認這支手機連上的網路，再掃描新的 QR Code。",
  pairErrorDisabled: "電腦上的遠端存取已關閉。",
  pairErrorStorage:
    "這個瀏覽器無法儲存配對金鑰，無痕模式可能造成這種情況。請用一般分頁開啟此頁面，再掃描新的 QR Code。如果電腦的裝置清單裡已出現這支手機，請在那裡移除。",
  pairErrorFailed: "配對失敗。請在電腦上重新產生 QR Code，再掃描一次。",
  pairErrorNetwork:
    "無法連上電腦。請確認電腦已開機，且這支手機連得到它（同一個 VPN 或網路），再掃描新的 QR Code。",
  pairRevoked: "這支手機已在電腦上被移除。請重新配對。",
  pairSignedOut: "這支手機已解除配對。",
  pairUnpairedHere: "已刪除這支手機上的金鑰。但無法通知電腦，請也在電腦的裝置清單中移除這支手機。",

  pairCodeTitle: "請在電腦上輸入配對碼",
  pairCodeLead: "電腦上的 AI Shelf 正在等你輸入。",
  pairCodeLabel: "配對碼",
  pairCodeSpoken: (code) => `配對碼：${code.split("").join(" ")}`,
  pairCodeWaiting: "等待電腦確認…",
  pairCodeHint: "只能輸入到你自己電腦上的 AI Shelf。QR Code 出現兩分鐘後，這組配對碼就會失效。",
  pairCodeName: (name) => `電腦上會把這支手機顯示為「${name}」。`,
  pairCancel: "取消",

  replaceTitle: "這支手機已經配對過",
  replaceBody: "這支手機已經與一台電腦配對。要改為與新的電腦配對嗎？",
  replaceHint:
    "新的配對完成後，這支手機就無法再連到目前配對的電腦。只有在你剛剛從自己的電腦掃描 QR Code 時才繼續。",
  replaceKeep: "保留目前的配對",
  replaceConfirm: "與新的電腦配對",

  keyMissingTitle: "這支手機的金鑰不見了",
  keyMissingBody:
    "電腦仍然認得這個瀏覽器，但原本存在這裡的加密金鑰已經不在了，清除網站資料就會這樣。請重新配對以產生新的金鑰。",
  cookieRejectedTitle: "需要重新配對",
  cookieRejectedBody:
    "電腦已不再接受這支手機，配對可能已過期，或已在電腦上被移除。這支手機上的金鑰沒有被更動。",
  insecureTitle: "無法安全連線",
  insecureBody:
    "無法與電腦建立加密連線，因此沒有送出任何資料。可能是中間的網路在干擾，或配對資料已與電腦不符。請再試一次，或重新配對這支手機。",
  pairAgain: "重新配對",
  unpair: "解除這支手機的配對",
  unpairConfirm: "再點一次以解除配對",
  insecureContextNote: "純 HTTP 連線：只能防止連線內容被竊聽。",
  inputNotSent: "連線延遲，剛才的輸入沒有送出。請再試一次。",
  dismiss: "關閉",

  unreachableTitle: "無法連上電腦",
  unreachableBody: "請確認電腦已開機、AI Shelf 正在執行，且這支手機連得到它（同一個 VPN 或網路）。",
  retry: "再試一次",

  crashedTitle: "發生問題",
  crashedBody: "這個頁面發生問題。請重新載入以繼續使用，電腦上的終端機會繼續執行。",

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
  shelfEmpty: "這一層還是空的",
  profileEmpty: "尚未開啟終端機",
  workspaceSwitcher: "工作區",
  workspaceAll: "全部",
  workspaceUnnamed: "未分工作區",
  workspaceWaiting: (count) => `${count} 個終端機正在等你輸入`,
  workspaceEmptyTitle: (name) => `「${name}」沒有開啟的終端機`,
  workspaceEmptyBody: "可以在這裡新增一個，或從上方切換到其他工作區。",
  waitingElsewhere: (count) => `其他工作區有 ${count} 個終端機正在等你輸入`,
  exitCodeShort: (code) => `代碼 ${code}`,
  pairedAs: (name) => `已配對：${name}`,
  themeLabel: "主題",
  settings: "設定",
  settingsPairing: "這支手機",
  themeWarm: "暖色深色",
  themeClassicDark: "經典深色",
  themeClassicLight: "經典淺色",
  themeSystem: "跟隨系統",

  stateWaiting: "等待輸入",
  stateRunning: "執行中",
  stateStalled: "停滯",
  stateIdle: "閒置",
  stateExited: "已結束",

  back: "返回終端機列表",
  terminalPosition: (index, count) => `第 ${index} 個終端機，共 ${count} 個`,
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

  newTerminal: "新增終端機",
  newTerminalIn: (profile) => `在「${profile}」新增終端機`,
  newTerminalPickProfile: "要開在哪裡？",
  newTerminalPickLauncher: "要啟動什麼？",
  newTerminalDefault: "預設",
  newTerminalNoChoices: "電腦目前沒有提供可啟動的項目。請在電腦上開啟 AI Shelf 後再看一次。",
  newTerminalStarting: (launcher, profile) => `正在「${profile}」啟動 ${launcher}…`,
  newTerminalOpening: "已啟動，正在開啟…",
  newTerminalOtherProfile: "改選其他 profile",
  newTerminalPickAgain: "重新選擇",
  close: "關閉",
  newTerminalErrUnavailable:
    "請先在電腦上開啟 AI Shelf，再試一次。目前電腦上沒有視窗可以啟動終端機。",
  newTerminalErrDesktopBusy: "電腦上的 AI Shelf 正在切換或還原終端機。請稍後再試。",
  newTerminalErrInFlight: "這支手機的上一個新終端機還在啟動中。請等它完成後再試。",
  newTerminalErrRateLimited: "短時間內新增太多終端機。請等一分鐘後再試。",
  newTerminalErrTooMany: "這支手機啟動的終端機已達上限。請先在電腦上關閉其中一個。",
  newTerminalErrProfileFull: "這個 profile 的終端機數量已達上限。",
  newTerminalErrUnknown: "電腦已不再提供這個選項。請重新選擇。",
  newTerminalErrStale: "連線延遲，因此沒有啟動任何東西。請再試一次。",
  newTerminalErrFailed: "電腦無法啟動這個終端機。",
  newTerminalErrTimeout: "電腦沒有及時回應。再試之前，請先確認終端機是否已經出現。",
  newTerminalErrOffline: "尚未連上電腦，因此沒有啟動任何東西。",

  cancel: "取消",
  closeTerminal: "關閉終端機",
  closeTerminalNamed: (name) => `關閉「${name}」`,
  closeTitle: (name) => `要關閉「${name}」嗎？`,
  closeFailedTitle: (name) => `「${name}」沒有關閉`,
  closeWarnRunning: "裡面還有程式正在執行。關閉終端機會把它停掉。",
  closeWarnWaiting: "它正在等你輸入。關閉終端機會讓它在沒有得到回覆的情況下停止。",
  closeWarnQuiet: "目前沒有偵測到執行中的程式。如果裡面有啟動過的東西，關閉時會一併停止。",
  closeWarnExited: "裡面的程式已經結束。關閉只會把它從列表移除。",
  closeReopenHint: "之後可以在電腦上用「重新開啟已關閉的窗格」把它找回來。",
  closeSending: "正在關閉…",
  closeErrUnknown: "這個終端機已經不在電腦上了。",
  closeErrStale: "連線延遲，因此沒有關閉任何東西。請再試一次。",
  closeErrInFlight: "這支手機的上一個關閉要求還在處理中。請稍後再試。",
  closeErrRateLimited: "短時間內關閉了太多終端機。請等一分鐘後再試。",
  closeErrUnavailable: "請先在電腦上開啟 AI Shelf，再試一次。擁有這個終端機的視窗目前無法處理。",
  closeErrDesktopBusy: "電腦上的 AI Shelf 正在切換或還原終端機。請稍後再試。",
  closeErrFailed: "電腦沒有關閉這個終端機。",
  closeErrTimeout: "電腦沒有及時回應。再試之前，請先確認終端機是否還在列表中。",
  closeErrOffline: "尚未連上電腦，因此沒有關閉任何東西。",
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
