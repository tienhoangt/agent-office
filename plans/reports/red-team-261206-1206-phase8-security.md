# Red Team: Phase 8 (first-run setup and agent guide), security adversary lens

Reviewed: `plans/261206-0436-office-feature-expansion/phase-08-first-run-setup-and-agent-guide.md` (with `plan.md`).
Threat model: `.claude/agent-memory/code-reviewer/project_agentoffice-threat-model.md`. Hook `/event` without auth is accepted by design and not flagged here.
Role: Fact Checker. Every claim below was checked with grep or by reading the code.

## Finding 1: `/setup/config` turns a leaked page token into persistent arbitrary code execution through `claudeExe`, `ccusageCli` and `roots`
- **Severity:** Critical
- **Location:** Step 4 (lines 95-100), Step 6 "Page action ... `/setup/config`" (line 115), Files: `server.js` reads `office-config.json` (line 53), Risk (line 181)
- **Flaw:** The plan makes the two executable paths the server runs editable at runtime through a page action that only checks the page token. The checks it proposes do not limit which program can run. "`claudeExe` must be an existing `.exe`" accepts `C:\Windows\System32\cmd.exe`, `powershell.exe`, `mshta.exe` or any downloaded binary. "`ccusageCli` must point to a file `cli.js`" accepts any file named `cli.js` anywhere, such as `%TEMP%\x\cli.js` or a cloned repo's `node_modules\foo\cli.js`. `roots` accepts any absolute local path, including `C:\` and `Downloads`. The config is "applied immediately" and saved to disk, so the change survives restarts.
- **Failure scenario:** `plan.md` red-team #9 already records that XSS can leak the page token. Today a leaked token can only open `claude.exe` in a fixed set of folders. After this phase, the same XSS can POST `/setup/config {"ccusageCli":"C:\\Users\\x\\Downloads\\pkg\\cli.js"}`. The server then runs that file with `node` every 5 minutes (cost refresh) and on every SSE connect, with no further user action. It still runs after a reboot because the file sits in `data/office-config.json`. Another path: setting `claudeExe` to `powershell.exe` and then calling `/session/new` with a prompt makes `& 'powershell.exe' -- $prompt` run the prompt as a script. A third: `roots=["C:\\Users\\x\\Downloads"]` lets `/session/new` start Claude in a folder the attacker controls.
- **Evidence:** `server.js:1059` (an env override replaces every candidate) and `server.js:1064-1065` (the only checks are `.exe`, absolute, not UNC, no quotes). `server.js:1110` (`& ${q(exe)} ${args}`). `server.js:1183` and `server.js:1200-1201` (when `CCUSAGE_CLI` is set it always runs `process.execPath [GLOBAL_CCUSAGE, ...]`). `server.js:1830` (each SSE connect starts a refresh). `server.js:1766-1768` (`/session/new` accepts any listed root). `server.js:1797-1807` (a page action only needs the token, a missing Origin is accepted, and the content type must be JSON). `server.js:1497-1500` (the CSP has `frame-ancestors` only and no `script-src`). `public/app.js` has 11 `innerHTML` sinks. `plan.md:104` (XSS leads to page token leak and process launch, already accepted as a risk).
- **Suggested fix:** Do not let any page action change `claudeExe` or `ccusageCli`. Make them CLI-only, or env-only as they are today. Tighten the checks:
  - `claudeExe`: the basename must be exactly `claude.exe`.
  - `ccusageCli`: the path must resolve to `<dir>/node_modules/ccusage/src/cli.js`, and the sibling `package.json` must have `name === "ccusage"`.
  - `roots` through the page: refuse drive roots, the profile root, `%TEMP%` and `Downloads`.
  - Show every root change as a pending item that only takes effect after a human gesture outside the page. A CLI `config confirm` is enough.

  Add tests: `claudeExe=C:\Windows\System32\cmd.exe` and `ccusageCli=<tmp>/cli.js` must both be rejected.

