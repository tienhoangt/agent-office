# Red team: assumption destroyer / scope audit — plan 261206-0436-office-feature-expansion

Date: 2026-12-06 (Asia/Bangkok). Reviewer role: Scope Auditor. Plan files and code read directly; line numbers are in the phase files as they are now.

## Finding 1: A server that keeps only HMAC(key) cannot check an HMAC made with the key
- **Severity:** Critical
- **Location:** phase-06 Steps 1 (lines 44-46), Risk/Rollback (line 74)
- **Flaw:** Phase 6 says "server chỉ giữ HMAC-SHA256 của khóa" and "khóa không bao giờ được lưu dạng rõ trên server". It also says the hook signs requests with the two-way HMAC from the reliability plan, phase 4, using the machine key. That scheme is `X-Office-Hook-Auth = HMAC-SHA256(token, nonce + sha256(body))`, and the server signs its reply with `HMAC(token, …)` (reliability phase-04 lines 55-57). Checking a request and signing the reply both need the raw key on the server. If the server keeps only a hash, either it cannot check anything, or the hash becomes the real signing secret and is then stored in plain text. Either way, one of the two claims is false.
- **Failure scenario:** The implementer keeps `keyHash` and has the hook sign with `HMAC(keyHash)`. Then anyone who can read `data/machines.json` can pose as any machine, which is the threat the "never stored in plain text" claim was supposed to remove. If the implementer instead signs with the raw key, no request ever passes the check, and the success criterion "Phiên ở máy thứ hai hiện kèm nhãn máy" (plan.md:65) fails.
- **Evidence:** phase-06:44; phase-06:74; reliability phase-04:55-57. `tokenEquals(req.headers['x-office-hook-token'], HOOK_TOKEN)` at server.js:1630 compares against a raw secret kept in memory.
- **Suggested fix:** Accept that a shared-key MAC needs the key on the server. Store the per-machine key raw in `data/machines.json`, restrict file permissions with an ACL on the current user, and keep the "shown only once" rule for the UI. Remove the "never stored in plain text" claim. A hash-only server would need an asymmetric scheme (an Ed25519 signature from the hook), and that scheme still cannot sign replies in the reverse direction.

## Finding 2: The documented SSH tunnel goes the wrong way and collides on port 4317
- **Severity:** High
- **Location:** phase-06 Step 7(a) (line 59); plan.md Success Criteria (line 65, "qua SSH `-R`")
- **Flaw:** Running `ssh -N -R 4317:127.0.0.1:4317 office-host` on the *other* machine opens port 4317 on **office-host** and forwards it back to the other machine's own 4317. Office-host already listens on 4317 (server.js:1899), so sshd reports "remote port forwarding failed", and the hook on the other machine has nothing to reach. The working form is `-L` run on the other machine, or `-R` run from office-host. Even with `-L`, the other machine cannot use local port 4317 if it runs its own office there. The `Host` check at server.js:1786 accepts only `127.0.0.1:${PORT}`/`localhost:${PORT}` (server.js:1644). A tunnel on any other local port, such as `-L 14317:…`, therefore sends `Host: 127.0.0.1:14317` and gets 403.
- **Failure scenario:** The acceptance test "máy thứ hai nối qua SSH `-R`" is followed word for word, and no remote event ever arrives. The workaround of moving to another port is then rejected with `bad host`.
- **Evidence:** phase-06:59; plan.md:65; server.js:1644, 1786, 1899; hooks/send-event.cjs:29 (the default target is `127.0.0.1:4317`).
- **Suggested fix:** Document `ssh -N -L <p>:127.0.0.1:4317 office-host` on the remote machine. Either have the hook send `Host: 127.0.0.1:4317` no matter which local port it uses, or have `/event` accept any loopback `Host` port once machine HMAC is in place. Add a real two-machine test that uses a port other than 4317.

