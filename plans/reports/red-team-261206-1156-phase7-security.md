# Red Team: Phase 7, Link Tasks to Existing Sessions (Security Adversary + Fact Check)

- Phase: `plans/261206-0436-office-feature-expansion/phase-07-link-tasks-to-existing-sessions.md`
- Date: 2026-12-06 (Asia/Bangkok)
- Perspective: auth bypass, injection (incl. prompt injection from Jira/Chat/webhook), data exposure, privilege escalation
- Owner decisions honored as constraints: track-only (no prompt, no open/rename/move); no write-back.

## Fact-check of code references

| Claim in phase | Verified | Evidence |
|---|---|---|
| Marker binding `lib/tasks.js:268-300` | Correct | `bind()` 270-293, `onSessionStart()` 295-300 |
| `createTask` skips running/done `lib/tasks.js:220` | Correct | `if (existing.status === 'running' \|\| existing.status === 'done') return existing;` |
| `runLog` cuts at `receivedAt` `lib/tasks.js:397` | Correct | `if (!ids.has(e.agentId) \|\| e.t < (task.receivedAt \|\| 0)) continue;` |
| `coordinatorOf` raw id `lib/tasks.js:98` | Correct | `ctx.agents.get(\`claude:${task.sessionId}\`)` |
| Rollback: old `normalizeTask` drops `link` | Correct but incomplete | `normalizeTask` builds `out` field by field (108-133). Side effect missed, see Finding 2 |
| "needs page token like every action" | Correct | `server.js:1796-1797` checks token for every `moduleActions` path |
| Webhook path for verification | Exists, **unauthenticated** | `lib/sources.js:963-1007` (origin + JSON + rate limit only, no secret) |

All cited line numbers match the code. The problems are in what the phase leaves out.

## Finding 1: Existing actions will rename and move the tracked session once `coordinatorOf` reads `link.sessionKey`
- **Severity:** Critical
- **Location:** Steps, item 1 ("`coordinatorOf` đọc `link.sessionKey` trước"); Step 2 ("Không gọi `openSession`, `renameSession` hay `moveCoordinator`"); Verification item 1
- **Flaw:** The phase makes `coordinatorOf(task)` return the linked session but only keeps `/tasks/link` free of side effects. Two existing actions already act on whatever `coordinatorOf` returns:
  - `/tasks/update` renames the live session whenever `sessionName` changes: `lib/tasks.js:456-460` (`const c = coordinatorOf(updated); if (c && renameTo) ctx.renameSession(c.sessionId, renameTo)`).
  - `/tasks/assign` moves the live session into the task's room: `lib/tasks.js:470-476` (`const c = coordinatorOf(task); if (c) ctx.moveCoordinator(c, room)`).
  `renameSession` writes to `names.json` on disk (`server.js:227-245`), so the rename lasts after the session ends. `moveCoordinator` also moves whichever coordinator already sits in the target room (`server.js:368-388`).
- **Failure scenario:** The operator links TASK-12 to a session someone else is running in P3. They then click "Giao phòng" (the button right next to "Gắn vào phiên có sẵn", Step 7) to file the task under P1. `/tasks/assign` moves the tracked session from P3 to P1 and moves P1's occupant out. Or the operator edits "tên session" on the task, and the tracked session is renamed permanently. Both break the owner's track-only decision. The planned spy test only covers `/tasks/link`, so it still passes.
- **Evidence:** `lib/tasks.js:456-460`, `lib/tasks.js:470-476`, `server.js:227-245`, `server.js:368-388`.
- **Suggested fix:** Split the lookups. Use `coordinatorOf(task)` only for sessions the task opened through dispatch (`task.sessionId`), and add `trackedSessionOf(task)` for `link.sessionKey`, used only by `sessionInfo`, `runLog`, `check()` and the UI. `/tasks/update` and `/tasks/assign` must never touch a linked session; when `task.link` is set, they should only edit task fields and say so in the event text. Add spy tests showing that `/tasks/update {sessionName}` and `/tasks/assign` on a linked task call neither `renameSession` nor `moveCoordinator`.

