# Red Team: Phase 8 Failure Modes (Failure Mode Analyst + Assumption Destroyer)

Target: `plans/261206-0436-office-feature-expansion/phase-08-first-run-setup-and-agent-guide.md`
Role: Flow Tracer. Evidence was checked against `server.js`, `hooks/send-event.cjs`, `package.json`, `~/.claude/settings.json`, and the installed agy 1.5.16 on this machine.

Premise corrections from the brief, checked on disk:
- `N:` is a **local** volume (label "Ngoc"). `Get-PSDrive N` has an empty `DisplayRoot`, and `net use` lists no entries. Mapped-drive failures at logon do not apply to this machine. They do apply to any other machine where the repo sits on a mapped drive (see Finding 3).
- No office hook exists in `~/.claude/settings.json` on this machine. The file has only `agentPushNotifEnabled, autoUpdatesChannel, hooks, statusLine, theme`, and none of its hooks reference `send-event`. So on day one this machine is a "new machine" for every required check.

---

## Finding 1: The `hooks` and `hook-roundtrip` checks can pass while Claude Code never sends an event
- **Severity:** Critical
- **Location:** Step 2 table, rows `hooks` and `hook-roundtrip` (phase-08 lines 74-75). Step 3 (lines 86-87).
- **Flaw:** Both checks test proxies, not the path Claude Code actually uses.
  1. `hook-roundtrip` runs `send-event.cjs` directly. It does not run the exact `command` string registered in settings. Quoting errors and a bare `node` that is missing from the hook shell's PATH both pass.
  2. `send-event.cjs` always exits 0 and prints nothing on success, so the probe process cannot report "server received". The plan never says how the server records the probe or how doctor reads that record back.
  3. `hooks` reads only `~/.claude/settings.json`. It ignores `disableAllHooks`, the managed-settings policy `allowManagedHooksOnly`, `~/.claude/settings.local.json`, and project-level `.claude/settings.json`. Any of these can silence the user hooks or register a duplicate office hook.
- **Failure scenario:** Hooks can be turned off at a higher precedence level, by managed policy or `disableAllHooks` in `settings.local.json`. Doctor still reports `hooks: pass` (the user file matches the manifest) and `hook-roundtrip: pass` (the script was run by hand). `setupCompletedAt` is set and the agent loop stops at `ok: true`, yet the office stays empty forever. In the reverse case, the user already registered the hook in a project `.claude/settings.json`. `install-hooks` adds a second copy at user level, every event is posted twice, and every subagent appears twice.
- **Evidence:**
  - `hooks/send-event.cjs:22` (`const quit = () => process.exit(0)`) and `:115-127`: stdout is written only for `continue:false`.
  - `hooks/send-event.cjs:26-28`: the token or URL failing makes it quit silently with exit 0.
  - `~/.claude/settings.json:9,18,27`: every existing user hook calls `"C:/Program Files/nodejs/node.exe"` by absolute path, not bare `node`. The plan's `hookCommand()` returns `node "<repo>/hooks/send-event.cjs"` (line 65). This is unverified on Windows hook shells.
- **Suggested fix:**
  - Have the probe execute the registered command string from settings through the same shell Claude Code uses, with a one-time nonce in the payload.
  - Have the server keep `lastProbeNonce` in memory, and let doctor read it with the page token.
  - Have `hookCommand()` emit `"<process.execPath>"` quoted, not bare `node`.
  - Have doctor also read `settings.local.json`, the project `.claude/settings*.json` of the repo roots, and the managed-settings path. Report `disableAllHooks` / `allowManagedHooksOnly` as `fail`, and report duplicate office hooks across files as `fail`.

## Finding 2: The settings.json write is a read-modify-write race with Claude Code itself; `planHash` covers only the wizard's gap
- **Severity:** High
- **Location:** Step 3, `applyHookInstall()` (lines 89-94). Step 6, `planHash` (line 115). Risk section (line 180).
- **Flaw:** `planHash` protects only the time between wizard plan and wizard apply. The CLI `install-hooks --yes` plans and applies in one call and has no hash at all. Nothing protects the window between `apply`'s own read and its rename. Claude Code itself writes this file: the keys `theme`, `autoUpdatesChannel` and `agentPushNotifEnabled` present on this machine are `/config`-managed. A running Claude Code session that writes settings from its in-memory copy can later overwrite the office hooks. On Windows, `rename` over a file that another process holds open without `FILE_SHARE_DELETE` (antivirus, an editor, Claude Code's own reader) fails with `EPERM`/`EBUSY`. The plan has no retry and no defined state after a partial failure: backup written, rename failed, verify read skipped.
- **Failure scenario:**
  1. The agent runs `install-hooks --yes` from inside a Claude Code session.
  2. The user toggles the theme in another session.
  3. That session writes its stale snapshot back, and the office hooks disappear.
  4. The next doctor run fails `hooks`, and the first-run redirect fires again (Finding 4).

  Alternatively, the rename hits `EPERM`. The CLI exits non-zero, the agent loop re-runs `next`, gets `install-hooks` again, and creates another backup each time. The 5-backup rotation then pushes out the only backup taken before the office ever touched the file.