## Finding 3: Codex does not act on `continue:false` from tool hooks, so the planned soft stop does nothing
- **Severity:** High
- **Location:** phase-05 Step 5 (line 51, "Dừng mềm dùng `continue:false`, giống Claude"); Verification (line 64); plan.md:64
- **Flaw:** The office delivers a soft stop only on `PreToolUse`/`PostToolUse`/`PostToolUseFailure`/`SubagentStart` (`STOPPABLE_EVENTS`, server.js:829). The plan's own research says that Codex honors `continue:false` only on `SessionStart`, `UserPromptSubmit`, `Stop`, `SubagentStop` and `Pre/PostCompact`. A `continue:false` at `Stop` comes when the turn is already over. The research also leaves open which Codex events accept `additionalContext`. That makes "chat được giao ở lần gọi tool kế tiếp" (phase-05:64) an untested assumption.
- **Failure scenario:** The user clicks "Dừng" on a Codex session that is busy with a long tool chain. The hook returns `continue:false` on PreToolUse, Codex ignores it, and the server has already marked the session "Đã dừng từ AgentOffice" (server.js:819-823). The page then shows a stopped session that is still working.
- **Evidence:** researcher-261206-1134-codex-ccusage.md:42-45; server.js:813-829; phase-05:51, 64.
- **Suggested fix:** Make the step 1 spike confirm, for each event, whether Codex honors `continue:false`, `decision:block` and `additionalContext`. For Codex, use PreToolUse `permissionDecision:"deny"` or `decision:"block"` with a reason as the stop mechanism. Do not mark the session stopped until a later Stop or Interrupt event confirms it. Change the success criterion if the spike shows that a mid-turn stop is impossible.

## Finding 4: Phase 6 would run the local process-tree lookup on PIDs from the remote machine
- **Severity:** High
- **Location:** phase-06 Files/Step 4 (lines 29-36, 50-52); phase-02 Risk (line 67)
- **Flaw:** Phase 6 blocks transcript reads for remote sessions. It does not stop PID tracking. `handleHookPost` always runs `trackClaudePid(claude, req.headers)` (server.js:1625, call at line 1639). That function trusts `X-Office-Claude-Pid`, or walks the **local** process tree from `X-Office-Hook-Ppid` (server.js:981-1000, `findClaudePid` at 938). The remote hook sends both headers (send-event.cjs:99-102). Phase 5 explicitly turns off `findClaudePid` for Codex (phase-05 line 35). Phase 6 has no matching line.
- **Failure scenario:** The remote session reports PID 12345. The office binds that number to the remote session, and `usable()` (server.js:984) then rejects the **local** claude.exe that really has PID 12345. The local session loses its PID, so kill and resume refuse it or treat it as unknown. Phase 2's restore check, `process.kill(pid, 0)` (phase-02:67), then judges remote sessions alive or dead by local processes. Each remote event without a PID also starts a 10-30 s `Get-CimInstance` PowerShell query (server.js:939-941).
- **Evidence:** server.js:938-1000; hooks/send-event.cjs:99-102; phase-05:35 (`không chạy findClaudePid`); phase-06 file list (no matching item); phase-02:67.
- **Suggested fix:** In phase 6, when `machine !== 'local'`, drop both PID headers, skip `trackClaudePid`, `scanTranscript` and the restore liveness check, and store `pid` as null. Add a test: a remote event that carries a PID equal to a local session's PID leaves the local session's `pid` unchanged. In phase 2, use the existing `claudeProcessState(pid, pidCreated)` (server.js:966) instead of a bare `process.kill(pid, 0)`, because a bare check passes when the PID has been reused.

## Finding 5: Session ids are only partly namespaced, so one machine can still affect another's sessions
- **Severity:** High
- **Location:** phase-05 Step 3 (line 48); phase-06 Step 4 (lines 49-52); phase-06 Verification (line 66)
- **Flaw:** The plan prefixes only the agent-map key (`claudeId` → `sessionKey`). It also says `local` keeps the old form, so "names.json, tasks và history không phải đổi". A lot of code still uses the bare `sessionId`:
  - `removeSession` deletes every agent with `a.sessionId === sessionId` (server.js:848);
  - `recentSessions.find(x => x.sessionId === …)` (server.js:242, 837, 1670);
  - `renameSession`/names.json (server.js:240);
  - `lib/tasks.js:98` hardcodes `` `claude:${task.sessionId}` `` and does not call `claudeId`, so "đổi mọi chỗ dùng `claudeId`" misses it;
  - the chat inbox is keyed "theo sessionId" (reliability phase-04:59);
  - `public/app.js` has 25 `sessionId` references.

  Neither phase 5 nor phase 6 lists `lib/tasks.js` or the inbox.
