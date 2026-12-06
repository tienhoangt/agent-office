# Red team: Assumption Destroyer + Scope Auditor

Plan: `plans/261206-0414-office-reliability-and-independent-sources/` (plan.md + phase 01-05)
Dependent plan: `plans/261206-0436-office-feature-expansion/plan.md`
Date: 2026-12-06 (Asia/Bangkok). I checked the plan's claims against `server.js`, `hooks/send-event.cjs`, `lib/sources.js`, `package.json`, and the live agy 1.5.16 home folder `~/.gemini/antigravity-cli/` on this machine. agy.exe was not running when I looked.

---

## Finding 1: The messaging-socket token goes in plain JSON to anything listening on port 4317

- **Severity:** Critical
- **Location:** Phase 4, Step 0 (lines 46-52). It depends on Step 2 (lines 54-58). Also plan.md, Success Criteria line 69.
- **Flaw:** Step 0 has the SessionStart hook send `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN` in the event body "over the HMAC-signed channel". HMAC proves who sent a message. It does not hide the message. The hook still POSTs the full body to whatever process owns `127.0.0.1:4317`, and it can only check the server's signature after the body has already been sent. The research says the token is the only check on native Windows, and that an idle session "starts a new turn with the message". Step 0 is also numbered before Step 2, which builds the channel Step 0 relies on.
- **Failure scenario:** The office is not running, and a local process binds port 4317. That is exactly the threat in plan.md:69. On the next SessionStart, that process receives the pipe path and the token. It then writes `{"type":"auth","token":…}` followed by a message into the pipe. Claude starts a turn, and the message reads as if the owner sent it. This injection skips the office's page token, Origin check, and message framing. It is worse than leaking the hook token, which success criterion 69 does protect. That criterion only checks for the hook token, so it would still pass.
- **Evidence:** `hooks/send-event.cjs:29-33` only checks that the target is loopback, not who is listening, and `:85-127` writes the body before reading any reply. In `researcher-261206-1134-claude-code-hooks.md`: lines 33-35 (auth line, "required on native Windows", idle session starts a new turn) and line 41 ("token possession is the only check there").
- **Suggested fix:** Never put the messaging token in the event body as plain text. Choose one:
  - (a) Encrypt it with AES-256-GCM under a key derived by HKDF from the hook token. `node:crypto` is enough, so no new dependency.
  - (b) Use a two-step handshake: the server proves it knows the token with a challenge response before the hook sends any secret.

  Do Step 2 before Step 0. Extend plan.md:69 to cover "no messaging token, no session secret".

## Finding 2: The HMAC scheme accepts replays after 5 minutes or after any server restart

- **Severity:** High
- **Location:** Phase 4, Step 2 (lines 55-57), Step 3 (line 59, inbox kept in RAM), Step 4 (line 61, "lấy toàn bộ tin")
- **Flaw:** The MAC covers `nonce + sha256(body)` and nothing else: no timestamp, no expiry. The server only remembers nonces for 5 minutes, in RAM. A restart empties that cache. Step 3 also keeps the inbox in RAM, so restarts are an expected event, not a rare one.
- **Failure scenario:**
  1. A process squats on port 4317 while the office is down and records signed hook requests.
  2. The office restarts, so the nonce cache is empty. The squatter replays a recorded `PostToolUse` for session X.
  3. Step 4 drains X's inbox into the response. The response is signed but readable, so the squatter reads the owner's private chat messages.
  4. Those messages are marked `delivered`, so Claude never receives them.

  Replaying `SessionEnd` or `Stop` also removes or finishes sessions on the map. No current test catches this, because the "nonce reuse is rejected" test only runs inside the 5-minute window.
- **Evidence:** Phase-04:56 says "từ chối nonce đã dùng trong 5 phút gần nhất", with no timestamp mentioned anywhere. Phase-04:59 says the inbox is RAM-only and lost on restart. `server.js:1630` is the only auth gate at `/event`.
- **Suggested fix:**
  - Sign `ts + nonce + sha256(body)`, reject `|now - ts| > 60 s`, and keep nonces for 2× that window.
  - Have the server create a random `bootId` at startup and require it in the MAC once the hook has learned it (the first reply sends it). Old captures then fail after a restart.
  - Add tests for a stale `ts` and for a replay across a restart.

## Finding 3: The legacy flag does not handle the version skew that will actually happen, and "đã giao" means "server replied", not "Claude received it"

- **Severity:** High
- **Location:**
  - Phase 4, Step 2 (line 58) and Risk (line 87).
  - Phase 4, Steps 3-4 (lines 59-64).
  - plan.md, Success Criteria line 68.
