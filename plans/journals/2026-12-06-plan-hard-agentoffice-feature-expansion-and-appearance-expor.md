---
title: "Plan --hard: AgentOffice feature expansion and appearance export"
date: 2026-12-06
summary: Six-feature plan researched and red-teamed (15 findings applied); appearance plan gained export/import
---

# Plan --hard: AgentOffice feature expansion and appearance export

## What happened
- Plan plans/261206-0436-office-feature-expansion (6 phases), written in --hard mode:
  - 2 research reports: Claude Code hooks; Codex CLI and ccusage.
  - 4 red-team reviewers produced 38 findings, merged into 15. The owner accepted all 15.
- Plan plans/261206-0428-office-appearance-customization gained phase 5 (export/import of the whole appearance as one JSON bundle). The floor uses colors and repeating patterns only.
- What the research found:
  - Claude Code has a per-session messaging socket (CLAUDE_CODE_MESSAGING_SOCKET). It can deliver chat to idle sessions. Reliability phase 4 now starts with a spike on it.
  - There is no CLAUDE_PID variable.
  - Codex has hooks close to Claude's, but honors continue:false only on non-tool events.

## Decision
- Keep the raw per-machine key, readable only by the user (two-way HMAC needs it).
- Multi-machine runs only over a tunnel (ssh -L or Tailscale). The tailnet listener serves only /event.
- Remote sessions get view, chat and soft stop. Kill and resume are guarded inside the functions.
- One sessionKey(provider, machine, id) function, built in phase 2. Local Claude keeps the id format claude:<id>.
- A session found only by the search index can be resumed only if its transcript has been unchanged for 10 minutes.
- Codex phase deferred: the owner does not use Codex yet.
- Dropped: budget alerts, sound, favicon badge (outside the request).

## Next steps
Implement the reliability plan first (phases 1 and 4), then feature phases 1, 2, 4, 3 and 6, with the appearance plan sequenced around the shared files.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
