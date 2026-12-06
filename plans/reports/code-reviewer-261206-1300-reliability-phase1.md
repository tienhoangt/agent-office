# Code review: reliability phase 1 (hook path, transcript scan)

Scope: server.js, hooks/send-event.cjs, lib/transcript-scan.js, lib/hook-manifest.js, docs/hooks-setup.md, public/app.js, public/style.css, test/*.
Compared against: scratchpad/backup-pre-phase1 (server.js, send-event.cjs, package.json).
Tests: `npm test` passes 14/14 (re-run during this review).
Claude Code docs checked: code.claude.com/docs/en/hooks ("Run hooks in the background", PostToolBatch, SessionEnd). Installed CLI is 2.1.337.

## High

### H1. The stale-event rule drops events from parallel tool calls (server.js:690-696)
Any main-conversation event whose hook started before the newest applied one is ignored. The Claude Code docs say: "`PostToolUse` fires once per tool, which means it fires concurrently when Claude makes parallel tool calls." Parallel `Agent`/`Task` launches (the usual fan-out pattern) also send their PreToolUse hooks a few ms apart. Each hook is a new `node` process, so start-up jitter (tens of ms) often lets a later-started hook POST first. The earlier one is then marked `stale` and ignored.

Failure scenario: Claude starts two `Agent` calls of the same type, A (tool_use a) and B (tool_use b).
1. The PreToolUse hook for B arrives first. PreToolUse for A (T0 a few ms older) is dropped, so `sub:a` is never created.
2. SubagentStart(α), A's agent, binds to the only pending subagent of that type, `sub:b`. That is the wrong character, and it shows B's description.
3. SubagentStart(β) finds nothing to bind, so it creates a bare `sub:β` with no description, model or `background` flag.
4. SubagentStop(α) marks `sub:b` "Hoàn thành" while B is still running. PostToolUse(a) matches nothing.

Parallel PostToolUse events (Read/Grep batches, background Agent launches) are also dropped. A dropped event also never gets a soft stop (`hookOutput: null`). The old code applied every event and had no such loss.

The test "an event older than a Stop does not undo the finished turn" models a case that does not happen with synchronous hooks: Stop fires after all tools have resolved. The real out-of-order case, parallel tools, has no test.

Fix: apply the rule only to the async events, which are the only ones the manifest says can arrive late. In practice: ignore a SessionStart (and a SessionEnd) whose T0 is older than `lastEventTs`. Let every synchronous event update `lastEventTs` without being dropped. Add a test with two PreToolUse(Agent) events whose T0s arrive in reverse order.

### H2. Async SessionEnd is killed in `claude -p`, leaving a ghost session for 30 minutes (lib/hook-manifest.js:23)
Docs: "In non-interactive mode with the `-p` flag, Claude Code kills any async hook still running at teardown." Before this change SessionEnd ran synchronously within its 1.5 s budget, so it reached the server.

Failure scenario: any headless run (a script, a skill or a hook that calls `claude -p`) shows up through its synchronous events. Its SessionEnd hook is killed at teardown before it POSTs. The coordinator then keeps a department and seat until `STALE_SESSION_MS` (30 min) runs out in housekeeping.

Interactive mode is unverified. The docs say async results are delivered "only while the session runs" and do not say whether the process survives exit. On Windows it probably does, but nobody has tested it.

Fix: keep SessionEnd synchronous. It does no slow work (no pid walk), and it has nothing to wait for, so the ordering argument does not apply. Only SessionStart needs `async` for the pid walk.

## Medium

### M1. A late async SessionStart re-creates a session that already ended (server.js:690 with :380-401)
`lastEventTs` lives on the agent, and `removeSession` deletes the agent. The SessionStart hook now spends 0.5 to 2.5 s in PowerShell before it POSTs.

Failure scenario: the user opens a session and exits (or runs `/clear` and `/resume` back) within about 2 s. SessionEnd arrives first and removes the session. The late SessionStart has no `lastEventTs` to compare against, so `ensureClaude` creates a new coordinator. `emitModules` fires `onSessionStart` (the tasks module can bind a marker to it), and `trackClaudePid` stores the pid of a process that has exited. The ghost stays for 30 min.

Fix: remember the hook T0 of each ended session (for example a bounded `endedAt` map keyed by sessionId) and drop events older than it.

### M2. A backward wall-clock step freezes every session (server.js:690-696, send-event.cjs:25)
T0 is wall-clock based (`performance.timeOrigin`). Windows time sync can step the clock back, for example after resume from sleep.

Failure scenario: the clock steps back by N seconds. For the next N seconds every main-conversation event of every open session is older than its `lastEventTs` and is dropped. That includes Stop (the session stays "working") and the soft stop (never delivered). With H1's fix the impact shrinks to SessionStart and SessionEnd only.

Optional hardening: treat `ts < lastEventTs - 60s` as a clock jump and apply the event (and reset `lastEventTs`) instead of dropping it.

### M3. `server.on('error')` exits on any server error, not only listen errors (server.js:1982-1989)
`net.Server` emits `'error'` for accept failures (for example EMFILE when the process runs out of file descriptors). Before this change that error went to the `uncaughtException` handler and the server kept running. Now a temporary fd shortage kills the office.

Fix: exit only for errors that happen before `'listening'`. Register the handler with `server.once('error')` before `listen` and remove it inside the listen callback, or check a `listening` flag.

## Low

- **L1. Possible infinite loop in drain** (lib/transcript-scan.js:151-161). When `readSync` returns 0 while `fstat` size is greater than the offset, the file is pushed back to the queue and `left` does not decrease, so the `while` spins and blocks the event loop. This is unlikely on NTFS but has no guard. Fix: stop the turn (or mark the file done) when `n === 0`.
- **L2. Session title lost on large transcripts** (lib/transcript-scan.js:99). A tail-only first read loses a `custom-title` line written more than 8 MB before the end (the session was renamed early). The name then falls back to the folder name, and `recentSessions.defaultName` does too. The spec accepts this risk (line 69). Its claim on line 41, that the line is re-written on every rename, does not cover a session renamed only once. names.json still wins when set.
- **L3. Session data arrives later than before.** A new session now gets its title, model, context and reply only after the next tick (1 s, longer for an 8 MB tail). `emitModules` and `onSessionStart` see `c.name` as the folder basename. I found no module that stores that name (tasks.js:408 only reads it for status), so this is cosmetic.
- **L4. The ccusage warning never clears** (server.js:1203-1208). After the user runs `npm i -g ccusage`, the tooltip and the `warn` style stay until the server restarts. Reset `costs.warning = null` on the global path.
- **L5. The redaction regex is narrow** (server.js:1503-1507). It masks `KEY=value` and quoted strings, but `Bearer sk-…`, `--token sk-…` and `TOKEN = abc` pass through unchanged, and so does an unterminated quote. Apostrophes are mangled (`don't … it's` becomes `don"[redacted]"s`). The impact is small: `rawEvents` holds only validated short fields (ev, tool, agent_type, ids, key names) and `/debug` now needs the page token. Do not rely on this function for free text such as commands or prompts.
- **L6. `readNewLines` decodes UTF-8 per read** (server.js:1405-1421). A multi-byte character split at the end of a read becomes U+FFFD. The journal lines that matter are ASCII ids, so there is no functional effect. It is still inconsistent with the byte-level splitter in transcript-scan.
- **L7. Hook time budget.** `execFileSync` blocks the 4 s safety timer. After a full 2.5 s walk, only about 1.5 s is left for the POST, and the POST can be cut while the server is in a 4 MB drain tick. The hook still prints nothing and exits 0. Since SessionStart is async, Claude is not blocked either way.
- **L8. Hook-side failure modes.** stdio is ignored for PowerShell, the hook's own stdout is written only for a soft stop, and every error path calls `quit()` (exit 0). I found nothing that can block Claude or print noise. The one risk is a legacy install that registered SessionStart without `async`: it now waits up to 2.5 s or more on every start, `/clear` and compaction. The live `~/.claude/settings.json` does not include send-event.cjs, so I could not check the user's actual install. Mention it in docs/hooks-setup.md as a migration step.

## Checked, no issue
- removeSession and housekeeping against the queue: a removed session's transcripts stay queued, and the rest of them is read once (bounded by the 4 MB per tick budget). Files that are still queued keep a fresh `checkedAt`, so housekeeping does not evict an info that is still being read. A file re-created after eviction just starts over.
- renameSession uses `transcripts.get(...)` (no enqueue). A null info falls back correctly.
- Coalesced broadcast: callers in tasks.js and sources.js only fire and forget. `/state` builds its own snapshot. A new SSE client gets an immediate snapshot. Resetting `lastSent` when no clients are connected is correct.
- Budget accounting: `slice <= left`, so the total per tick never exceeds the budget. The MIN_SLICE floor is clamped by `left`.
- PowerShell regex escaping in the hook and in server.js gives `^claude(\.exe)?$`. `findClaudePid` prints `{}` when nothing is found, so the result is `null`.
- `lastEventTs` is in PRIVATE_AGENT_FIELDS. The page reads `cost.warning` defensively.

## Recommended actions
1. H1: limit staleness to the async events and add a test for parallel tool events.
2. H2: make SessionEnd synchronous again in lib/hook-manifest.js.
3. M1: remember the end T0 of each session so a late SessionStart cannot resurrect it.
4. M3: exit only on pre-listen errors.
5. L1, L4: small guards.

## Unresolved questions
- Does Claude Code (interactive, Windows) let an async SessionEnd hook finish after the claude process exits? Nothing documented confirms it.
- Does Claude Code 2.1.337 always set `CLAUDE_PID` for hooks? If it does, the PowerShell walk never runs and the SessionStart async flag only matters for old versions.

Status: DONE_WITH_CONCERNS
Summary: Two serious regressions. The new stale-event rule drops legitimate events from parallel tool calls, which misbinds subagents. Async SessionEnd is killed in `claude -p` (documented), leaving ghost sessions. The rest is medium or low hardening.
