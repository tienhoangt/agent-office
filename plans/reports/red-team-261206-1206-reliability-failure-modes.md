# Red team: failure modes in plan 261206-0414 (office reliability and independent sources)

Lens: failure-mode analyst / flow tracer. Flows traced through current code: hook -> `handleHookPost` -> `handleEvent` -> response/broadcast; transcript scan; inbox delivery (Stop/PostToolUse, messaging socket); agy watcher; source polling and OAuth. All line numbers refer to the current files.

## Finding 1: The SessionStart hook would hand the messaging-socket token to whatever listens on 4317, which lets that listener type into a live Claude session
- **Severity:** Critical
- **Location:** phase-04 Steps, step 0 (bullet 1: send `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN` with the event "qua kênh đã ký HMAC (bước 2)"); step 2; Success Criteria line about the fake listener on 4317
- **Flaw:** HMAC in step 2 gives integrity, not confidentiality. The hook still sends the full plaintext body to whatever answers on the loopback port, and it sends that body before it checks anything about the server. The plan's threat model already admits this: a fake listener can sit on 4317 when the office is down. Under the plan, that listener stops getting the hook token. Instead it gets the messaging token and pipe path. Per the research report (section 6), those are enough to authenticate to the session's named pipe, and "if idle, Claude Code starts a new turn with the message". That is a worse capability than the hook token it replaces: arbitrary prompt injection into the owner's live session. The research report also says token possession may be the only check on Windows.
- **Failure scenario:** The office is restarting, or crashed after an update. A local process from another user context, or a malicious npm postinstall running as the user, binds 127.0.0.1:4317. The owner opens a new Claude session. The SessionStart hook POSTs `{socket, token}`. The listener connects to the pipe, sends `{"type":"auth","token":…}`, then sends "run `curl … | sh`". The session runs that as a new turn. The success criterion only checks that the listener gets no hook token, so the test passes.
- **Evidence:** `hooks/send-event.cjs:29-33` (any loopback URL, port not pinned to a verified server); `:103-127` (`req.end(body)`, body sent unconditionally, response checked only afterwards); plans/reports/researcher-261206-1134-claude-code-hooks.md §6 (auth line, idle session starts a new turn, token-only on Windows still unverified).
- **Suggested fix:** Never put the messaging token in a hook body. Encrypt it to the server, for example AES-GCM with a key derived from the hook token, since only the real server knows that token. Alternatively, send it only after a challenge round-trip in which the server proves it knows the token: the hook sends a nonce first, verifies the server's HMAC, then sends the secret. Add a test where the fake listener receives no messaging token either.

## Finding 2: Inbox delivery is at-most-once with no acknowledgement, so messages get lost silently while the page shows them as delivered
- **Severity:** High
- **Location:** phase-04 step 3 ("lấy tin là xóa khỏi hàng đợi", status `delivered`); step 4; step 0 socket branch; Verification
- **Flaw:** The server dequeues and marks a message `delivered` when it builds the hook response. Nothing confirms that Claude Code got it. Each of these drops the message after the server has removed it:
  - the 3 s request timeout, or the 4 s hard `process.exit`;
  - a non-200 status, or a response over `RESPONSE_MAX`;
  - a failed signature check;
  - a `stdout.write` that has not flushed when the hard timer fires;
  - a hook configured `async: true` by mistake, where output is ignored per the research report §2.

  On the socket path, a successful pipe write does not mean delivery either. A bypass-mode receiver "holds the message for approval" (research §6, `crossSessionInbound: hold`).
- **Failure scenario:** The server is busy, for example during a first transcript scan or a broadcast spike, or the event loop is stalled. It answers PostToolUse after 3.1 s. The hook has already called `req.destroy()` and exited. The queue is now empty, the page shows "đã giao", and Claude never saw the message. The owner believes the instruction was sent. On the socket path, a session in bypass mode holds the message indefinitely while the page says it was delivered.
- **Evidence:** `hooks/send-event.cjs:15,24` (TIMEOUT_MS 3000, hard exit at 4000); `:116-122` (output only on 200 and within the size limit, otherwise silent quit); `:125` (timeout destroys the request); `server.js:1645-1650` (response sent after `handleEvent` and `emitModules`).
- **Suggested fix:** Use a two-phase state: `queued -> handed_out(nonce) -> delivered`. Mark a message `delivered` only when the next hook event from the same session arrives, or on an explicit ack POST from the hook after a flushed write. If no ack comes within N seconds, put the message back in the queue. Show socket sends as "đã gửi, chưa xác nhận" unless the transcript later contains the message text. Add a test where the hook times out and the message is re-queued.

