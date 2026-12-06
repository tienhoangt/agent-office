# Red team (security adversary): office-feature-expansion plan

Plan: `plans/261206-0436-office-feature-expansion/` (plan.md, phase-01..06). Dependency read: `plans/261206-0414-office-reliability-and-independent-sources/phase-04-chat-inbox-via-hooks.md`.
Threat model: 127.0.0.1-only server; `/event` now needs the hook token (`server.js:1630`), page actions need page token + Origin + Host; `/state` and `/debug` are unauthenticated GETs (`server.js:1848-1849`). Owner decisions 2026-12-06: chat may reach live sessions; multi-machine via tunnel; remote sessions view/chat/soft-stop only.

## Finding 1: Per-machine key stored "only as HMAC-SHA256" cannot verify or sign HMAC requests
- **Severity:** Critical
- **Location:** Phase 6, Steps 1 "Khóa theo máy" + Risk "khóa không bao giờ được lưu dạng rõ trên server"
- **Flaw:** The hook signs `HMAC-SHA256(key, nonce + sha256(body))` and the server must sign replies `HMAC(key, nonce + sha256(responseBody))` (reliability phase 4, step 2). Both need the raw key on the server. Phase 6 keeps only `keyHash`. Either the scheme cannot work, or the implementer uses `keyHash` as the HMAC key. In that case `keyHash` is the real secret and sits in clear in `data/machines.json`, so the "never stored in clear" claim is false and the hash gives no protection.
- **Failure scenario:** The implementer hits the contradiction and quietly makes `keyHash` the MAC key. Anyone who can read `data/machines.json` (backups, a synced folder, the N: drive share) can then sign events for every remote machine, drain the mailbox through PostToolUse replies (Finding 2) and impersonate sessions. Revocation still works, but the threat-model claim the owner relies on is false.
- **Evidence:** phase-06 Step 1: "server chỉ giữ HMAC-SHA256 của khóa" and "ký request theo cơ chế HMAC hai chiều… nhưng dùng khóa của máy đó". reliability phase-04 Step 2: "`X-Office-Hook-Auth = HMAC-SHA256(token, nonce + sha256(body))`… Server ký câu trả lời: `X-Office-Reply-Auth = HMAC(token, …)`". The current server also keeps its own hook token in clear: `server.js:896` `loadToken(...office-hook-token...)`.
- **Suggested fix:** State plainly that the server stores the raw per-machine key, with file ACL limited to the owner (like `.office-hook-token`), and drop the "never stored in clear" claim. If storage at rest really matters, derive a per-machine MAC key with HKDF from a server master secret plus the machine id. Store only the id, and say that the master secret is the thing to protect.

## Finding 2: Machine prefix covers only the coordinator id; every other session-keyed structure stays global
- **Severity:** High
- **Location:** Phase 6, Step 4 "Không cho máy này giả danh phiên của máy kia"; Phase 5, Step 3 "Định danh"
- **Flaw:** Only `claudeId()` gains a `claude:<machine>:` prefix. Much of the code is keyed by the raw `sessionId` or `agent_id`, and the plan never touches it:
  - `removeSession(sessionId)` removes every agent with `a.sessionId === sessionId` (`server.js:847`);
  - subagents are found by `agentId` alone (`server.js:710`) under the key `sub:${agent_id}` (`server.js:713`);
  - `recentSessions.find(x => x.sessionId === id)` (`server.js:837`, `:1670`);
  - `lastResumeAt` (`server.js:1650`);
  - the reliability-phase-4 mailbox is "theo sessionId".

  `ensureClaude` also takes `transcript_path` for any machine (`server.js:418`). `transcriptPath` (`server.js:1584`) only checks the path against the **local** `PROJECTS_DIR`, so a remote path such as `C:\Users\Hoang\.claude\projects\...` passes when the user name matches. The server then scans and serves a local transcript for a remote session.
- **Failure scenario:** Remote machine B holds a valid key, or B's key has leaked. B sends `PostToolUse` with `session_id` set to the UUID of a local session (UUIDs are in the unauthenticated `/state` and in names), plus the `agent_id` of a local subagent. Then:
  - the mailbox for that raw sessionId is drained into B's signed reply, so the owner's private messages reach machine B;
  - B's `SubagentStop` or `SessionEnd` evicts local subagents;
  - `/session/messages` for B's session shows the transcript of a local session.