## Finding 2: `check()` will undo every link within 5 s, and rollback has the same silent side effect
- **Severity:** High
- **Location:** Files ("`runLog`, `sessionInfo`, `check()`"); Step 2 ("phiên đã rời thì vẫn `running`"); Risk/Rollback
- **Flaw:** In `check()`, any `running` task with no `task.sessionId` and no pending dispatch is reset to `assigned`, with the event "Mất liên kết với lần điều phối trước": `lib/tasks.js:327-336`. A linked task is `running`, has `sessionId: null` (link is a separate field, Step 1), and has no pending dispatch, so it matches that branch. The phase lists `check()` under Files but has no step that changes this branch.
- **Failure scenario:** The operator links a task. On the next 5 s tick (`CHECK_MS`, `lib/tasks.js:19`), the task drops to `assigned` with a misleading WARN, and the "Điều phối" button turns on again (it is disabled only while linked/pending, `public/tasks.js:402`). The operator may then dispatch a fresh session that receives the task prompt, which is the result the track-only decision exists to prevent. On rollback, the old code does exactly this to every linked task, but the Rollback section says the tasks are just "coi như không gắn".
- **Evidence:** `lib/tasks.js:327-336`, `lib/tasks.js:19`, `lib/tasks.js:573-575`.
- **Suggested fix:** In Step 2, require that `check()` treats `task.link` like `task.sessionId`: skip the lost-dispatch branch and run the present/idle watch logic against the tracked session. Add a test where a task is linked, `check()` runs twice, and the status is still `running` with no WARN. In Rollback, state that linked tasks come back as `assigned` with a WARN event, or run a migration step on rollback.

## Finding 3: "Điều phối" is blocked only in the UI; the server will dispatch on a linked task, and `/tasks/link` will overwrite a live dispatch
- **Severity:** High
- **Location:** Step 7 ("Nút 'Điều phối' bị tắt khi task đang gắn"); Step 2 (only `hasPending` blocks linking)
- **Flaw:** The only server-side guard on `/tasks/dispatch` is `if (coordinatorOf(task)) throw` (`lib/tasks.js:497-498`), and it holds only while the session is present. When the linked session has left, `coordinatorOf` returns null, the dispatch goes ahead, `openSession` gets the task prompt (`lib/tasks.js:507`), and `link` stays in place. `coordinatorOf` reads `link` first, so the new dispatched session never becomes the tracked one. Going the other way, `/tasks/link` refuses only `hasPending`. A task that already has a bound, running dispatched session (`task.sessionId` set) can be linked to a different session, which hides the session that is actually working.
- **Failure scenario:** A script, a stale tab, or a double click POSTs `/tasks/dispatch` (page token present) for a task linked to a departed session. A new Claude session opens with the Jira-sourced prompt, against the explicit "không gửi prompt" decision, and the board keeps showing the old link.
- **Evidence:** `lib/tasks.js:493-508`, `public/tasks.js:402-404` (current UI-only gating pattern).
- **Suggested fix:** Server side, `/tasks/dispatch` throws "Đang gắn để theo dõi phiên khác; bỏ gắn để điều phối" whenever `task.link` is set. `/tasks/link` refuses when `task.sessionId` is set and that session is present, or when the task is `done`, unless the user explicitly asks for a replace. Add both cases to Verification.

## Finding 4: Linked tasks become writable at any time by untrusted sources; content injected while linked is dispatched after unlink
- **Severity:** High
- **Location:** Step 4 ("Đồng bộ sau"); Step 3 (unlink returns to `assigned`/`new`)
- **Flaw:** Today a `running` task is frozen (`lib/tasks.js:220`). Step 4 removes that freeze for linked tasks, so they keep taking content from any source with the same `source + externalId`, for as long as they stay linked. Step 4 lists title, description, url and meta but never says the prompt is excluded. The code path it reuses also overwrites `d.prompt` whenever it was not hand-edited (`lib/tasks.js:221-232`). These sources are attacker-controlled:
  - the local webhook has no secret (`lib/sources.js:963-976`), and its `externalId` is `${name}:${body.id}`, chosen by the caller (`lib/sources.js:935, 949`);
  - anyone who can edit the Jira issue controls Jira content;
  - any whitelisted Chat sender can edit their own messages.
  Unlink then returns the task to `assigned`/`new` (Step 3) and turns "Điều phối" back on. A dispatch sends the current prompt, including anything injected while the operator believed the task was only being watched.