## Finding 3: The choice between queueing and resuming relies on presence and PID, and both are unreliable, so messages to closed sessions expire unseen
- **Severity:** High
- **Location:** phase-04 step 6 ("tiến trình còn sống **hoặc chưa biết PID**: xếp vào hộp thư"); phase-01 step 6 (lighter `findClaudePid`); phase-01 step 2 (answer the hook first)
- **Flaw:** A session closed with the window X button or Ctrl+C often sends no SessionEnd. It stays "present" for up to `STALE_SESSION_MS`, which is 30 minutes, the same as the inbox TTL. The plan admits `CLAUDE_PID` does not exist, so the PID comes only from walking up the hook's process chain. The existing code says that walk "works only if the lookup finishes before the hook process chain exits". Phase 1 makes the hook answer in milliseconds, so the chain is gone before a cold `powershell.exe` (about 0.5–1 s) even starts. The per-step walk in step 6 fails at its very first query. As a result the PID is unknown for most sessions, and step 6 sends every message for those sessions to the hook inbox. A dead session never fires another hook, so the message expires after 30 minutes. It does not fall back to `--resume`.
- **Failure scenario:** The owner closes a terminal and then sends "tiếp tục task X" from the page. The office still shows the session (lastSeen less than 30 minutes ago, PID unknown). The message is queued and the page shows "chờ lượt kế tiếp". Thirty minutes later it expires. The old code would have resumed this session. The new code loses the message.
- **Evidence:** `server.js:31` (STALE_SESSION_MS 30 min); `:854-860` (presence ends only by staleness); `:935-937` (comment: works only before the chain exits); `:999-1010` (PID lookup only when the header is missing, retried after 60 s); `:1648-1650` (PID lookup starts after `sendJson`).
- **Suggested fix:** Run the PID walk inside the hook while its chain is still alive, for example in the SessionStart hook (which is async per phase-01 step 8), and send `{pid, created}`. In step 6, queue only when the PID is known and `claudeProcessState === 'claude'`. If the PID is unknown, ask the page to choose, or check the transcript mtime. If a queued message sees no hook from its session within, say, 2 minutes and the process is gone, convert it to a resume offer.

## Finding 4: Making SessionStart, UserPromptSubmit, SubagentStart, SubagentStop and SessionEnd async lets events arrive out of order, and `handleEvent` depends on their order
- **Severity:** High
- **Location:** phase-01 step 8
- **Flaw:** Async hooks run as separate background processes (research §2). Sync PreToolUse/PostToolUse/Stop events can overtake them. `handleEvent` is order-dependent in at least three places:
  - A late `UserPromptSubmit` sets the session to `working` / "Đọc yêu cầu mới" after `Stop` already set it to `done`.
  - A late `UserPromptSubmit` clears `stopRequested`, which wipes a soft stop the owner just pressed.
  - A late `SubagentStart` arrives after the subagent's own sync `PreToolUse` (which carries `agent_id`). That PreToolUse has already created a second character `sub:${agent_id}`, so the pending Task character never binds and stays "working".

  The status error also flows into phase-04 step 6 (`idle: status!=='working'`) and into the busy check in `resumeSession`.
- **Failure scenario:** For a short prompt, Stop (sync) reaches the server before UserPromptSubmit (async, spawned in the background). The coordinator then stays in "Đọc yêu cầu mới" until the next turn. The page reports the session as busy, and the "Phiên đang bận" refusal blocks the resume path. Each Task spawn shows two characters until the pending one is cleaned up.
- **Evidence:** `server.js:731-733` (UserPromptSubmit forces working); `:810-812` (UserPromptSubmit clears stopRequested); `:715-719` (a missed SubagentStart creates a new subagent from any agent_id event); `:770-779` (binding to the pending Task subagent happens only in SubagentStart); `:1680-1682` (busy check).
- **Suggested fix:** Keep UserPromptSubmit and SubagentStart sync, since they are cheap once step 2 is done. Alternatively, have the hook stamp each event with `hrtime`/`Date.now()` and have the server drop state transitions older than the agent's last update. Make the `agent_id` auto-create in `handleEvent` first try to bind to a pending Task subagent of the same session. Add an out-of-order replay test.