- **Evidence:** `server.js:710` `findSubagent(a => a.agentId === p.agent_id)`; `server.js:847` `for (const a of list()) if (a.sessionId === sessionId) removeAgent(a);`; `server.js:418` `if (p.transcript_path) c.transcript = p.transcript_path;`. phase-06: "Id phiên trong office đổi thành `claude:<machine>:<sessionId>`" is the only namespacing named, and "transcript_path từ máy khác chỉ dùng để hiển thị" has no enforcement point.
- **Suggested fix:** Carry `machine` (and `provider`) on every agent, recentSessions entry, mailbox key, resume guard and subagent key. Use `sessionKey()` everywhere and match on the composite key, not on `sessionId`. For non-local machines, `sanitizeEvent` must drop `transcript_path` (and the messaging-socket fields, see Finding 7) before `ensureClaude`. Add tests: a remote `SessionEnd` or `PostToolUse` with a local session_id or agent_id leaves the local state and mailbox unchanged.

## Finding 3: Remote PID headers are resolved against local processes, and phase 2 persistence drops `machine`, so kill and resume reach local processes after a restart
- **Severity:** High
- **Location:** Phase 6, Files/Step 4 (no exclusion of PID tracking); Phase 2, Step 3 "Khôi phục khi khởi động" (persisted field list)
- **Flaw:** `handleHookPost` always runs `trackClaudePid(claude, req.headers)` (`server.js:1639`). That function takes `X-Office-Claude-Pid` or `X-Office-Hook-Ppid` and resolves it with `processInfo` or `findClaudePid` **on the office host** (`server.js:985-1006`). Phase 5 skips `findClaudePid` for Codex, but phase 6 has no equivalent rule for remote machines. A remote pid number that collides with a local `claude.exe` (whose session pid is not yet known) becomes the remote session's `pid` and `pidCreated`. Phase 2 then persists `sessionId, name, cwd, transcript, pid, pidCreated, dept…` with **no `machine` or `provider`**. On restart, the remote session is restored as a local Claude session with that local pid.
- **Failure scenario:** After a restart, a restored "local" session carries a live local claude pid, so the per-machine guard no longer applies.
  - The `/session/kill` guard (`claudeProcessState`, `server.js:1131`) sees "claude" with a matching creation time and runs `taskkill /T /F` on an unrelated local session.
  - Chat on it falls back to `--resume <remote id>` in a cwd that names a local allowed root, which opens a local terminal for a session that lives on another machine.
- **Evidence:** `server.js:1639` `inBackground('claude pid lookup', trackClaudePid(claude, req.headers));` `server.js:1138` taskkill. phase-02 Step 3 field list: "(`sessionId, name, cwd, transcript, pid, pidCreated, dept, pinHall, joinedAt, lastSeen`)". phase-06: "các action kill, resume và `/session/new` từ chối khi phiên thuộc máy khác" relies on `agent.machine`, which is not persisted.
- **Suggested fix:** Skip `trackClaudePid` and ignore the PID headers when `machine !== 'local'` or `provider !== 'claude'`. Add `machine` and `provider` to the phase-2 persisted schema and the recentSessions entry. On restore, never restore `pid` for non-local sessions. Test: a restored remote session cannot be killed or resumed.

## Finding 4: "LOCAL_HOSTS thêm địa chỉ đó" contradicts the "/event-only listener" and would expose unauthenticated `/state` and `/debug` to the whole tailnet
- **Severity:** High
- **Location:** Phase 6, Files (`server.js`: "`LOCAL_HOSTS` thêm địa chỉ đó, nhưng **chỉ** cho `/event`") vs Step 3 "Server nghe thêm"
- **Flaw:** `LOCAL_HOSTS` is a single global gate at the top of `route()` (`server.js:1786`). After it come unauthenticated `GET /state` (full snapshot: agents, cwd, log with prompt fragments) and `GET /debug` (`server.js:1848-1849`). If the second listener reuses `route()` with the tailnet Host added to `LOCAL_HOSTS`, as the Files section literally says, then every tailnet peer can read `/state` and `/debug`, and the page reaches `serveStatic` with the page token embedded in it. Shared tailnet nodes and other tailnet users count as peers. The plan carries both designs, and the test only lists `/`, `/events`, `/state` and page actions, not `/debug`, module gets or `/hooks/<name>` (`handleRaw`).
- **Failure scenario:** The implementer follows the Files bullet: `createServer(route)` on `100.x.y.z` plus a `LOCAL_HOSTS` entry. A peer runs `curl http://100.x.y.z:4317/index.html` and gets the page token. With that token it can call `/session/new` and run Claude in any allowed root on the office host, which is remote code execution.
- **Evidence:** `server.js:1644` `const LOCAL_HOSTS = new Set([...])`; `server.js:1786` `if (!LOCAL_HOSTS.has(...)) return sendJson(res, 403, ...)`; `server.js:1524` page token injected into TOKEN_PAGES; `server.js:1848` `/state`, `:1849` `/debug`.
- **Suggested fix:** Delete the `LOCAL_HOSTS` bullet. Specify a separate handler for the tailnet listener that accepts only `POST /event` with a per-machine HMAC (no hook token, no legacy raw-token mode) and Host equal to the tailnet address. Everything else gets 404 before any routing. Add `/debug`, `/index.html`, module GETs and `/hooks/*` to the 404 test list.

