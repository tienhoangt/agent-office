---
title: "Plan: AgentOffice reliability and skill-independent sources"
date: 2026-12-06
summary: "Reviewed lag, Gemini/agy detection, live-session chat and source connectors; wrote a 5-phase plan"
---

# Plan: AgentOffice reliability and skill-independent sources

## What happened
Read-only review of server.js, hooks/send-event.cjs and lib/sources.js. Nothing in the code was changed.
- Lag: transcripts are read synchronously inside the hook request (scanTranscript), and every event rebuilds the full snapshot for broadcast. Hooks run synchronously, so Claude waits on the server, up to the 3 s hook timeout.
- Gemini: the parser only matches `gemini|agy ... -p` when the CLI is the first word of a segment. A PowerShell `$x = gemini`, a positional prompt, stdin, npx, or `cmd /c` / `pwsh -c` wrappers are all missed. A standalone agy session has no signal at all.
- Chat: messages only reopen a closed session with `claude --resume`. A session that is still open is refused by design.
- Sources: API calls are already direct REST. Credentials, Google Chat OAuth (gchat.py auth), the whitelist and the state still come from the skill files under ~/.claude, and the generated prompts tell the agent to use the skills.

## Decision
- Chat to a live session goes through a hook inbox: delivered at the next PostToolUse (additionalContext) or Stop (decision:block). This needs HMAC auth in both directions, because the hook currently sends its raw token to whatever listens on port 4317.
- Gemini: fix the shell parser and add a watcher for standalone agy, after a spike on the presence/lock files.
- Sources: the office keeps its own credential store and its own Google Chat OAuth loopback flow with PKCE. Importing from the skills is a one-time action. Prompts no longer name any skill.
- The live office runs on another machine (D:\Project\git). Real measurements happen there.

## Next steps
The plan is in plans/261206-0414-office-reliability-and-independent-sources. Phase 1 (measure, then remove lag) goes first. Open questions: whether to use DPAPI for the credential store, and whether a message to an idle session may wait for its next turn.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
