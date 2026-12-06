# Codex CLI hooks/rollouts, ccusage project grouping, Gemini hooks

Date: 2026-12-06. Codex is not installed on this machine (no `~/.codex`), so the Codex fields below come from the official docs and the `openai/codex` source on `main`, not from local files. I ran ccusage 20.1.2 locally.

## Bottom line
- **Codex:** use hooks (`~/.codex/hooks.json`). They mirror Claude Code's hook model closely: the same event names, a stdin JSON with `session_id`/`transcript_path`/`cwd`/`hook_event_name`/`model`, and the same `decision:"block"` / `continue` / `hookSpecificOutput` output. Most of the Claude hook receiver can be reused. Keep `notify` only as a fallback.
- **Cost:** the unified top-level `ccusage` reports group by agent, not by project. Per-project daily cost is only available for Claude, through `ccusage claude daily --instances --json`. Codex usage comes from `ccusage codex daily|session --json`.

## A. OpenAI Codex CLI

### A1. Hooks (yes, on by default)
Source: official docs https://learn.chatgpt.com/docs/hooks (formerly developers.openai.com/codex/hooks, which now 308-redirects there) and the config reference.
- **Events:** `SessionStart`, `SessionEnd` (main thread only), `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `SubagentStart`, `SubagentStop`, `Stop`, `PreModelRequest`, `PostModelRequest`, `Interrupt`.
- **Locations:** user `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`), trusted project `.codex/hooks.json`, and system `%ProgramData%\OpenAI\Codex\hooks.json` on Windows or `/etc/codex/hooks.json` elsewhere. Hooks can also be defined inline under `[hooks]` in `config.toml`, using `[[hooks.PreToolUse]]` and then `[[hooks.PreToolUse.hooks]]`.
- **Shape:** the same as Claude's: `{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"..."}]}]}}`. Handlers can be `command` or `mcp_tool`. Handlers also accept `async`, `additionalContextLimit` and `commandWindows`.
- **Feature flag:** `[features] hooks = false` turns hooks off. `codex_hooks` is a deprecated alias.
- **Trust gotcha:** hooks that are not managed must be approved with `/hooks` before they run. The dashboard installer cannot make them active silently.
- **Stdin fields:** every hook gets `session_id`, `transcript_path`, `cwd`, `hook_event_name` and `model`. Some events add `permission_mode`, and turn-scoped events add `turn_id`.

### A2. `notify`
Sources: config reference https://learn.chatgpt.com/docs/config-file/config-reference and advanced config https://learn.chatgpt.com/docs/config-file/config-advanced.
- **Config:** `notify = ["python3", "/path/to/notify.py"]` (`array<string>`) in `~/.codex/config.toml`.
- **Invocation:** Codex runs the program with the JSON payload as one extra argv argument, not on stdin.
- **Events:** the only event today is `type: "agent-turn-complete"`.
- **Payload fields** (kebab-case): `type`, `thread-id`, `turn-id`, `cwd`, `input-messages`, `last-assistant-message`.
- **Limits:** it carries no model and no tokens. It is fire-and-forget, so it can neither block nor inject anything.

### A3. Session rollout files
- **Directory:** `$CODEX_HOME/sessions/` (constant `SESSIONS_SUBDIR = "sessions"`), with archived sessions in `archived_sessions/`. Source: `codex-rs/rollout/src/lib.rs` on `main`.
- **Filenames:** the dated layout `sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl` comes from community knowledge and the ccusage codex parser. I did not find it stated in the official docs. **Unverified.**
- **Prompt history:** this is a separate file, `$CODEX_HOME/history.jsonl`, controlled by `history.persistence` (official docs).
- **Record fields:** these come from Rust structs in `codex-rs/protocol/src/protocol.rs`, which use serde snake_case:
  - `SessionMeta` has `id` (thread id), `session_id`, `timestamp`, `cwd`, `originator`, `cli_version`, `source`, `model_provider`, `model`, `effort` and `parent_thread_id`. A `git` field is added on the session-meta line.
  - `TurnContextItem` has `turn_id` and `cwd`, plus model and policy fields.
  - `TokenCountEvent` has `{ info: TokenUsageInfo|null, rate_limits }`.
  - `TokenUsageInfo` has `{ total_token_usage, last_token_usage, model_context_window }`.
  - `TokenUsage` has `{ input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens, reasoning_output_tokens, total_tokens }`.
- **Line envelope (unverified):** each line is expected to be `{"timestamp", "type": "session_meta"|"turn_context"|"response_item"|"event_msg"|"compacted", "payload": {...}}`, with tokens in `event_msg` lines whose `payload.type == "token_count"`. I could not extract the `RolloutLine`/`RolloutItem` enum from source in this pass. **Unverified; confirm against a real rollout file.** Note that `total_token_usage` is cumulative, so use the last value or the `last_token_usage` deltas, not a sum of totals.

### A4. Can a hook inject a message or stop the turn? Yes.
Source: official hooks docs.
- **Common output fields:** on `SessionStart`, `UserPromptSubmit`, `Stop`, `SubagentStop`, `Pre/PostCompact`, a hook can return `continue:false`, `stopReason` and `systemMessage` (shown as a warning). `suppressOutput` is parsed but not implemented.
- **Blocking:** `decision:"block"` + `reason` blocks a prompt or tool call. On `Stop`, `reason` becomes the next prompt, so the turn continues instead of ending.
- **Injecting context:** `hookSpecificOutput.additionalContext` adds developer context.
- **Tool permissions:** `PreToolUse` uses `permissionDecision: "allow"|"deny"` with `permissionDecisionReason` and `updatedInput`. `PermissionRequest` uses `decision.behavior`.
- **Exit code 2:** blocks, with stderr as the reason.

## B. ccusage (verified locally, v20.1.2)

### B1. Per-project daily cost
- **Claude, per project per day:** `ccusage claude daily --instances --json [--since YYYYMMDD] [-z Asia/Bangkok]`.
  - Output: `{"projects": {"N--claude-office": [ {date, project, inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens, totalCost, modelsUsed[], modelBreakdowns[{modelName, cost, inputTokens, outputTokens, cacheCreationTokens, cacheCreation1hTokens, cacheReadTokens}]} ] } }`.
  - Project keys are Claude's encoded directory names (`N--claude-office`), not real paths. `--project-aliases a=Name` relabels them, and `-p/--project <name>` filters to one.
- **Claude, per session:** `ccusage claude session --json` returns `{"sessions":[{sessionId, projectPath, firstActivity, lastActivity, totalCost, ...}]}`. `projectPath` is the same encoded name.
- **Unified commands:** `ccusage daily|session --json` cover all agents.
  - Rows are `{agent, period, totalCost, ..., metadata}`, and `--by-agent` adds an `agents[]` breakdown.
  - These commands have no `--instances` flag. `-p` only filters Claude.
  - There is no cross-agent per-project cost.

### B2. Codex support: yes, built in
- In v20 it is a subcommand of the main package: `ccusage codex daily|weekly|monthly|session|statusline`.
- The unified report also already detects Codex alongside about 20 other agents (gemini, opencode, copilot, and others).
- The older standalone `@ccusage/codex` package existed. Its README URL in the repo now returns 404, which suggests it was merged into the main CLI. **Unconfirmed.**
- Codex rows have no project dimension in ccusage. For per-project Codex cost, group the rollout `session_meta.cwd` yourself.

## C. Gemini CLI hooks: exist
Source: https://geminicli.com/docs/hooks/
- **Config:** `settings.json` `"hooks"`, merged in this order of precedence: project, user, system, then extensions. Structure is `{"BeforeTool":[{"matcher":"write_file|replace","hooks":[{"name","type":"command","command","timeout"}]}]}`. Only `command` is supported, and the default timeout is 60000 ms.
- **Events:** `SessionStart`, `SessionEnd`, `BeforeAgent`, `AfterAgent`, `BeforeModel`, `AfterModel`, `BeforeToolSelection`, `BeforeTool`, `AfterTool`, `PreCompress`, `Notification`.
- **Output and blocking:** exit 0 with JSON stdout (for example `{"decision":"deny"}`), or exit 2 to block with stderr as the reason. Non-JSON stdout means the action is allowed.
- **Integration impact:** the event names differ from Claude/Codex, so a mapping layer is needed (`BeforeTool` = PreToolUse, `AfterAgent` is about the same as Stop).

## Recommendation (ranked)
1. **Codex hooks** to `hooks.json`, reusing the Claude hook receiver and adding an `agent` field. This gives live events and the same payload.
2. **Rollout tailing** of `~/.codex/sessions/**/*.jsonl` for tokens, model and cwd. This works without approving hooks and gives per-project Codex grouping.
3. **`notify`**, only if hooks are disabled. It covers just turn completion and has no tokens.
4. **Cost data:**
   - Claude per project: `ccusage claude daily --instances --json`.
   - Codex totals: `ccusage codex daily --json`.
   - Run `ccusage` through `npx` or a pinned dependency. The CLI surface changed between v16 and v20, so pin the version.

## Unresolved questions
- The exact rollout line envelope and the dated directory layout need checking against a real `~/.codex/sessions` file, since Codex is not installed here.
- The JSON field names of `ccusage codex --json` were not sampled because there is no local Codex data. Check them before parsing.
- Whether the `/hooks` trust approval can be pre-seeded for a dashboard installer (for example through managed `requirements.toml`) is unknown.
- Gemini hook stdin payload fields were not researched in detail.

Status: DONE_WITH_CONCERNS
Summary: Codex has Claude-compatible hooks and `notify` (both documented), and ccusage v20 includes Codex but gives per-project cost only for Claude, via `--instances`. The rollout JSONL envelope and directory layout are partly unverified because Codex is not installed locally.