- **Failure scenario:** Machine B is authenticated, but its key leaked or its hook is buggy. It sends `SessionEnd` with the UUID of a local session. Its own agent key is `claude:B:<uuid>`, but `removeSession(<uuid>)` removes the **local** session's subagents and edits the local `recentSessions` entry. The plan said exactly this kind of impersonation would be impossible (phase-06 Step 4 title). A chat queued for the local session can also be handed to the remote one through the shared inbox key.
- **Evidence:** server.js:240-243, 835-848, 1665-1671; lib/tasks.js:98; reliability phase-04:59; phase-06:49-52.
- **Suggested fix:** Make the stored `agent.sessionId` and the `recentSessions`, inbox, names and task keys all use the same composite key, and keep the raw UUID only for display and for `--resume`. Add `lib/tasks.js` and `lib/session-inbox.js` to the Files lists of phases 5 and 6. Add a test where a remote `SessionEnd` with a local UUID leaves the local agents unchanged.

## Finding 6: Clearing the attention flag on "PreToolUse kế tiếp" assumes the wrong event order
- **Severity:** High
- **Location:** phase-01 Files (line 35), Steps 2 (line 57), Verification (line 76)
- **Flaw:** For a given tool call, Claude Code runs `PreToolUse` **before** the permission check, and the permission check fires `PermissionRequest`. After approval, the same call produces no new PreToolUse. The next event is `PostToolUse`, and it arrives only when the tool finishes. The test case "PermissionRequest gán `permission`, `PreToolUse` kế tiếp xóa cờ" therefore checks an order that does not happen in real use. The clear lists also disagree: Files (line 35) includes `Stop`, while Steps (line 57) leaves `Stop` out. If the user denies or interrupts with Esc, there may be no PostToolUse and no Stop at all.
- **Failure scenario:** The user approves `npm run build`, which runs for 8 minutes. For those 8 minutes the map shows "Chờ duyệt" with a blinking red-orange emote, and the title counter still counts the session. The user loses trust in the signal, which is the whole point of the phase. If the user denies and then walks away, the flag stays until the next prompt. The real-machine check (line 81, "Duyệt xong thì cờ mất") fails.
- **Evidence:** phase-01:35, 57, 76, 81; researcher-261206-1134-claude-code-hooks.md:10 (PermissionRequest carries no `tool_use_id`, so it cannot be matched to the later PostToolUse by id).
- **Suggested fix:** Record the PreToolUse `tool_use_id` and `tool_name` that come right before a PermissionRequest. Clear the flag on the next event of **any** kind from the same agent other than Notification/PermissionRequest. For example, a subagent event, or a PreToolUse for a different tool, proves the session has moved on. Add a timeout that changes the flag to "có thể đã duyệt" after N minutes. Settle the Stop inconsistency. Write the test with the real order: PreToolUse → PermissionRequest → PostToolUse.

