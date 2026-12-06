---
name: agentoffice-threat-model
description: Threat model and accepted design decisions for reviewing AgentOffice (claude-office local Node server)
metadata:
  type: project
---

AgentOffice binds 127.0.0.1:4317. Threat model (owner decision 2026-12-06): a **single-user machine**. Fix anything reachable from a browser or from external content: XSS, Jira/Chat/webhook text, imported files, drive-by requests to 127.0.0.1. Defences against other OS users on the same machine only when cheap; any local process can read the page token via `GET /` (accepted risk).

Hook channel (since 2026-12-06): `/event`, `/event/socket`, `/event/ack` need a request signed with the hook token (`lib/hook-auth.js`: HMAC over "req\nts\nnonce\nsha256(body)", ts within 30 s, ts not before server start, nonce single-use for 60 s). The raw hook token never travels. The server signs every answer ("res\nnonce\nsha256(body)"); the hook prints output only with a valid reply signature, only three whitelisted shapes (soft stop; Stop decision:block; PostToolUse additionalContext), with the event name from its own stdin. Hook/server version skew is loud (hook exit 1 + stderr line, server logs once), never a raw-token fallback.

Chat to an open session (owner decision 2026-12-06, replaces "resume only when idle/closed"): messages go into the live session through Claude Code's own inbox socket when the SessionStart hook reported it, else through an in-RAM inbox drained by PostToolUse/Stop hooks (queued -> issued -> delivered only on the hook's signed ack or transcript/prompt evidence; at-least-once with "#id"). The messaging token and pipe path leave the hook only after the server proved itself with a signed answer, live only in the server's `messagingSockets` Map (never on the agent object, snapshot, disk or logs), and only `\\.\pipe\[LOCAL\]<name>` is ever connected (no UNC: NTLM leak). /session/message to a live session still requires `underAllowedRoot`, 6 messages/minute/session, a page-log line per message, and `provider === 'claude'`. A closed session or dead claude pid still reopens with `--resume`.

Launching claude: only an .exe ever receives the prompt. An npm `claude.cmd` is resolved to the package's `bin\claude.exe` or to node.exe + `cli.js` (`lib/claude-launch.js`); a .cmd/.bat is never run (BatBadBut). The cmd.exe line holds only the fixed title and the base64 PowerShell script; the prompt is read from a temp file inside the script.

Jira/GitLab/GChat credentials: see the sources plan (independent of Claude skills); they must never reach page/state/logs/data. "Điều phối & chạy" opens a new claude session.

**Why:** These were set by the user and must not be proposed for reversal; review should focus on browser drive-by (simple GETs still reach the server), external content in prompts, and anything that would let a non-office listener on 4317 steer Claude or learn a secret.

**How to apply:** Do not flag the accepted page-token-via-GET risk or the at-least-once duplicate risk. Do flag any path where the hook prints output without a verified reply signature, any secret (hook token, messaging token, pipe path, message text) reaching the snapshot/logs/disk, any pipe connect without `isLocalPipe`, and any route by which prompt text reaches a cmd.exe-parsed command line. Live server is on 4317; use 4394 for runtime checks.