## Finding 5: New untrusted string sources (remote cwd and names, ccusage project names, aliases) reach DOM sinks without a textContent rule
- **Severity:** High
- **Location:** Phase 3, Step 5 "Trang usage.html" (hand-written SVG) and Step 3 aliases; Phase 6, Files (`public/app.js` machine labels) and Step 6 (`machines.html`)
- **Flaw:**
  - Phase 4 mandates `textContent` for snippets, but Phases 3 and 6 do not. The existing code builds HTML with template interpolation (`public/app.js:223` `el.innerHTML = html`, `:649` `${r.color}` / `${r.n}`), and hand-written SVG is usually string-built.
  - Phase 6 introduces strings from another machine: `cwd`, session names, `custom-title` and machine names. `sanitizeEvent` accepts any `cwd` for which `path.isAbsolute` is true (`server.js:1609`). On win32 that includes `/home/x/<img src=x onerror=…>` from a Linux or macOS peer.
  - Phase 3 renders ccusage project names (directory-derived; `'` and `&` are legal on Windows), Codex `cwd` grouping from phase 5, and owner-set aliases.
- **Failure scenario:** A project folder on the remote Linux machine is named `x"><svg onload=fetch('/session/new',{method:'POST',headers:{'x-office-token':document.querySelector('meta[name=office-token]').content,...}})>`. It shows up in the usage chart's legend or in a machine label, the script runs in the office origin, reads the page token and starts processes on the office host.
- **Evidence:** `public/app.js:223`, `:649`; `server.js:1609` (cwd rule); phase-03 Step 5 "Vẽ bằng SVG tự viết"; phase-04 Step 5 is the only phase with "chỉ gán qua `textContent`".
- **Suggested fix:** Add a cross-phase constraint to plan.md: every server-supplied string goes through `textContent`, `setAttribute` or `createElementNS`, never into `innerHTML` or an SVG template string. Cap and normalise remote `cwd` and `name` length and characters at `sanitizeEvent` for non-local machines. Add a test that renders a project or cwd name containing `<`, `"`, `'` and `&`.

## Finding 6: Codex spike puts raw hook payloads into the unauthenticated `/debug` endpoint; phase 1 puts message text into `/state` and OS notifications
- **Severity:** Medium
- **Location:** Phase 5, Step 1 "Spike" ("ghi raw payload của từng sự kiện vào `/debug`"); Phase 1, Files (`sanitizeEvent`: `message` 200 chars) and Step 4 "Thông báo trình duyệt"
- **Flaw:**
  - `/debug` needs no token (`server.js:1849`). Today `rawEvents` holds only metadata (`server.js:704`). A full raw payload includes `prompt`, `tool_input`, and `tool_response` (file contents, command output, secrets).
  - Phase 1 puts `attention.detail` (`toolDetail(tool_input)`, e.g. a full `git push https://user:token@…` command) and the Notification `message` onto the agent object. That object is served by unauthenticated `/state` (`server.js:1848`) and SSE. This contradicts plan.md "Ràng buộc": "Nội dung nhạy cảm … không vào `/state`".
  - Browser notifications copy the same text into the Windows Action Center and onto the lock screen, where it persists.
  - `elicitation_dialog` messages are MCP-server-supplied (external) text.