## Finding 7: Making PermissionRequest synchronous slows down the user's approval dialog for no benefit
- **Severity:** Medium
- **Location:** phase-01 Files (line 36, "`PermissionRequest` phải chạy **đồng bộ và không in gì**")
- **Flaw:** The research says async hooks "can't block or control Claude's behavior", so registering this hook with `async: true` is the safe way to make sure it never acts as a decision. A synchronous hook makes the permission dialog wait for the hook to finish: `TIMEOUT_MS = 3000`, with a hard stop at 4000 ms (send-event.cjs:15, 24). The reliability plan says the hook path is slow today, and that work is still pending. The success criterion "≤ 1 s" measures the office display, not the extra delay the user sees.
- **Failure scenario:** While the office is lagging (a sync transcript scan), each permission prompt takes up to 3-4 s longer to appear. This hits the same user the feature is meant to help, and nothing measures it.
- **Evidence:** phase-01:36; researcher-261206-1134-claude-code-hooks.md:14; hooks/send-event.cjs:15, 24; reliability phase-01 step 8 (line 36) already sorts events into async and sync groups and does not list PermissionRequest.
- **Suggested fix:** Register `PermissionRequest` and `Notification` with `async: true` in `docs/hooks-setup.md`. Keep the "prints nothing" test. Add a check that a server delay of 3 s does not delay the dialog.

## Finding 8: One shared ccusage queue turns today's parallel cost refresh into a backlog
- **Severity:** High
- **Location:** phase-03 Step 1 (line 36, "giữ nguyên hành vi"), Step 2 (line 41), Files (line 29, "ghim phiên bản tối thiểu là 20.1"), Verification (line 58)
- **Flaw:** Today `refreshCosts` runs `daily`, `session` and `blocks` at the same time (`Promise.all`, server.js:1226-1230). `refreshBlock` runs every 60 s (server.js:1283). The `session` report may go through `npx -y ccusage@latest`, which the code comment says takes "over a minute per run" (server.js:1180-1182, 1203). The plan puts every run in one queue, one process at a time, and adds a 30-day `--instances` run, which is the heaviest report. One run is about 20 s, so the serial queue holds at least 4 jobs (≥ 80 s). Blocks jobs are added every 60 s, which is faster than they finish. "Giữ nguyên hành vi" is therefore false, and the queue can grow without limit unless jobs are merged. The plan also claims a version pin, but the code falls back to `ccusage@latest` (server.js:1203), which pins nothing. A future v21 JSON change would reach users without anyone choosing it.
- **Failure scenario:** On the live machine (no global ccusage ≥ 20.1), each cost refresh takes several minutes. The 5-hour block card and the per-session costs go stale for 5+ minutes, and the queue keeps growing while a tab is open. A ccusage release that renames `projects` breaks the usage page overnight.
- **Evidence:** server.js:1178-1213, 1218-1246, 1282-1283; phase-03:29, 36, 41, 58.
- **Suggested fix:** Merge jobs by kind: at most one queued job of each kind, and a new request joins the one already pending. Let `blocks` skip the queue or give it priority. Pin an exact version (`npx -y ccusage@20.1.2`), not `@latest`. Add a test that 10 blocks ticks during one long 30-day run leave at most 1 pending blocks job.

## Finding 9: The session index takes `cwd` from the first transcript line, which has none; the 63 MB fixture does not exist
- **Severity:** High
- **Location:** phase-04 Step 1 (line 35), Context (line 18), Verification (line 58); plan.md Success Criteria (line 63)
- **Flaw:** In a real transcript on this machine (`~/.claude/projects/N--claude-office/023cf4fa-….jsonl`), line 1 is `{"type":"last-prompt",…}`. Lines 1-6 are metadata records (`mode`, `permission-mode`, `data-flow-incomplete`, `session-owner`, `api-request-route`, `file-history-snapshot`), none with `cwd`. The first `"cwd"` appears on line 7. The file has no `custom-title` record. The plan also says "Máy này có 63 MB" and makes that the acceptance number. The measured total is 7 `.jsonl` files and 5.84 MB, 6 of which are under `subagents/`, and Step 1 excludes those.
- **Failure scenario:** Every indexed session gets `cwd` and `startedAt` set to null. That breaks several things:
  - the `cwd=` filter returns nothing;
  - phase 3 Step 3, which maps encoded project names to real paths through this index, shows only encoded names;
  - the Step 4 extension of `chatSession` requires "`cwd` nằm trong roots cho phép", so every "Mở lại phiên" from search is refused.

  The "< 3 s on 63 MB" criterion cannot be measured here. On the live machine ("vài GB", line 18) the 10 s cap and `partial` decide the result, so the 3 s figure there is not tied to any requirement.