- **Flaw (skew):** Claude Code starts `node <repo>/hooks/send-event.cjs` fresh for every event. After `git pull`, the new hook code runs immediately, but the old server process keeps running until someone restarts it. A new hook stops sending `X-Office-Hook-Token`, and the old server answers 403 at `server.js:1630`. The proposed `CLAUDE_OFFICE_LEGACY_HOOK_AUTH=1` is off by default, and an old server knows nothing about it, so it cannot cover the only skew that happens in practice: new hook, old server.
- **Flaw (delivery):** The server marks a message `delivered` as soon as it writes the response. The hook may still drop that response:
  - it timed out (`TIMEOUT_MS` 3000, hard exit at 4000);
  - the reply signature check failed;
  - the reply exceeded `RESPONSE_MAX`;
  - Claude Code discarded the output.

  In each case the message is gone, while the page still shows `đã giao`. There is a second display problem on the Stop path. The `Stop` branch sets the status to `done`/"Xong task!" even when the server answers `decision:block`, so the page says the task is finished while Claude keeps working.
- **Failure scenario (skew):** The owner pulls on the real machine during the day. Every event returns 403 until the server restarts, and the hook exits silently, so the map stays frozen with no error shown anywhere.
- **Failure scenario (delivery):** A message is handed to a hook that exits at the 4 s mark. The page shows "đã giao", but Claude never sees it.
- **Evidence:**
  - Hook timing and output limits: `hooks/send-event.cjs:15` (timeout), `:18` (`RESPONSE_MAX`), `:24` (hard exit), `:126` (silent quit on error).
  - Server auth: `server.js:1630` (raw-token-only auth).
  - Stop handling: `server.js:797-801` sets `done` unconditionally on Stop.
- **Suggested fix:**
  - Make the new hook send both auth forms for one release: the raw token header plus the HMAC headers. The new server prefers HMAC, and a later release drops the raw token. Alternatively, make the hook fall back to the raw token on 403. Note that the raw-token fallback keeps the squatter exposure for that release.
  - Add a `delivering` state. Move a message to `delivered` only when the next event from the same session arrives carrying an ack header listing the message ids the previous hook actually printed. Otherwise put it back in the queue after the TTL.
  - Leave the status as working when the Stop reply is `block`.

## Finding 4: Making SubagentStart and UserPromptSubmit async breaks event ordering and soft-stop

- **Severity:** High
- **Location:** Phase 1, Step 8 (line 36). Feature plan phase-08 line 43 would then write this choice into `lib/hook-manifest.js` as fact.
- **Flaw:** Step 8 treats async as a pure latency gain for SessionStart, UserPromptSubmit, SubagentStart, SubagentStop and SessionEnd. Async hooks run in the background, so their events reach the server after later synchronous ones. Research §2 also says async hooks cannot return `continue`. The current state machine depends on the order events arrive in:
  - **SubagentStart is in `STOPPABLE_EVENTS`.** If it goes async, soft-stop on that event silently stops working.
  - **Duplicate subagents.** If async `SubagentStart` arrives after the subagent's first synchronous `PreToolUse`, the "missed SubagentStart" path creates `sub:<agent_id>`. The pending `sub:<tool_use_id>` that `PreToolUse(Agent)` created never gets an `agentId`, because SubagentStart now finds the duplicate. The result is two characters. For a background subagent, the pending one is never set to done and stays on the map forever.
  - **Soft-stop hits the next turn.** A `UserPromptSubmit` is what cancels `stopRequested`. If it arrives late, the first synchronous `PreToolUse` of the owner's new turn gets `continue:false` from an old stop request.
- **Failure scenario:**
  - A workflow run starts 10 background agents. The map shows 20 characters, and 10 of them stay "working" indefinitely.
  - The owner presses Stop, then types a new prompt. The new turn is killed at its first tool call.
- **Evidence:**
  - `STOPPABLE_EVENTS` includes SubagentStart: `server.js:830`.
  - Missed-SubagentStart path: `server.js:712-715`.
  - Pending subagent keyed by `tool_use_id`: `server.js:736-740`.
  - Binding only when no subagent has that `agent_id`: `server.js:770-776`.
  - Background subagents never set to done: `server.js:757`.
  - UserPromptSubmit cancels stop: `server.js:816-817`.
  - Research: `researcher-261206-1134-claude-code-hooks.md:14-15`.