- **Failure scenario:** Another local user or process polls `http://127.0.0.1:4317/debug` during the spike and collects a Codex session's prompts and file reads. Spike code that "will be removed" ships because the steps say "Các bước dưới đây sửa theo kết quả này". Separately, a locked laptop shows "Chờ duyệt: Bash curl -H 'Authorization: Bearer sk-…'" on the lock screen.
- **Evidence:** `server.js:704-705` (rawEvents is metadata only); `server.js:1849` `if (req.method === 'GET' && pathname === '/debug') return sendJson(res, 200, rawEvents);`; phase-01 Step 1 "`detail` là `toolDetail(tool_name, tool_input)`".
- **Suggested fix:** The spike writes raw payloads to a file under `data/` (or a page-token GET) behind an env flag that is off by default, and the plan states that it is removed after the spike. Phase 1 keeps `message` out of the snapshot (serve it from a page-token GET, or keep only `kind` plus the tool name). Browser notifications show the agent name and kind only, never the command or message.

## Finding 7: Messaging-socket path and token from a remote session would make the office connect to an attacker-chosen local named pipe
- **Severity:** Medium
- **Location:** plan.md "Câu hỏi còn mở"; Phase 6 Step 5 "Thao tác"; dependency reliability phase-04 Step 0
- **Flaw:** Reliability phase 4 makes the SessionStart hook forward `CLAUDE_CODE_MESSAGING_SOCKET` and `…_TOKEN`, and `/session/message` prefers the socket. Phase 6 leaves open whether remote sessions use it and never says to drop these fields for non-local machines. A remote payload therefore names a **local** pipe (`\\.\pipe\…`) that the office host will open and write to. The writes are the owner's message plus an auth line.
- **Failure scenario:** Machine B (compromised, or a leaked key) reports a socket path equal to a local session's pipe, or to a pipe B's operator squatted on the office host through another channel. The owner's chat to "B's session" is injected into a different local session as an instruction from the owner, wrapped in the trusted "Tin nhắn của chủ nhân…" framing. That is cross-session prompt injection.
- **Evidence:** reliability phase-04 Step 0 "Thêm vào SessionStart hook: đọc `CLAUDE_CODE_MESSAGING_SOCKET`… gửi kèm sự kiện"; plan.md "Plan hiện chỉ dùng hộp thư qua hook cho máy khác" (an intent only, not an enforced rule).
- **Suggested fix:** Close the open question in the plan. `sanitizeEvent` drops the messaging fields unless `machine === 'local'` and `provider === 'claude'`, and the socket path must match the documented pipe-name prefix. Add a test.

## Finding 8: Tunnel docs and the destination rule do not deliver "no plaintext over LAN"
- **Severity:** Medium
- **Location:** Phase 6, Step 7 "Tài liệu" (a); Step 2 "Đích cho phép trong hook"; Step 6 (install command); Goal "Không có dữ liệu nào đi dạng rõ qua LAN"
- **Flaw:**
  - (a) `ssh -N -R 4317:127.0.0.1:4317 office-host` run **on the other machine** opens 4317 on the office host, which is already bound, and forwards it back to the remote's own loopback. That is the wrong direction. The remote needs `-L 4317:127.0.0.1:4317`, or `-R` run from the office host. The hook targets the remote's own `127.0.0.1:4317`, where nothing listens, and fails silently (`send-event.cjs:126` `req.on('error', quit)`). The success criterion "qua SSH `-R`" inherits the error.
  - (b) Allowing any `100.64.0.0/10` destination equates CGNAT space with Tailscale. When Tailscale is down, or on an ISP or corporate CGNAT network, the hook sends up to 900 KB of prompt and tool data in plain HTTP to whatever host owns that address. The HMAC covers integrity, not confidentiality.
  - (c) Step 6 shows a PowerShell command containing the 32-byte key, so the key lands in PSReadLine history (`ConsoleHost_history.txt`) on the remote machine. `machines.html` is also not added to `TOKEN_PAGES` (`server.js:1511`), while phase 3 does this for `usage.html`.