- **Evidence:** the head of that transcript (types listed above; `grep -n -m1 '"cwd"'` → line 7); `find ~/.claude/projects -name '*.jsonl'` → 7 files, 5.84 MB; phase-04:18, 35, 58; plan.md:63.
- **Suggested fix:** Scan forward up to the first record that has `cwd` and `timestamp`, with a cap such as 64 KB or 50 lines. Get the title the same way existing `scanTranscript` (server.js:95) does, and do not assume `custom-title`. Build the acceptance fixture with a generator script (N sessions × M MB, written to temp), as reliability phase-01 already does for its 50 MB test. State a separate target for the live machine, for example the first 50 hits in < 3 s or `partial` within 10 s on 2 GB.

## Finding 10: Cross-phase and cross-plan dependencies are missing from frontmatter and Files lists
- **Severity:** Medium
- **Location:** phase-03 frontmatter `dependencies: []` (line 7) vs Step 6 (line 53); phase-06 `dependencies: [1, 2]` (line 6) vs phase-05 Step 3 (line 48); phase-02 Verification (line 62); plan.md:66
- **Flaw:**
  - (a) Phase 3 Step 6 raises `attention: quota` from phase 1 "trên thẻ chi phí", but phase 3 is marked independent (plan.md:44, line 3 of the order list). `attention` is a field on an agent (phase-01:47), and the cost card is not an agent, so no data model exists for this.
  - (b) Phase 6 uses `sessionKey(provider, machine, id)`, which phase 5 defines, but phase 6 does not depend on phase 5. If phase 5 slips, which is likely because its spike needs a Codex machine, phase 6 has no key helper.
  - (c) Phase 2 (line 62) and phase 4 (line 58) measure against `/debug/perf`, and phase 2/3 tests need `test/`. Neither exists today: `grep debug/perf server.js` finds nothing, there is no `test/` directory, and `package.json` has no `test` script. Both come from reliability phase 1, which is still `status: todo`. Only plan.md prose records that dependency, and the phase frontmatter does not.
  - (d) Phase 5's real-machine checks need a machine with Codex installed. The plan says Codex is not on this machine, and the live office machine is not confirmed to have it either. Nothing records who provides that machine.
- **Failure scenario:** Someone runs phase 3 on its own as the plan allows. The budget alert then either has nowhere to go or invents an extra attention model. Phase 2's "p95 không tăng quá 1 ms" gate cannot be run, so it is skipped quietly, and the "no new sync I/O" constraint goes unchecked.
- **Evidence:** phase-03:7, 53; phase-01:47; phase-06:6; phase-05:48; phase-02:62; phase-04:58; `server.js` contains no `debug/perf`; `N:\claude-office` contains no `test/` directory; package.json has scripts `start` and `demo` only; reliability phase-01..05 are all `status: todo`.
- **Suggested fix:**
  - Set phase 3 `dependencies: [1]`, or define a page-level `budgetAlert` that has nothing to do with `agent.attention`.
  - Set phase 6 `dependencies: [1, 2, 5]`, or move `sessionKey` into phase 2.
  - Add `requires: [reliability/phase-01, reliability/phase-04]` to the phase 1, 2, 4, 5 and 6 frontmatter, and make each verification step state that it is blocked until `/debug/perf` exists.
  - Record which machine has Codex as a precondition of phase 5.

## Unresolved questions
- Is Codex installed on the live office machine? If not, phase 5's spike and its success criterion have no host.
- Does the owner accept storing machine keys in plain text (protected by an ACL) to make Finding 1 work? Otherwise the design must move to asymmetric signatures.

Status: DONE_WITH_CONCERNS
Summary: 10 findings (1 Critical, 7 High, 2 Medium). The plan's multi-machine auth design contradicts itself, its SSH tunnel command is backwards, Codex soft stop relies on an event Codex ignores, and the attention, index and ccusage queue designs rest on assumptions that the codebase or real data disprove.