- **Evidence:**
  - `~/.claude/settings.json` top-level keys (verified): `agentPushNotifEnabled, autoUpdatesChannel, hooks, statusLine, theme`.
  - Phase-08 line 90: "giữ 5 bản gần nhất" (keep the 5 most recent). No rule protects the oldest pre-office backup.
  - Line 94: the CLI has no `planHash` step.
- **Suggested fix:**
  - Compare the file's mtime and hash right before the rename, and abort if they changed.
  - Retry `EPERM`/`EBUSY` with backoff (3 attempts), then fail with exit 1 and a clear message.
  - Always keep the first `office-bak` (the pre-office original) outside the 5-file rotation.
  - Have doctor check hooks again after a delay, and document that a running Claude Code session may overwrite them, so "restart sessions after install" is needed.
  - Use the same hash guard for the CLI `--yes` path: `--yes --expect-hash <h>` taken from the dry-run output.

## Finding 3: Autostart/VBS/PID design creates stale PIDs, unsafe `server stop`, silent failures, and a doctor false positive
- **Severity:** High
- **Location:** Step 5 (lines 101-104). Step 9, `server start|stop|status` (line 140). Risk section (line 182).
- **Flaw:**
  1. `server start` on Windows launches `wscript.exe start-hidden.vbs`, which starts node and exits. The PID the CLI can capture is wscript's, not node's. `data/server.pid` is therefore stale from birth. On a later Windows PID reuse, `server stop` kills an unrelated process, which breaks the plan's own rule "không kill tiến trình lạ" (never kill a foreign process).
  2. VBScript has no native port probe. It must shell out to `netstat`/PowerShell, which either flashes a console or adds a TOCTOU window. Autostart and an agent's `server start` at login can both see port 4317 free.
  3. The mitigation "server thoát nếu không mở được cổng (phase 6, bước 3)" (the server exits if it cannot open the port) depends on phase 6, which phase 8 does not list as a dependency. Today `server.listen` has no `'error'` handler, and the global `uncaughtException` handler swallows `EADDRINUSE` with only a log line.
  4. The hidden window has no stdout/stderr redirect, so every crash at logon leaves no trace.
  5. Scheduled tasks created with default settings do not start on battery (`DisallowStartIfOnBatteries`). `schtasks /SC ONLOGON` commonly needs elevation, which conflicts with "quyền thường" (normal privileges); verify this before committing to the design.
  6. On machines where the repo sits on a mapped network drive, the task can fire before the drive reconnects.
  7. The doctor `autostart` check only tests that "the task exists and points to the repo", so it passes in all of these cases.
- **Failure scenario:** A laptop logs in on battery, and the task is skipped. Doctor says `autostart: pass`, and the user sees no office. Or `server stop` reads a stale `server.pid` and terminates whatever process now owns that PID.
- **Evidence:**
  - `server.js:16`: `process.on('uncaughtException', e => console.error(... '(kept running):' ...))`.
  - `server.js:1899-1901`: `server.listen(PORT, HOST, cb)` with no error listener.
  - Phase frontmatter line 7: `dependencies: [1]`.
  - `plan.md:60`: "Có thể làm sớm ngay sau phase 1" (can be done right after phase 1).
  - `phase-06-multi-machine-office.md:93` is where the exit-on-busy-port behavior lives.
- **Suggested fix:**
  - Move the `listen` error handler (exit 1 on `EADDRINUSE`) into phase 8, or make phase 6 step 3 an explicit dependency.
  - Have the server write its own `process.pid` plus a start-time nonce to `data/server.pid`. Have `stop` verify identity through `GET /setup/whoami` before killing, and never kill by PID alone.
  - Have the VBS redirect output to `data/server.log`.
  - Have doctor `autostart` check the task's `LastTaskResult`, its battery and privilege settings, and whether the server answers.
  - Consider the HKCU `Run` key or the Startup folder instead of Task Scheduler. Neither needs elevation and neither has a battery condition.

