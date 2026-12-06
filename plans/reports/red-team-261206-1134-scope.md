# Red team: scope, complexity and contracts for the office feature expansion plan

Plan: `plans/261206-0436-office-feature-expansion/` (plan.md, phase-01..06)
Perspective: scope and complexity critic, plus contract verifier
Date: 2026-12-06

The owner asked for six features. None of them is treated as a finding below. The findings cover work beyond that request, designs that are more complex than they need to be, and interfaces that do not agree across phases or with the code that calls them today.

---

## Finding 1: The new session ids only cover coordinators. Raw `sessionId` and `agent_id` stay the real keys everywhere else.
- **Severity:** Critical
- **Location:** Phase 5, Files and Step 3 (`sessionKey(provider, machine, id)`, `claude:codex:<id>`). Phase 6, Step 4 ("Id phiên trong office đổi thành `claude:<machine>:<sessionId>`"; "Không cho máy này giả danh phiên của máy kia").
- **Flaw:**
  - The two phases give conflicting id grammars. Phase 5 uses `claude:codex:<id>`. Phase 6 uses `claude:<machine>:<id>`. A machine whose id is `codex` produces the same key as a local Codex session, and neither phase defines the key for Codex running on a remote machine.
  - Both phases change only the coordinator id. Many keys are still the raw `sessionId` or `agent_id`, so a remote machine can still affect local agents.
- **Failure scenario:** Machine B is authenticated but compromised, or just buggy. It sends `SubagentStart` with an `agent_id` that a local subagent already uses. `createSubagent` builds the key `sub:<agent_id>`, finds the existing local subagent and removes it (`if (old) removeAgent(old)`). Next, B sends `SessionEnd` with a local `session_id`. The cleanup loop removes every agent whose raw `sessionId` matches, which includes the local session's agents. Phase 6's verification test ("same sessionId on two machines = two characters") only checks the coordinator id, so it passes while both of these bugs ship.
- **Evidence:**
  - `server.js:290`: `claudeId` is the only place an id gets a prefix.
  - `server.js:713`, `:738`, `:779`: subagent keys are `sub:${p.agent_id}` / `sub:${tool_use_id}`, with no provider or machine.
  - `server.js:427`: `createSubagent` removes any existing agent with the same key.
  - `server.js:431`: `parent: claudeId(sessionId)`. `createSubagent` receives no provider or machine, so it cannot build the new parent key.
  - `server.js:847`: `for (const a of list()) if (a.sessionId === sessionId) removeAgent(a)`.
  - `lib/tasks.js:98` and `lib/tasks.js:393`: the key `` `claude:${task.sessionId}` `` is hard-coded.
  - `public/app.js:1130` and `:1164`, and `public/tasks.js:131`: chat and task lookups match on raw `a.sessionId`.
- **Suggested fix:**
  - Define one grammar in phase 5 and reuse it in phase 6, for example `claude:<id>` for local Claude, `<provider>@<machine>:<id>` otherwise. Reserve provider names so no machine can take one.
  - Store a `scope` field (`provider@machine`) on every agent.
  - Pass that scope through `createSubagent`, the subagent keys (`sub:<scope>:<agent_id>`), the `SessionEnd` cleanup loop and `recentSessions`.
  - Change `lib/tasks.js` to look sessions up through a `ctx.sessionKey` helper.
  - Add tests that a remote `SessionEnd` or `SubagentStart` carrying a local id leaves local agents untouched.

## Finding 2: A remote or Codex session that has left can still be reopened with a local `claude --resume`
- **Severity:** Critical
- **Location:**
  - Phase 6, Step 5: kill, reopen and new session are rejected only as named actions.
  - Phase 5, Step 5: no reopen for Codex.
  - Phase 4, Step 4: `chatSession` is extended to look up the index.
- **Flaw:** The plan blocks the actions by name. The real entry point is `chatSession`, and `/session/message` and `/session/new {resume}` both go through it into `resumeSession`. When a session leaves, `recentSessions` saves it under its raw `sessionId` and does not record provider or machine. `chatSession` then falls back to `recentSessions` using that raw id.
- **Failure scenario:**
  1. A session on machine B with cwd `N:\proj` ends.
  2. On the office, the owner presses "Mở chat" on it in "Phiên đã rời" and sends a message.
  3. `chatSession` matches the raw id in `recentSessions`. `resumeSession` checks `underAllowedRoot("N:\proj")`, and that path exists locally, so the check passes.
  4. The office opens a local terminal that runs `claude --resume <B's id>` on a transcript it does not have.

  The same happens to a Codex session id, because `resumeSession` assumes Claude.
