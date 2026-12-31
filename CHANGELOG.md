# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

GitHub Releases use the matching `## [x.y.z]` section here as the release description (see `scripts/release-notes.mjs` and `.github/workflows/release.yml`).

## [Unreleased]

## [6.1.1] - 2026-12-31

Fixes for right-click paste and for terminals handed back from a phone.

### Fixed

- **Remote access** — When a phone handed a terminal back, the pane on the computer could stay scrambled until it was reloaded.
- **Right-click pasted twice in WSL and SSH terminals** — With **Right-click to paste** on, Claude Code also saw the click and pasted again. The click now stays with AI Shelf. Turn the setting off to let programs use the right button.

[6.1.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v6.1.1

## [6.1.0] - 2026-12-30

Safer config edits, terminals that stay in step with your profiles, and easier Ports, System and WSL tools.

### Added

- **Ports: dev servers first** — Tools → **Ports** opens on the dev servers that are running, with **Open** and copy URL. One search box finds a port, process, pid or WSL distro, and says when a port is free.
- **Ports: stop servers inside WSL** — A server in a WSL distro can be stopped from the list. One that ignores the request can be forced after a second confirmation.
- **System: top processes** — Tools → **System** lists the processes using the most memory or cpu, and can stop one. The AI report now also reads those process names and the WSL ports.
- **WSL: distro controls** — Tools → **WSL** opens on your distros: state, open a shell, open files, IP, and stop. Stopping says how many AI Shelf terminals are open in the distro.
- **One view failing no longer blanks the window** — If a view cannot be shown, only that area reports the error. Your terminals keep running.
- **Sidebar: close any terminal** — Terminals of any profile can be closed from the sidebar, also with the keyboard.

### Changed

- **Safer stop** — Before stopping, AI Shelf checks that the same process still owns the port. System, WSL and Docker processes are protected, and Enter no longer confirms.
- **Closing a terminal ends what it was running** — On macOS and Linux, a foreground program that ignores the request is ended 5 seconds after its terminal closes, or 1 second after the app quits. Programs left in the background on purpose, such as with `nohup` or `tmux`, keep running.
- **Broken tool configs are left alone** — Editing MCP servers in a config file with a syntax error now fails and names the file. A Codex `config.toml` with an error shows no servers until it is fixed by hand.
- **Older versions and large layouts** — Version 6.0.0 and earlier cannot read a profile saved with more than 4 panes. Keep this in mind if you downgrade or sync with a computer on an older version.

### Fixed

- **Remote access** — Scrolling a terminal on the phone scrambled the same pane on the computer. The pane now draws the phone's size while **Fit to phone** is on, and fills its space again when the phone leaves.
- **Wide tables on the phone** — Wide tables and code blocks in Claude Code can be scrolled sideways from the phone: rest your finger on one until the terminal is outlined, then drag. A plain sideways swipe still changes terminal.
- **Ports** — A WSL port was listed once per running distro. IPv4 and IPv6 rows of one server are now a single row.
- **System** — Network speed was empty on Windows in languages other than English. The AI report is kept when you switch tools.
- **WSL** — Paths and commands use your default distro instead of assuming Ubuntu, `//wsl$/…` paths convert correctly, and **Get IP** no longer starts a stopped distro.
- **Terminals** — Panes no longer get lost when you switch profile while one is starting. Deleting a workspace closes its terminals. If a folder is missing at startup, the pane keeps its settings and offers to try again.
- **Layouts** — Profiles with 5 to 8 panes are saved. Before, they went back to the last layout with 4 or fewer.
- **MCP servers** — Adding a server could replace a config file that had a syntax error, turning a Codex server on or off could break Windows paths and multi-line lists, and changing one OpenCode server removed settings from the others.
- **Backup** — A damaged backup is refused before anything is replaced, restored layouts are no longer overwritten at restart, and exporting an older config snapshot gives that snapshot instead of the current file.
- **WSL start** — The app no longer freezes while WSL starts, and Claude panes continue their conversation.
- **Cost page** — Reading a long Codex history no longer freezes the app. GitHub Copilot totals now match the chosen period.
- **Profiles** — Renaming or deleting a group no longer brings back old copies of its profiles. Copies that already exist can be deleted by hand.
- **Open in external terminal** — When a terminal program is not installed, the next one is tried instead of reporting success.

### Security

- **Sign-in window** — Pages in the sign-in window can no longer reach the app's own functions, such as opening terminals or editing config files.
- **Dependencies** — Removed unused packages and updated others. Known advisories in shipped packages went from 83 to 1, which is low severity.

[6.1.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v6.1.0

## [6.0.0] - 2026-12-29

Control your open terminals from a paired phone browser, end-to-end encrypted, and open a single profile in WSL.

### Added

- **Remote access** — A paired phone browser can see the open terminals, read and scroll their output, and type into them. It is off by default and is turned on in **Settings → Remote access**. The desktop app has to be running. The phone reaches it through Tailscale or another HTTPS address. See the [remote access guide](docs/remote-access.md).
- **Pairing and encryption** — A phone is paired once, with a QR code and a 6-digit code typed on the computer. Terminal output and keystrokes are end-to-end encrypted between the phone and the computer. A paired device can type into every open terminal, the same as sitting at the computer.
- **Terminals on the phone** — The list shows one workspace at a time, grouped by profile, with terminals waiting for input first. From the phone you can start a new terminal, close one, and swipe sideways to change terminal. The phone page has its own theme choice.
- **Local network access** — An optional setting, off by default, lets a phone on the same network connect over plain HTTP without a tunnel. Output and keystrokes stay encrypted, but the page itself can be altered by someone who controls the network, so use it only on a network you trust.
- **Connected devices** — While a paired device is connected, the title bar shows how many. Its menu disconnects a device, which then stays paired but cannot connect until it is allowed again in Settings.
- **WSL per profile** — On Windows, Profile settings → **Connection (WSL / SSH)** can open every terminal of that profile in a chosen WSL distro. The shell in Settings and other profiles are not changed. The profile folder can be a Linux path such as `/home/you/project`.

### Fixed

- **Sidebar reorder** — Dragging a profile to reorder it works again when there are several workspaces. The whole row can be dragged, and a line shows where it will land.
- **Title bar overlap** — The scanning text no longer pushes **+ Pane** under the **Commands** button at the default window size.

### Changed

- **Documentation visuals** — Refreshed the page screenshots and README demo GIFs for v6.0.0.

[6.0.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v6.0.0

## [5.6.1] - 2026-12-07

Stay on the cost page when a saved token or session can no longer be queried.

### Fixed

- **Expired cost credentials** — An expired token or session no longer sends the cost page to a login URL or opens that page in the system browser. The tool is marked **Can't query**, and that cost stays blank until the credential is updated.

### Changed

- **Documentation visuals** — Refreshed the page screenshots and README demo GIFs for v5.6.1.

[5.6.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.6.1

## [5.6.0] - 2026-12-07

Search output across open terminals, resume Codex and Cursor conversations, and open Inventory on the last scan.

### Added

- **Search output** — Ctrl/Cmd+Shift+F searches the output kept for open terminals, in every profile. Each result names the profile and the pane, and Enter opens that pane.
- **Resume Codex and Cursor** — A Codex conversation reopens with `codex resume` when its saved folder still matches. A Cursor agent chat is pinned with `agent create-chat` and continued with `agent --resume`.
- **Revise a task prompt** — A task can store optimization notes. Those notes are not sent when the task runs. **Optimize prompt** saves the task, then opens a separate terminal and asks the agent to revise the prompt in rounds. The revision stays in that terminal for you to copy back.
- **Codex and Cursor cost estimates** — Pinned Codex and Cursor conversations show tokens and a list-price estimate on the cost page, in this week, and on the pane status bar. SSH, WSL, and panes with no pinned conversation stay blank.

### Changed

- **Settings in the terminal column** — Settings open in the terminal area. Closing them, pressing Escape, or picking a profile puts the same panes back.
- **Inventory opens on the last scan** — Results are kept in the app data directory. Only tools whose executable or config files changed are detected again, and auth commands stay cached until those files change.
- **Documentation visuals** — Refreshed the page screenshots and README demo GIFs for v5.6.0.

[5.6.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.6.0

## [5.5.0] - 2026-12-04

Hand work from one pane to another, finish a change review as a pull request, and open this week's usage for a profile group.

### Added

- **Send from a pane** — The pane header can paste this pane's changes, its last reply, or the previous command output into another open pane, or drop that text into a task draft. The destination keeps its own conversation.
- **Open the worktree folder** — When a pane has a linked worktree, the status-bar folder button offers two paths: this folder, and either the worktree Claude entered or the main checkout. A drive-letter worktree opens as that drive path. A worktree on the Linux filesystem opens as `\\wsl$\<distro>\…`.
- **Finish from change review** — The review dialog can commit the files it lists, push the current branch, and open a pull request. The commit does not take other staged files with it, and the push is never a force push.
- **This week** — A profile group opens this calendar week: which repository, what ran, and a local cost where a transcript can price it. The supplier daily total sits beside that. Codex and Cursor join the conversation list.

### Fixed

- **Last reply from Codex and Cursor** — Reading the latest assistant message works for those transcripts too, so handing a reply to another conversation returns that text.
- **Profile backups** — Sync keeps up to 500 profiles and layouts, so a library larger than 60 profiles can back up again.
- **Update dialog** — The glow fills the header from the top and fades out evenly. The version pills share the same height.

[5.5.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.5.0

## [5.4.0] - 2026-11-27

Rearrange the panes you already have, bring back one you just closed, and choose how much the others fade.

### Added

- **Reopen a closed pane** — Ctrl/Cmd+Shift+T brings back the last pane you closed, up to the newest 10, in the main window or a view window. It keeps the folder, the title, and the Claude conversation when that can resume. The same action is in the command palette and on the empty state. Closing a whole view window is not remembered.
- **Layout presets** — Columns, Rows, Grid, or Main + side rearrange the panes already on screen. Nothing is opened or closed. Use the **Layout** menu, the command palette, or Alt+Shift+1–4. View windows have the same menu and shortcuts.
- **Dim unfocused panes** — A terminal setting with Off, Subtle, Normal, or Strong. Normal is the previous look. It applies live in the main window and in view windows.
- **Open the folder** — A button next to the path in the status bar opens that folder in the file explorer. It is hidden for SSH panes.
- **Notifications you cannot see** — A minimized pane, or a pane in another profile, can notify when a long command finishes or the bell rings. Choosing the notification switches to that pane.

### Changed

- **Split panes** — Dropping a pane on the centre swaps the whole pane. Dragging a divider stays smooth and stops at a minimum pane size. Double-click or Enter on a divider equalizes that row or column, and the arrow keys nudge a focused divider. A narrow pane header folds the extra actions into a more menu.
- **Panel motion** — Settings sections, profile dialog tabs, and a newly added pane fade in with the same timing as switching modes.
- **Documentation visuals** — Refreshed the terminal screenshots and README demo GIFs.

### Fixed

- **Agent status light** — The blue dot keeps the same pulse when you switch profiles, instead of restarting.

[5.4.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.4.0

## [5.3.1] - 2026-11-20

View windows show each terminal's folder and whether its agent is waiting, and inventory no longer sends Claude a prompt just to read the model.

### Added

- **View-window sidebar** — Each row shows the terminal's folder under the title, and the same running, waiting, or stalled light as the main sidebar (on the icon when the sidebar is collapsed). The pane header gets the status dot too.

### Fixed

- **New terminal in a view window** — The menu lists installed AI CLIs again. It had been offering only the plain shell.
- **Claude model detection** — Inventory and doctor read the model from Claude's settings files. They no longer run `claude config get model`, which current Claude Code treats as a prompt: a paid request that waited out the timeout on every scan.

### Changed

- **Faster scans** — Doctor, update, and the skills, MCP, and config inventory skip remote model-list fetches. Overview and per-tool text output do the same. `inventory models` and `--json` still load the full list.
- **Update check** — Looking up the latest npm versions no longer freezes the app. A successful lookup is reused for an hour.
- **Inventory** — Overlapping scans share one run instead of each starting a full detection.

[5.3.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.3.1

## [5.3.0] - 2026-11-20

Terminals stay put when you switch away, and you can see what an agent changed, resume an old Claude conversation, and read what a pane spent.

### Added

- **Attention inbox** — The title bar lists panes that are waiting for input, finished, or exited with an error, including a pane in another profile or a view window. Choose one to jump there. Ctrl/Cmd+Shift+J goes to the next waiting terminal. A pane you are already looking at is left off the list.
- **Conversation history** — Search past Claude Code conversations and resume one in a new pane, or focus the pane that already has that conversation. Open it from the command palette.
- **Pane usage** — A Claude pane with a known conversation shows its tokens and estimated cost in the status bar, with input, output, and cache in the tooltip. Sub-agent calls are included. Panes without a pinned session, including WSL and SSH, show nothing.
- **Review agent changes** — In a git folder, the status bar counts files changed since the pane's baseline. The review lists added, modified, and deleted files with a diff, and can restore one file. Reset the baseline when you want a fresh start. SSH panes explain why this is unavailable.
- **Task variables** — A task prompt can use `{{name}}` placeholders. Running it asks for the values first. `{{branch}}` comes from git in the task's folder, `{{selection}}` from the clipboard, and `{{file}}` from a file picker. Other names remember the last value. The "Explain a code snippet" template uses them.
- **Task run history** — Each run is saved with the prompt that was sent, how it ended, how long it took, and the terminal output. Claude Code runs also store tokens, estimated cost, and the conversation. Open a task's history to read a run or replay the terminal, and delete one run or clear the finished ones. The card shows the last run.
- **Instructions** — Inventory lists instruction files (CLAUDE.md, AGENTS.md, Cursor rules, Copilot instructions, and the others), for your user account and for a project folder. Edit one, compare two, or copy one into the others after a per-file diff. Existing files get a backup, and a file that changed after the preview is skipped.
- **Hooks and permissions** — From the Claude Code card in Config, edit allow, ask, and deny rules, the default mode, extra directories, and command hooks for your user, project, and local settings. Save shows a diff first, rewrites only those sections, and keeps a backup.
- **Help** — A ? button beside Commands, in every mode, opens the app version, links to the repo, release notes, and issues, and the keyboard cheatsheet. The command palette can open it too.

### Changed

- **Scrollbar** — The scrollbar stays visible while a pane has scrollback, so you can see where you are and drag to jump. Full-screen programs still hide it. **Always show scrollbar** in terminal settings is on by default.
- **Switching terminals** — Changing profile or pane keeps the terminal mounted, so scrollback and a full-screen program stay instead of replaying the backlog. Terminals you have not shown for a while are released. Switching to a profile that already has terminals no longer flashes the empty state.

[5.3.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.3.0

## [5.2.1] - 2026-11-20

View windows can split, pick a tool for a new terminal, and rename panes.

### Added

- **View-window new terminals** — Pane headers in a view window have split right and split down, same as the main window (the new pane uses that pane's tool and folder). The title bar has a **New terminal** menu for a plain shell or any installed AI CLI, opened beside the focused pane. The sidebar **New terminal** button is unchanged.

### Fixed

- **Rename in a view window** — Double-click a pane header or a sidebar title in a view window to rename that terminal. Renaming from the main sidebar also applies when that profile is not the one open in the main window, and the name is saved with the profile.

[5.2.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.2.1

## [5.2.0] - 2026-11-13

Tasks run from the card and reuse the same terminal until you close it.

### Changed

- **Task cards** — Click a task card to run it. A task keeps one terminal: while it is open the card shows **Terminal open**, and a click switches to that terminal (activating its profile or focusing its view window) instead of sending the prompt again. The pane stores the task id in the profile layout so the link survives a restart. Close the terminal to run the task again.

### Fixed

- **Task re-run** — A pane that starts a **new conversation** drops its task link so the card runs the prompt again instead of switching to an empty terminal.

[5.2.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.2.0

## [5.1.0] - 2026-11-13

Tasks replace AI Flow, profile view windows gain a terminal sidebar, and terminal chrome is sharper across themes.

### Added

- **Tasks mode** — Save prompts you use often and run one in a profile with a single click. AI Shelf switches to the profile, opens a new pane with its agent CLI (or the tool the task names), and sends the prompt once the agent is ready. If the agent shows a start-up dialog such as folder trust or login, the prompt waits until you answer it. Five built-in templates are included. Tasks are files under the app data `tasks/` folder.
- **View-window terminal sidebar** — A profile view window lists its terminals in a collapsible sidebar: click to switch, close per row, or start a new terminal. One pane is visible at a time while the others stay mounted so scrollback and TUI state survive. Drag a main-window sidebar row into a view window to move that terminal. Closing the view window closes every pane in it (with a busy prompt when an agent is running).

### Removed

- **AI Flow** — The AI Flow mode is replaced by Tasks (breaking). Headless `claude -p` runs, DAG phases, gates, retries, schedules, run history, webhooks, Slack notifications, flow chat authoring, and the `ai-shelf flow` CLI commands are gone. On first start, each existing `.flow.md` becomes a task with the same prompt (phase markers removed; `runner: http` flows are skipped). The `flows/` and `runs/` folders are left on disk. The every-minute `flow due` job in Task Scheduler, launchd, or systemd is removed. Usage no longer attributes spend to flows. Alt/Option+4 now opens Tasks, and a custom shortcut for AI Flow carries over.

### Changed

- **Terminal title bar** — Profile chip, Folder, and **+ Pane** move into the app title bar on the main window, returning vertical space to the panes. Narrow layouts collapse Folder to an icon and tuck the panes-left hint so **+ Pane** stays clear of the caption buttons.
- **Terminal focus and broadcast** — Pane header actions stay on the focused pane and appear on keyboard focus elsewhere. The broadcast hint shows in-pane for four seconds when broadcast turns on, without a duplicate title-bar badge.
- **Status bar** — Click the cwd to copy it. Pane headers keep the git branch (click to open the worktree dialog); pid and grid size live in the shell tooltip.
- **Warm theme contrast** — Chrome text tokens split into readable muted, subtle, and dim steps instead of sharing one low-contrast grey.
- **Dark theme ramp** — Terminal chrome derives from one cool blue-grey hue aligned with inventory, with elevation and border steps, sky-accent focus, and an xterm palette where every colour except black clears 4:1 contrast.
- **Documentation visuals** — Refreshed terminal screenshots and README demo GIFs for the updated chrome.

### Fixed

- **xterm padding** — Prompt and output no longer hug the pane edge.

[5.1.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.1.0

## [5.0.0] - 2026-11-13

Terminals can move into their own windows, profiles can run over SSH, and Windows updates install without the setup wizard.

### Added

- **Title bar** — Mode tabs (Terminal, Inventory, Tools, AI Flow) and the header actions sit in the window caption. Empty space drags the window, and a double-click maximizes it. AI Terminal and Settings keep the native title bar.
- **Profile view windows** — Drag a pane outside the window to open a view for that profile. A view holds several panes of one profile, refuses a pane from another profile, and comes back with the same layout and position after a restart. Closing the view closes its terminals, and asks first when an agent is busy.
- **SSH remote profiles** — A profile can run every pane through the local OpenSSH client (host, user, port, jump host, and remote directory). Keys, the agent, and `~/.ssh/config` stay on the machine. A missing client or a failed connection is reported instead of opening a local shell. `ai-shelf session` uses the same path.
- **Command marks** — OSC 133 marks let you jump between prompts, copy the last command's output, and see its exit code and how long it ran.
- **Sidebar running lights** — Each terminal row, and each profile row, shows when a command is running, waiting for input, or stalled. Shells that emit OSC 133 are the source of truth, including profiles you are not looking at.
- **Automatic pane titles** — A program that sets the terminal title (OSC 0 or 2), such as Claude Code's task summary, names the pane. A title you type yourself still wins, and it is not saved across a restart.
- **Long-command notifications** — A command that runs for at least 10 seconds in a pane you are not watching can raise a notification with the command, the exit status, and the duration. Bell, OSC 9, and OSC 777 notifications use the same rule. The threshold is under Alerts.
- **OSC 52 clipboard** — A terminal can write the clipboard only when you allow it. The setting is off, ask, or always, and ask is the default. Read requests are ignored.
- **Command history** — Ctrl/Cmd+Shift+H opens a searchable list for the focused pane or the whole workspace. You can jump to the output, copy it, run the command again, or save it.
- **Keyboard pane layout** — Swap a pane with its neighbour, nudge the nearest divider, or make every split the same size. The shortcuts can be changed in Settings.
- **Maximize, font size, path links, and file drop** — Maximize the focused pane without changing the saved layout. Ctrl/Cmd with plus, minus, or 0 changes the terminal font (8–32 pt; 0 returns to 14). A relative `file:line` path is clickable when that file exists. Dropping files into a pane pastes their paths.
- **Git in the status bar** — The focused pane shows its branch, or a short SHA when detached, plus a mark for a linked worktree and a dot when tracked files have changes. From the pane menu you can open the same tool in a new worktree.
- **Resume Claude Code** — A restored Claude Code pane continues the previous conversation when the session file is still on disk. The setting is on by default. **Start new conversation** drops the saved id. WSL panes are left unchanged.
- **Windows setup window** — A setup app in `installer/` can show Install, Update, and Reinstall around the existing NSIS payload, including a folder choice and progress. A scripted `/S` install, or a machine without WebView2, still runs the NSIS wizard. This tag's GitHub asset is still `AI-Shelf-Setup-5.0.0.exe`; the release workflow does not build or attach the custom setup program yet.
- **Silent desktop updates** — On Windows, an update no longer opens the NSIS wizard. The app shows download progress, warns when a restart would close terminals or stop a flow, and after relaunch links to the release notes. Installing 5.0.0 itself does not show that toast; the next update does.
- **Billing toast** — Once each day, a short toast appears when the last seven days of spend, Claude extra usage, or a limited Cursor on-demand budget reaches 90%.

### Changed

- **Documentation visuals** — Refreshed README and docs screenshots, and the terminal demo GIFs, for the title bar.
- **Dialogs** — Dialogs open centered, stay inside the window, and can be dragged by the header. Profile create and settings keep the actions on screen while the form scrolls. Closing a busy pane focuses Cancel. The paste confirmation says that Esc cancels.
- **Character width** — The terminal uses Unicode 11 widths, so emoji and CJK glyphs take the right number of columns.

### Fixed

- **Window placement** — The main window and AI Terminal remember position, size, and maximized state on this machine, and move onto a connected monitor instead of opening off-screen.
- **Display scale** — Moving a window onto a monitor with a different scale refits the terminal and the shell.
- **Costs tab** — The connected-tool count includes local-data tools. Claude extra usage for the billing cycle is shown on its own and is no longer added to the selected period total.

[5.0.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v5.0.0

## [4.3.8] - 2026-11-05

AI Flow chat is easier to author, tool previews can be enlarged, and Cursor cost decisions show real spend.

### Added

- **Profile sidebar collapse** — Collapsing the profile sidebar slides the column and its gutter down to the icon rail. The list keeps its open width while the column clips, so labels do not wrap mid-transition.
- **Live preview zoom** — Markdown and Mermaid previews share a pane with vertical resize, zoom controls, Ctrl+wheel scaling, and a full-screen dialog.
- **Motion across the app** — Loading states use a shared typing-dot indicator. Dialogs rise in and out, toasts slide, the mode switch and inventory nav show a sliding active highlight, and list pages stagger in.

### Changed

- **AI Flow chat** — The conversation sits beside a scrollable flow preview. Example prompts, clear, and copy are available, and the composer stays pinned while a draft is generating.

### Fixed

- **Profiles workspace on the terminal sidebar** — The default Profiles workspace is left out of the terminal sidebar when it only duplicates profiles that already live in other workspaces. Opening the terminal no longer lands on that full list. Profiles you created in that workspace, and a Profiles workspace that is still the only one, stay where they are.
- **Cursor in Cost decisions** — Week spend, tool totals, and the remaining-allowance line include Cursor again. Included usage no longer collapses to $0 when the dashboard zeroes per-request cents, and a balance under $5 is no longer shown as whole dollars.

[4.3.8]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.3.8

## [4.3.7] - 2026-11-05

Neighboring profile and workspace switches slide into place, and the desktop stays responsive through output bursts, sleep, and Claude's first frame.

### Added

- **Profile and workspace motion** — Moving to the next or previous profile slides the sidebar highlight, the profile badge, and the terminal stage. A jump that skips profiles, or that crosses groups, fades instead. The workspace switcher uses the same direction, including when the wheel wraps from one end of the list to the other.

### Fixed

- **Output bursts and wake from sleep** — Terminal output stays in pieces and is sent in small slices, so a large burst no longer copies into one growing string and blocks the main process until Windows marks the window not responding. The same backlog arrives when ConPTY wakes from sleep. On resume the app wakes the console host, repaints the window, and rebuilds a lost WebGL context.
- **Claude's first frame** — Opening Claude no longer parses its full-screen redraw on the default grid and then fits the pane, which wrapped one row into a stack. The attach snapshot is replayed once at the PTY's own size, a duplicate tail that also arrives on pty-data is dropped, and the pane fits after the backlog is in. Switching between the WebGL and canvas renderers fits the pane again so rows do not smear.

[4.3.7]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.3.7

## [4.3.6] - 2026-10-28

AI Flow phase 2b, background agent status, rebindable shortcuts, and sturdier terminal, usage, and inventory behavior.

### Added

- **AI Flow phase 2b** — A flow or phase can bind a terminal profile (working folder and tool) and an `env:` map. Phases can run together via `depends_on` and `max_parallel` (default 4). Saving or running checks that branches, dependencies, and webhook URLs are valid; an invalid flow shows an error and cannot be run. Notifications and webhooks (`notify:`, Slack, or any URL) report the outcome and never fail the run. Run history keeps 200 runs per flow by default (`history_max_runs` / `history_max_days`); Settings can clean them up now. A flow with more than 200 runs drops the oldest after its next run.
- **Run when the app is closed** — AI Flow can register the every-minute `flow due` job with macOS launchd and Linux systemd user timers, as well as Windows Task Scheduler. Linux explains when `systemctl --user` is unavailable.
- **Background agent status** — Panes in profiles you are not viewing are tracked for waiting, finished, and error. Coloured badges appear on the sidebar and the workspace switcher, and clear when you open that profile. Notifications are titled with the profile and pane; a click switches there and focuses the pane. The tray count includes those panes.
- **Paste confirmation** — A paste longer than 5 lines or 2048 characters, or a broadcast paste, asks first. The dialog shows a preview, counts, and a warning when a pane has bracketed paste off. You can paste as typed, paste as one line, or cancel. The Edit menu and middle-click use the same check. With broadcast on, a confirmed paste reaches every target pane.
- **Rebindable shortcuts** — Every app shortcut can be changed or turned off under Settings. A disabled shortcut is passed through to the shell. The cheatsheet, tooltips, and empty-pane hints show the bindings you set.
- **WSL shell and ports** — On Windows, Settings can open terminal panes in a chosen WSL distro. The Ports list includes listeners from running distros, tagged with the distro name. Stop stays disabled for those rows.
- **Usage from local session files** — OpenCode, Crush, and Goose usage is read from their local databases, without an API key. Aider is listed as not available, with the reason.
- **Richer inventory scan** — Claude MCP servers are reported by user, local, and project scope. Copilot, Codex, and OpenCode skills are scanned. Gemini sign-in is detected from the presence of credentials, without reading them. Config lookup honors `CLAUDE_CONFIG_DIR`, `XDG_CONFIG_HOME`, and `CODEX_HOME`. OpenCode MCP sync writes OpenCode's own `mcp` key.
- **Terminal log cleanup** — PTY logs are trimmed by age (14 days), total size (200 MB), and count per tool (50). Logs for a running PTY, or an exited PTY whose pane is still open, are kept. The agent health-check interval is a setting (default 6 hours) and applies without a restart.

### Changed

- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIFs for the current UI.

### Fixed

- **Flow phase loop guard** — A `next:`, `on_fail:`, or `on_reject:` that jumps back to an earlier phase is rejected when the flow is saved or run. The sequential runner still stops with "Phase loop detected" after `phases × 3` phase executions. Configured `retry:` attempts do not count toward that limit.
- **Flow run matching** — Run history and flow deletion match run directories to the exact flow id (from `state.json`, else the parsed run name), so deleting `review` no longer removes or lists runs of `multi-agent-review`.
- **`ai update` timeouts** — Tool updates now stream package-manager output live, allow up to 10 minutes instead of being killed after 10 seconds, report a timeout separately from a failed exit, and `ai update self` uses the package manager that actually installed ai-shelf.
- **Terminal broadcast toggle** — Turning broadcast input on or off now takes effect immediately in panes that are already open, instead of only after some unrelated pane setting changed.
- **`ai-shelf tui` database closed under the TUI** — The command now waits for the TUI to exit before closing the database, and quitting stops the PTYs it started instead of calling `process.exit` mid-session.
- **Phantom `running` CLI sessions** — Sessions record their PTY pid and owning process; exiting the CLI/TUI (including `Ctrl+C` and `SIGTERM`) stops its PTYs, `session list` clears rows whose process is gone, and `session stop` can stop a session started by another `ai-shelf` process.
- **Cross-process `exec` errors** — `session exec` and `profile exec [--broadcast]` explain that a session running in another `ai-shelf` process can only receive commands from that process, instead of reporting "No running session".
- **Duplicate CLI error output** — Failed commands print one `Error: …` line and exit with code 1; stack traces appear only with `AI_SHELF_DEBUG=1`.
- **`session create` / `session start` hang and crash** — Both stay attached to the PTY (exit the shell or press `Ctrl+]`), then stop it cleanly without writing to a closed database.
- **Copilot / Cursor config paths on macOS and Linux** — Copilot settings, instruction and MCP files under `~/.copilot` (or `COPILOT_HOME`) and Cursor's per-platform `settings.json` are now found outside Windows instead of being looked up with hard-coded backslashes.
- **Ctrl+W in terminal** — Ctrl+W inside a terminal pane now reaches the shell (delete previous word) instead of closing the pane; use Ctrl+Shift+W to close a pane from the terminal.
- **Find in terminal clipboard** — Stepping through Ctrl+F matches no longer overwrites the clipboard with the matched text when copy-on-select is on.
- **Flow runs on quit** — Quitting or relaunching the app now cancels in-flight AI Flow runs and kills their agent process trees, and runs left "running" by a previous session are marked failed on startup.
- **Attention beep** — The pane attention sound plays through to the end.
- **Cloud sync** — Only one cloud sync runs at a time, so a background sync and a manual sync cannot both push the next revision.
- **Profile delete** — Deleting a profile stops its terminal sessions in every workspace, not only the one on screen.
- **Missed flow schedules** — A flow that has run before catches up its most recent missed slot within 24 hours. A flow that has never fired does not catch up.
- **Flow retry** — A retried phase deletes the previous output file, so a truncated file is not treated as success.
- **Flow memory and ids** — Finished runs are released from memory, captured stderr is capped at 256 KB, and flow ids with path separators, `..`, or reserved characters are rejected.
- **Relaunch** — Restarting from the app quits normally, so layout is saved and terminals are stopped.
- **Weekly usage alerts** — Weekly spend is not replaced by the whole-period total when a week has no daily data.
- **Gemini quota day** — The free-tier daily count uses the Pacific-midnight quota day and reports when it resets.
- **Inventory false servers** — Codex env sections and Gemini's MCP allow/exclude block are no longer counted as MCP servers.
- **Linux port list** — `ss` output that includes a protocol column or an interface suffix is parsed, so Ports can list listeners on Linux.

[4.3.6]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.3.6

## [4.3.5] - 2026-10-07

Emoji navigation glyphs and a tighter guard against duplicate CJK input.

### Changed

- **Navigation icons** — Inventory and Tools rails, and the command palette, use the original emoji glyphs again so those lists are easier to scan.
- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIFs for the current UI.

### Fixed

- **CJK IME duplicate text** — The commit guard injects text only when a blur interrupted xterm's finalize and that commit is still missing, and it tracks only the current composition so earlier text is not repeated.

[4.3.5]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.3.5

## [4.3.2] - 2026-10-07

Mermaid diagram tools, navigation and terminal polish, and sturdier npm publish CI.

### Added

- **Mermaid tools** — Dedicated Tools panel with diagram templates, live preview, Markdown fence copy, and SVG copy/download.
- **Mode shortcuts** — Alt/Option+1–4 switches Terminal, Inventory, Tools, and AI Flow (also listed in the cheatsheet).

### Changed

- **Navigation icons** — Lucide line icons replace emoji in the rails and command palette; Tools rail is grouped with a filter box.
- **Workspace dropdown** — Replaces the workspace slide carousel with a dropdown (avatar, counts, ←/→ / scroll cycling, new / rename / delete).
- **Terminal empty states** — Centered empty-profile card with open / folder actions; quieter pane-limit hints; numbered untitled panes; even split when adding panes.
- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIFs for the current UI.

### Fixed

- **npm publish CI** — Treat misleading `E404` on publish as auth failure; support OIDC Trusted Publishing, verify `NPM_TOKEN` before publish, and allow npm-only republish via workflow dispatch.
- **Missing default CLI** — When a profile’s default tool is not installed, open a plain shell instead of offering the missing CLI.
- **Pane header readability** — Opaque chrome header and chrome text on warm/light themes so titles stay legible over the terminal.

[4.3.2]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.3.2

## [4.3.1] - 2026-10-07

Compact Warp-style profile sidebar, WSL tools, steadier terminal attach/IME, and workspace slide cycling.

### Added

- **WSL tools** — Tools mode panel for Windows ↔ WSL path conversion (drive, `/mnt`, `\\wsl$`), distro list / IP via `wsl.exe`, and copyable everyday commands.

### Changed

- **Compact profile sidebar** — Flat Warp-style profile list with accent selection, hover actions, and truncated path subtitles instead of bordered cards.
- **Collapsed profile search** — Profile search stays hidden by default; expand it from the Profiles header when needed.
- **Workspace slide cycling** — Workspace slide switcher wraps at both ends so you can cycle continuously.
- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIFs for the current UI.

### Fixed

- **Terminal attach and IME races** — Closes PTY attach double-paint, CJK composition drops on blur, dead-session remounts, stale kill UI, and related session edge cases.

[4.3.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.3.1

## [4.3.0] - 2026-08-19

Workspace slide switcher, System and Ports tools, grouped Terminal Settings, and in-app confirm dialogs.

### Added

- **System meters and Ports** — Host CPU/memory/disk meters and a port listener list you can stop from Tools mode.
- **Workspace slide switcher** — Switch workspaces from the sidebar box instead of a dropdown.
- **Move profile to another workspace** — Relocate a profile between workspace groups.
- **Flow run history pagination** — Run history lists 10 items per page.
- **MIT license file** — SPDX MIT text at the repo root and published CLI package so GitHub and npm can detect the license.

### Changed

- **Terminal Settings categories** — Groups Terminal Settings into a sidebar of categories.
- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIFs for the current UI.

### Fixed

- **In-app confirm dialogs** — Replaces native `confirm()` with in-app chrome for busy pane close, stopping a port listener, and remaining prompts.
- **Gemini quota monitoring fallback** — Falls back to Cloud Monitoring when the Gemini Quota API is denied.
- **Time now conversion** — Freezes conversion result rows so they do not tick with wall-clock now.
- **Claude pane launch** — Launches Claude instead of cmd when the pane shows Claude.
- **Hidden leftover panes** — Hides leftover terminal panes after every session is closed.

[4.3.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.3.0

## [4.2.0] - 2026-08-05

New Tools panels for Diff, Markdown, YAML↔JSON, and UUID/NanoID, plus sync overwrite and steadier CJK IME pinning.

### Added

- **Diff / text compare** — Side-by-side patch comparison in Tools mode.
- **Markdown preview** — Preview Markdown with Mermaid diagrams.
- **YAML ↔ JSON convert** — Dense config workflows between YAML and JSON.
- **UUID / NanoID** — Generator and validator panel in Tools mode.

### Changed

- **Documentation narrative** — Aligns the install story and four-mode product narrative across docs.
- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIFs for the current UI.
- **Sync profile capacity** — Raises the profile count cap for cloud sync.

### Fixed

- **Sync prefer local/cloud** — Overwrites the other side when prefer-local or prefer-cloud is chosen.
- **CJK IME pin drift** — Re-pins composition against the caret element instead of the last intent.

[4.2.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.2.0

## [4.1.0] - 2026-08-03

Responsive Tools panels, clearer dual-pane layouts, and steadier CJK IME in the terminal.

### Added

- **Responsive Tools panels** — Tools mode adapts with container queries so dual-pane utilities stay usable on narrower windows.

### Changed

- **Tools dual-pane layout** — Aligns input/output panes across Codec, JWT, JSON, Regex, Crypto, Cron, and Time.
- **Docs screenshots by locale** — README / `pages.md` use English captures (`tests/screenshots/en`, `docs/assets/en`); Chinese docs use `zh`. `pnpm gen:docs-assets` regenerates both.
- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIFs for the current UI.

### Fixed

- **CJK IME caret anchor** — Keeps composition input anchored to the AI CLI caret in the terminal.
- **Profile sidebar selection** — Paints the selected profile immediately before the async switch completes.
- **Docs capture onboarding** — Screenshot / GIF prep marks onboarding complete and dismisses the wizard so captures are not blocked.

[4.1.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.1.0

## [4.0.0] - 2026-08-03

Cross-platform desktop packages, a top-level Tools mode, Flow agent console, and sync conflict preferences.

### Added

- **macOS and Linux desktop packages** — CI builds unsigned macOS DMG/ZIP (`arm64` + `x64`) and Linux AppImage (static runtime, no FUSE2) alongside the Windows installer; see [RELEASE.md](docs/RELEASE.md).
- **Tools mode** — Top-level workspace for everyday utilities: Codec (hash / encode / decode / image Base64), JWT, JSON format/minify, Regex test/replace with presets, Crypto (AES / RSA / ECDSA), Cron, and Time/timezone conversion.
- **Flow agent console** — Streams print-mode agent console output into the Flow UI while runs are in progress.
- **Cloud sync prefer local or cloud** — When backup conflicts, choose whether local or cloud wins before applying.
- **Last opened profile per workspace** — Restores the last profile you used in each workspace group.

### Changed

- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIF for the current UI.
- **PTY hot path** — Cuts sync I/O and IPC churn on the terminal hot path for smoother multi-pane sessions.

### Fixed

- **Chinese IME in AI CLI prompts** — Restores composition input inside terminal AI prompts on Windows.
- **Startup inventory gate** — Opens the terminal without waiting for the inventory scan to finish.
- **Ctrl+Tab across empty workspaces** — Lets focus jump back across empty workspace groups.
- **Codec image Base64 preview** — Hardens preview handling and adds enlarge for large images.
- **Crypto byte helpers** — Narrows buffer helpers to ArrayBuffer-backed `Uint8Array` to avoid runtime type errors.
- **Pane awareness encoding** — Replaces an invalid Windows-1252 dash that broke pane-awareness source.

[4.0.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v4.0.0

## [3.9.0] - 2026-07-17

Terminal directory tracking, GPU rendering, richer find and status bar, plus smarter Flow authoring.

### Added

- **WebGL terminal renderer** — Optional GPU-accelerated xterm rendering (on by default) to keep multi-pane layouts and large scrollback smoother; falls back to canvas when WebGL is unavailable.
- **Terminal directory tracking** — Terminals report the working directory via OSC 7 shell integration, so the status bar follows `cd` without respawning the shell.
- **Terminal find upgrades** — Added regex and whole-word matching, with match counts reconciled against the full PTY scrollback (not just the visible viewport).
- **Terminal status bar details** — Shows the process id, the shell actually launched, terminal size, and the exit code when a session ends.
- **Unix shell selection** — Terminal spawn now respects `$SHELL` and a preferred shell (bash / zsh / fish / sh), cascading to the next available shell when one is missing.
- **Busy-pane close confirmation** — Prompts before closing a pane that is still running an active agent.

### Changed

- **Flow authoring prompts** — Generate prompts are smaller, inject your live Claude MCP inventory (and team policy constraints), and attribute authoring cost back to Usage.
- **Flow chat binding** — Chat is bound one-to-one to a flow and injects the on-disk `.flow.md` when revising an existing flow.
- **Live terminal display settings** — Font family, font size, and scrollback changes apply without remounting the terminal.

### Fixed

- **Usage readability across themes** — The Usage page is legible across light and dark app themes.
- **Dead terminal sessions** — Writing to or resizing an exited PTY now surfaces the exit instead of silently no-opping.

[3.9.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.9.0

## [3.8.0] - 2026-07-16

Multi-agent Flow orchestration, Usage cost decisions, and team config policy for MCP/skills sync.

### Added

- **Flow multi-agent orchestration** — Per-node runners and gates so a single flow can coordinate multiple agents with structured handoffs.
- **Usage cost decisions** — Attribution and budgets so Usage helps decide where spend goes, not only show totals.
- **Team config policy** — Source-of-truth policy for cross-tool MCP and skills sync across inventory tools.

### Changed

- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIF for the current UI.

### Fixed

- **Terminal copy-on-select paste** — Stopped paste from reading a stale clipboard after auto-copy.
- **Non-npm update versions** — Resolve latest versions for non-npm tools via GitHub Releases.
- **Windows Terminal launch** — Avoid crash when `wt` is unavailable; fall back safely.

[3.8.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.8.0

## [3.7.0] - 2026-07-08

Onboarding, inventory UX, and profile productivity improvements across desktop and CLI.

### Added

- **First-launch onboarding** — Added a 3-step setup wizard for initial tool and workflow configuration.
- **Saved terminal snippets** — Added per-profile command snippet library for quick command reuse in terminal workflows.
- **Inventory global search** — Unified cross-tab command/search coverage for configs, skills, and MCP servers.
- **Flow template marketplace** — Added curated flow template gallery to accelerate flow authoring.
- **MCP registry quick add** — Added registry picker to install MCP servers without manual JSON editing.
- **Doctor one-click install** — Added install actions for missing tools directly inside Doctor.
- **Usage daily rollup** — Added unified daily usage aggregation across paid CLI providers.

### Changed

- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIF for the current UI.
- **Empty-state guidance and shortcuts** — Improved in-app empty states and added shortcut discovery hints.

### Fixed

- **Release-build cloud sync config** — Embedded Firebase project ID for the main process in packaged builds.

## [3.6.0] - 2026-07-08

Terminal focus shortcuts and flow scheduler reliability fixes.

### Added

- **Terminal focus MRU** — Ctrl+Tab returns to the previously focused terminal across profiles.

### Fixed

- **Terminal sidebar shortcut** — Ctrl+S toggles the sidebar even when the terminal has focus.
- **Flow scheduler starvation** — Long scheduled runs no longer block the scheduler tick, so other due schedules still fire on time.
- **Flow cross-process duplicates** — Prevented duplicate scheduled runs when multiple app instances are open.
- **Flow frontmatter escaping** — Unescape quoted frontmatter scalars so backslashes stop doubling on save.
- **Flow Windows agent args** — Windows cmd shim no longer drops empty or metacharacter agent arguments.

[3.6.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.6.0
[3.7.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.7.0

## [3.5.0] - 2026-07-07

AI Flow advances to a full in-app workflow with scheduler, DAG inspection, and MCP-backed runner execution.

### Added

- **AI Flow end-to-end workflow** — Added flow authoring, runner settings, source/output dialogs, run history/detail, and dedicated Flow tab UX for staged execution.
- **Flow scheduling and execution engine** — Added shared flow parsing/runtime modules, Electron flow service/scheduler handlers, and CLI flow commands for generate/run/status workflows.
- **DAG and command visibility** — Added DAG visualization with node detail and next-run visibility, including agent CLI command inspection from flow nodes.
- **Flow system skills and runner integrations** — Added always-output system skill injection, MCP runner resolution/config handling, and safer agent tool argument shaping.
- **Usage insights for Cursor** — Added billing-cycle Cursor spending provider and remaining allowance display in usage views.

### Changed

- **Flow defaults and settings UX** — Unified per-flow settings editing in dialog, moved scheduled-run controls into flow settings, and defaulted Claude agent model toward haiku for generated flows.
- **Documentation visuals** — Refreshed README/docs screenshots and terminal demo GIF for current UI.

### Fixed

- **Flow scheduler correctness** — Fixed cron minute matching and in-app schedule matching so due runs trigger at the expected times.
- **Flow theme/readability** — Aligned Flow UI colors with global theme tokens for consistent contrast.
- **Clipboard reliability and notifications** — Improved clipboard write verification/retry and reduced pane-agent ready notification spam.

## [3.4.0] - 2026-06-30

Terminal layout reliability and copy-on-select setting sync.

### Fixed

- **Terminal refit** — xterm refits reliably after layout settle and font changes; removed CSS override that fought FitAddon.
- **Copy-on-select sync** — Settings saved in Terminal Settings now propagate to all Electron windows via IPC.

[3.5.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.5.0
[3.4.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.4.0

## [3.3.0] - 2026-06-29

Google sign-in, cloud profile backup, health monitoring, and multi-pane agent awareness.

### Added

- **Google sign-in** — Firebase authentication in the desktop app for cloud sync.
- **Cloud profile backup** — Firestore sync after sign-in; compare local vs cloud before upload to skip no-op backups.
- **Free tier sync limits** — Spark plan capped at 300 accounts.
- **Follow-system theme and language** — Settings can mirror OS appearance and locale.
- **Proactive health monitoring** — Environment checks with MCP sync preview in Doctor.
- **Multi-pane agent awareness** — Per-pane status, tray notifications, and separate mute vs disable controls.
- **Config snapshot and restore** — Snapshot, diff, restore, and bundle export for AI tool configs.
- **View transitions** — Gentle transitions when switching modes and tabs.

### Changed

- **Renderer bundles** — Lazy routes and deferred Firebase loading for faster startup.
- **Cloud sync UX** — Labeled as manual backup; last-write-wins behavior documented.

### Fixed

- **Auth token refresh** — Deduplicated refresh, timeout handling, and logout clears pending waiters.
- **Electron Google sign-in** — Reliable sign-in flow and post-redirect session sync.
- **Terminal command palette** — No longer crashes or flickers xterm on open.
- **Terminal App theme** — Restored correct terminal background preset.
- **Config snapshot security** — Path traversal validation and restore writes contained to home tree.
- **In-app updates** — Re-check all no longer leaves a stale up-to-date status.

[3.3.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.3.0

## [3.2.0] - 2026-06-26

Desktop UI/UX design guidelines for Cursor agents.

### Added

- **Desktop UI/UX design guidelines** — Cursor rule for dev-tool chrome density, warm & soft surfaces, color tokens, components, and motion so UI work stays consistent.

## [3.1.0] - 2026-06-25

Warm & Soft default theme, full shadcn migration, terminal command palette, and profile UX improvements.

### Added

- **Terminal command palette** — Cmd/Ctrl+K to jump between profiles and tools.
- **Profile quick-switch hotkeys** — keyboard shortcuts for fast profile switching.
- **Broadcast sync visuals** — clearer multi-agent input sync indicators.
- **Profile accent colors** — unified accent colors across sidebar and terminal panes.
- **shadcn/ui migration** — inventory and settings screens fully migrated to shadcn components.
- **Warm and Soft design system** — warm cream/clay theme applied as the default UI.

### Changed

- **README** — Terminal mode demo GIF added to the hero section.

### Fixed

- **Profile layout restore** — flush layout before quit so startup restore is reliable.
- **App update modal** — larger dialog with scrollable error details.
- **React re-render loop** — stabilize `isRestoring` to stop React #185 infinite updates.
- **Broadcast sync indicators** — calmer idle state so indicators no longer flash when idle.

## [3.0.1] - 2026-06-25

Fix Windows in-app auto-update signature verification.

### Fixed

- **Desktop auto-update** — Authenticode check no longer fails because `cmd.exe` intercepted the PowerShell pipeline; verification uses `-EncodedCommand` so self-signed release installers (HashValid) are accepted again.

## [3.0.0] - 2026-06-25

Major release: modern UI overhaul, in-app config/MCP editing, and terminal multitasking improvements.

### Added

- **In-app config editing** — Config tab files (JSON/TOML/YAML/MD) are now editable in a modal editor with live JSON validation; a `.bak` backup is written before every save.
- **MCP server management** — MCP tab gains per-tool add / edit / enable-disable / delete of MCP servers (no longer sync-only). JSON tools disable servers via a reversible `mcpServersDisabled` sidecar; Codex (TOML) uses its native `enabled` flag.
- **MCP connectivity test** — Doctor tab can run a real JSON-RPC `initialize` handshake against each enabled MCP server (stdio + HTTP/SSE) and reports reachability, `serverInfo`, and round-trip time — beyond the previous JSON-validity-only check.
- **Inventory layout overhaul** — Sidebar navigation, dashboard, search, and ⌘K command palette.
- **Copy-on-select** — Terminal selection copies to the clipboard so paste works across split panes.
- **Per-tool launch arguments** — Configure extra CLI flags per tool in Terminal Settings.
- **Configurable PTY output buffer** — Scrollback buffer size is configurable (4 MB default).
- **Dev multi-window** — `electron .` can run multiple app instances for parallel dev sessions.
- **shadcn/ui integration** — Token-bridged shadcn components; launcher batch migrated to the new system.

### Changed

- **Modern refined-dark UI** — Full visual refresh across inventory, terminal chrome, dialogs, and menus.
- **Terminal icons** — Unified on Lucide instead of mixed icon sets.
- **Inventory tool cards** — Collapsed by default in Config, MCP, and Doctor tabs.

### Fixed

- **Cross-pane clipboard** — Terminal apps no longer clobber the system clipboard via OSC 52.
- **Copy-on-select** — Reliable copy when switching panes quickly; reduced pane-focus flicker from redundant layout rebuilds.
- **xterm input** — Mouse drag and OSC 52 parser race conditions resolved.
- **Split layout** — Layout preserved when focusing panes.

## [2.1.17] - 2026-06-03

Profile sidebar polish and middle-click terminal tab close.

### Changed

- **Profile sidebar** — Thicker card borders for clearer group separation.
- **Profile sidebar** — Remove numbered prefixes from section labels.

### Fixed

- **Terminal tabs** — Restore middle-click to close a tab in the sidebar.

## [2.1.16] - 2026-06-03

Fix TypeScript build for Windows auto-update signature hook.

### Fixed

- **Release CI desktop build** — Cast `autoUpdater` when assigning `verifyUpdateCodeSignature` (property exists on NSIS updater at runtime but not on `AppUpdater` types).

## [2.1.15] - 2026-06-03

Fix desktop auto-update for self-signed releases and improve the update error dialog.

### Fixed

- **Update error modal layout** — Cap modal height, keep action buttons visible, and show short i18n errors instead of full SignTool JSON dumps.
- **Desktop auto-update with self-signed CI** — Custom `verifyUpdateCodeSignature` accepts `HashValid` Authenticode when publisher CN matches, instead of requiring a CA-trusted `Valid` signature only.

## [2.1.14] - 2026-06-03

Fix Windows release signing with Windows SDK SignTool 10.0.26100+.

### Fixed

- **Windows SDK SignTool /fd** — Sign only with SHA256 + RFC3161 timestamp so electron-builder passes `/fd sha256` when `SIGNTOOL_PATH` points at Windows Kits 10.0.26100+ (avoids legacy SHA1 pass without `/fd`).

## [2.1.13] - 2026-06-03

Detect truncated repository `CSC_LINK` secrets before Windows signing fails in CI.

### Fixed

- **Truncated CSC_LINK in CI** — Validate PFX opens before SignTool normalization; fail with expected base64/PFX sizes when secrets are truncated; skip normalization when re-export is unnecessary.

### Added

- **`verify-csc-link-secret.ps1`** — Local check that a base64 file matches the PFX before pasting into GitHub.

## [2.1.12] - 2026-06-03

Align CI SignTool preflight with electron-builder on GitHub Actions.

### Fixed

- **SignTool path mismatch** — `import-csc-env.ps1` sets `SIGNTOOL_PATH` to the Windows SDK `signtool.exe` so preflight and packaging use the same binary instead of electron-builder’s bundled winCodeSign copy.

## [2.1.11] - 2026-06-03

SignTool-compatible PFX normalization and password handling for repository signing secrets.

### Added

- **`import-csc-env.ps1`** / **`write-csc-password-file.ps1`** — Load signing password from a runner temp file so `CSC_KEY_PASSWORD` is not corrupted in `GITHUB_ENV`.
- **SignTool preflight** — CI validates the PFX with SignTool before packaging; `import-csc-env.ps1` sets `SIGNTOOL_PATH` to the Windows SDK tool so electron-builder does not use a different bundled winCodeSign binary.

### Fixed

- **SignTool PFX load failures** — Re-export decoded PKCS#12 in a SignTool-compatible form when PowerShell can open the cert but SignTool cannot.

## [2.1.10] - 2026-06-03

Harden repository signing secret handling before electron-builder runs.

### Added

- **`setup-github-signing-secrets.ps1`** — One command to generate a PFX, validate it, and print both `CSC_LINK` / `CSC_KEY_PASSWORD` values for GitHub Secrets.
- **`write-github-env.ps1`** — Writes multiline-safe `GITHUB_ENV` entries for signing variables.

### Fixed

- **SignTool PFX load in CI** — Store `CSC_KEY_PASSWORD` in a runner temp file (not `GITHUB_ENV`), normalize decoded PKCS#12 for SignTool, run Windows SDK SignTool preflight before `electron-builder`, and load signing env via `import-csc-env.ps1` (avoids `${{ env.* }}` re-injection corrupting passwords).

## [2.1.9] - 2026-06-03

Fix repository `CSC_LINK` secrets that accidentally double-base64-encode the PFX.

### Fixed

- **CSC_LINK double base64** — `prepare-csc-link.ps1` detects PKCS#12 by DER header and unwraps nested base64 (common mistaken secret format) before PFX validation.

## [2.1.8] - 2026-06-03

Fix Windows release CI SignTool PFX load failures for repository signing secrets.

### Fixed

- **Windows CI SignTool PFX load** — Trim signing secrets, decode/validate repository `CSC_LINK` before packaging, write `GITHUB_ENV` without UTF-8 BOM, and preflight PFX + `publisherName` alignment so SignTool failures surface with actionable errors.

## [2.1.7] - 2026-06-03

Fix electron-builder 26 Windows signing configuration schema.

### Fixed

- **electron-builder 26 signtoolOptions** — Moved `publisherName` under `build.win.signtoolOptions` (removed invalid `build.win.publisherName` that broke CI validation).

## [2.1.6] - 2026-06-03

Fix Windows CI code signing for repository PFX secrets and publisher metadata.

### Fixed

- **electron-builder publisherName** — Set `build.win.signtoolOptions.publisherName` to `AI Shelf (Self-Signed)` so NSIS signing works when the certificate publisher cannot be auto-detected.
- **CSC_LINK base64 in CI** — Decode repository `CSC_LINK` secrets to a temp `.pfx` before signing to avoid PKCS#12 parse errors (`trailing data found`).

## [2.1.5] - 2026-06-03

Fix invalid GitHub Actions workflow conditions for release signing notices.

### Fixed

- **Release workflow validation** — Replaced disallowed `secrets.*` step `if` expressions with a `USE_REPO_SIGNING` env flag set during certificate configuration.

## [2.1.4] - 2026-06-03

Fix release workflow to read electron-builder signing secrets by their canonical names.

### Fixed

- **Release CI secret names** — Workflow now reads `CSC_LINK` / `CSC_KEY_PASSWORD` GitHub secrets (matching electron-builder) instead of `WIN_CSC_*`.
- **Base64 certificate support** — Signing preflight no longer requires `CSC_LINK` to be a local file path when the secret contains base64-encoded PFX data.

## [2.1.3] - 2026-06-03

Re-release with stable repository code-signing certificate configured for CI.

### Changed

- **Windows release signing** — CI now signs installers with the repository `CSC_LINK` / `CSC_KEY_PASSWORD` secrets, keeping the same publisher across releases for in-app update signature checks.

## [2.1.2] - 2026-06-03

Hotfix for Windows release CI producing unsigned installers.

### Fixed

- **Release CI signing** — Fixed fallback self-signed workflow overwriting `CSC_LINK` with a non-existent `.codesign/` path, which caused `AI-Shelf-Setup-*.exe` to ship unsigned and fail Authenticode verification.

## [2.1.1] - 2026-06-02

Release signing pipeline now prefers trusted certificates to avoid desktop in-app update signature trust failures.

### Changed

- **Windows release workflow** — `release.yml` now uses `CSC_LINK` / `CSC_KEY_PASSWORD` secrets first, and only falls back to generated self-signed certs when secrets are not configured.
- **CI release notices** — Added explicit workflow notices to show whether trusted signing or fallback self-signed signing was used for each release build.

### Fixed

- **Desktop updater trust path** — Avoided repeated updater signature failures caused by fresh per-run self-signed certificates by enabling stable trusted signing in CI.

## [2.1.0] - 2026-06-02

Profile group workflow, terminal/sidebar UX improvements, and single-instance desktop behavior.

### Added

- **Profile groups** — Added profile group commands and services in `ai-shelf` CLI/TUI, plus grouped profile tree in the desktop sidebar.
- **Desktop single-instance behavior** — Electron now enforces single-instance launch behavior and routes secondary launches to the existing window.
- **Top-bar plain shell action** — Added a plain shell quick action in terminal top bar / pane controls.
- **System tray runtime toggle** — Added settings and runtime sync for enabling/disabling tray behavior without restart.

### Changed

- **Sidebar architecture refresh** — Reworked terminal/profile sidebar composition to restore grouped workflow and improve interaction consistency.
- **Profile default tool behavior** — New terminals now use profile default tool icon and launch behavior more consistently.

### Fixed

- **Profile folder picker after switching** — Fixed intermittent failures when reopening folder picker after profile switches.
- **Profile layout persistence** — Preserved split layout reliably when switching profiles.
- **Sidebar shortcut handling** — Fixed `Ctrl+S` sidebar collapse toggle and related sidebar UX regressions.
- **Pane action stacking** — Prevented `+ Pane` menu stacking issues under the terminal UI.

## [2.0.0] - 2026-05-27

Major release: Profile-first data model, backup/restore, desktop polish, and automated npm + signed Windows installer on tag.

### Added

- **Profile-first model (2.0)** — Desktop and `ai-shelf` CLI/TUI share **Profile** as the primary unit; `ai-shelf profile` commands replace day-to-day `workspace` / `group` usage (legacy commands remain with warnings). See [docs/data-model.md](docs/data-model.md).
- **Data backup & restore** — Export/import profiles, layouts, SQLite DB, and app settings (`.aishelf` / JSON) from Terminal Settings; import backs up existing files and restarts the app.
- **Profile create templates** — Blank, copy-from-profile, and built-in templates (solo agent, multi-agent with broadcast, shell-only).
- **Windows self-signed Authenticode (CI)** — Release workflow signs the NSIS installer on every tag (SmartScreen may still warn; not CA-trusted). See [docs/WINDOWS_CODE_SIGNING.md](docs/WINDOWS_CODE_SIGNING.md).
- **npm publish on release** — Tag push also publishes the `ai-shelf` CLI package to npm (requires repo secret `NPM_TOKEN`; version synced from tag).
- **System tray** — Minimize to tray with profile quick-switch (Windows).
- **Collapsible profile sidebar** — Collapse/expand the profile list for more terminal space.
- **Customizable pane shortcuts** — Configure split and focus keyboard shortcuts in Settings.
- **Terminal output export** — Save PTY buffer to `.log` or copy for issue reports.
- **Skills inventory scan** — Discover real `SKILL.md` files across tool config paths.
- **Claude→Cursor MCP diff panel** — Inventory UI shows MCP gaps and one-click sync toward Cursor.
- **Codex MCP (TOML)** — MCP sync matrix includes Codex `config.toml` servers.
- **Crush & Goose** — Inventory detection for additional AI CLI tools.
- **Middle-click close** — Close a terminal tab from the profile sidebar with middle mouse button.

### Changed

- **Installation docs** — Desktop app is distributed via **GitHub Releases** installer only; `ai-shelf` CLI is built from source until installed from npm after publish.

### Fixed

- **Pane cwd picker** — Clicking the cwd control again opens the folder picker and respawns the pane in the new directory.

## [1.4.1] - 2026-05-26

Profile dialog visibility and terminal preservation when switching profiles.

### Fixed

- **Profile create/settings** — name and path fields visible in dialogs
- **Profile switch** — terminal sessions preserved when switching profiles

## [1.4.0] - 2026-05-26

Profile terminal minimize, sidebar drag placement, themes, and i18n.

### Added

- **Profile terminal minimize** — hide panes in the profile sidebar while sessions keep running; restore via click, restore button, or drag back to the main display
- **Sidebar drag onto panes** — drop profile tabs on a specific terminal with edge zones (above/below/left/right/swap); profile-scoped so terminals cannot cross profiles
- **App color themes** (light, dark, high contrast) with terminal chrome synced to the selected theme
- **Locale switching** — English and Chinese UI in Settings

### Fixed

- **Multi-pane clipboard** — paste works across split panes and via right-click again
- **Profile create** — accent color can be chosen when creating a profile
- **Pane drop overlays** — clickable above xterm for drag placement hints

## [1.3.0] - 2026-05-21

Terminal layout, display settings, right-click paste, and update-tab polish.

### Added

- **Drag-to-move terminal panes** — drop on top/bottom/left/right edges to insert, center to swap; works with multi-pane split layouts (sidebar tabs support above/below)
- **Right-click paste** in the terminal with a settings toggle
- **Terminal display settings** — font family, size, and scrollback buffer

### Changed

- **Update tab** skips version checks for tools that are not installed

### Fixed

- **Desktop update UX** — release notes render as HTML; app version shown in the window title

## [1.2.0] - 2026-05-21

Terminal search, clickable links in output, and desktop update UX polish.

### Added

- **Find in terminal output** — search bar with match navigation backed by a PTY output buffer API
- **Ctrl+click links** — open file paths and URLs directly from xterm output
- **Version badge** beside the app title with refresh in the inventory header

### Fixed

- **Windows in-app update** — reliable installer execution and clearer Update tab UX

## [1.1.1] - 2026-05-21

Hotfix for packaged desktop startup crash when loading in-app auto-update.

### Fixed

- **Desktop startup crash** — `electron-updater` is CommonJS; use default import so `autoUpdater` loads correctly under project ESM (`type: module`)

## [1.1.0] - 2026-05-21

Terminal UX improvements, version badge in the UI, and in-app desktop auto-update.

### Added

- **Editable terminal tab titles** — rename tabs inline
- **Pane keyboard shortcuts** — split, focus, and navigate panes from the keyboard
- **Per-pane working directory** — each pane keeps its own cwd with one-click folder open
- **Clear screen and restart session** shortcuts in the terminal
- **Scroll-to-bottom hint** and more reliable mouse wheel scrollback in the terminal
- **Version badge** in the desktop UI showing app version, git branch, and commit
- **In-app auto-update** for the Windows desktop app via `electron-updater` (requires `latest.yml` and blockmap assets on GitHub Releases)

### Changed

- Desktop update flow unified through a single confirm modal

### Notes

- This is the first release that ships **in-app auto-update**. Users on installers older than this build must upgrade **once manually** from [GitHub Releases](https://github.com/MomentaryChen/ai-shelf/releases); later versions can update inside the app.

## [1.0.0] - 2026-05-20

First public release of **AI Shelf** — a unified toolkit to inspect, launch, and orchestrate AI coding CLIs on Windows.

### Added

#### Desktop app (Electron)

- **Terminal mode** — embedded xterm.js terminals with multi-pane splits, drag resize, and broadcast input across panes
- **Inventory mode** — seven-tab dashboard: Overview, Models, Skills, MCP, Config, Doctor, Update
- **Profiles** — create, rename, delete, and reorder profiles; per-profile split layouts persisted in SQLite
- **External launch** — open sessions in Windows Terminal, PowerShell 7+, PowerShell 5, or CMD
- **Detached windows** — optional pop-out chat and settings windows
- **Dark theme** — React UI with Tailwind CSS v4

#### Inventory CLI (`ai`)

- `ai inventory` — capability matrix, summary stats, warnings, and env-var checks
- Subcommands: `models`, `skills`, `mcp`, `config`
- `ai doctor` — parallel health checks (binary, auth, config)
- `ai update` — version check and update hints per tool and self
- `ai raw` — pass-through to underlying CLIs
- `--json` output on all inventory commands
- **MCP sync** — copy missing MCP servers across tools from the desktop UI

#### Workspace CLI (`ai-shelf`)

- Workspaces, groups, and PTY sessions backed by SQLite
- Launch sessions with optional AI tools: `claude`, `copilot`, `cursor`, `codex`, `gemini`, `aider`, `opencode`
- **Broadcast exec** — run the same command in all sessions in a group
- Full-screen **TUI** (`ai-shelf tui`) via neo-blessed
- Profiles API exported for the desktop app

#### Supported AI tools

- Claude Code, GitHub Copilot CLI, Cursor, OpenAI Codex CLI, Google Gemini CLI, Aider, OpenCode

#### Distribution & release

- Windows **NSIS installer** (`AI-Shelf-Setup-1.0.0.exe`) for end users via [GitHub Releases](https://github.com/MomentaryChen/ai-shelf/releases)
- GitHub Actions workflow — build and attach installer on `v*` tags
- [Release guide](docs/RELEASE.md) for maintainers and Windows install instructions

#### Documentation

- [README](README.md) with feature overview and usage
- [Page-by-page desktop guide](docs/pages.md) with screenshots

### Notes

- Windows installers are **unsigned**; SmartScreen may prompt before first run (see [docs/RELEASE.md](docs/RELEASE.md)).
- Building from source requires Node.js ≥ 22 and pnpm ≥ 10.
- macOS and Linux desktop installers are not included in this release.

[3.0.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.0.1
[3.0.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v3.0.0
[2.1.17]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.17
[2.1.11]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.11
[2.1.10]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.10
[2.1.9]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.9
[2.1.8]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.8
[2.1.7]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.7
[2.1.6]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.6
[2.1.5]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.5
[2.1.4]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.4
[2.1.3]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.3
[2.1.2]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.2
[2.1.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.1
[2.1.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.1.0
[2.0.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v2.0.0
[1.4.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v1.4.1
[1.4.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v1.4.0
[1.3.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v1.3.0
[1.2.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v1.2.0
[1.1.1]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v1.1.1
[1.1.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v1.1.0
[1.0.0]: https://github.com/MomentaryChen/ai-shelf/releases/tag/v1.0.0