## Finding 4: The first-run redirect has no way out for valid choices and turns `/` into a doctor run on every load
- **Severity:** High
- **Location:** Step 4, `setupCompletedAt` (line 100). Step 6 redirect rule (line 114). Step 2 `claude` row (line 76).
- **Flaw:** `setupCompletedAt` is set only when every `required` check passes, and "lần đầu" (first time) is not persisted separately. The rule therefore reads in practice as "redirect while not all required pass". Several required checks can legitimately fail forever:
  - `claude` rejects a `claude.cmd`-only (npm) install.
  - `hooks` fails when the owner declines to install hooks. The owner's decision makes hook writing conditional on consent, so declining is a valid outcome.
  - `hooks` fails when settings.json does not parse. Step 3 says stop without writing, so this is a dead end in the wizard.
  - `port`/`server` fail when another process holds 4317 and the plan forbids killing it.

  Deciding the redirect also means computing doctor on a `GET /`. That runs `netstat`, searches for `claude.exe` across PATH, and spawns a hook probe on every page load.
- **Failure scenario:** The owner declines hook install, or keeps comment-bearing settings that strict JSON cannot parse. Every visit to `/` bounces to `/setup.html`, and the office map can never be opened. On this machine the hooks are not registered today (verified), so the redirect fires right after deploy.
- **Evidence:**
  - `server.js:1062-1068` (`claudeExecutable` accepts only `.exe`, and the comment there rejects `.cmd`/`.bat` shims).
  - `server.js:1511` (`TOKEN_PAGES`), `server.js:1520-1531` (static serving where a redirect would be inserted).
  - Phase-08 line 23: hooks are written only "sau khi chủ nhân xác nhận" (after the owner confirms).
- **Suggested fix:**
  - Persist `setupSeenAt` the first time the wizard opens, and redirect only when it is absent.
  - Add a "Bỏ qua" (Skip) action that sets it.
  - Let the owner mark a check as `declined` (hooks), which downgrades it from `fail` to `warn`.
  - Do the redirect client-side from cached doctor output (TTL of about 30 s), never by running a probe inside `GET /`.

## Finding 5: The `next --json` loop has no termination guarantee and no rule for steps the agent cannot decide
- **Severity:** High
- **Location:** Step 9 `next` contract (line 138). Exit codes (line 137). Step 7 sequence (lines 118-126).
- **Flaw:** `next` is stateless. It returns the first unmet check, and the agent "chỉ cần lặp" (just loops). These conditions are undefined:
  - what happens when `command` succeeds but the check still fails, for example a foreign PID on 4317, a `claude.cmd`-only install, or `EPERM` on settings;
  - whether `recommended` checks (`roots`, `ccusage`) block `{done:true}`;
  - what concrete `command` `next` emits for `config set roots=...`, when only the human knows the roots;
  - whether `ccusage` produces `npm i -g ccusage`, a global side effect that is not covered by the office's `--yes` gating.

  Exit code `3` ("cần người duyệt", needs approval) and `needsHuman` overlap without a stated mapping.
- **Failure scenario:** A foreign process holds 4317. `next` returns `server start`, which refuses to kill and exits 1. `next` returns `server start` again, and a weak agent loops until its budget runs out, which is exactly the user group this mechanism targets. Or `next` suggests `npm i -g ccusage`, and the agent installs global packages without consent.
- **Evidence:**
  - Phase-08 lines 71 and 129: never kill the port holder.
  - Line 138: no attempt counter, and no `blocked` state in the schema `{step, why, command, needsHuman, humanAction?, verify}`.
  - Plan line 78: `ccusage` level is `recommended` with no fix-command policy.
- **Suggested fix:**
  - Add `status: "blocked"` with `humanAction` whenever a check's fix is not automatable or the same step failed on the previous run. Track this with a `data/setup-state.json` counter keyed by step id, and stop after 2 attempts.
  - Define `done` as "all required pass, and each recommended item is pass or `declined`".
  - Make every non-office side effect (global npm install, roots choice) `needsHuman: true`.
  - Map exit code 3 to `needsHuman` one-to-one, and test that mapping in the snapshot suite.

## Finding 6: Office hooks are recognised by substring match, so another tool's hook can be rewritten or deleted, and shared matcher groups are not handled
- **Severity:** High
- **Location:** Step 3 (line 87): "nhận ra bằng lệnh chứa `hooks/send-event.cjs`" (recognised by a command containing `hooks/send-event.cjs`), "sửa đường dẫn … bỏ sự kiện thừa" (fix the path … remove extra events).
- **Flaw:** `hooks/send-event.cjs` is a generic path suffix, and any other tool or a second office clone can use it. The plan then rewrites a "wrong path" to this repo and deletes "extra" events, which hijacks or removes hooks that belong to someone else.
  - The verification itself uses "mỗi agent chạy trên một bản sao repo" (each agent runs on its own copy of the repo). Without temp HOME isolation, installing from clone B silently re-points clone A.
  - Settings hooks are nested as `hooks.<Event>[] = [{matcher, hooks:[{type, command, async?}]}]`, and an office entry may share a group with user hooks. The plan never says that removal happens at the inner-entry level, or that only groups left empty are dropped.