- **Evidence:**
  - `server.js:840-844`: the `recentSessions` record has no provider or machine.
  - `server.js:1668-1671`: `chatSession` falls back to a raw-id lookup in `recentSessions`.
  - `server.js:1708-1709`: `sendSessionMessage` always calls `resumeSession`.
  - `server.js:1756-1760`: `/session/new` with `resume` takes the same path.
  - `server.js:1683-1684`: the only guards are UUID format and allowed root.
- **Suggested fix:**
  - Put the guard inside `resumeSession`: refuse when `s.machine !== 'local' || s.provider !== 'claude'`.
  - Add `provider` and `machine` to the `recentSessions` record and to the phase 2 persisted shape (see Finding 3).
  - Have `chatSession` return both fields.
  - Add tests that go through `/session/message` and `/session/new {resume}`, not only `/session/kill`.

## Finding 3: Phase 2 locks in a persisted shape without provider or machine, so after a restart every remote or Codex session looks like a local Claude session
- **Severity:** High
- **Location:**
  - Phase 2, Step 3: the persisted fields are `sessionId, name, cwd, transcript, pid, pidCreated, dept, pinHall, joinedAt, lastSeen`.
  - Phase 2, Step 1: the history record has `machine?` but no `provider`.
  - plan.md, "Thứ tự và phụ thuộc": phase 2 ships before phases 5 and 6.
- **Flaw:**
  - Phase 2 restores coordinators into `agents` from `office-state.json`. Restore has only the fields listed above, so it can only rebuild ids with `claudeId(sessionId)`.
  - Phases 5 and 6 never go back to add fields to this file. The restore path itself is not part of the owner's history request (see Q1).
  - Phase 2's own timeline query also reads history by raw `sessionId`.
- **Failure scenario:**
  1. The office restarts while a Codex session and a machine-B session are open.
  2. Both are restored as `claude:<sid>` with `kind: 'claude'` and no `machine`.
  3. The Kill and Reopen buttons come back, and the phase 6 rejection never fires. Kill now looks up a local PID for B's session.
  4. The timeline for B's session also mixes in any local session with the same raw id.
- **Evidence:**
  - `server.js:402-410`: `ensureClaude` always uses `claudeId` and `kind: 'claude'`.
  - `server.js:1464`: the snapshot filters `recentSessions` with `agents.has(claudeId(r.sessionId))`.
- **Suggested fix:**
  - In phase 2, version `office-state.json` (`{v:1, ...}`). Store each entry's full key (`id`) plus `provider` and `machine`, defaulting to `claude` / `local`.
  - Make history records carry the full `id` and `provider`, and look up the timeline by `id`, not `sessionId`.
  - Add a step to phases 5 and 6: "persisted state round-trips `provider` and `machine`".

## Finding 4: Phase 6 stores only a hash of each machine key but needs the raw key to check and sign HMACs
- **Severity:** High
- **Location:**
  - Phase 6, Step 1: "server chỉ giữ HMAC-SHA256 của khóa", and the hook signs "theo cơ chế HMAC hai chiều … nhưng dùng khóa của máy đó".
  - Risk section: "khóa không bao giờ được lưu dạng rõ".
- **Flaw:** In the reliability plan's protocol, the server computes `HMAC(token, nonce + sha256(body))` to check a request and `HMAC(token, nonce + sha256(responseBody))` to sign its reply. Both need the shared secret. A server that holds only `H(key)` cannot check `HMAC(key, …)` or sign replies. The only way it works is to make `H(key)` the HMAC secret, and then `H(key)` is a plaintext-equivalent credential sitting in `data/machines.json`. Storing only the hash therefore protects nothing.
- **Failure scenario:** The implementer meets this at build time. Either remote auth cannot be built as written, or they quietly use `keyHash` as the secret. The second choice leaves the plan's "key never stored in clear" claim false, while its tests still pass.
- **Evidence:**
  - `plans/261206-0414-office-reliability-and-independent-sources/phase-04-chat-inbox-via-hooks.md:55-57`: the HMAC protocol needs the shared token on both sides.
  - `server.js:1630`: the current check compares the raw token (`tokenEquals(..., HOOK_TOKEN)`).
- **Suggested fix:**
  - Store each machine key as a secret, the same way as `HOOK_TOKEN`: in a file with user-only ACL, never in `/state` or logs.
  - Drop the "only the hash" claim, or swap the design for asymmetric signatures (Ed25519 through `crypto.sign`, no dependency needed). In that design the server holds only the public key, but replies still need a server key.
  - Revocation works the same either way.

## Finding 5: Phase 5 calls Codex a "loại codex" coordinator, but `kind === 'claude'` is the coordinator test in about 25 places
- **Severity:** High
- **Location:** Phase 5, Goal ("như một điều phối loại `codex`"); Files (`public/app.js`: provider → character).
- **Flaw:** The plan never says whether `agent.kind` stays `'claude'` with a new `provider` field, or becomes `'codex'`. If an implementer sets `kind: 'codex'`, coordinator detection breaks in all of these places:
  - `ownerOf` returns the agent's (missing) parent, so stop and chat throw "Không tìm thấy điều phối";
  - `coordinators()` leaves Codex out, so tasks, sources and housekeeping skip it;
  - the frontend drops it from department ownership, renaming, the cost card and chat.
