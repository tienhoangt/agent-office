# AgentOffice

A 2D office in the browser that shows what your coding agents are doing in real time: Claude Code, its subagents, and Gemini CLI / agy calls. Each session is a character sitting in a room. The bubble above its head says what it is doing (Thinking, Running, Editing…). You can message a running session directly, hand out tasks, and keep an eye on cost.

The server is plain Node.js with no dependencies. Claude Code sends it events through hooks.

![Office map: six Claude sessions coordinate rooms P1–P6, their subagents sit at desks or work in the hall, and the side panel shows the selected agent](docs/images/office-map.png)

*Six demo sessions (`npm run demo`). Each coordinator owns a room; subagents show what they are doing above their heads. The right panel has the selected agent's task, context, cost, delegation tree and chat.*

## Features

- **Office map** with a Hall, a Lounge, an Info room and six rooms P1–P6. Each Claude session coordinates a room and its subagents sit at that room's desks. Agents can be moved to another room.
- **Live status:** which tool an agent is using, whether it is waiting for subagents, done, or failed. The page also shows context used, tokens per minute, today's cost and the 5-hour block (from `ccusage`).
- **Chat with open sessions:** a message from the page goes straight into the running Claude session, through the session's messaging channel or a hook-delivered inbox. A closed session is reopened with `claude --resume`. From the page you can also soft-stop a session, close it, or open a new one in a terminal window (Windows Terminal, macOS Terminal/iTerm, or a Linux terminal).
- **Needs-you flags and notifications:** a session waiting for a permission, asking a question, idle for a while, out of quota or hitting an error is marked on the map and in the sidebar (with a "Needs you" filter), and the tab title counts them, e.g. `(2) AgentOffice`. With "Turn on notifications" the browser also notifies when a session waits for approval, asks, fails or finishes. The office only watches: it never approves or denies anything.
- **History that survives a restart:** every log line is kept on disk for 30 days. After a server restart the sessions that were open come back (idle, in the room they had) and the log is refilled. Each session has a **Timeline** tab (prompts, delegations, gemini/agy calls, approvals, errors, completions, with a filter by kind), the Log tab can load older lines, and the "resume" list of the new-session dialog pages through every session that left within those 30 days.
- **Search sessions and chat text:** the search box in the map's top bar (shortcut `/`) finds sessions by name, title, first prompt or folder, and chat text (what you typed and what Claude answered; tool output and system reminders are left out) in every transcript under `~/.claude/projects`, also sessions the office never saw. Filters: date range (chat text: last 30 days by default) and folder. Each result opens the chat or reopens the session. A session known only from its transcript is reopened only after its transcript has been unchanged for 10 minutes; before that the chat can only be read.
- **Leaves when the terminal closes:** the server checks each session's `claude` process, so an agent leaves the map a few seconds after its terminal is closed.
- **Gemini CLI and agy:**
  - When Claude calls `gemini` or `agy` from Bash or PowerShell, the call shows up as a robot.
  - An agy session you open in its own terminal shows up too, read-only.
