# Spec：AI Shelf 遠端 — 手機網頁（三個方向共用）

## 是什麼
AI Shelf 是桌面 app，裡面開著多個終端機，多半在跑 AI coding agent（Claude Code、Codex 等）或 dev server。
「AI Shelf 遠端」是手機瀏覽器（Android Chrome）開的網頁：人離開電腦時，用手機看這些終端機、回應 agent 的提問、必要時打指令。

## 使用者與場景
- 開發者本人，一隻手拿手機，通勤、沙發、開會中。每次停留多半不到一分鐘。
- 最常做的事（依頻率）：① 看哪個 agent 在等我 ② 回一個簡短答覆（Enter、y、1/2/3、Esc）③ 往上捲看它剛剛做了什麼 ④ 偶爾打一行指令。
- 目前的痛點：捲動不順（全螢幕程式裡容易誤觸）、手機鍵盤沒有 Esc/Ctrl/Tab/方向鍵、桌面寬度的畫面在手機上太小。

## 畫面（每個方向都要做這 4 個，內容相同只換設計）
1. 未配對：說明要在電腦「設定 → 遠端存取 → 新增裝置」掃 QR code。含一種錯誤狀態的文案（配對碼過期）。
2. 終端機清單（主畫面）：見下方資料。要能看出哪個在等我。含連線狀態、已配對裝置名、登出。
3. 終端機畫面：終端機輸出（真的等寬字內容，見下）、特殊按鍵（Esc Tab S-Tab Ctrl Alt ^C ← ↓ ↑ → Home End PgUp PgDn / - | ~）、貼上、叫出系統鍵盤、「符合手機／桌面尺寸」切換、跳到最新輸出、返回。Ctrl 與 Alt 是可鎖定的修飾鍵。
4. 終端機畫面的另一個狀態：重新連線中（暫停輸入）或程序已結束。

## 真實資料（照用，不要 Lorem）
連線到的電腦：WIN-C2ANEVBHN6Q；這支手機：Galaxy S24 FE · Chrome。
終端機：
- `claude` — ai-shelf · feat/remote-access · 等待輸入 · 2 分鐘前（Claude Code 問：Do you want to make this edit to remote-hub.ts? 1. Yes  2. Yes, allow all edits  3. No）
- `codex` — optim-agentcore · main · 執行中 · 已跑 6 分鐘（Running pytest tests/runtime …）
- `pnpm dev:renderer` — ai-shelf · 執行中（VITE v6 ready in 412 ms ➜ Local: http://localhost:5173/）
- `claude` — iot_cloud_backend · fix/chat-feedback · 停滯 14 分鐘
- `pwsh` — D:\projects · 閒置
- `pnpm test` — ai-shelf · 已結束（代碼 1）
狀態共五種：等待輸入、執行中、停滯、閒置、已結束。
介面文案用繁體中文（清單在 src/remote-web/lib/i18n.ts 的 zh 區塊，照用）。

## 輸出格式（三版統一）
單一 HTML 檔，inline React + Babel；一塊展示板上放 4 台 Android 手機（用 skill 的 assets/android_frame.jsx，螢幕 360×780 左右，單台寬度 ≥300px），每台可操作（清單點進終端機、按鍵有回饋、修飾鍵可鎖定、狀態可切換）。
這是真實會在手機瀏覽器全螢幕執行的網頁，所以設計要能落地成 CSS：不要依賴原生 app 才有的東西。

## 約束
- 終端機輸出區是 xterm.js，等寬字，內容顏色由程式決定（ANSI 色）；外框與控制項才是設計範圍。終端機區在手機上要盡量大。
- 觸控目標 ≥44px；內文 ≥14px、標籤 ≥12px、對比 ≥4.5:1。
- 不用 emoji 當圖示；圖示用 SVG 線條（lucide 風格）。
- 不要每個標題上方的全大寫小標籤、不要 01/02/03、不要按鈕尾巴的箭頭、不要紫色漸層、不要左彩條卡片。
- 品牌：AI Shelf 桌面的 accent 是 clay（#c97b5a 一帶）。可用可不用，由方向卡決定。