- **Suggested fix:**
  - Make only SessionStart and SessionEnd async, plus the observation-only PermissionRequest and Notification from the feature plan.
  - Keep UserPromptSubmit, SubagentStart and SubagentStop synchronous. They are cheap once Step 2 removes the transcript scan from the hook path.
  - If async is still wanted, first make binding independent of arrival order. Merge `sub:<agent_id>` into the pending `sub:<tool_use_id>` when SubagentStart arrives late, and add tests that replay events out of order.

## Finding 5: Phase 1 changes the wrong function, and its scan budget is per file, not per tick

- **Severity:** High
- **Location:** Phase 1, Steps 2-3 (lines 30-31) and Verification (line 41). plan.md, Success Criteria line 65.
- **Flaw:**
  - **Wrong place.** Step 2 says to move `scanTranscript`/`applyTranscript` to after `sendJson` inside `handleHookPost`. Both are actually called inside `handleEvent`:
    - `ensureClaude` (line 417), on every event; it also computes the session name from the scan;
    - `refreshSubagent` (line 450).

    `handleHookPost` only calls `sendJson` after `handleEvent` returns, so the change Step 2 describes removes nothing from the hook's wait.
  - **Budget per file.** Step 3 limits each call to 2 MB. The 5 s timer calls it once for every agent, and `scanWorkflowRun` calls it once for every `agent-*.jsonl` in every workflow run. A workflow run with 30 agent transcripts can read 60 MB synchronously in one tick.
  - **Untested.** The 50 MB test covers only one file, and the success criterion only measures "one session calling tools nonstop".
- **Failure scenario:** The first 5 s tick after a big ultracode run is noticed takes 1-2 s of synchronous reads. Event-loop p99 goes far above 100 ms, and hooks arriving during that tick wait behind it. The pass/fail measurement never sees this, because its scenario has no workflow run.
- **Evidence:**
  - `server.js:417-419` and `:450` (scan inside `handleEvent`).
  - `server.js:1155-1163` (per-agent loop in the 5 s timer).
  - `server.js:1432-1436` (one scan per workflow agent file).
  - `server.js:1640-1641` (`handleEvent` runs before `sendJson`).
- **Suggested fix:**
  - Rewrite Step 2 to take the scan out of `ensureClaude` and `refreshSubagent`. Keep a cached `info` for the session name, and use a queue of files waiting to be scanned that is drained after the response.
  - Make the byte budget global for each tick (for example 4 MB), with a round-robin cursor across files.
  - Add a workflow-run scenario (≥ 20 agent transcripts) to the Verification section and to the p99 criterion.

## Finding 6: Phase 3's liveness model does not match the agy files on this machine

- **Severity:** High
- **Location:** Phase 3, Context (lines 18-24), Steps 3-4 (lines 37-38), Verification (line 49). plan.md, Success Criteria line 67.
- **Flaw:** What I found in `~/.gemini/antigravity-cli`, with `agy.exe` not running (`Get-CimInstance` found no process):
  - **Lock files stay behind.** `presence/` holds 8 zero-byte `<uuid>.lock` files dated Nov 12 to Nov 24, so a lock outlives its session. "lock biến mất → rời văn phòng" will never happen. On startup the watcher would seat 8 ghost agy characters, or else it would need a rule the plan does not define.
  - **No conversation locks.** `conversations/` contains only `.db`, `.db-shm` and `.db-wal` (33 of each). There is no `<uuid>.lock`, which contradicts Context line 21.
  - **File times are unreliable.** All 33 `.db-shm` files have the same write time, 2026-12-06 11:57:06, even though no agy was running and the newest `cli.log` is from Nov 24. Some other reader touched them, so mtime is not a per-session activity signal.
  - **`history.jsonl` lacks the fields the plan expects.** Normal prompts have no `type` at all; only `slash_command` lines have one. Some prompt lines have no `conversationId` (for example the `N:\DevelopmentConsoleAdmin` entry). Two agy sessions in the same workspace cannot be told apart, and the first prompt cannot be linked to a session.
  - **Prompt text reaches `/state`.** Step 4 puts `short(display, 60)` into the snapshot. `display` holds raw prompts and local temp-file paths, which breaks plan.md:54 ("Không trả … prompt vào /state").

  The spike gate (line 35) does allow stopping. But plan.md:67 and the Verification at line 49, "rời đi khi lock bị xóa", still assume lock deletion. That test encodes behavior agy does not have, so it will pass while the real feature fails.