- **Task board** (`/tasks.html`): give tasks to agents and follow their status. A task can also be linked to a session that already exists (running or left in the last 30 days) to follow it only: the office never opens, prompts, renames or moves that session, and a source re-sync updates the task's title and description but never its prompt.
- **Sources** (`/sources.html`): pull work in from Jira, Google Chat and GitLab. The office keeps its own credentials and signs in to Google itself; no Claude skill is needed. See [docs/sources-setup.md](docs/sources-setup.md).
- **Characters** (`/appearance.html`): choose the character set in use (a set is a whole cast; the shipped characters are the set "default"), then, within it, the character of each subagent type and each provider, and which characters unassigned agents are drawn from. The 🎭 button in an agent's detail panel changes the character of that session, that subagent type, or every Gemini/agy/Codex call. Agents already on the map change at once, in every open tab, and the choice is kept in `data/appearance.json`.
- **Usage** (`/usage.html`): cost and tokens of the last 30 days per day, project and model, from `ccusage claude daily --instances` (only `claude-*` models count): totals for today, 7 and 30 days against the period before, a stacked daily chart (click a project row to show it alone), project and model tables, USD or tokens. Project folders are named after the session's real folder when the search index knows it, and you can give a project a display name. Codex shows as a daily total only (ccusage does not split it by project). Needs ccusage 20.1 or newer (the global install, or `CCUSAGE_CLI`); this report never falls back to `npx`.
- **Office look** (`/appearance.html`, tabs "Văn phòng" and "Phòng ban"): a colour preset (default, light, night, wuxia) with per-colour overrides, a floor pattern, and a furniture pack (the built-in look, the shipped wuxia pack, or your own) and an emote pack, each chosen as a whole (a slot the pack lacks keeps the built-in picture; packs are uploaded slot by slot on the same tab). The hall and the six departments get a name and a colour: the name shows on the map, sidebar, move menu, chat, Tasks and Sources pages and in new log lines and task events (lines already written keep the old name); the colour changes the room floor, its sidebar dot and the ring colour of the room's coordinator and subagents.
- **Theme bundles** (top of the "Văn phòng" tab, also linked from Settings): switch the whole office look between "Mặc định" (the built-in look) and the shipped "Kiếm hiệp" wuxia look (parchment colours, flagstone floor, original SVG furniture, sect-named rooms) in one click; characters and emotes are left as they are, and the switch shows "custom" once anything is edited afterwards.
- **Export and import the look** (`/appearance.html`, tab "Sao lưu"): download one `.json` file with the settings and every valid user set and pack (PNGs as base64, with their `manifest.json` name and license; the built-in set is left out, and per-session picks only on request), and import it on another office. The file is checked whole first (same PNG, name, config and quota checks as an upload or a page save; one bad item refuses it all) and previewed; importing merges: sets the file does not have stay, a set with the same name is kept or overwritten (the old one goes to `data/assets/.bak/<importId>/`, the three newest kept), and "assets only" leaves this machine's settings as they are. Files up to 32 MB.
- **Settings** (`/settings.html`): the first-run setup wizard, the label language, browser notifications, and links to the appearance and machines pages.
- **Other machines** (`/machines.html`): Claude sessions on other machines show up on the same map with a machine label and a machine filter, reached through an SSH tunnel or Tailscale. Each machine has its own key; from the office you can watch them, chat with them (through their hooks) and soft-stop them, but never kill or reopen them. See [docs/multi-machine.md](docs/multi-machine.md).
- **Label languages:** Vietnamese, English, or a playful wuxia ("Kiếm hiệp") voice, chosen in the Language section of Settings (or with `?lang=en`). See [docs/labels-i18n.md](docs/labels-i18n.md).

| Task board | Sources |
|---|---|
| ![Task board with tasks waiting for a room, their priority and status](docs/images/task-board.png) | ![Sources page for Jira, Google Chat, GitLab and webhooks](docs/images/sources.png) |

| Wuxia theme ("Kiếm hiệp" bundle) | Theme bundle switch |
|---|---|
| ![Office map in the wuxia theme: parchment colours, stone floor, sect-named rooms and hand-drawn wuxia furniture](docs/images/theme-kiemhiep.png) | ![Top of the "Văn phòng" tab: the "Mặc định / Kiếm hiệp" switch and the colour preset settings](docs/images/theme-switch.png) |

<details>
<summary>The same office in the "Kiếm hiệp" label language</summary>

![Office map with wuxia-style labels](docs/images/office-map-kiemhiep.png)

</details>

## Requirements