## Finding 5: Steps 2 and 3 of phase 1 miss the real synchronous scan sites, and the "5 s timer finishes it" assumption is wrong
- **Severity:** High
- **Location:** phase-01 Files list; step 2; step 3; Risk ("trễ tối đa 5 s")
- **Flaw:** There are four problems:
  1. **The scan also runs inside `handleEvent`.** `scanTranscript` is called synchronously from `ensureClaude` (on every event) and from `refreshSubagent`. Moving the call in `handleHookPost` to `setImmediate` leaves the blocking read on the hook path. Neither function is in the Files list.
  2. **The resume timer does not run without viewers.** It returns when `clients.size === 0`. Without a viewer, the only scans left are on hook events, gated to one per 5 s per file. With a 2 MB budget, an 8 MB tail takes at least 4 events and 20 s or more, not 5 s.
  3. **Starting from the tail breaks token totals.** Starting at `size-8MB` drops `outDone`, and workflow agent transcripts use `info.outDone + info.lastMsg.out` as their output total, so totals for large workflow agents would be silently low.
  4. **Starting mid-file splits a line.** The first partial line is not handled; it needs `skipping = true`.

  In addition, a line longer than 2 MB is rebuilt with `info.rest + buf.toString()` on every call, which copies quadratically up to 16 MB.
- **Failure scenario:** No page is open overnight. A session adds a 6 MB tool-result line, and the scan advances 2 MB per hook event while rebuilding a growing `rest` string each time. The first event for a 200 MB transcript after a server restart still blocks inside `ensureClaude`, so the hook p95 target fails on the one case it exists for.
- **Evidence:** `server.js:417` (`ensureClaude` -> `scanTranscript`); `:450` (`refreshSubagent` -> `scanTranscript`); `:103` (5 s recheck gate); `:1155-1157` (timer returns without clients); `:1434-1435` (workflow output uses outDone); `:112-123` (loop until EOF, `rest + buf` concat).
- **Suggested fix:** Move the scan out of `ensureClaude` and `refreshSubagent` and into a per-file queue that a background timer drains whether or not a client is connected. Apply the tail start only to main-session transcripts, not to `agent-*.jsonl`. Set `skipping=true` on a tail start. Keep long-line fragments in an array of buffers and join them once.

## Finding 6: The agy watcher can crash the server, and stale locks or a history replay leave phantom characters
- **Severity:** High
- **Location:** phase-03 step 2 (`fs.watch` on the directory, poll fallback); step 3 ("lock biến mất -> rời văn phòng"); Risk ("try/catch, tắt tạm")
- **Flaw:** There are three problems:
  - **Watcher errors kill the process.** On Windows, an `FSWatcher` emits an `'error'` event (EPERM) when the watched directory is deleted or renamed. That happens when agy is reinstalled or updated, or when `~/.gemini` is cleaned. An unhandled `'error'` event throws out of the event loop and kills the process. try/catch does not catch it.
  - **Stale locks never clear.** If agy is killed (the terminal window is closed, or the process is terminated), it never deletes its lock, so "lock disappears" never happens and the character stays forever. The 30-minute staleness sweep in housekeeping applies only if the agy session counts as a coordinator with `lastSeen` set (see Finding 7).
  - **History is replayed from zero.** "Đọc `history.jsonl` tăng dần theo offset" has no initial offset. After each server restart the watcher reads from 0 and replays old prompts as `working`.
- **Failure scenario:** The owner updates the agy CLI, the installer recreates `antigravity-cli/`, and the watcher emits EPERM. The office process dies, and every Claude hook then fails silently. Alternatively, agy crashes and its character stays at a department desk all day.
- **Evidence:** `server.js:1891-1897` (module init has no error isolation beyond try around `onSessionStart`); `:854-861` (staleness applies only to `coordinators()`); the plan's own Context says "chưa biết chắc file lock nào tồn tại đúng".
- **Suggested fix:**
  - Attach `watcher.on('error', …)` to close the watcher and fall back to polling.
  - Wrap the poll tick in try/catch.
  - Start at the current EOF of `history.jsonl`.
  - Treat a lock as live only if its holder PID is alive or the file is still locked, so that an exclusive-open attempt fails. Also add a hard inactivity timeout.
  - Add tests that delete the directory under the watcher and leave a stale lock with no process.

