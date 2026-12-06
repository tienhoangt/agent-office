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

// Characters a shell may still act on inside double quotes (bash: $ and `; cmd.exe: % & ^ and the
// rest), plus control characters. A repo or node path holding one is refused, never escaped.
const UNSAFE_PATH = /[$`"'%;&|<>()^!\u0000-\u001f\u007f]/;

// The hook command of a repo: the absolute node.exe running this process and the repo's hook
// script, both quoted, with forward slashes. Never a bare `node`: hooks run through a shell whose
// cwd is the project being worked on, where a planted node.cmd could take its place.
// Throws (code UNSAFE_PATH) when either path holds a character a shell would interpret.
function hookCommand(repoDir, execPath = process.execPath) {
  const path = require('path');
  for (const p of [repoDir, execPath]) {
    if (typeof p !== 'string' || !p || UNSAFE_PATH.test(p)) {
      throw Object.assign(new Error(`unsafe path for a hook command: ${JSON.stringify(String(p))}`), { code: 'UNSAFE_PATH' });
    }
  }
  const hook = path.join(path.resolve(repoDir), 'hooks', 'send-event.cjs').replace(/\\/g, '/');
  return `"${execPath.replace(/\\/g, '/')}" "${hook}"`;
}

// A settings entry belongs to the office only when its command is exactly hookCommand(repoDir), or
// exactly a command the office installed before (data/installed-hooks.json: [{file, event, command}]).
// No substring match: another tool's send-event.cjs, or "node evil.js # hooks/send-event.cjs", is
// not ours and is never changed or removed.
function isOfficeHookCommand(cmd, repoDir, installedRecord, execPath = process.execPath) {
  if (typeof cmd !== 'string' || !cmd) return false;
  try { if (cmd === hookCommand(repoDir, execPath)) return true; } catch { /* unsafe repo path: records only */ }
  return Array.isArray(installedRecord) && installedRecord.some(r => r && typeof r.command === 'string' && r.command === cmd);
}

module.exports = { HOOK_EVENTS, ASYNC_EVENTS, claudeHooksConfig, hookCommand, isOfficeHookCommand, UNSAFE_PATH };

// node lib/hook-manifest.js [command] prints the settings block, ready to merge into
// ~/.claude/settings.json (see docs/hooks-setup.md; `npm run setup -- install-hooks` does it for you).
if (require.main === module) {
  const command = process.argv[2] || hookCommand(require('path').join(__dirname, '..'));
  console.log(JSON.stringify({ hooks: claudeHooksConfig(command) }, null, 2));
}