- **Failure scenario:** The watcher is built with the lock-deletion test passing. On the real machine, starting the office seats every agy session that ever ran, and none of them ever leave.
- **Evidence:** I listed `presence/`, `conversations/` and `log/`, read the last lines of `history.jsonl`, and listed its distinct key sets: `display,timestamp,workspace[,conversationId][,type=slash_command]`. Plan references: phase-03:20-21 and :37.
- **Suggested fix:**
  - Rewrite Context to match these findings, and remove lock deletion from Step 3 and the Verification.
  - Use a process-based signal: `agy.exe` processes with their working directory or command line via one CIM query, polled, matched to `history.jsonl` entries by `workspace`. Treat `conversationId` as optional.
  - Make plan.md:67 conditional on the spike outcome: "recent activity only" if no liveness signal exists.
  - Replace `display` in the snapshot with a fixed label, or only allow it behind the page token.

## Finding 7: The dependent plan relies on things this plan makes optional, defers, or never creates

- **Severity:** High
- **Location:**
  - Reliability plan: phase 3, Files (line 29) and Step 1 stop gate (line 35); phase 1, Files (lines 22-25).
  - Feature plan: plan.md lines 54-56; phase-05 line 30; phase-08 line 43; phase-01 line 42.
- **Flaw:**
  1. **`upsertExternalSession` may never exist.** Phase 3 makes it an option ("…hoặc một hàm `upsertExternalSession` nhỏ"), and the whole phase may stop at the spike. Feature phase 5 still calls it "contract `upsertExternalSession` … giữ nguyên".
  2. **No test script.** Feature plan.md:55 says reliability phase 1 creates "thư mục `test/` và script test". Phase 1's Files list does not include `package.json`, and `package.json` has only `start` and `demo`.
  3. **Circular source of truth for the hook list.** Feature phase-08:43 says reliability phases 1 and 4 "sửa ở đây" (in `lib/hook-manifest.js`). That file is created by feature phase 8, which runs after the reliability plan. Reliability phase 1:24 and phase 4:42 write the async/sync lists into `docs/hooks-setup.md` instead, so there will be two sources of truth that disagree. Feature phase-01:42 also says "Create" for `docs/hooks-setup.md` while saying the reliability plan creates it.
  4. **Missing dependency.** Reliability phase 3 verifies with `/debug/perf` (line 50) but lists `dependencies: []`, although `/debug/perf` comes from phase 1.
- **Failure scenario:**
  - Phase 3 stops at the spike, as Finding 6 predicts. Feature phase 5 (Codex) then has no shared external-session function and ends up writing its own.
  - The setup `doctor` (feature phase 8) checks async flags against a manifest that disagrees with `docs/hooks-setup.md`, which the owner set up earlier.
- **Evidence:** `package.json` scripts contain only `start` and `demo`. No `test/` or `docs/` folder exists yet (`ls` errors).
- **Suggested fix:**
  - Make `upsertExternalSession` a required Phase 3 deliverable, built before the spike gate and tested without agy, so it exists even if the watcher stops.
  - Add `package.json` (`"test": "node --test test/"`) to Phase 1 Files.
  - Move `lib/hook-manifest.js` (events + async flag) into reliability phase 1. Generate `docs/hooks-setup.md` from it or link to it, and change feature phase 8 to "extend".
  - Add `dependencies: [1]` to phase 3.

## Finding 8: Phase 5's Google OAuth assumptions break after 7 days and on the test port