- Node.js 22 or newer.
- Windows 10/11, macOS or Linux. See [OS support](#os-support) for what has been checked where.
- Claude Code. Chat through the session messaging channel on Windows needs v2.1.234 or newer.
- Optional: a global `ccusage` install for cost. Without it the office falls back to `npx`, which is slower and shows a warning. The Usage page needs ccusage 20.1 or newer (`npm i -g ccusage`). Optionally `gemini` and `agy`.

## OS support

| Feature | Windows | Linux | macOS |
|---|---|---|---|
| Map, hooks, chat through the hook inbox | checked | tested in a container | tests only |
| Open a terminal (new session, resume, task) | Windows Terminal, else PowerShell (checked) | `$TERMINAL`, then `x-terminal-emulator`, `gnome-terminal`, `konsole`, `kitty`, `alacritty`, `xterm` (tested with a fake terminal) | Terminal.app, or iTerm with `CLAUDE_OFFICE_TERMINAL=iterm` (tests only) |
| Find the `claude` process, leave when the terminal closes | CIM (checked) | `/proc` (tested in a container) | `ps` (tests with sample output) |
| Close a session | `taskkill /T` (checked) | `SIGTERM`, then `SIGKILL` to its process group (tested in a container) | same as Linux (tests only) |
| Chat through the session messaging channel | named pipe (checked) | Unix socket (tested in a container with a fake session) | Unix socket (tests only) |
| Watch agy opened in its own terminal | CIM (checked) | `/proc` (tested with a fake `agy` process) | `ps` (tests only); agy's data folder is assumed to be `~/.gemini/antigravity-cli` |

"Tests only" means unit tests with sample data; it has not been run on a real machine yet. On macOS and Linux there are no default session folders: set `CLAUDE_OFFICE_ROOTS`. A process is always matched by its pid and start time before it is killed, so a reused pid is never touched.

## Setup

```
git clone https://github.com/tienhoangt/agent-office.git
cd agent-office
npm run -s setup -- server start
```

On first start the server creates its tokens in `~/.claude/` (`.office-hook-token`, `.office-page-token`) and serves the office at `http://127.0.0.1:4317`. Then pick one of three ways; they share the same checks and installer (`lib/setup.js`):

1. **Wizard:** open `http://127.0.0.1:4317`. The first visit goes to **Settings**, whose setup section walks through seven steps: check, hooks, folders, time zone, sources, autostart, final check. Every step can be skipped.
2. **Terminal:** `npm run -s doctor` shows what is missing, `npm run -s setup -- next` says what to do next, and `npm run -s setup -- install-hooks --dry-run` shows the hook change before anything is written.
3. **Ask your coding agent** (Claude Code, Codex, agy, Gemini CLI…) to "set up the office following the repo's instructions". It reads [AGENTS.md](AGENTS.md) and [docs/agent-setup.md](docs/agent-setup.md), runs the commands, and stops for you where a person is needed.

Writing the Claude Code hooks needs your approval: on the Settings page, or with a one-time code from it that you hand to the agent. The installer backs up `settings.json` first (the very first backup is kept forever as `settings.json.office-bak-original`), touches only the office's own hook entries, and `npm run -s setup -- uninstall-hooks` removes them again. Hooks work in Claude Code sessions opened after the install. Hook details and upgrades: [docs/hooks-setup.md](docs/hooks-setup.md). The hook and the server must be the same version: **restart the server after every update of the repo.**

## Commands

| Command | What it does |
|---|---|
| `npm start` | Run the server in this terminal (port 4317, listens on 127.0.0.1 only) |
| `npm run -s doctor -- [--json]` | Check the setup (exit 1 when a required check fails) |
| `npm run -s setup -- next [--json]` | The one next setup step (exit 3 when a person is needed) |
| `npm run -s setup -- install-hooks` / `uninstall-hooks` | Add or remove the office hooks in Claude Code settings (plan first; `--yes` and an approval to write) |
| `npm run -s setup -- server start\|stop\|status` | Run the server hidden in the background (logs in `data/logs/`), stop it only after checking it is this office |
| `npm run -s setup -- autostart on\|off\|status` | Start the server when you sign in to Windows (optional) |
| `npm run -s setup -- config set roots=… timezone=…` | Settings kept in `data/office-config.json` (also `claudeExe`, `ccusageCli`, terminal only) |
| `npm test` | Run all tests (`node --test`). Server tests use port 4394, or `OFFICE_TEST_PORT` |
| `npm run demo` | Send simulated events to see the map move (`npm run demo -- attention` plays the needs-you flags) |
| `node lib/hook-manifest.js` | Print the hook configuration for Claude Code (to merge by hand) |

## Environment variables

An environment variable wins over `data/office-config.json`, which wins over the built-in default.

| Variable | Meaning |
|---|---|
| `PORT` | Server port (default 4317) |
| `CLAUDE_OFFICE_DATA_DIR` | Data folder (default `data/`) |
| `CLAUDE_OFFICE_PROJECTS_DIR` | Claude Code transcript folder (default `~/.claude/projects`) |
| `CLAUDE_OFFICE_ROOTS` | Folders sessions may run in, separated by `;` (or `roots` in the config) |
| `CLAUDE_OFFICE_CLAUDE_EXE` | Path to `claude.exe` or to the npm `claude.cmd` (or `claudeExe` in the config, `claude.exe` only); macOS/Linux: path to `claude` |
| `CLAUDE_OFFICE_TERMINAL` | macOS/Linux: the terminal to open, by name or path (macOS: `terminal` or `iterm`), or a JSON argv template with one `"{cmd}"` element, e.g. `["wezterm","start","--","{cmd}"]` |
| `CCUSAGE_CLI` | The ccusage CLI file (or `ccusageCli` in the config) |
| `CLAUDE_OFFICE_URL` | Where the hook sends events (default `http://127.0.0.1:4317/event`); on another machine with Tailscale, `http://100.x.y.z:4317/event` |
| `CLAUDE_OFFICE_TAILNET_ADDR` | The office machine's Tailscale address (`100.64.0.0/10`): opens a second listener there that only takes signed events of other machines |
| `CLAUDE_OFFICE_INBOX=0` | Turn off the hook-delivered inbox |
| `CLAUDE_OFFICE_SOCKET=0` | Turn off delivery through the session messaging channel |
| `CLAUDE_OFFICE_AGY_HOME` | agy data folder; `off` turns agy watching off |
| `CLAUDE_OFFICE_TZ` | Time zone for daily costs (or `timezone` in the config), source polling schedules and the daily history files |
| `CLAUDE_OFFICE_HISTORY_DAYS` | Days of history kept in `data/history/` (default 30); `0` turns history and the restore after a restart off |
| `CLAUDE_OFFICE_STALE_MS` | A Claude session with no known process id leaves after this much silence (default 30 min) |
| `CLAUDE_OFFICE_LIVENESS_MS` | How often the `claude` processes are checked (default 5000 ms) |
| `CLAUDE_OFFICE_ERROR_ATTENTION_MS` | How long a failed tool stays flagged when nothing else happens (default 2 min) |
| `OFFICE_TEST_PORT` | Port for the server tests (default 4394) |
| `JIRA_BASE_URL` + `JIRA_TOKEN` | Jira credentials; used instead of the stored ones when both are set |
| `GITLAB_BASE_URL` + `GITLAB_TOKEN` | GitLab credentials, same rule; `GITLAB_DEFAULT_GROUP` optional |
| `GCHAT_CLIENT_ID` + `GCHAT_CLIENT_SECRET` | Google OAuth client for Google Chat, same rule |

## Layout

```
server.js            HTTP server, agent state, SSE /events, page API
hooks/send-event.cjs Claude Code hook (HMAC-signed, never sends its token)
lib/                 Testable parts: transcript scanning, gemini/agy parser, agy watcher,
                     session inbox, hook signing, terminal launch, liveness, sources, tasks
public/              Map, task board, sources and settings pages; i18n.js and locales/
test/                node:test tests (some run a real server on the test port)
scripts/setup.cjs    Setup CLI (doctor, next, hooks, config, autostart, server)
scripts/gen-transcripts.cjs  Synthetic transcripts for search tests (`node scripts/gen-transcripts.cjs <dir> --mb 60`)
docs/                Agent setup guide, hook setup and label localization
plans/               Development plans and reports (written in Vietnamese)
```

## Data and security

- The server listens on `127.0.0.1` only. Page APIs need the page token, which the server injects into the pages it serves.
- The hook never sends its token: each request carries an HMAC signature, and the server signs its answer.
- Other machines sign with their own key from `data/machines.json` (readable only by the user); a session's machine comes from the key that verified it, never from the payload. Their transcript paths, process ids and messaging sockets are ignored, and revoking a machine on `/machines.html` takes effect at once. The key is handed out once, as a downloaded file.
- `data/` holds tasks, source settings and watcher state for one machine and is not in git. Setup adds `office-config.json`, `installed-hooks.json` (the hook commands the office wrote, so it never touches another tool's hooks), `setup-state.json`, `server.pid` and `logs/`.
- Setup never prints a token or credential and never shows settings content other than the office's own hook entries. `/setup/whoami` and the doctor's hook round trip prove the server's identity with an HMAC over a fresh nonce, so a stranger holding the port cannot pass as the office.
- History: `data/history/YYYY-MM-DD.jsonl`, one file per day, written in batches and deleted after `CLAUDE_OFFICE_HISTORY_DAYS`; it holds the short log texts the page shows (prompts are cut like in the Log tab), never whole prompts. The open sessions and the recently closed ones are saved to `data/office-state.json`. Timelines, older log lines and the list of sessions that left need the page token; `/debug/perf` shows the size of `data/history`.
- Search: `data/session-index.json` keeps per transcript its session id, folder, title, first prompt (200 characters), first and last time, size and mtime; a scan runs at start and every 10 minutes (and before a search when older than 10 s) and reads only transcripts that changed. The scan and each text search run in worker threads (at most two at a time; a newer search from the same tab cancels the older one; a text search stops after 100 hits or 10 s). Both search endpoints need the page token and their results never enter the live snapshot.
- Usage report: one ccusage process at a time with a 120 s limit, started only while today's cost and the 5-hour block are not being fetched (so those never wait for it), at start when the cached report is older than 30 minutes and then every 30 minutes while a map or Usage page is open; "Refresh" shares a running report. The last report is kept in `data/usage-cache.json` (60 days, for the comparison with the period before), display names in `data/usage-aliases.json`. All three endpoints (`GET /usage`, `POST /usage/refresh`, `POST /usage/alias`) need the page token.
- The office look lives in `data/appearance.json` (a `.bak` is kept before each save; a broken file is renamed `.corrupt-<time>`). Your own character sets go in `data/assets/characters/<set>/<character>/<pose>.png` (an optional `manifest.json` with `name` and `license` beside the character folders), furniture and emote packs in `data/assets/{furniture,emotes}/<pack>/`: a folder copied there is picked up within about 10 s. Only checked PNGs (at most 512×512 and 512 KB, no animation or trailing data) are served, under `/user-assets/`; at most 50 sets and packs and 20 MB in total. Each character needs at least `idle`, `back`, `think` and `talk`; a set is usable with at least one such character.
- The text of a Claude Code notification is not in the live snapshot; the page reads it with the page token. Browser notifications carry only the room, the session name and the kind of wait.
- Source credentials live outside `data/` and the repo, in `%LOCALAPPDATA%\claude-office\connectors.json` (`~/.config/claude-office/` elsewhere), restricted to the current user with `icacls`. The page can write them but never reads them back, and they are only sent to `https://` base URLs entered together with their token.
- The page never receives the prompts of agy sessions. `/debug` masks values that look like secrets.

## Plans

Work in progress lives in `plans/`:

- `261206-0414-office-reliability-and-independent-sources`: performance, gemini/agy detection, chat to sessions, independent sources.
- `261206-0428-office-appearance-customization`: character packs, room themes, export/import.
- `261206-0436-office-feature-expansion`: notifications, history, cost analytics, search, multiple machines, linking tasks, first-run setup.
