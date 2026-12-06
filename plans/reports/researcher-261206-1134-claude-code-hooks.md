# Claude Code hook contracts (verified 2026-12-06)

Sources: https://code.claude.com/docs/en/hooks (HK), https://code.claude.com/docs/en/cross-session-messaging (XS), https://code.claude.com/docs/en/channels (CH, search result only), https://code.claude.com/docs/en/remote-control (RC, search result only). All official docs; quotes below are verbatim from HK and XS.

## 1. Notification + PermissionRequest
- Input (HK): "Notification hooks receive `message` with the notification text, an optional `title`, and `notification_type` indicating which type fired." Plus common fields `session_id`, `transcript_path`, `cwd`, `hook_event_name` (also `prompt_id`, `permission_mode`, `effort`, `scratchpad_dir`; `agent_id`/`agent_type` in agent contexts).
- `notification_type` values (matcher table): `permission_prompt`, `idle_prompt`, `auth_success`, `auth_storage_failure`, `elicitation_dialog`, `elicitation_url_dialog`, `elicitation_complete`, `elicitation_response`, `agent_needs_input`, `agent_completed`, `quota_auto_resume_fired`, `quota_auto_resume_stale`, `quota_auto_resume_disabled`, `plugin_notification`.
- Timing caveats: `permission_prompt` fires after the prompt "has waited about six seconds"; `idle_prompt` "about 60 seconds" after Claude finishes, only if no typing and no background agent running. So Notification is a lagging signal, not a real-time permission event.
- "Notification hooks can't block or modify notifications." Exit code/stderr ignored.
- Separate `PermissionRequest` event exists. Input: "`tool_name` and `tool_input` fields like PreToolUse hooks, but without `tool_use_id`", plus `mcp_server` for MCP tools and optional `permission_suggestions` array. Output: `hookSpecificOutput.decision.behavior` = `"allow"`/`"deny"`, with `updatedInput`, `updatedPermissions` (allow only), `message`, `interrupt` (deny only). Exit 2 is NOT a decision here. Fires immediately (no 6 s delay stated), so it is the better trigger for a "waiting for approval" dashboard state.

## 2. `async: true`
- "This field is only available on `type: "command"` hooks." No event restriction stated; usable on any event's command hook.
- "Async hooks can't block or control Claude's behavior: response fields like `decision`, `permissionDecision`, and `continue` have no effect."
- Output: "After the background process exits, Claude Code delivers the `additionalContext` and `systemMessage` fields ... to Claude on the next conversation turn ... neither field is shown to you." If idle, waits for next user interaction. `timeout` is not enforced on async hooks. Each execution is a separate background process.
- Variant `asyncRewake: true`: background, and exit code 2 "wakes Claude immediately even when the session is idle", showing stderr (or stdout) as a system reminder.
- Implication for send-event.cjs: a fire-and-forget telemetry hook should use `async: true` and print nothing.

## 3. Stop
- Input: common fields + `stop_hook_active`, `last_assistant_message`, `background_tasks`, `session_crons`. "The `stop_hook_active` field is `true` when Claude Code is already continuing as a result of a stop hook. Check this value ... to avoid blocking on a condition that will never resolve."
- Output: `decision`: "`"block"` prevents Claude from stopping. Omit to allow Claude to stop"; `reason`: "Required when `decision` is `"block"`. Tells Claude why it should continue". Exit code 2 also continues. `hookSpecificOutput.additionalContext` also accepted "for non-error feedback that continues the conversation".
- `background_tasks`/`session_crons` let a dashboard distinguish "done" from "paused waiting on background work".

## 4. PostToolUse `additionalContext`
- Confirmed: `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"..."}}`. Multiple hooks' values are all delivered.
- Limit: "`additionalContext`, `systemMessage`, and `initialUserMessage` strings, and its plain stdout, are capped at 10,000 characters." Overflow is saved to a file; Claude gets the path plus a 2,000-char preview. "The 10,000-character cap has no setting or environment variable to raise it."

## 5. Host / PID identifiers
- No. Common input has no machine/host/PID field, and the hooks env-var list has no `CLAUDE_PID`. Documented env vars: `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_ENV_FILE` (SessionStart/Setup/CwdChanged/FileChanged only), `CLAUDE_CODE_REMOTE`, `CLAUDE_CODE_BRIDGE_SESSION_ID` (v2.1.199+), `CLAUDE_EFFORT`, plus (XS) `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN`.
- Workaround: use `os.hostname()` and `process.ppid` inside the hook script. `process.ppid` is not a documented contract and may be a shell wrapper, so treat it as a best-effort value. `session_id` is the stable key.

## 6. External process -> running interactive session: YES (local, documented)
- Cross-session inbox (XS): each session binds a Unix socket / Windows named pipe, "where other sessions on the machine deliver messages". Docs say to read that section "when you want a script or hook to post into a session". Path exported to hooks as `CLAUDE_CODE_MESSAGING_SOCKET` ("before any hook runs, including `SessionStart`") and shown in `/status` "Peer address". Token: `CLAUDE_CODE_MESSAGING_TOKEN`; first line `{"type":"auth","token":"<token>"}`, which is **required on native Windows**. A connection must send a complete line within 30 s.
- Delivery: during an active turn the message is read between tool calls; if idle, "Claude Code starts a new turn with the message". It arrives as plain text, can't approve permission prompts, and slash commands are not executed.
- Gating: governed by `crossSessionInbound` (`accept`/`hold`/`refuse`). With no value set, a prompting-mode receiver delivers; a bypass-mode receiver holds the message for approval unless it is verified own-child. Requires v2.1.234+ on native Windows. Bare mode binds no socket.
- Other official routes: **Channels** (an MCP server named in `--channels` at startup pushes events into the session; needs claude.ai or Console auth); `claude -p "msg" --cloud <id>` (cloud sessions only); **Remote Control** (drive from other devices, not a local API).
- Fit for claude-office: a SessionStart hook can report socket + token to the dashboard, and the dashboard can later post into the session. This is the simplest route. Channels are the cleaner alternative if you want an explicit, opt-in event channel.

## Unresolved
- XS documents the auth line but not the message line schema that follows it. Before building on it, test or inspect an actual peer message.
- XS does not say whether a non-child process presenting the token counts as "own child" on Windows. Wording suggests token possession is the only check there; verify empirically.
- I did not read the CH and RC pages in full; their details here come from search summaries.

Status: DONE_WITH_CONCERNS
Summary: All six questions answered from official docs. Q6 is yes, via the documented per-session inbox socket (`CLAUDE_CODE_MESSAGING_SOCKET`/`TOKEN`) or Channels, but the socket message schema is undocumented.