- **Severity:** High
- **Location:** Phase 5, Step 5 (lines 40-46), Verification (lines 67-68), Risk (line 73). plan.md line 29 (test instance on port 4394).
- **Flaw:**
  1. **Refresh tokens expire.** An owner-created OAuth client whose consent screen is External with publishing status "Testing" gets refresh tokens that expire after 7 days (Google's documented policy for Testing-status apps). `chat.messages.readonly` is a restricted scope, which makes moving to "In production" non-trivial. The Verification only checks "refresh token sau 1 giờ vẫn chạy", which cannot detect this.
  2. **Chat API setup is not covered.** I believe, but have not verified, that Google Chat API calls with user auth need a Workspace account and a Chat app configured in the Cloud console. `docs/sources-setup.md` is not required to cover either.
  3. **Wrong port for testing.** `redirect_uri` is hard-coded to `127.0.0.1:4317`, but every test on this machine runs on 4394. The callback lands on port 4317, where nothing may be running, or a different instance whose `state` store does not know the login.
  4. **Dropped dedupe set.** Step 6 drops the skill's `inbox-state.json`. That file's `processed` set is currently used to skip Chat messages already handled. Messages the skill handled after the office cursor moved will come back as duplicate tasks.
- **Failure scenario:**
  - The office's Google Chat connector works for a week, then every scan fails with `invalid_grant`.
  - The 4394 test cannot complete the Google login at all.
- **Evidence:**
  - Hard-coded port: phase-05:42 (`redirect_uri=http://127.0.0.1:4317/...`) vs plan.md:29 / phase-05:67 (port 4394).
  - Dedupe set to be dropped: `lib/sources.js:23` and `:677` (`processed` from the skill's state file); phase-05:49.
  - The 7-day expiry for External + Testing clients is confirmed by Google API advisors (https://groups.google.com/g/adwords-api/c/Z_kihrf6VCE, https://groups.google.com/g/google-cloud-dev/c/lBXsDXRwtTQ).
- **Suggested fix:**
  - Build `redirect_uri` from the running port.
  - Document in `docs/sources-setup.md`: Internal user type (Workspace) or production status, plus Chat app configuration.
  - Detect `invalid_grant` and show "Đăng nhập Google lại".
  - Add a check after ≥ 8 days to the real-machine verification.
  - Import the skill's `processed` ids into `state.seen.gchat` during "Nhập từ skill".

## Finding 9: Several acceptance criteria cannot be measured with what the plan builds

- **Severity:** Medium
- **Location:** plan.md:65; Phase 1, Steps 1 and 9 (lines 29, 37); Phase 2, Step 1 and Verification (lines 28, 42).
- **Flaw:**
  1. **Hook round-trip is not measured.** The criterion is "Hook round-trip p95 < 50 ms", but nothing measures it. `/debug/perf` times only `handleEvent` on the server. The hook does not log or report how long it waited. It is also undefined whether Node's process start counts; a cold `node` start on Windows alone is often 40-80 ms. Depending on that definition, the criterion is either always met or never met.
  2. **"Before" numbers need old code on the other machine.** That machine must first run code with the instrumentation added, so the baseline is not the code the owner runs today.
  3. **Near-miss evidence does not survive a day.** Phase 2 judges success by "sau 1 ngày, `/debug` không còn `nearMiss` …". `nearMiss` entries go into `rawEvents`, which keeps only the latest 200 events. With normal activity they disappear within minutes, so "after 1 day" shows nothing whether or not the parser misses calls.
  4. **Interactive Gemini calls may become robots.** Phase 2 Step 3 treats any positional argument as non-interactive. In current Gemini CLI, `-i/--prompt-interactive` makes a positional prompt interactive. It is not among the excluded flags or the negative tests. This needs checking with `gemini --help`, the same way Step 5 checks `agy --help`.
- **Failure scenario:** The perf criterion is "met" because the server-side p95 is 3 ms, while Claude still waits 150 ms per tool call. Phase 2 is declared done because `/debug` shows no near misses after a day, although the ring buffer had simply dropped them.
- **Evidence:**
  - `rawEvents` capped at 200: `server.js:704-706`.
  - Hook timing not reported: `hooks/send-event.cjs:89-102` (no timing header, no log).
  - Plan references: phase-01:29 and phase-02:42.
- **Suggested fix:**
  - Define round-trip as the hook's own `performance.now()` from reading stdin to exit. Have the hook send its previous run's duration in a header (no extra process), and aggregate p95 in `/debug/perf`.
  - Store near misses in their own capped, deduped-by-shape list (e.g. 100 shapes with counts) that `rawEvents` turnover does not evict.
  - Add `-i/--prompt-interactive` and `-r/--resume` to the negative tests, after checking the current Gemini CLI help.

---

## Unresolved questions

- Does the owner run Claude Code in bypass-permissions mode? If so, the research says socket messages from a process that is not a child of the session are held for approval (`researcher-…-hooks.md:35`). Phase 4's socket path would then need `crossSessionInbound: accept`, which is a settings change the plan does not include.
- Does Claude Code on Windows run hooks through a shell wrapper, so that the chain is claude → shell → node? Phase 1 Step 6 walks up from `ppid`. Because the hook now exits within milliseconds, the parent process may already be gone when PowerShell queries it (`server.js:935-936`). Phase 1 has no verification step for PID lookup.

Status: DONE_WITH_CONCERNS
Summary: 9 findings (1 Critical, 7 High, 1 Medium). The worst: Phase 4 sends the Claude messaging-socket token in plain text to whatever listens on port 4317, and its HMAC accepts replays after a restart. Phase 1's async plan and scan budget break event ordering and the p99 target. Phase 3's lock-file liveness model does not match agy 1.5.16 on this machine. The feature plan depends on things this plan makes optional or never creates.
