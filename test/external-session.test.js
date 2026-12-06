'use strict';
// Coordinators of other CLIs: the shared upsert/remove entry point with an agy-shaped and a
// hand-written Gemini-CLI-shaped payload, then a real server (port 4394) with a fake agy folder,
// checking that Claude-only actions refuse an agy session and that it leaves without a "reopen" entry.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createExternalSessions, normalize } = require('../lib/external-session');
const { signedHeaders } = require('../lib/hook-auth');

function fakeOffice() {
  const agents = new Map();
  const log = [];
  let broadcasts = 0;
  const office = createExternalSessions({
    agents, now: () => 1000,
    seatCoordinator: c => { c.dept = 0; c.room = 'dept0'; c.seat = -1; },
    removeAgent: a => agents.delete(a.id),
    rebalanceDepartments: () => {},
    setStatus: (a, status, activity) => { a.status = status; a.activity = activity; },
    addLog: (a, text) => log.push(text),
    broadcast: () => { broadcasts++; },
    nameFor: key => (key === 'gemini@local:named' ? 'Tên riêng' : null),
  });
  return { agents, log, office, broadcasts: () => broadcasts };
}

test('an agy-shaped payload creates, updates and removes a coordinator with its provider', () => {
  const f = fakeOffice();
  const cwd = path.resolve('/work/project');
  const a = f.office.upsert({ provider: 'agy', sessionId: '1234-1795528000000', cwd, status: 'working', activity: 'Đang xử lý yêu cầu', model: 'Gemini 4' });
  assert.strictEqual(a.id, 'agy@local:1234-1795528000000', 'the id is the session key');
  assert.strictEqual(a.sessionKey, a.id);
  assert.strictEqual(a.machine, 'local');
  assert.strictEqual(a.kind, 'claude');
  assert.strictEqual(a.provider, 'agy');
  assert.strictEqual(a.room, 'dept0');
  assert.strictEqual(a.name, 'project');
  assert.strictEqual(a.status, 'working');
  f.office.upsert({ provider: 'agy', sessionId: '1234-1795528000000', status: 'idle', activity: 'Rảnh' });
  assert.strictEqual(f.agents.get(a.id).status, 'idle');
  assert.strictEqual(f.agents.get(a.id).cwd, cwd, 'an update without cwd keeps the known one');
  assert.strictEqual(f.office.hasSessionId('1234-1795528000000'), true);
  assert.strictEqual(f.office.remove(a.id), true);
  assert.strictEqual(f.agents.size, 0);
  assert.strictEqual(f.office.remove(a.id), false);
  assert.ok(f.broadcasts() >= 3);
});

test('the older "<provider>:<id>" form still removes the session, and leaving is reported', () => {
  const left = [];
  const agents = new Map();
  const office = createExternalSessions({
    agents, now: () => 1, seatCoordinator: c => { c.room = 'hall'; }, removeAgent: a => agents.delete(a.id),
    rebalanceDepartments: () => {}, setStatus: () => {}, addLog: () => {}, broadcast: () => {}, nameFor: () => null,
    onLeft: a => left.push(a.sessionKey),
  });
  office.upsert({ provider: 'agy', sessionId: 's-1' });
  assert.strictEqual(office.remove('agy:s-1'), true);
  assert.deepStrictEqual(left, ['agy@local:s-1']);
  assert.strictEqual(office.remove('claude:s-1'), false, 'a Claude id is never an external session');
});

test('a Gemini-CLI-shaped payload works through the same entry point', () => {
  const f = fakeOffice();
  // What an adapter for Gemini CLI hooks would send (session_id is a UUID there).
  const hook = { session_id: '6f1c2a4e-1111-4222-8333-944455556666', cwd: path.resolve('/repo'), hook_event_name: 'BeforeAgent' };
  const a = f.office.upsert({ provider: 'gemini', sessionId: hook.session_id, cwd: hook.cwd, status: 'working' });
  assert.strictEqual(a.id, `gemini@local:${hook.session_id}`);
  assert.strictEqual(a.activity, 'Đang xử lý yêu cầu');
  const named = f.office.upsert({ provider: 'gemini', sessionId: 'named' });
  assert.strictEqual(named.name, 'Tên riêng');
  assert.strictEqual(named.status, 'idle');
});

