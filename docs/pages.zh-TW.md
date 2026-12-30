# UI 頁面 — 詳細說明

> AI Shelf 桌面應用的分頁／模式導覽（與截圖對應）。  
> 返回 [README（中文）](../README.zh-TW.md) · [English README](../README.md) · [English page guide](pages.md)

---

## 目次

- [應用程式導覽](#應用程式導覽)

1. [總覽](#1-總覽)
2. [Terminal 模式](#2-terminal-模式)
3. [模型](#3-模型)
4. [技能](#4-技能)
5. [MCP 伺服器](#5-mcp-伺服器)
6. [指令檔](#6-指令檔)
7. [設定檔](#7-設定檔)
8. [診斷](#8-診斷)
9. [更新](#9-更新)
10. [成本](#10-成本)
11. [Tools（工具）](#11-tools工具)
12. [Tasks](#12-tasks)

---

## 應用程式導覽

桌面應用標題列有 **四種** 頂層模式：

| 模式                 | 用途                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Terminal**（預設） | Profile 側欄、內嵌多窗格終端機、外部啟動                                                                                |
| **Inventory**        | 儀表板：Overview、Models、Skills、MCP、Instructions、Config、Doctor、Update、**成本**                                   |
| **Tools**            | 本機工具（Codec、Crypto、Time、Cron、Regex、JSON、Markdown、Mermaid、YAML ↔ JSON、JWT、UUID、Diff、System、Ports、WSL） |
| **Tasks**            | 存好的 prompt：在 Profile 開新 pane，並把 prompt 送給代理 CLI                                                           |

隨時可用標題列切換模式。Commands 旁的 **?** 會開啟說明：應用版本、儲存庫、發行說明、問題回報，以及鍵盤快捷鍵。在 Terminal，同一個標題列還有待處理收件匣，列出正在等待、已完成或失敗的窗格，包含其他 Profile 或檢視視窗裡的窗格。命令面板（`Cmd/Ctrl+K`）也可跳到任一模式或 Inventory／Tools 分頁。

### Inventory 頁尾

在 **Inventory** 模式時，視窗底部有 **🔄 Refresh**，會重新執行偵測並刷新清單分頁（成本有自己的重新整理控制）。

---

## 1. 總覽

![Overview](../tests/screenshots/zh/01.overview.png)

**Overview** 是清單儀表板首頁，列出 App 認得的每套 AI CLI（不論是否已安裝）。介面為中英混合：統計數字區塊多為中文標籤，下方表格欄位標題為英文。

### 統計列（Summary）

| 區塊                  | 意義                                              |
| --------------------- | ------------------------------------------------- |
| **已安裝 / 偵測總數** | 已出現在 `PATH` 的工具數量 / 掃描到的工具總數     |
| **未安裝**            | 有列在清單中但二進位不在 `PATH` 的工具數量        |
| **MCP Servers**       | 由**已安裝**工具回報的 MCP 伺服器之**不重複**數量 |
| **Warnings**          | 未安裝，或已安裝但認證為 `missing` 的筆數         |

### 能力表格

主表每列一個工具，欄位：

| 欄位        | 說明                                     |
| ----------- | ---------------------------------------- |
| **Tool**    | 工具名稱與官方圖示                       |
| **Version** | CLI `--version`（未安裝顯示 —）          |
| **Auth**    | `ok` · `missing` · `expired` · `unknown` |
| **MCP**     | 是否偵測到 MCP 設定（`Yes` / `No`）      |
| **Model**   | 目前預設模型                             |
| **Context** | 推斷的上下文長度                         |
| **Stream**  | 是否支援串流輸出                         |
| **Tools**   | 是否支援工具／函式呼叫                   |
| **Skills**  | 已偵測的技能標籤                         |

### Warnings 區塊

列出需要處理的項目（例如未在 `PATH` 找到、尚未設定認證）；部分提示為英文句子。

### 環境變數（🔑 Environment）

依工具供應商分組，顯示相關環境變數是否已設定（**不**顯示實際值；若可讀取，可於按鈕上點開檢視）。

---

## 2. Terminal 模式

![Terminal](../tests/screenshots/zh/02.terminal.png)

**Terminal** 模式是 Profile 化工作區：Profile 與版面存於 SQLite、內嵌 **node-pty** 工作階段、可開啟獨立的 **Terminal Settings** 視窗調整共用偏好。

標題列有 Profile、**資料夾**、**+ 窗格**、**Commands**、待處理收件匣與 **?**。窗格有捲動紀錄時，捲軸會保持可見（終端機設定裡的 **常駐顯示捲軸**；全螢幕程式仍會隱藏）。有對應對話的 Claude 窗格會在狀態列顯示 token 與估算費用。在 git 資料夾裡，狀態列也會計算這個窗格開啟後變更的檔案，檢視裡可以看 diff 並還原單一檔案。

Profile 的檢視視窗用側欄列出自己的終端機：標題下是資料夾，圖示上是與主視窗相同的執行中、等待輸入或停滯燈號。窗格標題有向右與向下分割，**新增終端機**可以開純 shell 或已安裝的 AI CLI。在標題或側欄名稱上按兩下可以重新命名。

**版面配置**把已經開著的窗格排成並排、上下堆疊、格狀，或主窗格加側欄（Alt+Shift+1–4）。Ctrl/Cmd+Shift+T 會重新開啟最後關閉的窗格。終端機設定裡的 **淡化未聚焦的窗格** 有關閉、輕微、一般、明顯。狀態列路徑旁的按鈕會在檔案總管開啟該資料夾；SSH 窗格不顯示。最小化的窗格，或另一個 Profile 裡的窗格，長指令結束時仍可以通知你。

### Profile 側欄

- 建立、重新命名、刪除與排序 Profile
- 點選齒輪開啟 **Profile 設定**：顯示名稱、**預設工作目錄**（含資料夾挑選）、**預設啟動工具**、**同步輸入至所有 terminal**（廣播輸入至多個窗格）、主題強調色
- 同一個對話框的 **連線（WSL／SSH）** 分頁：讓這個 Profile 的所有終端機透過 SSH 執行，在 Windows 上也可以在 WSL 中執行。**所有 terminal 在 WSL 中開啟** 只讓這個 Profile 使用你選的發行版，不影響「設定」裡的全域 shell。選定發行版後，預設工作目錄可以填 Linux 路徑，例如 `/home/you/project`。AI CLI 要安裝在該發行版裡。已開啟的窗格維持原連線，關閉後重開才會套用
- 側欄底部的 **Settings** 會開啟 **Terminal Settings** 視窗（見下文）

### Terminal Settings 視窗

由側欄 **Settings** 開啟（視窗標題 **Terminal Settings**），內容對應 `ChatSettingsPanel`：

| 區塊                             | 說明                                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Working directory**            | 下拉選單含 `~ (home directory)` 與最近路徑；**Browse…** 挑選資料夾；最多記住 **10** 筆；**Clear history** 清空列表 |
| **External terminal preference** | 與主畫面上外部終端機選項相同，以按鈕群組呈現                                                                       |
| **Terminal background**          | 背景預設組（Windows Terminal、App theme、Pure black、PowerShell blue、VS Code）與自訂色碼                          |

### 遠端存取

設定裡的 **遠端存取** 分類可以讓已配對的手機瀏覽器查看開啟中的終端機並輸入內容，預設為關閉。有裝置連線時，標題列會顯示數量，點一下可以中斷某台裝置的連線。設定方式、配對與安全性請見[遠端存取](remote-access.zh-TW.md)。

### 工具列（已選擇 Profile 時）

| 控制項                 | 說明                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| **+ Pane**             | 選單中挑選工具，新增內嵌窗格（達上限時會停用，Profile 徽章顯示 `目前/上限`）                                 |
| **外部終端機下拉選單** | 選項等同 **External terminal preference**（Auto detect、Windows Terminal、PowerShell 7+、PowerShell 5、CMD） |
| **`· sync` 字樣**      | 開啟廣播且窗格數 > 1 時，Profile 徽章會在計數旁顯示 **`· sync`**                                             |

### 「可用的 Agent」卡片格

區塊標題為 **可用的 Agent**，列出已安裝工具。每張卡含版本、認證狀態、簡短說明，以及：

- **🖥️ External** — 以目前偏好的外部終端機啟動該 CLI
- **⌨️ In-App** — 在應用程式內以 **xterm.js** + **node-pty** 開啟窗格

### 內嵌終端機窗格

- 支援分割樹狀版面，可拖曳分隔線調整比例
- 焦點窗格接收鍵盤輸入；啟用廣播時，輸入會送到**所有**窗格
- 還原 Profile 時會盡力恢復上次版面與工作階段

### 窗格快捷鍵（Terminal 模式、有開啟窗格時）

在文字輸入框（例如 Profile 重新命名）內不會觸發。所有快捷鍵（含命令面板、快捷鍵一覽、模式切換、Profile 切換與終端機複製／貼上／搜尋）都可在 **設定 → 鍵盤快捷鍵** 重新綁定或**停用**；停用後按鍵會直接送到終端機，重複的組合鍵會顯示警告。終端機內 **Ctrl+W** 會傳給 shell 作為刪除前一個單字，**Ctrl+Shift+W** 關閉窗格（macOS 上 **Cmd+W** 仍會關閉）。

| 快捷鍵（預設）      | 動作                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| **Ctrl+Tab**        | 回到上一個使用的終端機（跨 Profile／工作區）                                                       |
| **Ctrl+Shift+Tab**  | 上一個窗格                                                                                         |
| **Ctrl+1 … Ctrl+9** | 跳到第 N 個窗格（依版面樹順序）                                                                    |
| **Ctrl+Shift+W**    | 關閉目前焦點窗格（終端機外也可用 **Ctrl+W**；終端機內 **Ctrl+W** 會傳給 shell 作為刪除前一個單字） |
| **Ctrl+\\**         | 向右分割（水平）                                                                                   |
| **Ctrl+Shift+\\**   | 向下分割（垂直）                                                                                   |
| **Ctrl+Shift+J**    | 跳到下一個正在等待輸入的終端機                                                                     |
| **Ctrl+Shift+T**    | 重新開啟最後關閉的窗格                                                                             |
| **Alt+Shift+1–4**   | 版面配置：並排、上下堆疊、格狀、主窗格 + 側欄                                                      |

---

## 3. 模型

![Models](../tests/screenshots/zh/03.models.png)

**Models** 分頁以唯讀方式呈現各工具的預設模型、可擴充的模型清單與能力旗標。偵測尚未完成時，標題列可能顯示 **loading models…**。

### 區塊

- **已安裝** — `PATH` 上可用的工具
- **未安裝** — 清單內尚未安裝者，並在可能時顯示安裝指令提示

### 模型表

| 欄位                                | 說明                                                     |
| ----------------------------------- | -------------------------------------------------------- |
| **Tool**                            | 工具名稱與圖示                                           |
| **Available Models**                | 以晶片顯示預設模型與擴充名單；若無清單則常顯示 `default` |
| **Context**                         | 由清單邏輯格式化的上下文／權杖資訊                       |
| **Streaming / Tool Calls / Vision** | 能力開關（`Yes` / `No`）                                 |

### 長列表

單一工具超過 **10** 個模型晶片時，會出現 **`+N more`**／**Show less**，每個工具各自的展開狀態互不影響。

### 資料從哪裡來

Quick scan 會先回傳基本資料，再在背景 enrich。例：**Cursor** 可透過 **`agent --list-models`** 帶出名稱列表；部分供應商在偵測到 API / Token 時也會改用 HTTP API 回填模型列表，因此實際內容可能隨環境憑證而變，不一定等同單一固定 CLI 指令輸出。

---

## 4. 技能

![Skills](../tests/screenshots/zh/04.skills.png)

**Skills** 分頁顯示各工具回報的技能。

### 團隊設定政策

分頁上方可編輯共用的 **team policy**（應用程式資料目錄下的 `team-policy.json`）：

- **Source of truth** — 對齊／同步時預設採用的 MCP／技能來源工具
- **禁止／必備** MCP Server 名稱與技能名稱
- **匯入／匯出** JSON，方便團隊共用同一套規則
- **政策檢查** 會列出同步支援工具上的禁止／必備違規

禁止名稱會被擋下、無法寫入同步（MCP 預覽中顯示為 `blocked`）。

### 依來源對齊設定

在政策卡下方選擇 MCP／技能來源工具、檢視其他工具的缺口，再 **一鍵對齊缺少項目**（只補缺、不覆寫）。政策預設會帶入來源選項。

### 技能同步矩陣

跨工具複製缺少的 `SKILL.md` 資料夾，並可選擇 source of truth 決定內容來源偏好。

### 各工具卡片

每個工具一張卡：圖示、名稱、技能數量徽章，以及技能標籤（例如 `bash`、`file-edit`、`mcp` 等）。

### 技能矩陣

頁尾以矩陣比對：列為技能、欄為工具，✓ 表示支援。

---

## 5. MCP 伺服器

![MCP](../tests/screenshots/zh/05.mcp.png)

**MCP** 分頁整理 MCP 伺服器組態與跨工具對照。

### 摘要區

若有資料，會出現統計瓷磚：**Unique MCP Servers（已安裝工具）**，表示僅統計已安裝工具所回報的 MCP 伺服器名稱（去重後）。

### 各工具卡片

- 標題列顯示 **Supported**／**Not Supported** 或未安裝狀態
- CLI 未安裝時顯示：**未安裝，無法掃描 MCP 設定**
- 已設定時以 **🔌** 標籤列出伺服器名稱；mono 路徑可點擊並由系統檔案總管開啟所在位置（與 Overview 類似）

### MCP Server Matrix

在同一張矩陣卡中對照：**Server**（列）、各支援同步的工具（欄）。

### MCP 同步（Sync）

在同一矩陣卡內可操作 JSON MCP 項目複製／補齊：

- **Source:** 同名伺服器存在於多個工具時，以此工具的內容為準（預設來自團隊政策）
- **Sync to:** 勾選寫入目標（程式內對應 `claude`、`copilot`、`cursor`、`codex`、`gemini`、`opencode`）
- Codex 寫入 `~/.codex/config.toml` 的 `[mcp_servers.*]`；Aider 不支援 MCP。新工具建議優先使用 JSON MCP 設定以降低同步成本。
- **Sync Selected (`n`)** — 僅對第一欄勾選的伺服器套用
- **Sync All Missing (`n`)** — 對所有仍需補齊的列一次套用
- 預覽會顯示新增、略過、衝突，以及被政策 **封鎖** 的禁止伺服器
- 執行中按鈕顯示 **Syncing…**，完成後可依工具列出 `added`、`skipped` 或錯誤訊息
- 已全面配置之列會以較淡樣式顯示；矩陣底部註腳統計總伺服器數、**need sync**、**fully synced**

---

## 6. 指令檔

**Instructions（指令檔）** 是 Inventory 的一個分頁（目前尚無專用截圖）。它列出代理會讀的指令檔（`CLAUDE.md`、`AGENTS.md`、Cursor rules、Copilot instructions 等），分為使用者帳號與你選的專案資料夾。

- 就地編輯或建立檔案
- 用行差分比較任意兩個檔案
- 把一個檔案抄到其他檔案：每個目標先顯示 diff，既有檔案會留備份，預覽之後又被改過的檔案會略過

---

## 7. 設定檔

![Config](../tests/screenshots/zh/06.config.png)

**Config** 分頁依類型列出各工具用到的檔案路徑。Claude Code 卡片上的 **Hooks 與權限** 可編輯使用者、專案與本機設定裡的允許、詢問、拒絕規則與指令 hooks。儲存前會先顯示 diff，而且只改寫這兩個區段。

### 類型徽章

| 類型             | 說明                     |
| ---------------- | ------------------------ |
| **Config**       | 主要 JSON/YAML 組態檔    |
| **Instructions** | 指令／系統提示相關檔案   |
| **MCP**          | MCP / mcp-servers 類組態 |

### 每列資訊

類型徽章、mono 路徑，以及開啟（系統預設編輯器／關聯程式）動作。

---

## 8. 診斷

![Doctor](../tests/screenshots/zh/07.doctor.png)

**Doctor** 並行執行基本健康檢查。

### 執行方式

載入後每個工具一張卡片，先見載入動畫，檢查完成後逐張更新結果。

### 檢查項目

| 檢查                | 內容                             |
| ------------------- | -------------------------------- |
| **Binary**          | 是否在 `PATH` 中找到可執行的 CLI |
| **Auth**            | 認證狀態                         |
| **Config JSON**     | 主要設定檔為 JSON 時是否可解析   |
| **MCP Config JSON** | MCP 設定檔為 JSON 時是否可解析   |

### 結果標示

沿用 ✅／⚠️／❌ 等符號區分 Pass／Warning／Fail。

---

## 9. 更新

![Update](../tests/screenshots/zh/08.update.png)

**Update** 分頁比對現況並可觸發更新；按鈕 **🔍 Re-check All** 僅重新向 npm 等新版本來源查詢，不套用更新。

### 實際執行的指令

桌面程式透過 Electron 呼叫與 CLI 相同的 `update` 邏輯（底層即 `node dist/cli.js update <目標>`，等同 `ai update …`）。卡片上印的指令列來自程式碼 [`src/tools.ts`](../src/tools.ts)（`TOOL_UPDATE`）以及對 **AI Shelf 本身**自動偵測的套件管理程式。

| 目標                       | 顯示的指令（`<cmd>` + 參數）                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code                | `claude update`                                                                                                                                                                       |
| GitHub Copilot CLI         | `copilot update`                                                                                                                                                                      |
| Cursor                     | `agent update`                                                                                                                                                                        |
| OpenAI Codex               | `codex upgrade`                                                                                                                                                                       |
| Google Gemini CLI          | `gemini update`                                                                                                                                                                       |
| Aider                      | `pip install -U aider-chat`                                                                                                                                                           |
| OpenCode                   | `opencode upgrade`                                                                                                                                                                    |
| AI Shelf（self / desktop） | **安裝版**：啟動後檢查 GitHub Release，確認後在 App 內下載並重啟安裝（Update 分頁 **Download & upgrade desktop**）。**開發／原始碼**：依環境顯示 `pnpm` / `yarn` / `npm` 全域更新指令 |

對列在 `TOOL_NPM_PACKAGE` 的 CLI，程式會請 npm registry 協助決定是否有較新版本；沒有 npm 套件的工具（Aider、OpenCode、Crush、Goose）則查 GitHub Releases（`TOOL_GITHUB_REPO`）；桌面安裝版改以 `electron-updater` 比對 GitHub 上的 `latest.yml`。

---

## 10. 成本

**成本** 是 Inventory 左側導覽的一個區塊（目前尚無專用截圖）。彙整已支援的付費 CLI 花費與預算，讓你決定成本投向何處，而不只是看總額。

常見能力：

- 日彙總與供應商拆分（Claude、Codex、Cursor、Gemini、Copilot，視憑證而定；OpenCode、Crush、Goose 直接讀取本機工作階段資料，不需金鑰；Aider 沒有可讀取的用量紀錄，顯示為不提供）
- 每週預算目標；依工具歸因花費
- Profile 群組可以打開這一週：哪個儲存庫、跑了什麼、本機 transcript 估得出的花費。供應商合計仍在這個成本頁
- 憑證在可用時以 OS `safeStorage` 保存；部分供應商需在 App 內設定 API 金鑰或帳號 cookie

從標題列開啟 **Inventory → 成本**，或用命令面板跳轉。

---

## 11. Tools（工具）

**Tools** 是頂層模式（左側為工具面板列表）。目前尚無專用截圖；日後擴大截圖涵蓋範圍後可用 `pnpm gen:docs-assets` 補齊。

| 面板            | 用途                                                        |
| --------------- | ----------------------------------------------------------- |
| **Codec**       | 雜湊／編碼／解碼／圖片 Base64                               |
| **Crypto**      | AES／RSA／ECDSA 輔助                                        |
| **Time**        | 時間戳與時區轉換                                            |
| **Cron**        | Cron 表達式輔助                                             |
| **Regex**       | 測試／取代（含預設）                                        |
| **JSON**        | 格式化／壓縮                                                |
| **Markdown**    | 預覽（含 Mermaid 程式碼區塊）                               |
| **Mermaid**     | 圖表編輯器：範本、即時預覽、SVG 匯出                        |
| **YAML ↔ JSON** | YAML 與 JSON 互轉                                           |
| **JWT**         | 解碼／檢視 token                                            |
| **UUID**        | 產生／驗證 UUID 與 NanoID                                   |
| **Diff**        | 並排文字比對                                                |
| **System**      | 即時 cpu、記憶體、網路與 gpu                                |
| **Ports**       | 查誰佔用埠，必要時可停止該行程                              |
| **WSL**         | Windows ↔ WSL 路徑轉換、發行版列表／IP、常用 `wsl.exe` 指令 |

雙欄 Tools 版面會依容器查詢在較窄視窗自動調整。

---

## 12. Tasks

**Tasks（任務）** 是頂層模式，用來存放會重複使用的 prompt。目前尚無專用截圖。

你可以：

- 從空白或 **內建範本** 建立任務：名稱、prompt，以及可選的 Profile 與代理工具
- 可以另外寫一段 **優化方式**。「請 AI 優化」會另外開一個終端機，請代理依那段話疊代改寫任務 prompt。不會執行任務，改好的文字也不會自動存回，要留用就自己貼回編輯器
- prompt 可以用 `{{name}}` 佔位符。執行時會先詢問值。`{{branch}}` 取自任務資料夾的 git 分支，`{{selection}}` 取自剪貼簿，`{{file}}` 用檔案選擇器。其他名稱會記住上次的值
- 點一下任務卡片：AI Shelf 會切到該 Profile、開一個新 pane 啟動代理 CLI（預設用 Profile 的預設工具，任務可另外指定），等代理就緒後送出 prompt
- 每個任務只有一個終端機：終端機還開著時，卡片會顯示 **終端機已開啟**，再點一次是切換過去，不會重送 prompt
- 每次執行都會留下送出的 prompt、結束狀態與終端機輸出。Claude Code 還會記下 token 與估算費用。可以打開任務的執行紀錄閱讀或重播終端機
- 執行的是一般互動終端機，可以隨時回答問題、核准工具或直接接手
- 編輯、複製或刪除任務；**開啟任務資料夾** 可看到檔案

如果代理停在啟動對話框（資料夾信任、登入），prompt 會等你處理完再送出。任務檔位於應用資料目錄的 `tasks/`；格式見 [tasks.md](tasks.md)。

---

## 備註

- Overview–Update 的截圖順序由 `tests/e2e/screenshot.spec.ts` 產出至 `tests/screenshots/zh/`（本頁）與 `tests/screenshots/en/`（[pages.md](pages.md)）。指令檔、成本、Tools、Tasks 目前無 PNG，待截圖涵蓋範圍擴大後再補。
- Release 前重產 README/docs 圖片：在 Windows 本地執行 `pnpm gen:docs-assets`（見 [RELEASE.md](RELEASE.md)）。
- 若 Inventory 分頁標籤或順序異動，請同步更新中英文頁面與前述測試常數。