- **Failure scenario:** The user has `D:\tools\notifier\hooks\send-event.cjs` on `Stop`. `install-hooks` treats it as an office hook with a wrong path and rewrites it to `N:/claude-office/hooks/send-event.cjs`. The notifier stops working, and the user only sees it in a diff they were told was "chỉ hook của office" (office hooks only).
- **Evidence:**
  - `~/.claude/settings.json` (verified structure): `"PostToolUse": [{ "hooks": [ {command A}, {command B} ], "matcher": "*" }]`. Here two hooks share one group, at the `usage-quota-cache-refresh` + `agent-behavior-linter` entries.
  - `hooks/send-event.cjs:1` (no unique marker in the command).
- **Suggested fix:**
  - Identify office hooks by an explicit marker, for example the resolved absolute path equal to this repo's `send-event.cjs`, or a trailing `--office-hook` argument in `hookCommand()`.
  - Treat other `send-event.cjs` paths as foreign. Report them with `warn`, and never rewrite them.
  - Operate on the inner hook entries and drop a group only when it becomes empty.
  - Add tests for a shared group and for a foreign `send-event.cjs`.

## Finding 7: The agent and test-instance verification cannot run as written, and agy claims are not grounded
- **Severity:** Medium
- **Location:** Verification (lines 163-172). Step 9 "Xác minh file agy tự nạp" (verify which file agy auto-loads, line 143). Files (line 59). Step 2 `agy` row (line 81).
- **Flaw:**
  1. Running Claude Code and agy with a temp `HOME`/`USERPROFILE` strips their login state, so the "agent setup" runs cannot start.
  2. The 4394 test instance problem: `hookCommand()` carries no URL, and `send-event.cjs` defaults to `127.0.0.1:4317`. Hooks written into the temp settings, and the roundtrip probe, therefore post to the live office, or fail when it is down. The 4394 run cannot reach `ok: true` honestly.
  3. The `agy` check says "thư mục của agy" (agy's folder) without naming it. The real directories are `~/.gemini/antigravity-cli` and `~/.gemini/antigravity-ide`, not `~/.gemini/antigravity`.
  4. Asking agy which file it loads is not evidence. The agy binary references both `AGENTS.md` (65 occurrences) and `GEMINI.md` (57), so agy likely loads both. Three pointer files that each restate the safety boundaries (line 142) will drift.
- **Failure scenario:** The phase is declared done after a 4394 run whose roundtrip passed only because the live 4317 office answered. Or the agent runs are skipped because the CLIs cannot authenticate under the temp HOME.
- **Evidence:**
  - `hooks/send-event.cjs:13` (`TOKEN_FILE` under `os.homedir()`) and `:26` (`CLAUDE_OFFICE_URL || 'http://127.0.0.1:4317/event'`).
  - `server.js:19,25-27`: the port and data directory are independent.
  - `ls ~/.gemini` shows `antigravity-browser-profile, antigravity-cli, antigravity-ide, config`.
  - `grep -a -c` on `agy.exe`: AGENTS.md 65, GEMINI.md 57, CLAUDE.md 3.
- **Suggested fix:**
  - Let `hookCommand(repoDir, {url})` embed `CLAUDE_OFFICE_URL` for non-4317 instances. Have doctor fail `hook-roundtrip` if the probe's nonce reached a different instance id (compare with `whoami`).
  - Run the agent tests with real HOME, on a throwaway Windows user or VM snapshot, not a temp HOME.
  - Name the agy directories explicitly.
  - Put the safety boundaries only in `docs/agent-setup.md`. Keep `AGENTS.md` as the single pointer, and have `CLAUDE.md`/`GEMINI.md` contain one line, `@AGENTS.md` or "see AGENTS.md".

---

## Unresolved questions
- Does Claude Code (current version) rewrite `~/.claude/settings.json` from an in-memory snapshot, which would cause lost hooks? Test this empirically before choosing a mitigation for Finding 2.
- Does `schtasks /SC ONLOGON` for the current user need elevation on Windows 11 26300? This decides whether to use Task Scheduler or the HKCU Run key.
- Which hook shell does Claude Code use on Windows here (Git Bash or cmd)? This affects the quoting in `hookCommand()`.

Status: DONE
Summary: Found 7 failure modes in phase 8, each backed by code evidence. The most serious is that doctor can report `ok:true` while hooks never fire. Others are the settings.json write race, autostart creating stale PIDs that make `server stop` unsafe, the first-run redirect locking users out, and the `next` loop never terminating.
Concerns/Blockers: Three empirical questions above (Claude Code settings rewrite behavior, ONLOGON elevation, hook shell) should be resolved before the fixes are finalized.