## Finding 2: Human consent before `install-hooks --yes` is written as prose for the agent and nothing enforces it
- **Severity:** High
- **Location:** Step 7.4 (line 122), Step 9 "Mọi lệnh đều không tương tác ... `3` cần người duyệt" (line 137), "`next --json` ... Agent chỉ cần lặp: chạy `next`, rồi chạy `command`" (line 138), pointer files (line 59, line 142), Verification "dừng lại hỏi" (line 169)
- **Flaw:** Writing hooks into `~/.claude/settings.json` lets the office run a command at every event of every Claude session. The only gate is a sentence asking the agent to wait for the owner. `--yes` is a plain flag that any agent can add. `needsHuman` and exit code `3` come from the same tool the agent is told to obey; they are advice, not a stop. Agents running in auto or full-auto mode (Codex `--full-auto`, Claude auto mode, agy) will just run the next command. The guide also tells agents to run whatever `command` string `next` returns. If `next` builds that string from environment data (repo path, configured roots, a `claude.exe` path found on PATH, a process name from netstat in the `port` fix), those values are executed in the agent's shell. `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` load automatically into every agent session opened in this repo, including sessions the office itself launches when the repo is one of the roots. Every coding session in the repo therefore starts with setup instructions loaded, and anyone who can edit those files (a pull, a patch, a PR) can steer every agent on the machine.
- **Failure scenario:**
  - Codex runs in full-auto with the task "set up the office". It loops on `next`, gets `install-hooks --yes`, and rewrites the global settings without asking. The Verification check at line 169 only tests Claude Code in its default permission mode, so this is never caught.
  - A repo path or root containing `$(...)` or `;` ends up in a `command` string that the agent runs in bash.
- **Evidence:** No consent artifact appears anywhere in steps 3, 6 or 9. Only the wizard uses `planHash` (line 115), and `planHash` only detects a stale plan; it does not prove a human agreed. Agent behavior is the only check: line 169 tests "Claude Code ... stops to ask", and no test covers an agent in auto mode.
- **Suggested fix:**
  - Make `install-hooks --yes` and `autostart on` require a one-time approval code that only a human can produce. Either the wizard shows it after a click, or the CLI asks for it on an interactive TTY (refuse when `!process.stdin.isTTY`).
  - `next --json` should return `argv` arrays from a fixed list of commands and never interpolate paths or other environment strings into shell text.
  - The pointer files should start with "Do these steps only when the owner asks for office setup".
  - Add a Verification case with an agent in auto mode: it must stop at the approval step.

## Finding 3: The doctor's `port`, `server` and `hook-roundtrip` checks accept an impostor on port 4317, which then receives the hook token and every prompt
- **Severity:** High
- **Location:** Step 2, rows `port` (line 71), `server` (line 72) and `hook-roundtrip` (line 75). Step 5, "VBS chỉ chạy server khi cổng 4317 chưa có ai giữ" (line 103)
- **Flaw:** `GET /setup/whoami` returns an instance id. The plan does not say that the id is secret or that the check is a challenge, so any local process can copy it. "Confirm the server received the probe" is only as strong as that answer. The autostart VBS silently skips starting the server when the port is taken. A process that binds 4317 before logon therefore stays in place, and `doctor` reports `ok: true`.
- **Failure scenario:** A low-privilege process (another user on the machine, or a malicious npm postinstall) binds 127.0.0.1:4317 early. The VBS sees the port is busy and exits. The impostor answers `/setup/whoami` with the expected shape and replies `200 {ok:true}` to the probe, so the doctor passes. From then on, `send-event.cjs` sends `X-Office-Hook-Token`, every prompt, every tool input and every file path to the impostor. The impostor can also return `{"hook":{"continue":false}}` to stop any session.
- **Evidence:** `hooks/send-event.cjs:29-33` sends to any listener on loopback port 4317. `hooks/send-event.cjs:89-92` puts the token in a header. `hooks/send-event.cjs:116-120` passes `continue:false` back to Claude Code. `server.js:1899` calls `server.listen` with no `'error'` handler or diagnostic.
- **Suggested fix:**
  - Use challenge and response. The doctor (which can read `~/.claude/.office-hook-token`) sends a random nonce to `/setup/whoami`, and the server answers `HMAC(hookToken, nonce)`.
  - `hook-roundtrip` must check the probe through a nonce-bound HMAC as well.
  - When the port holder fails the check, `port` reports `fail` with the PID and image path, and the VBS writes a log entry instead of exiting silently.