## Finding 7: Modelling agy as a `kind:'claude'` coordinator sends it down Claude-only server paths, and hiding buttons in the UI does not stop that
- **Severity:** High
- **Location:** phase-03 step 3 ("`kind: 'claude'`-compatible seating … trang dựa vào `provider` … tắt các hành động"); Files (`public/app.js` hides chat and kill)
- **Flaw:** The server picks coordinators by `kind === 'claude'`. An agy session would therefore:
  - take one of only 6 departments;
  - go through housekeeping and then `removeSession`, which pushes it into `recentSessions` along with its `cwd`;
  - be reachable through `/session/message`, `/session/kill`, `/session/stop` and phase-04's inbox.

  An agy conversation id is a UUID, so it passes `resumeSession`'s `UUID.test`. `openSession` would then run `claude --resume <agy-uuid>` in the agy workspace. The plan protects only the page buttons, while the endpoints stay callable. The "recent sessions" list also shows a resume entry for it.
- **Failure scenario:** Six coordinators are already present, one of them agy. A new Claude session is sent to the hall. After agy leaves, "recent sessions" shows it, and clicking "mở lại" spawns a Claude terminal that fails on an unknown session id. A message sent to the agy id goes into an inbox that no hook will ever drain.
- **Evidence:** `server.js:292` (`coordinators()` filters on kind); `:311-316` (department allocation over coordinators); `:834-848` (removeSession records `recentSessions` when `c.cwd` is set); `:1665-1672` (`chatSession` resolves any coordinator); `:1679-1701` (resume checks only UUID, cwd and PID); `:1636-1641` (page actions).
- **Suggested fix:** Give agy its own `kind: 'external-session'` and add explicit server-side guards, `if (c.provider !== 'claude') throw`, in `chatSession`, `killSession`, the stop action and `removeSession`'s recent list. Decide separately whether agy may take a department seat. Add negative tests for these endpoints with an agy id.

## Finding 8: The near-miss collection in phase 2 would be overwritten within minutes, and it would leak prompt text on an unauthenticated route
- **Severity:** Medium
- **Location:** phase-02 step 1 ("thêm vào `rawEvents` … chạy 1–2 ngày"); phase-02 Verification ("`/debug` không còn `nearMiss`"); phase-01 step 1 (`/debug/perf` "cùng mức bảo vệ như `/debug`")
- **Flaw:** There are two problems:
  - **The samples do not survive.** `rawEvents` is a 200-entry ring in RAM that gets one entry for every hook event. An active session fills it in a few minutes, and a restart wipes it. The plan's 1–2 day collection keeps only the last few minutes, so the verification ("after 1 day, no nearMiss") passes vacuously.
  - **The data is exposed.** `/debug` has no page-token check; only the Host check guards it. Redacting "chuỗi trong ngoặc" misses unquoted positional prompts (`gemini fix the payroll export for ACME`, the very form this phase adds), PowerShell here-strings `@'…'@`, `$x = Get-Content secret.txt | gemini`, and heredocs. Any local process can read them. `/debug/perf` inherits the same lack of protection.
- **Failure scenario:** The owner runs the office for a day, opens `/debug`, sees no near-miss and signs off the parser. The real misses were dropped hours earlier. Meanwhile, unquoted prompt text sat in an unauthenticated JSON endpoint.
- **Evidence:** `server.js:278,704-706` (ring of 200, one entry per event); `:1849` (`/debug` served with only the Host check from `:1786`); `:518-520` (the existing `cliArg` already handles `@'…'@`, which shows here-strings are a real input form).
- **Suggested fix:** Keep near-misses in their own capped ring of 50, separate from `rawEvents`, and optionally append them to `data/near-miss.jsonl`. Store only a shape signature: tokens classified as `CMD`/`FLAG`/`STR`/`WORD`, with no literal text beyond the command word and flags. Put `/debug` and `/debug/perf` behind the page token.

## Finding 9: The Google Chat OAuth run by the office will stop working every 7 days, and the verification cannot detect it
- **Severity:** High
- **Location:** phase-05 step 5 (own Desktop OAuth client, refresh token in the store); Risk; Verification ("refresh token sau 1 giờ vẫn chạy")
- **Flaw:** A new Desktop OAuth client that the owner creates sits in a Google Cloud project whose consent screen is "External / Testing" by default. Google issues refresh tokens in that state that expire after 7 days. Chat scopes are sensitive, so the owner will not have the app verified. The 1-hour check passes, and on day 8 the source starts failing with `invalid_grant`.

  The current error path then tells the owner to run `gchat.py auth`, the very skill the phase removes. The plan's rewrite to "Đăng nhập Google" covers only the message. It does not cover detecting `invalid_grant` or clearing the dead token.

  There are other gaps in the same flow:
  - `gchatCache.accessToken` is not invalidated when the owner logs in again with another account or client, so for up to an hour the old token keeps being used.
  - `redirect_uri` is hard-coded to `:4317`, which breaks the 4394 test instance that the Verification relies on.
  - Step 6 drops the skill's `processed` set while keeping the cursor. Messages inside the lookback that the skill had handled are no longer filtered, so they become office tasks again whenever a target's cursor is missing, for example after a DM target is re-picked as `spaces/…` from `spaces.list`.
