'use strict';
// One session key per session across providers and machines (lib/session-key.js), and a real
// server keeping two sessions with the same session_id apart.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { sessionKey, parseSessionKey, isSessionKey, PROVIDERS } = require('../lib/session-key');
const { signedHeaders } = require('../lib/hook-auth');

test('a local Claude session keeps the old form, every other session names provider and machine', () => {
  assert.strictEqual(sessionKey({ sessionId: 'abc' }), 'claude:abc');
  assert.strictEqual(sessionKey({ provider: 'claude', machine: 'laptop', sessionId: 'abc' }), 'claude@laptop:abc');
  assert.strictEqual(sessionKey({ provider: 'agy', sessionId: 'abc' }), 'agy@local:abc');
  assert.strictEqual(sessionKey({ provider: 'workflow', machine: 'local', sessionId: 'w-1' }), 'workflow@local:w-1');
  assert.deepStrictEqual(PROVIDERS, ['claude', 'gemini', 'agy', 'codex', 'workflow']);
});

test('the same session id on two machines or two providers gives distinct keys', () => {
  const keys = new Set([
    sessionKey({ sessionId: 's' }),
    sessionKey({ machine: 'box-2', sessionId: 's' }),
    sessionKey({ provider: 'gemini', sessionId: 's' }),
    sessionKey({ provider: 'gemini', machine: 'box-2', sessionId: 's' }),
  ]);
  assert.strictEqual(keys.size, 4);
});

test('keys parse back; anything else is not a key', () => {
  for (const [provider, machine, sessionId] of [['claude', 'local', 'a.b-c'], ['codex', 'box-2', 'x'], ['agy', 'local', '12-34']]) {
    const key = sessionKey({ provider, machine, sessionId });
    assert.deepStrictEqual(parseSessionKey(key), { provider, machine, sessionId });
    assert.ok(isSessionKey(key));
  }
  for (const bad of ['abc', 'claude@local:abc', 'agy:abc', 'foo@box:abc', 'agy@Box:abc', 'agy@box:a b', 'claude:', null, 42]) {
    assert.strictEqual(isSessionKey(bad), false, String(bad));
  }
  assert.throws(() => sessionKey({ provider: 'evil', sessionId: 'x' }), /invalid provider/);
  assert.throws(() => sessionKey({ machine: 'Box', sessionId: 'x' }), /invalid machine/);
  assert.throws(() => sessionKey({ sessionId: '../x' }), /invalid session_id/);
});

// ---------- real server: an agy session and a Claude session with the same id ----------
const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own
const ROOT = path.join(__dirname, '..');

function startServer(env) {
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
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise(r => setTimeout(r, 250));
  }
}

test('the same session_id from two providers is two agents, and one ending leaves the other', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-key-'));
  // A fake agy CLI (lib/agy-watch.js): one process and its log.
  const home = path.join(tmp, 'agy');
  fs.mkdirSync(path.join(home, 'log'), { recursive: true });
  const ws = path.join(tmp, 'project');
  fs.mkdirSync(ws);
  const created = Date.now() - 5000;
  const d = new Date(created);
  const p2 = n => String(n).padStart(2, '0');
  const logName = `cli-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.log`;
  fs.writeFileSync(path.join(home, 'log', logName), `I0101 00:00:00.000000 1 m.go:1] Initializing CLI store manager for workspace ${ws}\n`);
  const procFile = path.join(tmp, 'processes.json');
  fs.writeFileSync(procFile, JSON.stringify([{ pid: 4242, ppid: 1, created, commandLine: 'agy.exe' }]));
  const env = {
    ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
    CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'), CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
    CLAUDE_OFFICE_ROOTS: tmp, CLAUDE_OFFICE_AGY_HOME: home, CLAUDE_OFFICE_AGY_PROCESS_FILE: procFile,
  };
  const server = await startServer(env);
  try {
    const hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
    const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const hook = p => request('POST', '/event', { headers: signedHeaders(hookToken, JSON.stringify(p)).headers, body: p });
    const state = async () => (await request('GET', '/state')).json;
    const agy = await waitFor(async () => (await state()).agents.find(a => a.provider === 'agy'), 8000);
    assert.ok(agy, 'agy session shows up');
    assert.strictEqual(agy.id, `agy@local:${agy.sessionId}`);
    assert.strictEqual(agy.sessionKey, agy.id);

    // A Claude session that happens to use the same session_id, with a subagent.
    const sid = agy.sessionId;
    await hook({ hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'x' });
    await hook({ hook_event_name: 'PreToolUse', session_id: sid, agent_id: 'sub-1', agent_type: 'Explore', tool_name: 'Read', tool_input: {} });
    let s = await state();
    const claude = s.agents.find(a => a.id === `claude:${sid}`);
    assert.ok(claude, 'a separate Claude agent');
    assert.deepStrictEqual([claude.provider, claude.machine, claude.sessionKey], ['claude', 'local', `claude:${sid}`]);
    const sub = s.agents.find(a => a.agentId === 'sub-1');
    assert.strictEqual(sub.id, `sub:claude:${sid}:sub-1`, 'the subagent id carries its session key');
    assert.strictEqual(sub.parent, claude.id);
    assert.strictEqual(sub.sessionKey, claude.sessionKey);
    assert.ok(s.agents.some(a => a.id === agy.id), 'the agy agent is still there');

    // The Claude session ends: the agy one stays.
    await hook({ hook_event_name: 'SessionEnd', session_id: sid });
    s = await state();
    assert.ok(!s.agents.some(a => a.sessionKey === `claude:${sid}`), 'the Claude session and its subagent left');
    assert.ok(s.agents.some(a => a.id === agy.id), 'the agy session did not leave with it');

    // The agy process ends: it leaves, and is listed as left but cannot be reopened.
    fs.writeFileSync(procFile, '[]');
    assert.ok(await waitFor(async () => !(await state()).agents.some(a => a.id === agy.id), 15000));
    const left = await request('GET', '/session/left', { headers: { 'X-Office-Token': pageToken } });
    const rows = Object.fromEntries(left.json.items.map(r => [r.sessionKey, r]));
    assert.strictEqual(rows[agy.id].canReopen, false);
    assert.strictEqual(rows[agy.id].provider, 'agy');
    assert.strictEqual(rows[`claude:${sid}`].provider, 'claude');
    const chat = await request('GET', `/session/messages?id=${encodeURIComponent(agy.id)}`, { headers: { 'X-Office-Token': pageToken } });
    assert.strictEqual(chat.status, 400, 'a session that is not local Claude has no chat');
  } finally {
    const exited = new Promise(r => server.once('exit', r));
    server.kill();
    await exited;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