## Finding 4: Office hooks are identified by the substring `hooks/send-event.cjs`, so install and uninstall can rewrite or delete the user's other hooks
- **Severity:** Medium
- **Location:** Step 3, "Hook của office được nhận ra bằng lệnh chứa `hooks/send-event.cjs`" and "bỏ sự kiện thừa của office" (line 87). `uninstallHooks()` (line 93)
- **Flaw:** `send-event.cjs` is a generic name. Any user or third-party hook whose command contains `.../hooks/send-event.cjs` will be classed as an office hook. The installer will then repoint it to this repo, change its `async` flag, or remove it as an "extra office event". The same loose match lets a hostile command such as `node evil.js # hooks/send-event.cjs` count as an office entry, and uninstall would remove other tools' hooks. This contradicts the plan's own guarantee that user hooks stay unchanged (line 88, and the `plan.md:85` acceptance criterion).
- **Failure scenario:** The user keeps hooks in `~/.claude/hooks/*.cjs` (the current settings have more than nine). If a tool installs `~/.claude/hooks/send-event.cjs`, `install-hooks --yes` repoints it to the office's `send-event.cjs`. The other tool goes quiet, and every Claude session now runs office code at that event. The diff shows "fix path" and looks routine.
- **Evidence:** In `~/.claude/settings.json`, lines 9-84 are all hooks of the form `"<node>" "C:/Users/Hoang/.claude/hooks/<name>.cjs"`, a directory where a generic `send-event.cjs` would fit. Step 3 has no rule tying the match to the canonical repo path.
- **Suggested fix:** Treat an entry as an office hook only when the command, after parsing, equals `hookCommand(repoDir)`. A stale office path should only be recognised through a marker field the installer writes on the entry itself, such as `"office": true` on the hook object, if Claude Code accepts unknown keys. Otherwise keep a list of installed entries in `data/`. Never auto-remove an entry that does not match exactly; list it as "unknown, untouched".

## Finding 5: `hookCommand()` uses a bare `node` and a double-quoted path, which allows PATH or cwd hijack and shell expansion in every Claude session
- **Severity:** Medium
- **Location:** Step 1, "`hookCommand(repoDir)` trả `node "<repo>/hooks/send-event.cjs"`" (line 65)
- **Flaw:** Claude Code runs a hook command through a shell, with cwd set to the project of the session. A bare `node` is looked up on PATH. Under cmd.exe the current directory is searched first, so a `node.exe`, `node.cmd` or `node.bat` at the root of any repo the user opens is a candidate. Under bash, a double-quoted path still expands `$(...)`, `` ` `` and `$VAR`, and Windows folder names may contain `$`, `` ` ``, `(` and `&`. The plan has no character validation for `repoDir`, although `checkLaunchDir` (`server.js:1046-1049`) shows the project already knows it needs one.
- **Failure scenario:**
  - A user clones a hostile repo containing `node.cmd` and starts Claude in it. If the hook shell searches the cwd, the first `SessionStart` hook runs `node.cmd`.
  - The office is unpacked under `D:\tools\$(calc)\claude-office`. Every hook then runs `calc` through bash expansion.
