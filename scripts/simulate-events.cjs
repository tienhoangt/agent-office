// Plays fake Claude Code sessions through hooks/send-event.cjs so the office can be checked
// without running Claude. Six sessions: the first five get a department, the sixth's
// subagents go to the hall. Usage: npm run demo
// `node scripts/simulate-events.cjs attention` plays the attention flags instead: a session waiting
// for a permission (with the ~6 s reminder), one asking a question, one idle, and a failing tool.
// The hook signs its requests with ~/.claude/.office-hook-token, which the server writes on start;
// CLAUDE_OFFICE_URL points it at another port (e.g. a test server).
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = path.join(__dirname, '..', 'hooks', 'send-event.cjs');
const TOKEN_FILE = path.join(os.homedir(), '.claude', '.office-hook-token');
const SESSIONS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function send(session, payload) {
  const body = JSON.stringify({ session_id: `demo-${session}`, cwd: `D:/demo/${session}`, ...payload });
  // No PID lookup: the demo runs from someone's terminal and must never get a real claude PID.
  // No launch marker either: demo sessions must never bind to a task.
  spawnSync(process.execPath, [HOOK], {
    input: body, env: { ...process.env, CLAUDE_OFFICE_NO_PID: '1', CLAUDE_OFFICE_MARKER: '' },
  });
}

// Each step waits a little so the page shows every state (and its browser notification).
async function attentionDemo() {
  const push = { tool_name: 'Bash', tool_input: { command: 'git push origin main' } };
  send('Alpha', { hook_event_name: 'UserPromptSubmit', prompt: 'Push the release' });
  send('Bravo', { hook_event_name: 'UserPromptSubmit', prompt: 'Plan the migration' });
  send('Charlie', { hook_event_name: 'UserPromptSubmit', prompt: 'Build it' });
  await sleep(1500);
  send('Alpha', { hook_event_name: 'PreToolUse', tool_use_id: 'alpha-push', ...push });
  send('Alpha', { hook_event_name: 'PermissionRequest', ...push, permission_suggestions: [] });
  send('Bravo', { hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Which database should the migration target?' });
  send('Charlie', { hook_event_name: 'PreToolUse', tool_use_id: 'charlie-build', tool_name: 'Bash', tool_input: { command: 'npm run build' } });
  send('Charlie', { hook_event_name: 'PostToolUseFailure', tool_use_id: 'charlie-build', tool_name: 'Bash', tool_input: { command: 'npm run build' } });
  await sleep(6000);
  send('Alpha', { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  await sleep(6000);
  send('Alpha', { hook_event_name: 'PostToolUse', tool_use_id: 'alpha-push', ...push });
  send('Bravo', { hook_event_name: 'UserPromptSubmit', prompt: 'Postgres' });
  await sleep(1500);
  for (const s of ['Alpha', 'Bravo', 'Charlie']) send(s, { hook_event_name: 'Stop' });
  await sleep(1500);
  send('Delta', { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  console.log('attention demo done');
}

(async () => {
  if (!fs.existsSync(TOKEN_FILE)) {
    console.error(`No hook token at ${TOKEN_FILE}: start the server once first (it creates the file).`);
    process.exit(1);
  }
  if (process.argv[2] === 'attention') return attentionDemo();
  for (const s of SESSIONS) send(s, { hook_event_name: 'UserPromptSubmit', prompt: `Task for ${s}` });
  await sleep(1500);

  for (const s of SESSIONS) {
    for (const [i, type] of ['Explore', 'tester'].entries()) {
      send(s, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `${s}-t${i}`,
        tool_input: { subagent_type: type, description: `${type} job for ${s}`, model: 'sonnet' } });
      send(s, { hook_event_name: 'SubagentStart', agent_id: `${s}-a${i}`, agent_type: type });
    }
  }
  await sleep(2500);

  const tools = [
    ['Grep', { pattern: 'handleEvent' }], ['Bash', { command: 'npm test' }],
    ['Edit', { file_path: 'D:/x/app.js' }], ['WebSearch', { query: 'hook docs' }],
  ];
  for (let round = 0; round < 4; round++) {
    for (const s of SESSIONS) for (const i of [0, 1]) {
      const [tool, input] = tools[(round + i) % tools.length];
      send(s, { hook_event_name: 'PreToolUse', agent_id: `${s}-a${i}`, agent_type: i ? 'tester' : 'Explore',
        tool_name: tool, tool_input: input });
    }
    await sleep(2500);
  }

  for (const s of SESSIONS) for (const i of [0, 1]) {
    send(s, { hook_event_name: 'SubagentStop', agent_id: `${s}-a${i}` });
    send(s, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: `${s}-t${i}` });
  }
  await sleep(1500);
  for (const s of SESSIONS) send(s, { hook_event_name: 'Stop' });
  console.log('demo done');
})();