- **Failure scenario:** A Codex session appears on the map. Pressing "Dừng mềm" returns "Không tìm thấy điều phối", even though phase 5 promises that soft stop works.
- **Evidence:**
  - `server.js:292`: `coordinators()` filters `kind === 'claude'`.
  - `server.js:1653-1655`: `ownerOf`.
  - `server.js:1765`: rename requires `kind === 'claude'`.
  - `public/app.js:63`, `:86`, `:113`, `:336`, `:844`, `:870`, `:888`, `:985`, `:1013`, `:1129`.
  - `public/tasks.js:130`, `public/sources.js:337`.
- **Suggested fix:** State the contract explicitly:
  - `kind` stays `'claude'` for every coordinator, whatever the provider;
  - `provider: 'claude' | 'codex'` and `machine` are new fields;
  - the snapshot exposes `provider`;
  - the frontend changes only the character and the visible buttons.

  Add a test that `coordinatorOf` on a Codex id resolves.

## Finding 6: Phase 3 adds a daily budget, alerts and a second alias store that the owner did not ask for, and reuses the per-agent `attention` field for something that is not an agent
- **Severity:** Medium
- **Location:**
  - Phase 3, Step 6: budget in `data/usage-budget.json`, alerts at 80% and 100%, `attention: quota` on the cost card, browser notification.
  - Phase 3, Step 3: aliases from both `CLAUDE_OFFICE_PROJECT_ALIASES` and `data/usage-aliases.json` edited on the page.
  - Phase 3, Step 5: USD/token toggle and "so với kỳ trước".
- **Flaw:**
  - The request was "cost/usage analytics by project/day". A budget with thresholds and notifications is a separate feature.
  - Phase 1 defines `attention` as a field on an agent (`agent.attention = {kind, since, detail}`). The cost card is not an agent, so this either needs a second attention channel or a fake agent.
  - Two alias sources, an env var and a page-edited JSON file, need precedence rules, a new page action, and a new persisted file with its own validation.
- **Failure scenario:**
  - A budget alert has no agent to sit on, so phase 1's leader-tab notifier (which only watches agent transitions) never fires it, or it fires once per tab.
  - The alias editor becomes a new page action that writes a file. That action needs Origin, token and size checks that the plan does not specify.
- **Evidence:**
  - Phase 1, Step 1 (attention model on an agent) and Step 4 (notifications fire on agent transitions).
  - `server.js:1646-1647`: `PAGE_ACTIONS` is a fixed list, and any new write action has to be added and reviewed.
- **Suggested fix:**
  - Cut Step 6, or raise it to the owner as a separate request.
  - Keep one alias source: the env var, or the page file, not both.
  - Leave the comparison with the previous period and the USD/token toggle for later unless the owner confirms them.

## Finding 7: Phase 1 uses `BroadcastChannel` leader election where `Notification` `tag` would do, and adds sound and a favicon badge
- **Severity:** Medium
- **Location:** Phase 1, Step 4 (leader tab through `BroadcastChannel`), Step 5 (favicon), Step 6 (`AudioContext` beep).
- **Flaw:**
  - Leader election across tabs needs heartbeats, a takeover when the leader closes, and a fix for two tabs both claiming leader. A hidden or throttled leader tab can also delay or drop notifications.
  - The duplicate-suppression goal is met natively by `new Notification(title, { tag: '<agentId>:<kind>:<since>' })`. A notification with the same tag replaces the existing one instead of stacking, whichever tab sent it.
  - The beep and the favicon badge go beyond "attention states + notifications". The tab title count already meets the request.
- **Failure scenario:**
  1. The leader tab is in the background and Chrome throttles its timers.
  2. Its throttled heartbeats go stale, so a second tab also claims leader.
  3. Each tab fires its own copy of the same alert.
  4. The "two tabs, one notification" check in the plan's Verification fails, or passes only now and then.
- **Evidence:**
  - Phase 1, Verification: "mở hai tab vẫn chỉ có một thông báo".
  - No `BroadcastChannel` or leader code exists today: `public/app.js` (1321 lines) has no cross-tab coordination.
- **Suggested fix:**
  - Use `tag` (plus `renotify: false`) with a deterministic tag built from agent id, kind and `since`, and drop leader election.
  - Make Steps 5 and 6 optional follow-ups after the owner confirms them.

