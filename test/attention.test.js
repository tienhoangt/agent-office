'use strict';
// Attention flags: the rules (lib/attention.js), the page's notification logic (public/attention.js)
// and a real server on the test port fed with signed hook events, plus the real hook script for a
// PermissionRequest.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const vm = require('vm');
const { spawn, spawnSync } = require('child_process');
const { signedHeaders } = require('../lib/hook-auth');
const { notificationKind, endsAttention } = require('../lib/attention');
const { HOOK_EVENTS, ASYNC_EVENTS, claudeHooksConfig } = require('../lib/hook-manifest');

const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394;
const ROOT = path.join(__dirname, '..');
const ERROR_MS = 400;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-attn-'));
const env = {
  ...process.env,
  PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
  CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
  CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
  CLAUDE_OFFICE_ROOTS: tmp,
  CLAUDE_OFFICE_ERROR_ATTENTION_MS: String(ERROR_MS),
};
let server;
let hookToken;
let pageToken;

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
}

function request(method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname,
      headers: { Host: `127.0.0.1:${PORT}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const hook = (payload, t0) => request('POST', '/event', {
  headers: { ...signedHeaders(hookToken, JSON.stringify(payload)).headers, ...(t0 ? { 'X-Office-Hook-T0': String(t0) } : {}) },
  body: payload,
});
const stateText = async () => (await request('GET', '/state')).text;
const agent = async id => JSON.parse(await stateText()).agents.find(a => a.id === id);
const attentionOf = async id => ((await agent(id)) || {}).attention || null;
const attentionApi = id => request('GET', `/session/attention?id=${encodeURIComponent(id)}`, { headers: { 'x-office-token': pageToken } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const bash = (session, command, extra = {}) => ({ session_id: session, tool_name: 'Bash', tool_input: { command }, ...extra });

test.before(async () => {
  server = await startServer();
  hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
  pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
});

test.after(() => {
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------- rules ----------
test('notification types map to attention kinds', () => {
  assert.strictEqual(notificationKind('permission_prompt'), 'permission');
  assert.strictEqual(notificationKind('elicitation_dialog'), 'question');
  assert.strictEqual(notificationKind('elicitation_url_dialog'), 'question');
  assert.strictEqual(notificationKind('agent_needs_input'), 'question');
  assert.strictEqual(notificationKind('idle_prompt'), 'idle');
  assert.strictEqual(notificationKind('quota_auto_resume_fired'), 'quota');
  assert.strictEqual(notificationKind('quota_auto_resume_stale'), 'quota');
  for (const other of ['auth_success', 'agent_completed', 'elicitation_complete', 'plugin_notification', undefined, 'toString']) {
    assert.strictEqual(notificationKind(other), null, String(other));
  }
});

test('a permission flag survives the PreToolUse of its own call and reports, not other events', () => {
  const att = { kind: 'permission' };
  assert.strictEqual(endsAttention(att, 'PreToolUse', { sameCall: true }), false);
  assert.strictEqual(endsAttention(att, 'PreToolUse', { sameCall: false }), true);
  assert.strictEqual(endsAttention(att, 'PermissionRequest'), false);
  assert.strictEqual(endsAttention(att, 'Notification', { notificationType: 'permission_prompt' }), false);
  for (const ev of ['PostToolUse', 'PostToolUseFailure', 'Stop', 'UserPromptSubmit', 'SubagentStop', 'SessionEnd']) {
    assert.strictEqual(endsAttention(att, ev), true, ev);
  }
  assert.strictEqual(endsAttention({ kind: 'question' }, 'Notification', { notificationType: 'elicitation_complete' }), true);
  assert.strictEqual(endsAttention(null, 'PostToolUse'), false);
});

test('PermissionRequest and Notification are registered as async hooks', () => {
  const events = HOOK_EVENTS.claude.map(e => e.event);
  for (const ev of ['PermissionRequest', 'Notification']) {
    assert.ok(events.includes(ev), ev);
    assert.ok(ASYNC_EVENTS.has(ev), `${ev} is async`);
    assert.strictEqual(claudeHooksConfig('x')[ev][0].hooks[0].async, true);
  }
  assert.ok(!ASYNC_EVENTS.has('PreToolUse') && !ASYNC_EVENTS.has('Stop'), 'events that steer Claude stay synchronous');
});

// ---------- page logic (public/attention.js) ----------
// Values from the sandbox have its own Array prototype: compare plain copies.
const plain = v => JSON.parse(JSON.stringify(v));
function pageAttention() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', 'attention.js'), 'utf8'), ctx);
  return vm.runInContext('({ attentionNotices, attentionCount, attentionTitle, attentionMaybeApproved })', ctx);
}

test('the page notifies once per new flag, never on load, and at most once per session in 30 s', () => {
  const { attentionNotices } = pageAttention();
  const last = new Map();
  const coord = (extra = {}) => ({ id: 'claude:s1', kind: 'claude', sessionId: 's1', status: 'working', updatedAt: 1, ...extra });
  const perm = { attention: { kind: 'permission', since: 100 } };

  let r = attentionNotices([coord(perm)], null, last, 0);
  assert.deepStrictEqual(plain(r.notices), [], 'what is already flagged when the page opens is not notified');
  r = attentionNotices([coord()], r.next, last, 1000);
  r = attentionNotices([coord(perm)], r.next, last, 2000);
  assert.deepStrictEqual(plain(r.notices.map(n => [n.kind, n.tag])), [['permission', 'claude:s1:permission:100']]);
  // Same flag in the next snapshot (e.g. the 6 s permission_prompt kept it): nothing new.
  r = attentionNotices([coord(perm)], r.next, last, 3000);
  assert.deepStrictEqual(plain(r.notices), []);
  // A new flag of the same session within 30 s is held back; after that it goes out.
  const sub = { id: 'sub:x', kind: 'subagent', sessionId: 's1', status: 'done', attention: { kind: 'error', since: 200 } };
  r = attentionNotices([coord(perm), sub], r.next, last, 4000);
  assert.deepStrictEqual(plain(r.notices), []);
  r = attentionNotices([coord({ status: 'done', updatedAt: 500 })], r.next, last, 40000);
  assert.deepStrictEqual(plain(r.notices.map(n => [n.kind, n.tag])), [['done', 'claude:s1:done:500']]);
  // Idle and quota flags only show; they do not notify.
  const other = { id: 'claude:s2', kind: 'claude', sessionId: 's2', status: 'idle', attention: { kind: 'idle', since: 5 } };
  r = attentionNotices([other], new Map(), last, 50000);
  assert.deepStrictEqual(plain(r.notices), []);
});

test('the tab title counts sessions that need attention; permission turns into "approved?" after 10 s', () => {
  const { attentionCount, attentionTitle, attentionMaybeApproved } = pageAttention();
  const agents = [
    { id: 'claude:a', sessionId: 'a', attention: { kind: 'permission', since: 0 } },
    { id: 'sub:a1', sessionId: 'a', attention: { kind: 'question', since: 0 } },
    { id: 'claude:b', sessionId: 'b', attention: { kind: 'idle', since: 0 } },
    { id: 'claude:c', sessionId: 'c', attention: null },
  ];
  assert.strictEqual(attentionCount(agents), 2);
  assert.strictEqual(attentionTitle(2, 'AgentOffice'), '(2) AgentOffice');
  assert.strictEqual(attentionTitle(0, 'AgentOffice'), 'AgentOffice');
  assert.strictEqual(attentionMaybeApproved({ kind: 'permission', since: 0 }, 9000), false);
  assert.strictEqual(attentionMaybeApproved({ kind: 'permission', since: 0 }, 11000), true);
  assert.strictEqual(attentionMaybeApproved({ kind: 'question', since: 0 }, 60000), false);
});

// ---------- server ----------
test('PermissionRequest flags the coordinator; the PreToolUse of the same call keeps it, PostToolUse ends it', async () => {
  const s = 'attn-a';
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'push' }, t);
  await hook({ hook_event_name: 'PreToolUse', ...bash(s, 'git push origin main', { tool_use_id: 'tu1' }) }, t + 10);
  await hook({ hook_event_name: 'PermissionRequest', ...bash(s, 'git push origin main') }, t + 20);
  const att = await attentionOf(`claude:${s}`);
  assert.strictEqual(att.kind, 'permission');
  assert.ok(att.since > 0);
  assert.strictEqual(att.detailKey, 'AgentOffice.Activity.ToolCommand');
  assert.deepStrictEqual(att.detailArgs, { tool: 'Bash', detail: 'git push origin main' });
  // A PreToolUse of the same call handled after the report (parallel hooks) does not end it.
  await hook({ hook_event_name: 'PreToolUse', ...bash(s, 'git push origin main', { tool_use_id: 'tu1' }) }, t + 30);
  assert.strictEqual((await attentionOf(`claude:${s}`)).kind, 'permission');
  await hook({ hook_event_name: 'PostToolUse', ...bash(s, 'git push origin main', { tool_use_id: 'tu1' }) }, t + 40);
  assert.strictEqual(await attentionOf(`claude:${s}`), null);
});

test('Stop and the PreToolUse of another call end a permission flag', async () => {
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'attn-b', prompt: 'x' }, t);
  await hook({ hook_event_name: 'PermissionRequest', ...bash('attn-b', 'rm -rf build') }, t + 10);
  await hook({ hook_event_name: 'Stop', session_id: 'attn-b' }, t + 20);
  assert.strictEqual(await attentionOf('claude:attn-b'), null);

  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'attn-c', prompt: 'x' }, t);
  await hook({ hook_event_name: 'PermissionRequest', ...bash('attn-c', 'npm publish') }, t + 10);
  await hook({ hook_event_name: 'PreToolUse', session_id: 'attn-c', tool_name: 'Read', tool_input: { file_path: 'C:/x/a.js' } }, t + 20);
  assert.strictEqual(await attentionOf('claude:attn-c'), null);
});

test('a subagent permission goes to the subagent; a newer event of another agent does not drop it', async () => {
  const s = 'attn-d';
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'x' }, t);
  await hook({ hook_event_name: 'PreToolUse', session_id: s, agent_id: 'subd1', agent_type: 'tester', tool_name: 'Bash',
    tool_input: { command: 'npm test' } }, t + 10);
  // The coordinator moved on (newer event) before the subagent's async report arrived.
  await hook({ hook_event_name: 'PreToolUse', session_id: s, tool_name: 'Grep', tool_input: { pattern: 'x' } }, t + 50);
  await hook({ hook_event_name: 'PermissionRequest', session_id: s, agent_id: 'subd1', agent_type: 'tester', tool_name: 'Bash',
    tool_input: { command: 'npm test' } }, t + 20);
  const sub = JSON.parse(await stateText()).agents.find(a => a.agentId === 'subd1');
  assert.strictEqual(sub.attention && sub.attention.kind, 'permission');
  assert.strictEqual(await attentionOf(`claude:${s}`), null);
  // Its ~6 s reminder without agent_id keeps the subagent's flag and flags nobody else.
  await hook({ hook_event_name: 'Notification', session_id: s, notification_type: 'permission_prompt', message: 'Claude needs your permission' }, t + 100);
  assert.strictEqual(await attentionOf(`claude:${s}`), null);
  await hook({ hook_event_name: 'SubagentStop', session_id: s, agent_id: 'subd1' }, t + 200);
  const after = JSON.parse(await stateText()).agents.find(a => a.agentId === 'subd1');
  assert.strictEqual(after.attention, null);
});

test('a PermissionRequest arriving after the PostToolUse of its call does not bring the flag back', async () => {
  const s = 'attn-e';
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'x' }, t);
  await hook({ hook_event_name: 'PreToolUse', ...bash(s, 'git push') }, t + 10);
  await hook({ hook_event_name: 'PostToolUse', ...bash(s, 'git push') }, t + 900);
  await hook({ hook_event_name: 'PermissionRequest', ...bash(s, 'git push') }, t + 20); // async, late
  assert.strictEqual(await attentionOf(`claude:${s}`), null);
});

test('Notification types set the matching flag; other types are only logged', async () => {
  const cases = [['permission_prompt', 'permission'], ['elicitation_dialog', 'question'], ['agent_needs_input', 'question'],
    ['idle_prompt', 'idle'], ['quota_auto_resume_disabled', 'quota'], ['auth_success', null]];
  for (const [i, [type, kind]] of cases.entries()) {
    const s = `attn-n${i}`;
    await hook({ hook_event_name: 'Notification', session_id: s, notification_type: type, message: `m ${type}` });
    const att = await attentionOf(`claude:${s}`);
    assert.strictEqual(att ? att.kind : null, kind, type);
  }
  const log = JSON.parse(await stateText()).log;
  assert.ok(log.some(e => e.agentId === 'claude:attn-n5' && e.key === 'AgentOffice.Log.Notification' && e.args.type === 'auth_success'));
});

test('permission_prompt after PermissionRequest keeps the same flag (no second notification)', async () => {
  const s = 'attn-f';
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'x' }, t);
  await hook({ hook_event_name: 'PermissionRequest', ...bash(s, 'git push') }, t + 10);
  const first = await attentionOf(`claude:${s}`);
  await sleep(20);
  await hook({ hook_event_name: 'Notification', session_id: s, notification_type: 'permission_prompt',
    message: 'Claude needs your permission to use Bash' }, t + 100);
  assert.deepStrictEqual(await attentionOf(`claude:${s}`), first);
  const api = await attentionApi(`claude:${s}`);
  assert.strictEqual(api.status, 200);
  assert.strictEqual(api.json.message, 'Claude needs your permission to use Bash');
});

test('the Notification text stays out of /state, needs the page token and is cut to 200 characters', async () => {
  const s = 'attn-g';
  const secret = `MSG-${'x'.repeat(300)}-END`;
  await hook({ hook_event_name: 'Notification', session_id: s, notification_type: 'elicitation_dialog', message: secret });
  const text = await stateText();
  assert.ok(!text.includes('MSG-'), 'message is not in the snapshot');
  assert.strictEqual(JSON.parse(text).agents.find(a => a.id === `claude:${s}`).attention.kind, 'question');
  assert.strictEqual((await request('GET', `/session/attention?id=claude:${s}`)).status, 403);
  const api = await attentionApi(`claude:${s}`);
  assert.strictEqual(api.json.message, secret.slice(0, 200));
  assert.strictEqual(api.json.message.length, 200);
  const dbg = await request('GET', '/debug', { headers: { 'x-office-token': pageToken } });
  assert.ok(!dbg.text.includes('MSG-'), 'message is not in /debug');
  assert.strictEqual((await attentionApi('claude:nobody')).status, 400);
});

test('idle ends with the next event of the session, including a subagent event', async () => {
  await hook({ hook_event_name: 'Notification', session_id: 'attn-h', notification_type: 'idle_prompt', message: 'waiting' });
  assert.strictEqual((await attentionOf('claude:attn-h')).kind, 'idle');
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'attn-h', prompt: 'x' });
  assert.strictEqual(await attentionOf('claude:attn-h'), null);

  await hook({ hook_event_name: 'Notification', session_id: 'attn-i', notification_type: 'idle_prompt', message: 'waiting' });
  await hook({ hook_event_name: 'PreToolUse', session_id: 'attn-i', agent_id: 'subi1', agent_type: 'Explore', tool_name: 'Grep', tool_input: { pattern: 'a' } });
  assert.strictEqual(await attentionOf('claude:attn-i'), null);
});

test('a failed tool flags an error that ends after its time; a refused permission does not', async () => {
  const s = 'attn-j';
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'x' });
  await hook({ hook_event_name: 'PreToolUse', ...bash(s, 'npm run build') });
  await hook({ hook_event_name: 'PostToolUseFailure', ...bash(s, 'npm run build') });
  const att = await attentionOf(`claude:${s}`);
  assert.strictEqual(att.kind, 'error');
  assert.strictEqual(att.detailKey, 'AgentOffice.Activity.ToolFailed');
  await sleep(ERROR_MS + 400);
  assert.strictEqual(await attentionOf(`claude:${s}`), null);

  const d = 'attn-k';
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: d, prompt: 'x' });
  await hook({ hook_event_name: 'PreToolUse', ...bash(d, 'git push --force') });
  await hook({ hook_event_name: 'PermissionRequest', ...bash(d, 'git push --force') });
  await hook({ hook_event_name: 'PostToolUseFailure', ...bash(d, 'git push --force') }); // refused
  assert.strictEqual(await attentionOf(`claude:${d}`), null);
  await hook({ hook_event_name: 'PreToolUse', ...bash(d, 'ls') });
  await hook({ hook_event_name: 'PostToolUseFailure', ...bash(d, 'ls', { is_interrupt: true }) }); // Esc
  assert.strictEqual(await attentionOf(`claude:${d}`), null);
});

test('the real hook prints nothing for PermissionRequest, even with a soft stop pending', async () => {
  const s = 'attn-hook';
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'x' });
  const stop = await request('POST', '/session/stop', { headers: { 'x-office-token': pageToken }, body: { id: `claude:${s}` } });
  assert.strictEqual(stop.status, 200);
  const run = payload => spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'send-event.cjs')], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 10000,
    env: { ...env, CLAUDE_OFFICE_URL: `http://127.0.0.1:${PORT}/event`, CLAUDE_OFFICE_NO_PID: '1' },
  });
  for (const payload of [
    { hook_event_name: 'PermissionRequest', ...bash(s, 'git push'), permission_suggestions: [] },
    { hook_event_name: 'Notification', session_id: s, notification_type: 'permission_prompt', message: 'needs permission' },
  ]) {
    const out = run(payload);
    assert.strictEqual(out.status, 0, out.stderr);
    assert.strictEqual(out.stdout, '', `${payload.hook_event_name} prints nothing`);
  }
  assert.strictEqual((await attentionOf(`claude:${s}`)).kind, 'permission', 'the report reached the server');
  // The stop request is still there for the next tool call.
  const res = await hook({ hook_event_name: 'PreToolUse', ...bash(s, 'ls') });
  assert.strictEqual(res.json.hook.continue, false);
});
