'use strict';
// Runs a real server on the test port (4394) with a temporary home and data folder, posts hook
// events with X-Office-Hook-T0 out of order, and checks the resulting state. Also covers the
// diagnostics endpoints and the exit when the port is taken.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { signedHeaders } = require('../lib/hook-auth');

const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own
const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-order-'));
const env = {
  ...process.env,
  PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
  CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
  CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
  CLAUDE_OFFICE_ROOTS: tmp,
};
let server;
let hookToken;
let pageToken;

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onData = d => { out += d; if (out.includes('running at')) resolve(child); };
    child.stdout.on('data', onData);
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
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const hook = (payload, t0) => request('POST', '/event', {
  headers: { ...signedHeaders(hookToken, JSON.stringify(payload)).headers, ...(t0 ? { 'X-Office-Hook-T0': String(t0) } : {}) },
  body: payload,
});
const state = async () => (await request('GET', '/state')).json;
const agent = async id => (await state()).agents.find(a => a.id === id);

test.before(async () => {
  server = await startServer();
  hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
  pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
});

test.after(() => {
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a SessionStart arriving after the prompt does not reset the session to idle', async () => {
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'order-a', prompt: 'làm việc' }, t);
  await hook({ hook_event_name: 'SessionStart', session_id: 'order-a' }, t - 500); // async, late
  const c = await agent('claude:order-a');
  assert.strictEqual(c.status, 'working');
});

test('parallel tool calls whose hooks arrive in reverse order are both applied', async () => {
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'order-b', prompt: 'x' }, t);
  const call = (id, at) => hook({ hook_event_name: 'PreToolUse', session_id: 'order-b', tool_name: 'Agent', tool_use_id: id,
    tool_input: { subagent_type: 'Explore', description: `job ${id}` } }, at);
  await call('call-B', t + 20); // started later, arrived first
  await call('call-A', t + 10);
  const subs = (await state()).agents.filter(a => a.sessionId === 'order-b' && a.kind === 'subagent');
  assert.deepStrictEqual(subs.map(s => s.description).sort(), ['job call-A', 'job call-B']);
});

test('a late async SessionStart does not bring back a session that already ended', async () => {
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'order-g', prompt: 'x' }, t);
  await hook({ hook_event_name: 'SessionEnd', session_id: 'order-g' }, t + 100);
  await hook({ hook_event_name: 'SessionStart', session_id: 'order-g' }, t - 50);
  assert.strictEqual(await agent('claude:order-g'), undefined);
});

test('a soft stop is not cleared by a late async SessionStart', async () => {
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'order-c', prompt: 'x' }, t);
  const stop = await request('POST', '/session/stop', { headers: { 'x-office-token': pageToken }, body: { id: 'claude:order-c' } });
  assert.strictEqual(stop.status, 200);
  await hook({ hook_event_name: 'SessionStart', session_id: 'order-c' }, t - 1000);
  const res = await hook({ hook_event_name: 'PreToolUse', session_id: 'order-c', tool_name: 'Read', tool_input: {} }, t + 50);
  assert.deepStrictEqual(res.json.hook, { continue: false, stopReason: 'Dừng từ AgentOffice' });
});

test('events without a hook start time are applied as before', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'order-d', prompt: 'x' });
  await hook({ hook_event_name: 'Stop', session_id: 'order-d' });
  assert.strictEqual((await agent('claude:order-d')).status, 'done');
});

test('subagent events are not ordered against the main conversation', async () => {
  const t = Date.now();
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'order-e', prompt: 'x' }, t);
  await hook({ hook_event_name: 'PreToolUse', session_id: 'order-e', agent_id: 'sub1', agent_type: 'Explore',
    tool_name: 'Grep', tool_input: { pattern: 'a' } }, t - 2000);
  const sub = (await state()).agents.find(a => a.agentId === 'sub1');
  assert.ok(sub, 'the subagent event was applied');
});

test('/debug and /debug/perf need the page token and redact secrets', async () => {
  assert.strictEqual((await request('GET', '/debug')).status, 403);
  assert.strictEqual((await request('GET', '/debug/perf')).status, 403);
  await hook({ hook_event_name: 'PreToolUse', session_id: 'order-f', tool_name: 'GEMINI_API_KEY=abc123secret gemini "do it"', tool_input: {} });
  await hook({ hook_event_name: 'PreToolUse', session_id: 'order-f', agent_type: 'curl -H Bearer tok999 --api-token=zz888 x', tool_name: 'Bash', tool_input: {} });
  const dbg = await request('GET', '/debug', { headers: { 'x-office-token': pageToken } });
  assert.strictEqual(dbg.status, 200);
  const text = JSON.stringify(dbg.json);
  for (const secret of ['abc123secret', 'tok999', 'zz888']) assert.ok(!text.includes(secret), `${secret} is masked`);
  assert.ok(text.includes('GEMINI_API_KEY=[redacted]'));
  const perf = await request('GET', '/debug/perf', { headers: { 'x-office-token': pageToken } });
  assert.strictEqual(perf.status, 200);
  assert.ok(perf.json.handleEventMs.count > 0);
  assert.ok(perf.json.hookRoundTripMs.count > 0);
  assert.ok(typeof perf.json.eventLoopMs.p99 === 'number');
});

test('new gemini/agy call forms in a shell tool show robots; unrecognised ones are kept as shapes only', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'ext-a', prompt: 'x' });
  const forms = ['gemini "plain positional"', 'cat a.md | agy', 'npx -y @google/gemini-cli -p "npx"',
    'pwsh -NoProfile -Command "agy -p nested"', "Start-Process gemini -ArgumentList '-p','sp' -Wait"];
  for (const [i, command] of forms.entries()) {
    await hook({ hook_event_name: 'PreToolUse', session_id: 'ext-a', tool_name: i % 2 ? 'PowerShell' : 'Bash',
      tool_use_id: `ext-${i}`, tool_input: { command } });
  }
  const robots = (await state()).agents.filter(a => a.sessionId === 'ext-a' && (a.type === 'gemini' || a.type === 'agy'));
  assert.strictEqual(robots.length, forms.length);

  await hook({ hook_event_name: 'PreToolUse', session_id: 'ext-a', tool_name: 'Bash', tool_use_id: 'ext-miss',
    tool_input: { command: 'gemini --yolo --sandbox-secret-value' } });
  const dbg = await request('GET', '/debug', { headers: { 'x-office-token': pageToken } });
  assert.ok(dbg.json.nearMiss.some(m => m.shape === 'CMD:gemini --yolo --sandbox-secret-value'));
  const file = fs.readFileSync(path.join(tmp, 'data', 'near-miss.jsonl'), 'utf8');
  assert.match(file, /CMD:gemini --yolo/);
});

test('a second server on the same port exits with code 1 and a clear message', async () => {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', d => { err += d; });
  const code = await new Promise(resolve => child.on('exit', resolve));
  assert.strictEqual(code, 1);
  assert.match(err, new RegExp(String(PORT)));
});