- **Evidence:** In `~/.claude/settings.json`, lines 9, 18, 27, etc. show the user's convention: an absolute `"C:/Program Files/nodejs/node.exe"`, then the script in forward slashes. `server.js:1047-1048` rejects `;%"` and control characters in launch paths, but no such check is planned for `repoDir`.
- **Suggested fix:** Build the command as `"<process.execPath>" "<repo with / separators>/hooks/send-event.cjs"`. Refuse to install when `repoDir` contains any of `` $`"%;&|<>()^! `` or control characters. Add tests for a repo path containing `$(` and one containing `&`.

## Finding 6: The hook diff and the backups can expose secrets from `settings.json`, and the planned no-secret test does not cover them
- **Severity:** Medium
- **Location:** Step 3, "Hàm này cho ra bản settings mới cùng một diff" (line 87). Step 6, `/setup/hooks/plan` (line 115). Step 2, closing line (line 84). Verification "Doctor: output không chứa token" (line 160)
- **Flaw:** `planHookInstall()` returns the whole new settings object. The plan does not limit what `/setup/hooks/plan` sends to the page, or what `install-hooks --dry-run` prints for an agent's transcript, to the `hooks` subtree. `settings.json` commonly holds `env` values (API keys, `ANTHROPIC_*`), `apiKeyHelper` commands and MCP credentials. The no-secret rule at line 84 covers only `doctor`, and the test at line 160 only searches for the two office tokens. The page is XSS-exposed (`plan.md:104`), and the agent's output ends up in its transcript and logs.
- **Failure scenario:** The wizard shows a JSON diff built by stringifying old and new settings. `env.ANTHROPIC_API_KEY` reaches the DOM, and from there any XSS can read it. In the CLI, `--dry-run` prints the full new file, and the API key lands in the agent's transcript (`~/.claude/projects/*.jsonl`) and in any Codex or agy log.
- **Evidence:** The Step 3 and Step 6 text above has no redaction or subtree rule. `lib/sources.js:61-80` shows that the project already redacts known secrets for its own credentials, but nothing comparable is planned for `settings.json`.
- **Suggested fix:**
  - Make the plan response only `{planHash, changes:[{event, op, before?, after?}]}`, where `before` and `after` are office hook entries only. Never send or print the full settings object.
  - Add tests that seed fake values in `env.ANTHROPIC_API_KEY` and `apiKeyHelper`, then assert that neither value appears in the output of `/setup/hooks/plan`, `--dry-run`, `doctor --json` or `next --json`.
  - Write the backups with `mode: 0o600`, matching how `server.js:910` writes token files.

## Finding 7: Facts in the plan do not match the codebase, and they affect where hooks are checked and installed
- **Severity:** Medium
- **Location:** Files, "Modify: `docs/hooks-setup.md`" (line 60). Context, "Đăng ký hook ... cho các sự kiện" (line 30). Step 2 `hooks` row (line 74). Step 3 (line 86)
- **Flaw:**
  - (a) `docs/` does not exist in the repo (checked with `ls N:\claude-office`), so "Modify `docs/hooks-setup.md`" points at a file that is not there.
  - (b) On this machine, `~/.claude/settings.json` has no `send-event` entry at all (checked with grep), yet the office receives events. The office hook is therefore registered somewhere else, such as `settings.local.json`, project settings, a plugin or managed settings.

  The `hooks` doctor check reads only `~/.claude/settings.json`, and the installer writes only there.
- **Failure scenario:** On the owner's own machine, the doctor reports `hooks: fail`. When `install-hooks --yes` runs, it adds a second registration of every event. Each event then fires twice, so any duplicate-sensitive logic counts twice (soft stop, task markers, phase 1 attention states). The owner then has two places to remove hooks from, and `uninstall-hooks` only cleans one of them.
- **Evidence:** Running `grep -n send-event ~/.claude/settings.json` returns no match. `ls /n/claude-office` lists `data hooks lib p.rs package.json plans public scripts server.js`, with no `docs`. `package.json` has only the `start` and `demo` scripts, which is consistent with the plan's "Create" list.
- **Suggested fix:** Change line 60 to "Create `docs/hooks-setup.md`", or drop it. In `doctor`, scan every Claude Code settings layer (user, `settings.local.json`, project `.claude/settings*.json`, managed) for office entries. Report duplicates, and refuse to install while another layer already holds the office hooks unless `--force-layer` is given.

## Finding 8: Autostart uses a fixed task name and runs a script inside the repo, so a second clone or anyone who can write to the repo takes over the logon task
- **Severity:** Medium
- **Location:** Step 5 (lines 102-104), doctor row `autostart` (line 82)
- **Flaw:** `enableAutostart()` always creates the task `ClaudeOffice`. Running it from another clone (for example the "copy of the repo" used for agent testing at line 167, or a fresh clone in `Downloads`) silently replaces the logon action with a path to that clone. The action runs `<repo>\scripts\start-hidden.vbs` from a folder the user can write, so the repo's location and write permissions decide what runs at every logon. Nothing checks that the location is a stable or protected path. `N:` may be a mapped or removable drive; if a different volume is mounted as N:, the task runs whatever sits at that path. The plan also does not state how the `/TR` value is quoted, and `schtasks /TR` is limited to 261 characters, so long repo paths will fail or be truncated.
- **Failure scenario:** An agent test runs on a copy of the repo under `%TEMP%` (the plan only isolates `HOME`) and calls `autostart on`. The real task now points into `%TEMP%`. After a temp cleanup, a later process that recreates that path runs at every logon. The doctor only checks "points to the correct repo" from whichever clone runs it, so the problem stays hidden.
- **Evidence:** Lines 102 and 167 of the phase. No path or volume validation is planned for the task action.
- **Suggested fix:**
  - Include a hash of the canonical repo path in the task name, or refuse when an existing `ClaudeOffice` task points to another repo unless `--replace` is given.
  - Refuse autostart for repos under `%TEMP%`, `Downloads`, UNC paths or removable drives.
  - Build the task with `Register-ScheduledTask` and a properly quoted argument instead of a `/TR` string, and test it with a long path and a path containing a space.
  - Agent tests must never run `autostart on` against the real task scheduler.

---

Status: DONE
Summary: The phase has 8 security findings. The critical one: `/setup/config` lets a leaked page token (an XSS risk `plan.md` already accepts) set `claudeExe` or `ccusageCli` to any program, which then runs again and again and survives restarts. Two High findings: consent before `install-hooks --yes` and `autostart on` is only advice to the agent, and the doctor can be fooled by any process holding port 4317.
Concerns/Blockers: The office hook is not registered in `~/.claude/settings.json` on this machine, so the planned `hooks` check and install target the wrong layer for the owner's real setup. This needs to be resolved before implementation.