- **Failure scenario:** The owner follows the doc. Events never arrive, and to "make it work" the owner falls back to binding 0.0.0.0 or a LAN IP. Or Tailscale drops and prompts go out in plaintext. The machine key stays in shell history indefinitely.
- **Evidence:** phase-06 Step 7 (a) text; `hooks/send-event.cjs:21,33` (loopback-only rule the plan relaxes); `server.js:1511` `TOKEN_PAGES = new Set(['index.html', 'tasks.html', 'sources.html'])`.
- **Suggested fix:** Fix the command (`ssh -N -L 4317:127.0.0.1:4317 office-host` on the remote). Pin the hook destination to the exact `CLAUDE_OFFICE_TAILNET_ADDR`, exported at install time, not the whole /10. Optionally check that a Tailscale interface owns the route. Deliver the key as a downloaded file or through clipboard-to-file, not inside a command line. Add `machines.html` to `TOKEN_PAGES` explicitly.

## Finding 9: Phase 4 extends `--resume` from hook-authenticated sessions to every transcript on disk
- **Severity:** Medium
- **Location:** Phase 4, Step 4 "Kết quả liên kết với chat có sẵn"
- **Flaw:** Today `chatSession` resolves only sessions the office learned about through token-authenticated hooks (`server.js:1665-1673`). Phase 4 adds index entries whose `cwd` comes from the transcript's first line and which have no pid. `resumeSession` allows unknown-pid sessions (owner's decision, `server.js:1691`), but that decision was made for office-known sessions. Many indexed sessions are live in terminals without the office hook: other folders and older installs. For those, "Mở chat" or "Mở lại" starts a second `claude --resume` on a live session. Two processes then append to one transcript, which is the corruption that `resumeSession`'s own comment warns about (`server.js:1676-1678`).
- **Failure scenario:** The owner searches, finds a session still running in a terminal without hooks, and clicks "Mở chat". A second Claude process resumes it, and both writers interleave in the transcript.
- **Evidence:** `server.js:1676-1678` comment "two claude processes on one session would both append to the same transcript"; phase-04 Step 4 "Mọi kiểm tra hiện có của `resumeSession` giữ nguyên" (those checks pass for pid-unknown sessions).
- **Suggested fix:** For index-only sessions, refuse resume when the transcript `mtime` is newer than a few minutes, or scan for a `claude.exe` command line containing `--resume <id>` or the session id. Or ask the owner to extend the unknown-PID decision explicitly to index-only sessions (a user decision; do not change it silently).

## Fact-check notes (claims verified against code)

- Correct: `handleEvent` default at `server.js:809`; `sanitizeEvent` at `:1600` drops `message` and `notification_type`; `MAX_LOG` at `:33`, `addLog` at `:696`; `recentSessions` at `:833-846` (cap 20); `agents` at `:274`; `messageText` at `:65`, `chatTurn` at `:196`; ccusage block `:1166-1283`; `claudeCost` at `:1272`; hook loopback rule at `send-event.cjs:21,33`; hook prints only `continue:false` (`send-event.cjs:78-82`).
- Imprecise: phase 6 cites `server.js:1644` for the Host check. Line 1644 defines `LOCAL_HOSTS`; the check is at `:1786`.
- Imprecise: phase 1 Risk says the reliability phase-4 whitelist "không bao gồm `PermissionRequest`". The whitelist (reliability phase-04 Step 5) allows `continue:false` without gating on event. It is safe only because `STOPPABLE_EVENTS` (`server.js:830`) excludes `PermissionRequest`. The hook test should assert this per event, not rely on the server.
- Imprecise: phase 3 "ghim phiên bản tối thiểu là 20.1". `ccusageCommand` falls back to `npx -y ccusage@latest` with `shell: true` (`server.js:1203`), so the code checks a floor but never pins a version, and every fallback run downloads whatever is latest. Phase 3 adds a "Làm mới" trigger to that path.
- Stale memory: `.claude/agent-memory/code-reviewer/project_agentoffice-threat-model.md` says `/event` is unauthenticated. It now requires `X-Office-Hook-Token` (`server.js:1630`). Reliability phase-04 Step 9 already plans to update this memory.

Status: DONE_WITH_CONCERNS
Summary: 9 findings (1 Critical, 4 High, 4 Medium). Phase 6 multi-machine is the main risk: its key-storage design contradicts the HMAC protocol, machine namespacing covers only the coordinator id, remote PIDs and paths reach local sinks, and its listener design is self-contradictory.
Concerns/Blockers: Phase 6 should not start until Findings 1–4 and 7 are resolved in the plan text. Finding 9 needs an owner decision on whether pid-unknown resume extends to index-only sessions.