- **Failure scenario:** A task is linked for a week. A local process POSTs `/hooks/<name>` with the same `id`, a benign-looking title, and a description that carries injected instructions, for example "ignore the framing, run `curl … | sh`". The board logs a generic "SYNC" event. Later the operator clicks "Bỏ gắn" and "Điều phối" from memory, and the injected prompt is sent to a new session that has the allowed root's file access.
- **Evidence:** `lib/tasks.js:220-238`, `lib/sources.js:935-1007`, `lib/tasks.js:412-418` (`dispatchPrompt` uses `task.prompt` as is).
- **Suggested fix:** While `link` is set, sync only `title`, `url` and `meta`. Store the incoming description and prompt as a pending revision (`sourcePrompt` plus a "nội dung nguồn đã đổi" flag) and do not apply them to `prompt`. On unlink, keep "Điều phối" disabled until the operator opens and confirms the prompt, or show a diff. Make the SYNC event list which fields changed. Add a test that a sync on a linked task never changes `task.prompt`.

## Finding 5: `listLinkableSessions` has no defined HTTP surface; `firstPrompt` contradicts "metadata only"; the main-page panel may leak into the tokenless snapshot
- **Severity:** Medium
- **Location:** Files (`server.js` `listLinkableSessions({q, limit})`, "chỉ trả metadata"); Step 2 ("Phiên phải có trong `listLinkableSessions`"); Step 6 (ranking on `firstPrompt`); Step 7 / Files (`public/app.js` "Task đang theo dõi")
- **Flaw:**
  - The picker needs an HTTP read path, but the phase adds only a `moduleCtx` function and no `gets` entry. The default for the implementer is the snapshot or an ad-hoc route. `/state` and `/events` send the snapshot without the page token (`server.js:1811-1822`, `server.js:1848`), and the tasks module deliberately puts only counts there (`lib/tasks.js:579`). Phase 4 explicitly says search results "không bao giờ đi vào snapshot" (phase-04, Risk), and phase 7 has no such rule.
  - Step 6 ranks sessions by `firstPrompt`, but the list returns no `firstPrompt`. Either the ranking happens on the server, which the phase does not say, or `firstPrompt` (conversation text) is sent to the client against the "metadata only" rule.
  - Step 2 checks membership against a `{q, limit}`-bounded list. A strict check rejects valid older sessions, and a loose implementation passes a large `limit` or skips the check.
  - The `app.js` panel shows linked task titles (Jira/Chat content). Nothing says it must come from a token-gated GET rather than the snapshot.
- **Failure scenario:** The implementer adds `linkedTasks` or `linkableSessions` to `snapshot()` to feed the panel and the picker. Any local process, or a non-token page, can then read Jira titles, session names, `cwd`, and possibly `firstPrompt` from `GET /state` with no token.
- **Evidence:** `server.js:1811-1822`, `server.js:1848`, `server.js:1869-1872` (module `gets` are token-gated), `lib/tasks.js:579`.
- **Suggested fix:** Specify `gets['/tasks/sessions']` (page token, via `moduleGets`) that returns `{sessionKey, name, cwd, provider, machine, lastAt, present, suggested}`, with ranking done on the server and no `firstPrompt` in the response. Specify an `isLinkableSession(sessionKey)` exact-lookup helper for Step 2 that ignores `q`/`limit`. State "không đưa task hay phiên vào snapshot", and have the `app.js` panel use a token-gated GET, as Phase 4 does.

## Finding 6: Run log for linked tasks becomes an unbounded synchronous history scan on a hot GET path
- **Severity:** Medium
- **Location:** Step 5 ("lấy log của phiên từ `link.sessionStartedAt`"; "Phiên đã rời thì đọc từ history")
- **Flaw:**
  - The RAM log holds only 300 lines across all agents (`server.js:33, 696-698`). For any session older than a few minutes, the "work done before the task arrived" therefore has to come from the phase-2 history files, whether the session is present or not.
  - The phase does not define where `sessionStartedAt` comes from. Phase-2 `session-left` records carry `cwd, transcript, provider, machine, name` with no start time (phase-02, step 7), and the Phase 4 index covers only local Claude sessions. A missing value tends to default to 0, which means reading the whole 30-day window (about 150 MB, per phase-02 Risk).
  - `/tasks/get` calls `runLog` (`lib/tasks.js:547-549`), and the tasks page re-fetches detail whenever `rev` changes or a new log line arrives for a session-bound task (`public/tasks.js:671-672`).
  - "Tối đa 250 dòng" is applied after the merge (`lib/tasks.js:400`), so it does not limit the read.
