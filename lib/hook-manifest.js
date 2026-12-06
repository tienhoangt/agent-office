// The one list of hook events the office needs, per provider: which events, and which ones run
// async. Setup tools and docs read it from here instead of keeping their own copy.
//
// Async hooks cannot steer Claude (no soft stop), may arrive late, and are killed when a
// `claude -p` run tears down. SessionStart is async: it walks the process tree to find the
// claude.exe pid (~1 s, hooks/send-event.cjs) and Claude must not wait for that.
// The others stay synchronous: handleEvent depends on their order (a prompt sets "working" and
// clears a stop request; SubagentStart binds the pending subagent and can carry a soft stop), and
// SessionEnd must arrive even from a headless run, or the session would hold a seat for 30 min.
// PreToolUse, PostToolUse, PostToolUseFailure and Stop must stay synchronous as well: Claude Code
// only acts on the output of a synchronous hook, and these carry the soft stop and the messages
// from the page (additionalContext at a tool boundary, decision "block" at Stop).
// PermissionRequest and Notification are async too: they only report (the office never answers
// allow/deny, and an async hook's output is ignored), and the permission prompt must not wait for
// the office. They may arrive after the PostToolUse of their own call: the server orders them
// against the events of their own agent and drops a report older than the agent's newest event.
// The server ignores an async event that is older than a newer event of the same session.
'use strict';

const HOOK_EVENTS = {
  claude: [
    { event: 'SessionStart', async: true },
    { event: 'UserPromptSubmit', async: false },
    { event: 'PreToolUse', async: false },
    { event: 'PostToolUse', async: false },
    { event: 'PostToolUseFailure', async: false },
    { event: 'SubagentStart', async: false },
    { event: 'SubagentStop', async: false },
    { event: 'Stop', async: false },
    { event: 'SessionEnd', async: false },
    { event: 'PermissionRequest', async: true },
    { event: 'Notification', async: true },
  ],
};

// Events that may arrive out of order (registered async), per provider.
const ASYNC_EVENTS = new Set(HOOK_EVENTS.claude.filter(e => e.async).map(e => e.event));

// The "hooks" object of a Claude Code settings file that runs `command` for every office event.
function claudeHooksConfig(command) {
  const hooks = {};
  for (const { event, async } of HOOK_EVENTS.claude) {
    const entry = { type: 'command', command };
    if (async) entry.async = true;
    hooks[event] = [{ hooks: [entry] }];
  }
  return hooks;
}

module.exports = { HOOK_EVENTS, ASYNC_EVENTS, claudeHooksConfig };

// node lib/hook-manifest.js [command] prints the settings block, ready to merge into
// ~/.claude/settings.json (see docs/hooks-setup.md).
if (require.main === module) {
  const path = require('path');
  const hook = path.join(__dirname, '..', 'hooks', 'send-event.cjs').replace(/\\/g, '/');
  const command = process.argv[2] || `"${process.execPath.replace(/\\/g, '/')}" "${hook}"`;
  console.log(JSON.stringify({ hooks: claudeHooksConfig(command) }, null, 2));
}