test('invalid payloads and Claude ids are refused', () => {
  assert.throws(() => normalize({ provider: 'claude', sessionId: 'x' }));
  assert.throws(() => normalize({ provider: 'Agy!', sessionId: 'x' }));
  assert.throws(() => normalize({ provider: 'agy', sessionId: 'a/b' }));
  assert.throws(() => normalize({ provider: 'agy', sessionId: 'x', status: 'busy' }));
  assert.throws(() => normalize({ provider: 'agy', sessionId: 'x', cwd: '\\\\server\\share' }));
  assert.strictEqual(normalize({ provider: 'agy', sessionId: 'x', activity: 'a\nb'.repeat(100) }).activity.length, 80);
  const f = fakeOffice();
  f.agents.set('claude:abc', { id: 'claude:abc', kind: 'claude', provider: 'claude', sessionId: 'abc' });
  assert.strictEqual(f.office.remove('claude:abc'), false);
  assert.strictEqual(f.office.hasSessionId('abc'), false);
});

// ---------- real server ----------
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

test('Claude-only actions refuse an agy session, which leaves without a reopen entry', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-external-'));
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
    const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
    const state = async () => (await request('GET', '/state')).json;
    const agy = await waitFor(async () => (await state()).agents.find(a => a.provider === 'agy'), 8000);
    assert.ok(agy, 'agy character shows up');
    assert.strictEqual(agy.kind, 'claude');
    assert.strictEqual(agy.cwd, ws);
    assert.match(agy.room, /^dept\d$/);
    assert.strictEqual((await state()).agyWatch.mode, 'process');

    // A Claude session from a hook carries provider 'claude'.
    const startBody = { hook_event_name: 'SessionStart', session_id: 'claude-one', cwd: tmp };
    await request('POST', '/event', { headers: signedHeaders(hookToken, JSON.stringify(startBody)).headers, body: startBody });
    assert.strictEqual((await state()).agents.find(a => a.id === 'claude:claude-one').provider, 'claude');

    const act = (p, body) => request('POST', p, { headers: { 'X-Office-Token': pageToken }, body });
    const onlyClaude = /chỉ dành cho phiên Claude/;
    for (const [p, body] of [
      ['/session/message', { id: agy.id, text: 'xin chào' }],
      ['/session/message', { id: agy.sessionId, text: 'xin chào' }],
      ['/session/kill', { id: agy.id }],
      ['/session/stop', { id: agy.id }],
    ]) {
      const r = await act(p, body);
      assert.strictEqual(r.status, 400, p);
      assert.match(r.json.error, onlyClaude, p);
    }
    const resume = await act('/session/new', { resume: agy.sessionId, prompt: 'x' });
    assert.strictEqual(resume.status, 400);
    const history = await request('GET', `/session/messages?id=${encodeURIComponent(agy.id)}`, { headers: { 'X-Office-Token': pageToken } });
    assert.strictEqual(history.status, 400);
    assert.match(history.json.error, onlyClaude);
    // Moving desks is not Claude-only.
    assert.strictEqual((await act('/move', { id: agy.id, room: 'hall' })).status, 200);

    // The process ends: the character leaves within one process query, and is not offered for reopening.
    fs.writeFileSync(procFile, '[]');
    const gone = await waitFor(async () => !(await state()).agents.some(a => a.id === agy.id), 15000);
    assert.ok(gone, 'agy character left');
    const s = await state();
    assert.ok(!s.recentSessions.some(r => r.sessionId === agy.sessionId));
    assert.ok(s.log.some(e => e.agentId === agy.id && e.text === 'Rời văn phòng'));
  } finally {
    server.kill();
    await new Promise(r => server.once('exit', r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
