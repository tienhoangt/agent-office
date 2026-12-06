# AgentOffice

A 2D office in the browser that shows what your coding agents are doing in real time: Claude Code, its subagents, and Gemini CLI / agy calls. Each session is a character sitting in a room. The bubble above its head says what it is doing (Thinking, Running, Editing…). You can message a running session directly, hand out tasks, and keep an eye on cost.

The server is plain Node.js with no dependencies. Claude Code sends it events through hooks.

![Office map: six Claude sessions coordinate rooms P1–P6, their subagents sit at desks or work in the hall, and the side panel shows the selected agent](docs/images/office-map.png)

*Six demo sessions (`npm run demo`). Each coordinator owns a room; subagents show what they are doing above their heads. The right panel has the selected agent's task, context, cost, delegation tree and chat.*

## Features

- **Office map** with a Hall, a Lounge, an Info room and six rooms P1–P6. Each Claude session coordinates a room and its subagents sit at that room's desks. Agents can be moved to another room.
- **Live status:** which tool an agent is using, whether it is waiting for subagents, done, or failed. The page also shows context used, tokens per minute, today's cost and the 5-hour block (from `ccusage`).
- **Chat with open sessions:** a message from the page goes straight into the running Claude session, through the session's messaging channel or a hook-delivered inbox. A closed session is reopened with `claude --resume`. From the page you can also soft-stop a session, close it, or open a new one in Windows Terminal.
- **Needs-you flags and notifications:** a session waiting for a permission, asking a question, idle for a while, out of quota or hitting an error is marked on the map and in the sidebar (with a "Needs you" filter), and the tab title counts them, e.g. `(2) AgentOffice`. With "Turn on notifications" the browser also notifies when a session waits for approval, asks, fails or finishes. The office only watches: it never approves or denies anything.
- **Leaves when the terminal closes:** the server checks each session's `claude` process, so an agent leaves the map a few seconds after its terminal is closed.
- **Gemini CLI and agy:**
  - When Claude calls `gemini` or `agy` from Bash or PowerShell, the call shows up as a robot.
  - An agy session you open in its own terminal shows up too, read-only.
- **Task board** (`/tasks.html`): give tasks to agents and follow their status.
- **Sources** (`/sources.html`): pull work in from Jira, Google Chat and GitLab.
- **Settings** (`/settings.html`): the first-run setup wizard, the label language, browser notifications, and a link to the appearance page.
- **Label languages:** Vietnamese, English, or a playful wuxia ("Kiếm hiệp") voice, chosen in the Language section of Settings (or with `?lang=en`). See [docs/labels-i18n.md](docs/labels-i18n.md).

| Task board | Sources |
|---|---|
| ![Task board with tasks waiting for a room, their priority and status](docs/images/task-board.png) | ![Sources page for Jira, Google Chat, GitLab and webhooks](docs/images/sources.png) |

<details>
<summary>The same office in the "Kiếm hiệp" label language</summary>

![Office map with wuxia-style labels](docs/images/office-map-kiemhiep.png)

</details>

## Requirements

- Node.js 18 or newer.
- Windows 10/11 for everything: opening terminals, finding process ids, watching agy. The map and hooks work elsewhere.
- Claude Code. Chat through the session messaging channel on Windows needs v2.1.234 or newer.
- Optional: a global `ccusage` install for cost. Without it the office falls back to `npx`, which is slower and shows a warning. Optionally `gemini` and `agy`.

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
| `CLAUDE_OFFICE_CLAUDE_EXE` | Path to `claude.exe` or to the npm `claude.cmd` (or `claudeExe` in the config, `claude.exe` only) |
| `CCUSAGE_CLI` | The ccusage CLI file (or `ccusageCli` in the config) |
| `CLAUDE_OFFICE_URL` | Where the hook sends events (default `http://127.0.0.1:4317/event`) |
| `CLAUDE_OFFICE_INBOX=0` | Turn off the hook-delivered inbox |
| `CLAUDE_OFFICE_SOCKET=0` | Turn off delivery through the session messaging channel |
| `CLAUDE_OFFICE_AGY_HOME` | agy data folder; `off` turns agy watching off |
| `CLAUDE_OFFICE_TZ` | Time zone for daily costs (or `timezone` in the config) and source polling schedules |
| `CLAUDE_OFFICE_STALE_MS` | A Claude session with no known process id leaves after this much silence (default 30 min) |
| `CLAUDE_OFFICE_LIVENESS_MS` | How often the `claude` processes are checked (default 5000 ms) |
| `CLAUDE_OFFICE_ERROR_ATTENTION_MS` | How long a failed tool stays flagged when nothing else happens (default 2 min) |
| `OFFICE_TEST_PORT` | Port for the server tests (default 4394) |

## Layout

```
server.js            HTTP server, agent state, SSE /events, page API
hooks/send-event.cjs Claude Code hook (HMAC-signed, never sends its token)
lib/                 Testable parts: transcript scanning, gemini/agy parser, agy watcher,
                     session inbox, hook signing, terminal launch, liveness, sources, tasks
public/              Map, task board, sources and settings pages; i18n.js and locales/
test/                node:test tests (some run a real server on the test port)
scripts/setup.cjs    Setup CLI (doctor, next, hooks, config, autostart, server)
docs/                Agent setup guide, hook setup and label localization
plans/               Development plans and reports (written in Vietnamese)
```

## Data and security

- The server listens on `127.0.0.1` only. Page APIs need the page token, which the server injects into the pages it serves.
- The hook never sends its token: each request carries an HMAC signature, and the server signs its answer.
- `data/` holds tasks, source settings and watcher state for one machine and is not in git. Setup adds `office-config.json`, `installed-hooks.json` (the hook commands the office wrote, so it never touches another tool's hooks), `setup-state.json`, `server.pid` and `logs/`.
- Setup never prints a token or credential and never shows settings content other than the office's own hook entries. `/setup/whoami` and the doctor's hook round trip prove the server's identity with an HMAC over a fresh nonce, so a stranger holding the port cannot pass as the office.
- The office look lives in `data/appearance.json` (a `.bak` is kept before each save; a broken file is renamed `.corrupt-<time>`). Your own asset packs go in `data/assets/{characters,furniture,emotes}/<pack>/`: a folder copied there is picked up within about 10 s. Only checked PNGs (at most 512×512 and 512 KB, no animation or trailing data) are served, under `/user-assets/`; at most 50 packs and 20 MB in total. A character pack needs at least `idle`, `back`, `think` and `talk`.
- The text of a Claude Code notification is not in the live snapshot; the page reads it with the page token. Browser notifications carry only the room, the session name and the kind of wait.
- The page never receives the prompts of agy sessions. `/debug` masks values that look like secrets.

## Plans

Work in progress lives in `plans/`:

- `261206-0414-office-reliability-and-independent-sources`: performance, gemini/agy detection, chat to sessions, independent sources.
- `261206-0428-office-appearance-customization`: character packs, room themes, export/import.
- `261206-0436-office-feature-expansion`: notifications, history, cost analytics, search, multiple machines, linking tasks, first-run setup.
