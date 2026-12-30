# UI Pages — Detailed Guide

> Full page-by-page walkthrough of the AI Shelf desktop app.  
> Back to [README](../README.md) · [中文說明](../README.zh-TW.md) · [繁體中文頁面說明](pages.zh-TW.md)

---

## Table of Contents

- [App navigation](#app-navigation)

1. [Overview](#1-overview)
2. [Terminal](#2-terminal)
3. [Models](#3-models)
4. [Skills](#4-skills)
5. [MCP Servers](#5-mcp-servers)
6. [Instructions](#6-instructions)
7. [Config Files](#7-config-files)
8. [Doctor](#8-doctor)
9. [Update](#9-update)
10. [Costs](#10-costs)
11. [Tools](#11-tools)
12. [Tasks](#12-tasks)

---

## App Navigation

The desktop app has **four** top-level modes in the header:

| Mode                   | Role                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Terminal** (default) | Profiles sidebar, embedded multi-pane terminals, external launch                                                              |
| **Inventory**          | Tabbed dashboard: Overview, Models, Skills, MCP, Instructions, Config, Doctor, Update, **Costs**                              |
| **Tools**              | Local utilities (Codec, Crypto, Time, Cron, Regex, JSON, Markdown, Mermaid, YAML ↔ JSON, JWT, UUID, Diff, System, Ports, WSL) |
| **Tasks**              | Saved prompts that open a pane in a profile and send the prompt to its agent CLI                                              |

Use the header tabs to switch modes at any time. **?** beside Commands opens Help: the app version, links to the repo, release notes, and issues, and the keyboard cheatsheet. On Terminal, the attention inbox sits in that same bar and lists panes that are waiting, finished, or failed, including a pane in another profile or a view window. Command palette (`Cmd/Ctrl+K`) can jump to any mode or Inventory / Tools section.

### Inventory footer

While **Inventory** mode is open, the window footer shows **🔄 Refresh** to re-run detection and reload inventory tabs (Costs has its own refresh controls).

---

## 1. Overview

![Overview](../tests/screenshots/en/01.overview.png)

The **Overview** tab is the inventory home screen. It summarizes every AI CLI the app knows about (installed or not). Some labels are localized; column headers stay in English.

### Summary Bar

Four stat cards run across the top:

| Card                  | Meaning                                                       |
| --------------------- | ------------------------------------------------------------- |
| **已安裝 / 偵測總數** | Installed tool count vs. total tools scanned                  |
| **未安裝**            | Tools detected but not available on `PATH`                    |
| **MCP Servers**       | Unique MCP servers reported by **installed** tools            |
| **Warnings**          | Rows that are not installed or are installed but missing auth |

### Capability Table

The main table lists one row per tool with the following columns:

| Column      | Description                                           |
| ----------- | ----------------------------------------------------- |
| **Tool**    | Tool name with official logo                          |
| **Version** | Installed version (from `--version`)                  |
| **Auth**    | Auth status: `ok` · `missing` · `expired` · `unknown` |
| **MCP**     | Whether MCP is configured (`yes` / `no`)              |
| **Model**   | Active default model                                  |
| **Context** | Maximum context window (e.g. `200k`)                  |
| **Stream**  | Supports streaming output (`yes` / `no`)              |
| **Tools**   | Supports tool/function calling (`yes` / `no`)         |
| **Skills**  | Comma-separated list of detected skills               |

### Warnings Panel

Lists any actionable issues (e.g. _"Copilot binary not found in PATH"_) with tool name and a short description.

### Environment Variables Panel

Shows which AI-related environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GITHUB_TOKEN`, etc.) are **present** or **missing** in the current shell environment, without revealing their values.

---

## 2. Terminal

![Terminal](../tests/screenshots/en/02.terminal.png)

**Terminal** mode is the profile-based workspace: SQLite-backed profiles, multi-pane **node-pty** sessions, optional external launches, and a dedicated **Terminal Settings** window.

The title bar holds the profile, **Folder**, **+ Pane**, **Commands**, the attention inbox, and **?**. The scrollbar stays visible while a pane has scrollback (**Always show scrollbar** in terminal settings; full-screen programs still hide it). A Claude pane with a known conversation shows tokens and estimated cost in the status bar. In a git folder the status bar also counts files changed since the pane opened, and the review can show the diff and restore one file.

A profile view window lists its terminals in a sidebar: the folder under the title, and the same running, waiting, or stalled light as the main sidebar. Pane headers have split right and split down, and **New terminal** can open a plain shell or an installed AI CLI. Double-click a header or sidebar title to rename the terminal.

**Layout** rearranges the panes already open into Columns, Rows, Grid, or Main + side (Alt+Shift+1–4). Ctrl/Cmd+Shift+T reopens the last pane you closed. **Dim unfocused panes** in terminal settings is Off, Subtle, Normal, or Strong. A button beside the path in the status bar opens that folder; SSH panes hide it. A minimized pane, or one in another profile, can still notify you when a long command finishes.

### Profiles sidebar

- Create, rename, delete, and reorder profiles
- Per-profile **Profile 設定** (gear icon): display name, **default folder** (with folder picker), **default tool**, **同步輸入至所有 terminal** (broadcast typing to every pane), and accent color
- **Connection (WSL / SSH)** tab in the same dialog: run every terminal of the profile over SSH or, on Windows, in WSL. **Open every terminal in WSL** uses the distro you pick for this profile only; the shell in Settings stays as it is. With a distro chosen, the default folder can be a Linux path such as `/home/you/project`. Install the AI CLIs inside the distro. Panes already open keep their connection until you close and reopen them
- Choose **Settings** at the bottom of the sidebar to open the **Terminal Settings** window (see below)

### Terminal Settings window

Opened via **Settings** in the profiles sidebar (window title **Terminal Settings**). It hosts the shared `ChatSettingsPanel`:

| Section                          | What it does                                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Working directory**            | Dropdown of `~ (home directory)` plus recent folders; **Browse…** adds a path; up to **10** folders are remembered; **Clear history** resets the list |
| **External terminal preference** | Same choices as the in-app selector, shown as pill buttons                                                                                            |
| **Terminal background**          | Presets: Windows Terminal black, App theme, Pure black, PowerShell blue, VS Code; optional custom hex color                                           |

### Remote access

The **Remote access** category in Settings lets a paired phone browser see and type into the open terminals. It is off by default. While a device is connected, the title bar shows how many; click it to disconnect one. Setup, pairing, and security: [Remote Access](remote-access.md).

### Toolbar (active profile)

| Control                          | Description                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **+ Pane**                       | Opens a menu of detected tools; adds another embedded terminal up to the profile limit (`current/max` in the profile chip)    |
| **External terminal `<select>`** | Same mapping as **External terminal preference** (Auto detect, Windows Terminal, PowerShell 7+, PowerShell 5, Command Prompt) |
| **`· sync` badge**               | When **broadcast input** is enabled and more than one pane exists, the profile chip shows `· sync` next to the pane counter   |

### Agent grid

The **可用的 Agent** section lists installed tools. Each card shows version, auth state, a short blurb, and:

- **🖥️ External** — spawn the tool in the configured external terminal
- **⌨️ In-App** — spawn an embedded **xterm.js** pane via **node-pty**

### Embedded terminal panes

- Split tree with draggable dividers; resize and reflow as needed
- Focused pane receives keyboard input; with **broadcast input** on, keystrokes go to **all** panes
- Restoring a profile replays the saved layout and sessions when possible

### Pane keyboard shortcuts (Terminal mode, when panes are open)

Ignored while typing in inputs (e.g. profile rename). Every app shortcut (these, plus command palette, cheatsheet, mode switch, profile switching and terminal copy/paste/find) can be rebound or **disabled** in **Settings → Keyboard shortcuts** — a disabled shortcut passes the key through to the terminal. Duplicate combos are flagged there. Inside a terminal, **Ctrl+W** is delete-previous-word for the shell; **Ctrl+Shift+W** closes the pane (**Cmd+W** still closes on macOS).

| Shortcut (default)  | Action                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Ctrl+Tab**        | Return to the previously used terminal (any profile or workspace)                                                             |
| **Ctrl+Shift+Tab**  | Previous pane                                                                                                                 |
| **Ctrl+1 … Ctrl+9** | Focus pane N (tree order)                                                                                                     |
| **Ctrl+Shift+W**    | Close focused pane (plain **Ctrl+W** also closes outside the terminal; inside the terminal **Ctrl+W** is passed to the shell) |
| **Ctrl+\\**         | Split right (horizontal)                                                                                                      |
| **Ctrl+Shift+\\**   | Split down (vertical)                                                                                                         |
| **Ctrl+Shift+J**    | Jump to the next terminal that is waiting for input                                                                           |
| **Ctrl+Shift+T**    | Reopen the last closed pane                                                                                                   |
| **Alt+Shift+1–4**   | Layout preset: columns, rows, grid, main + side                                                                               |

---

## 3. Models

![Models](../tests/screenshots/en/03.models.png)

The **Models** tab is a read-only matrix of detected defaults, optional expanded model lists, and capability flags. The header may show **loading models…** while enrichment finishes.

### Sections

- **已安裝** — tools that are on `PATH`
- **未安裝** — tools that are known but missing; shows install hints when available

### Model table

| Column                              | Description                                                                                                                       |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Tool**                            | Tool name and logo                                                                                                                |
| **Available Models**                | Chips for the active default plus any extra ids returned during inventory enrichment; falls back to `default` when no list exists |
| **Context**                         | Formatter output for configured context/token limits                                                                              |
| **Streaming / Tool Calls / Vision** | Capability switches (`Yes` / `No`) from inventory                                                                                 |

### Long lists

When more than **10** model chips exist, **`+N more`** expands inline; **Show less** collapses again. Expansion state is tracked per tool.

### Where the data comes from

Inventory merges quick detection with optional enrichment (for example **Cursor** model ids via **`agent --list-models`**). Providers may also hydrate lists from authenticated HTTP APIs when environment keys are present, so catalogs can update without embedding static CLI output in this doc.

---

## 4. Skills

![Skills](../tests/screenshots/en/04.skills.png)

The **Skills** tab shows which capabilities each tool supports.

### Team config policy

At the top of the Skills tab you can edit a shared **team policy** (`team-policy.json` under the app data directory):

- **Source of truth** — default MCP / skills tool used when aligning or syncing content
- **Forbidden / required** MCP server names and skill names
- **Import / export** JSON so a team can share the same rules
- A **policy check** lists forbid/require violations across sync-capable tools

Forbidden names are blocked from sync writes (shown as `blocked` in the MCP sync preview).

### Config align from source

Below the policy card, pick MCP and skills source tools, review gaps on other tools, then **Align all missing** (missing-only; never overwrites). Policy defaults seed the source selectors.

### Skill sync matrix

Copy missing `SKILL.md` folders across tools, with an optional source-of-truth picker for content preference.

### Per-Tool Skill Cards

Each tool gets a card with:

- Tool logo and name
- A **count badge** showing how many skills were detected
- **Skill tags** — e.g. `coding`, `bash`, `file-edit`, `mcp`, `shell`, `repo-edit`

### Skill Matrix

A cross-tool matrix at the bottom of the page shows every detected skill as a row and each tool as a column. A ✓ badge indicates the tool supports that skill, making it easy to compare capabilities across tools.

---

## 5. MCP Servers

![MCP](../tests/screenshots/en/05.mcp.png)

The **MCP** tab gives a complete picture of your Model Context Protocol server setup.

### Summary Header

When MCP data exists, the summary tile shows **Unique MCP Servers（已安裝工具）** — unique server names aggregated from **installed** tools only.

### Per-Tool Cards

Each card shows:

- Tool header with **Supported**, **Not Supported**, or an install-state badge depending on detection
- When a CLI is missing, the UI shows _「未安裝，無法掃描 MCP 設定」_
- Configured MCP server tags (🔌 prefixed) plus monospace paths you can click to reveal in Explorer

### MCP Server Matrix

A full matrix at the bottom where:

- **Rows** = individual MCP servers
- **Columns** = tools
- A green ✓ badge indicates the server is configured for that tool

### MCP Sync

The matrix card includes tooling to copy entries between JSON MCP configs:

- **Source:** pick which tool’s entry wins when the same server name exists in more than one place (defaults from team policy)
- **Sync to:** checkboxes choose which inventory tools (`claude`, `copilot`, `cursor`, `codex`, `gemini`, `opencode`) receive writes
- Codex writes `[mcp_servers.*]` tables into `~/.codex/config.toml`; Aider is excluded (no MCP). New tools should prefer JSON MCP configs when possible.
- **Sync Selected (`n`)** applies only servers ticked in the first column (use the header checkbox to select every “missing” row)
- **Sync All Missing (`n`)** applies every server row that still has gaps
- Preview surfaces adds, skips, conflicts, and **policy-blocked** forbidden servers
- While work is in-flight the buttons read **Syncing…**; summaries list `added`, `skipped`, or errors per tool when finished
- Rows with every target already configured are dimmed; the footer counts **servers total**, **need sync**, and **fully synced**

### Matrix footer strip

Inside the MCP matrix card, a compact line reports **servers total**, how many **need sync**, and how many are **fully synced** (mirrors the sync panel state).

---

## 6. Instructions

**Instructions** is an Inventory tab (no dedicated screenshot yet). It lists instruction files the agents read — `CLAUDE.md`, `AGENTS.md`, Cursor rules, Copilot instructions, and the others — for your user account and for a project folder you choose.

- Edit or create a file in place
- Compare any two files with a line diff
- Copy one file into others: each target shows a diff first, existing files get a backup, and a file that changed after the preview is skipped

---

## 7. Config Files

![Config](../tests/screenshots/en/06.config.png)

The **Config** tab lists every configuration file used by each tool, grouped by type. On the Claude Code card, **Hooks & permissions** edits allow, ask, and deny rules and command hooks for your user, project, and local settings. Save shows a diff first and rewrites only those sections.

### File Types

| Type             | Description                                                           |
| ---------------- | --------------------------------------------------------------------- |
| **Config**       | Main JSON/YAML config files (e.g. `settings.json`, `.claude.json`)    |
| **Instructions** | Instruction/system-prompt files (e.g. `CLAUDE.md`, `instructions.md`) |
| **MCP**          | MCP-specific config files (e.g. `mcp.json`, `mcp-config.json`)        |

### File Rows

Each row shows:

- A file-type badge
- The full resolved path in monospace style
- A **click-to-open** action that opens the file in the system's default editor

---

## 8. Doctor

![Doctor](../tests/screenshots/en/07.doctor.png)

The **Doctor** tab runs health checks to surface problems with your AI CLI setup.

### Parallel Execution

All tool cards are **rendered immediately** when the tab loads, each showing a spinning loader. Checks for every tool run **concurrently** — results appear card by card as each check completes, rather than waiting for all checks to finish.

### Checks Performed

Each tool card runs the following checks:

| Check               | What it verifies                                                 |
| ------------------- | ---------------------------------------------------------------- |
| **Binary**          | Tool binary exists and is executable in `PATH`                   |
| **Auth**            | Authentication status (`ok` / `missing` / `expired` / `unknown`) |
| **Config JSON**     | Main config file is valid JSON (if present)                      |
| **MCP Config JSON** | MCP config file is valid JSON (if present)                       |

### Result Indicators

- ✅ **Pass** — check succeeded
- ⚠️ **Warning** — present but not ideal (e.g. unknown auth state)
- ❌ **Fail** — critical issue requiring action

---

## 9. Update

![Update](../tests/screenshots/en/08.update.png)

The **Update** tab checks for and applies updates to your AI tools and the inventory tool itself.

### How Updates Work

The desktop UI ultimately runs `node dist/cli.js update <tool>` (`ai update …`) underneath. The command line printed on each card comes from [`src/tools.ts`](../src/tools.ts) (`TOOL_UPDATE`) plus a package-manager-specific self-update suggestion.

| Target                            | Printed command (`<cmd> <args…>`)                                                                                                                                                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code                       | `claude update`                                                                                                                                                                                                                                    |
| GitHub Copilot CLI                | `copilot update`                                                                                                                                                                                                                                   |
| Cursor                            | `agent update`                                                                                                                                                                                                                                     |
| OpenAI Codex                      | `codex upgrade`                                                                                                                                                                                                                                    |
| Google Gemini CLI                 | `gemini update`                                                                                                                                                                                                                                    |
| Aider                             | `pip install -U aider-chat`                                                                                                                                                                                                                        |
| OpenCode                          | `opencode upgrade`                                                                                                                                                                                                                                 |
| AI Shelf (**self** / **desktop**) | **Installed NSIS app**: GitHub Release check on startup; in-app download with progress and restart to install (**Download & upgrade desktop** on the Update tab). **From source / dev**: `pnpm` / `yarn` / `npm` global update command as detected |

Packaged CLIs use npm registry metadata (`TOOL_NPM_PACKAGE`). Tools without npm packages (Aider, OpenCode, Crush, Goose) use GitHub Releases (`TOOL_GITHUB_REPO`). The installed desktop app uses `electron-updater` and `latest.yml` on GitHub Releases.

### Per-Tool Cards

Each card shows:

- Tool logo and name
- Currently installed version
- Update status (up-to-date / update available)
- The exact update command being run

### Re-check All

The **Re-check All** button at the top re-runs the version scan for all tools without applying any updates, useful for refreshing the status after a manual update.

---

## 10. Costs

**Costs** is an Inventory left-rail section (no dedicated screenshot asset yet). It aggregates spend and budgets across supported paid CLI providers so you can decide where cost goes—not only see totals.

Typical capabilities:

- Daily rollups and provider breakdowns (Claude, Codex, Cursor, Gemini, Copilot where credentials allow; OpenCode, Crush and Goose read from their local session data with no key; Aider is shown as not available because it keeps no readable usage history)
- Weekly budget targets and attribution by tool
- A profile group can open this calendar week: which repository, what ran, and the cost a local transcript can price. Supplier totals stay on this page
- Credentials stored via OS `safeStorage` when available; some providers need API keys or account cookies configured in-app

Open **Inventory → Costs** from the header, or jump via the command palette.

---

## 11. Tools

**Tools** is a top-level mode (left rail of utility panels). No dedicated screenshot assets yet; regenerate later via `pnpm gen:docs-assets` when capture coverage expands.

| Panel           | Purpose                                                                   |
| --------------- | ------------------------------------------------------------------------- |
| **Codec**       | Hash / encode / decode / image Base64                                     |
| **Crypto**      | AES / RSA / ECDSA helpers                                                 |
| **Time**        | Timestamp and timezone conversion                                         |
| **Cron**        | Cron expression helpers                                                   |
| **Regex**       | Test / replace with presets                                               |
| **JSON**        | Format / minify                                                           |
| **Markdown**    | Preview (including Mermaid fences)                                        |
| **Mermaid**     | Diagram editor with templates, live preview, and SVG export               |
| **YAML ↔ JSON** | Convert between YAML and JSON                                             |
| **JWT**         | Decode / inspect tokens                                                   |
| **UUID**        | Generate / validate UUID and NanoID                                       |
| **Diff**        | Side-by-side text compare                                                 |
| **System**      | Live load, the heaviest processes with stop, and an AI report             |
| **Ports**       | Running dev servers: search, open, or stop, also inside WSL               |
| **WSL**         | Distro state, shell, files, IP and stop; path convert; `wsl.exe` commands |

Dual-pane Tools layouts adapt with container queries on narrower windows.

---

## 12. Tasks

**Tasks** is a top-level mode for prompts you run again and again. No dedicated screenshot assets yet.

What you can do:

- Create a task from scratch or from a **built-in template**: a name, a prompt, and optionally a profile and an agent tool
- Optionally write **optimization notes**. **Optimize prompt** opens a separate terminal and asks the agent to revise the task prompt in rounds. The task is not run, and the revised text is not saved; copy it back if you want to keep it
- A prompt can use `{{name}}` placeholders. Running it asks for the values first. `{{branch}}` comes from git in the task's folder, `{{selection}}` from the clipboard, and `{{file}}` from a file picker. Other names remember the last value
- Click a task card: AI Shelf switches to that profile, opens a new pane with the agent CLI (the profile's default tool unless the task overrides it), and sends the prompt once the agent is ready
- A task keeps one terminal: while it is open the card shows **Terminal open**, and a click switches to it instead of sending the prompt again
- Each run is saved with the prompt that was sent, how it ended, and the terminal output. Claude Code runs also store tokens and estimated cost. Open a task's history to read a run or replay the terminal
- The session is an ordinary interactive terminal, so you can answer questions, approve tools, or take over at any point
- Edit, duplicate, or delete tasks; **Open tasks folder** shows the files

If the agent stops on a start-up dialog (folder trust, login), the prompt waits until you answer it. Tasks live under the app data `tasks/` folder; the format is in [tasks.md](tasks.md).

---

## Notes

- Screenshot order and filenames for Overview–Update are generated by `tests/e2e/screenshot.spec.ts` into `tests/screenshots/en/` (this page) and `tests/screenshots/zh/` ([pages.zh-TW.md](pages.zh-TW.md)). Instructions, Costs, Tools, and Tasks are documented without PNGs until capture coverage expands.
- Regenerate all README/docs images before a release: `pnpm gen:docs-assets` on Windows (see [RELEASE.md](RELEASE.md)).
- If tab labels or order change, update this document (`pages.md`, `pages.zh-TW.md`) and screenshot tests together to keep docs and automation aligned.