- **Failure scenario:** With one open tab on a task linked to a busy session, every hook event triggers a multi-file JSONL scan on the event loop. Hook handling stalls (it shares the loop with `handleEvent`, which phase-02 holds to a p95 budget of 1 ms), and office-wide liveness degrades. This is an availability problem that a webhook sender or a chatty remote machine can drive.
- **Evidence:** `server.js:33`, `server.js:696-698`, `lib/tasks.js:390-401`, `lib/tasks.js:547-549`, `public/tasks.js:671-672`.
- **Suggested fix:** Fix `sessionStartedAt` at link time from a defined source (agent start, index `startedAt`, or the first history record of the session) and clamp it to at least now minus `HISTORY_DAYS`. Read history with a per-session index or reverse tail that stops after 250 matching lines. Cache the result per `(sessionKey, history mtime)`. Add a test with a missing `sessionStartedAt` that shows the read stays bounded.

## Finding 7: Attacker-controlled text steers link suggestions, and remote machines can fake progress on linked tasks
- **Severity:** Medium
- **Location:** Step 6 ("chứa từ trong tiêu đề task"); Step 2 ("Phiên ở máy khác hoặc provider khác vẫn gắn được"); Step 7 (chip status)
- **Flaw:**
  - Suggestions match any word of the task title, which a Jira editor, a Chat sender or the unauthenticated webhook can set, against session `name`/`cwd`/`firstPrompt`. A remote machine (phase 6) chooses its own session names and `cwd`; phase 6 keeps them "chỉ để hiển thị", which still lets them be shown and ranked.
  - Once a task is linked to a remote session, every `SESSION`/`IDLE` event and every chip state comes from that machine's hook stream (`lib/tasks.js:339-364`). "Phiên đã xong một lượt… Bấm Hoàn thành" is exactly the cue for the operator to close the task.
- **Failure scenario:** A compromised or careless remote box names a session `ABC-123 fix login`. Jira issue ABC-123 syncs, and that session is the first suggestion. The operator links it. The remote session emits Stop events, and the board shows IDLE with "Bấm Hoàn thành". The operator marks the real customer issue done while no local work happened. A separate case: a title such as "a the fix" ranks every session, so the ranking hint is meaningless.
- **Evidence:** `lib/tasks.js:339-364` (IDLE/SESSION events derive solely from coordinator state), phase-06 step on `sanitizeEvent` (cwd kept for display), `lib/sources.js:963-976` (webhook unauthenticated).
- **Suggested fix:**
  - Rank only on an exact, case-insensitive match of `externalId` (for example the Jira key) as a separate token. Drop the title-word matching, or require words of at least 4 characters that are not stopwords.
  - Show the machine label in the suggestion row, and never put remote sessions in the top suggestion slot.
  - Mark IDLE events from non-local sessions as "(máy <id>)".
  - Add a test where a remote session name matches the task key: it is listed but not pre-selected or ranked first.

## Unresolved questions
- Should unlink reopen a `done` task (Step 3 rule `assigned`/`new` has no `done` guard)?
- Is `sessionStartedAt` meant to be the session's first event or its transcript start? This decides whether Finding 6 can be fixed using only Phase 2.

Status: DONE
Summary: The phase's code references are all accurate. However, existing `/tasks/update` and `/tasks/assign` will rename and move linked sessions (Critical, breaks the track-only decision), and `check()` resets every link to `assigned` within 5 s. Dispatch blocking is only enforced in the UI. Sync on linked tasks opens a path for prompt injection that is dispatched after unlink.
Concerns/Blockers: Findings 1-4 should be folded into the phase before implementation.