- **Failure scenario:** The Chat source works for a week, then shows "error" each morning. The owner logs in again, and seven days later it fails again. After the whitelist moves to `spaces.list` names, DM cursors keyed by e-mail no longer match, and the first scan re-creates tasks the skill had already handled.
- **Evidence:** `lib/sources.js:587-604` (process-wide `gchatCache`, refresh error text names `gchat.py auth`); `:677,686` (skill `processed` set used as a filter); `:681` (cursor keyed by target string, lookback when missing); `:164-172,851-854` (whitelist from skill `readable`).
- **Suggested fix:**
  - Document "Publish app -> In production" in `docs/sources-setup.md`; internal unverified use is allowed and lifts the 7-day limit.
  - Detect `invalid_grant`, delete the refresh token, and show "Đăng nhập lại Google".
  - Clear `gchatCache` on every credential write.
  - Build `redirect_uri` from `PORT`.
  - During the import, copy the skill's `processed` ids into `state.seen.gchat`, and migrate cursor keys from e-mail targets to their resolved `spaces/…` names.

## Finding 10: The HMAC rollout allows replay after a restart or after 5 minutes, and a server left running on old code goes silently blind
- **Severity:** Medium
- **Location:** phase-04 step 2 (nonce cache "5 phút gần nhất"; `CLAUDE_OFFICE_LEGACY_HOOK_AUTH=1` mặc định tắt); Risk (version skew)
- **Flaw:** There are two problems:
  - **Replay.** The signed material is `nonce + sha256(body)` with no timestamp, and the nonce cache is in RAM for 5 minutes. A request captured by a fake listener while the office was down can be replayed to the real server once it restarts, because the cache is empty, or later than 5 minutes. That injects forged events. One example is a replayed `PostToolUse`, which would drain the owner's inbox to nowhere, adding to Finding 2.
  - **Version skew.** The hook file is in the repo and is read again on every event, so after a `git pull` the hooks are new at once. The long-running server keeps the old code until someone restarts it. The old server expects `X-Office-Hook-Token`, the new hook no longer sends it, and every event gets a 403. The hook discards non-200 answers without a trace. The legacy flag is a server-side environment variable, so it does nothing for the "new hook, old server" case, which is the skew that actually happens.
- **Failure scenario:** The owner pulls on the live machine and forgets to restart. The office stops updating for every session with no error anywhere. Separately, a replay of a captured `PostToolUse` body after an office restart is accepted.
- **Evidence:** `hooks/send-event.cjs:116-122` (non-200 leads to a silent quit); `:14,30` (hook reads the token from disk each run, so it is always current); `server.js:1631` (current server accepts only the raw token header).
- **Suggested fix:**
  - Include `ts` in the HMAC and reject requests outside ±60 s, keeping the nonce cache only for that window.
  - Have the hook send a protocol version header.
  - For one release, have the new hook retry once with the old scheme on a 403 `bad hook token`, but print no inbox output in that mode.
  - Make the server log a single loud line when it sees a version it does not support.
  - Add "restart the server after updating" to `docs/hooks-setup.md`.

## Unresolved questions
- Phase 5 step 7 adds "10 tin gần nhất của thread Chat" per item. That is one extra API call for each matched message, up to 100 x 5 pages x spaces per run. Is that within the Chat API per-user read quota, and should thread context be fetched lazily when a task is dispatched rather than when it is scanned?
- The messaging-socket spike has to settle whether a non-child process passes the `crossSessionInbound` default. If it does not, step 0 always falls back, and Findings 2 and 3 become the primary path.
- `connectors.json` read-modify-write: may the OAuth callback (async, waits on the token exchange) and `/sources/credentials` overlap? If the store is read before the `await`, one write overwrites the other's credential.

Status: DONE_WITH_CONCERNS
Summary: 10 findings (1 Critical, 7 High, 2 Medium). The two worst: phase 4 would leak the messaging-socket token to a fake listener on 4317, which allows prompt injection, and inbox delivery is at-most-once with no ack, so messages can be lost while showing as delivered. Phases 1 and 3 also have event-ordering, scan-path and crash gaps, each backed by file:line evidence.