## Finding 8: Phase 6 builds a second listener and an IP allow-list in the hook, when `tailscale serve` would reuse the SSH loopback path
- **Severity:** Medium
- **Location:**
  - Phase 6, Step 2: the hook accepts Tailscale CIDRs.
  - Phase 6, Step 3: an extra HTTP server only for `POST /event`.
  - Phase 6, Files: "`LOCAL_HOSTS` thêm địa chỉ đó, nhưng chỉ cho `/event`".
- **Flaw:**
  - The plan describes two different ways to accept tailnet traffic: a separate server (Step 3) and a widened `LOCAL_HOSTS` (Files). These contradict each other. `LOCAL_HOSTS` guards the whole `route()`, including pages and SSE, so widening it is the dangerous choice.
  - Both ways add new attack surface: a non-loopback bind, CIDR parsing for IPv4 and IPv6, and Host checks.
  - `tailscale serve --tcp 4317 tcp://127.0.0.1:4317` on the office host makes Tailscale traffic arrive on loopback, exactly like SSH `-R`. Only per-machine HMAC would remain as new code.
- **Failure scenario:** The implementer follows the Files line and adds the tailnet address to `LOCAL_HOSTS`. A tailnet peer can then reach `/state`, `/events` and `/debug` on the main listener, because those GETs check only Host. That breaks the plan's own promise that pages stay on loopback.
- **Evidence:**
  - `server.js:1644` (`LOCAL_HOSTS`).
  - `server.js:1786`: one Host check gates every route.
  - `server.js:1848-1849`: `/state` and `/debug` need no token.
  - `hooks/send-event.cjs:21, 33`: the loopback-only destination check that Step 2 would widen.
- **Suggested fix:**
  - Use `tailscale serve` (or the SSH tunnel) as the only Tailscale route, and keep `HOST=127.0.0.1` and the loopback-only hook check unchanged.
  - If a direct bind is kept, delete the `LOCAL_HOSTS` line from Files and make the separate server the only design.

## Finding 9: Phase 4's "Mở lại phiên" from search widens resume to any transcript ever written, and builds two worker lifecycles
- **Severity:** Medium
- **Location:**
  - Phase 4, Step 4: `chatSession` falls back to the index.
  - Phase 4, Step 1: the index scan runs in a worker.
  - Phase 4, Step 3: the search runs in "một worker duy nhất" and is cancelled on each new request.
- **Flaw:**
  - The request is search. Chat history from a result is reasonable to read. "Reopen" from any indexed session turns every transcript under `PROJECTS_DIR`, years of them, into a target for `resumeSession`. The only checks are UUID format and allowed root.
  - The index stores `cwd` read from the transcript's first line. That is file content, not a value from an authenticated hook. It goes straight into `openSession({dir})` after only a prefix check.
  - The plan also gives scanning and searching separate worker lifecycles, plus a persisted `data/session-index.json`. One worker that handles both message types is enough.
- **Failure scenario:**
  1. A transcript, possibly copied in or synced from another machine, has a first-line `cwd` under an allowed root.
  2. One click on "Mở lại phiên" in the search results launches `claude --resume` there.
  3. No hook ever proved that session belongs to this machine.
- **Evidence:**
  - `server.js:1679-1700`: the `resumeSession` guards.
  - `server.js:1665-1672`: `chatSession` today resolves only sessions the office has seen through hooks.
- **Suggested fix:**
  - Limit search results to "Mở chat", meaning read-only history.
  - Allow "Mở lại" only for sessions found in phase 2 history, which hooks have authenticated.
  - Use one long-lived worker with `{type:'index'|'search'}` messages.
  - Ask the owner whether reopening from search is wanted (Q2).

---

## Unresolved questions (for the owner, not cuts)

1. Phase 2 restores open coordinators and their departments after a restart. The request was "persistent history/timeline 30 days". Is restoring live seats part of the request, or is the history and timeline enough? Restore is what creates the shape problem in Finding 3.
2. Phase 4: should a search result be able to reopen a session (`claude --resume`), or only open its read-only chat history?
3. Phase 6: is Tailscale through `tailscale serve` (loopback) acceptable, or must the office bind directly to the tailnet address?
4. Phase 3: is a daily USD budget with alerts wanted? It was not among the six features.

Status: DONE_WITH_CONCERNS
Summary: 9 findings: 2 Critical, 3 High, 4 Medium. The Critical ones are session identity: subagent keys, the SessionEnd cleanup, recentSessions, tasks.js and the frontend still key on the raw session or agent id, and remote or Codex sessions can still be reopened locally through chatSession/resumeSession. The High ones are a machine key that is stored only as a hash but must be used as an HMAC secret, a persisted state shape without provider or machine, and an undefined coordinator `kind` for Codex.
Concerns/Blockers: Phases 5 and 6 should not start until one session-key grammar and the persisted state shape are fixed in phase 2.
