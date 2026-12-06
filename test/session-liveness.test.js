'use strict';
// Coordinators whose terminal closed without SessionEnd leave the office: the pid check itself, and
// a real server on the test port (4394) fed hooks that carry the pid of a real child process, which
// is then killed. A live process keeps its coordinator through a long silence; one without a pid
// still leaves after the silence period (shortened here through env overrides).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { signedHeaders } = require('../lib/hook-auth');
const { pidState, sessionsToRemove } = require('../lib/session-liveness');

const err = code => Object.assign(new Error(code), { code });

test('pidState: ESRCH is gone, EPERM is alive, a bad pid is unknown', () => {
  assert.strictEqual(pidState(process.pid), 'alive');
  assert.strictEqual(pidState(1234, () => { throw err('ESRCH'); }), 'gone');
  assert.strictEqual(pidState(1234, () => { throw err('EPERM'); }), 'alive');
  assert.strictEqual(pidState(1234, () => { throw err('EINVAL'); }), 'unknown');
  for (const bad of [0, -5, 'abc', null, undefined, 1.5]) assert.strictEqual(pidState(bad, () => true), 'unknown', String(bad));
});

test('sessionsToRemove: gone pid leaves, live pid stays silent, no pid follows the silence rule', () => {
  const states = { 11: 'gone', 22: 'alive', 33: 'unknown' };
  const check = pid => states[pid];
  const now = 1_000_000;
  const old = now - 10_000;
  const out = sessionsToRemove([
    { provider: 'claude', sessionId: 'gone', pid: 11, lastSeen: now },
    { provider: 'claude', sessionId: 'alive-silent', pid: 22, lastSeen: 0 },
    { provider: 'claude', sessionId: 'nopid-old', lastSeen: old },
    { provider: 'claude', sessionId: 'nopid-fresh', lastSeen: now },
    { provider: 'claude', sessionId: 'unchecked-old', pid: 33, lastSeen: old },
    { provider: 'agy', sessionId: 'agy-old', pid: 11, lastSeen: 0 },
    null,
  ], { now, staleMs: 5000, check });
  assert.deepStrictEqual(out, [
    { sessionId: 'gone', reason: 'gone' },
    { sessionId: 'nopid-old', reason: 'stale' },
    { sessionId: 'unchecked-old', reason: 'stale' },
  ]);
});

const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own
const ROOT = path.join(__dirname, '..');
const STALE_MS = 4000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-liveness-'));
const env = {
  ...process.env,
  PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
  CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
  CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
  CLAUDE_OFFICE_ROOTS: tmp,
  CLAUDE_OFFICE_STALE_MS: String(STALE_MS),
  CLAUDE_OFFICE_LIVENESS_MS: '500',
};
let server;
let hookToken;
const children = [];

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
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const hook = (payload, pid, t0) => request('POST', '/event', {
  headers: { ...signedHeaders(hookToken, JSON.stringify(payload)).headers, ...(pid ? { 'X-Office-Claude-Pid': String(pid) } : {}),
    ...(t0 ? { 'X-Office-Hook-T0': String(t0) } : {}) },
  body: payload,
});
const state = async () => (await request('GET', '/state')).json;
const delay = ms => new Promise(r => setTimeout(r, ms));

// A stand-in for a claude process: a node child that idles until killed.
function liveChild() {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.push(child);
  return child;
}

async function waitFor(cond, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await delay(200);
  }
  return false;
}

// The server picks up the pid after it answered the hook.
async function waitForPid(id, pid) {
  assert.ok(await waitFor(async () => {
    const a = (await state()).agents.find(x => x.id === id);
    return a && a.pid === pid;
  }, 5000), `${id} got pid ${pid}`);
}

test.before(async () => {
  server = await startServer();
  hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
});

test.after(() => {
  for (const c of children) if (c.exitCode === null) c.kill();
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a coordinator whose process ends leaves within 10 s, with its subagents and a keyed log line', async () => {
  const proc = liveChild();
  const sid = 'live-gone';
  await hook({ hook_event_name: 'SessionStart', session_id: sid, cwd: tmp }, proc.pid);
  await hook({ hook_event_name: 'PreToolUse', session_id: sid, tool_name: 'Agent', tool_use_id: 'tu-1',
    tool_input: { description: 'phụ việc', subagent_type: 'general-purpose', prompt: 'x' } }, proc.pid);
  await waitForPid(`claude:${sid}`, proc.pid);
  const before = (await state()).agents.filter(a => a.sessionId === sid);
  assert.ok(before.length >= 2, 'coordinator and subagent are in the office');

  const killedAt = Date.now();
  proc.kill();
  const left = await waitFor(async () => !(await state()).agents.some(a => a.sessionId === sid), 10000);
  assert.ok(left, 'the session left within 10 s');
  console.log(`left ${Date.now() - killedAt} ms after the kill`);
  const s = await state();
  const line = s.log.find(e => e.agentId === `claude:${sid}` && e.key === 'AgentOffice.Log.TerminalClosed');
  assert.ok(line, 'goodbye log line with its key');
  assert.strictEqual(line.text, 'Terminal đã đóng, rời văn phòng');

  // A late async event whose hook started before the end does not bring the session back.
  await hook({ hook_event_name: 'SessionStart', session_id: sid, cwd: tmp }, null, killedAt - 1000);
  await delay(300);
  assert.ok(!(await state()).agents.some(a => a.id === `claude:${sid}`), 'a late event is ignored');
});

test('a live process keeps its coordinator through a long silence; one without a pid leaves', async () => {
  const proc = liveChild();
  await hook({ hook_event_name: 'SessionStart', session_id: 'live-silent', cwd: tmp }, proc.pid);
  await hook({ hook_event_name: 'SessionStart', session_id: 'nopid-silent', cwd: tmp }, null);
  await waitForPid('claude:live-silent', proc.pid);
  const gone = await waitFor(async () => !(await state()).agents.some(a => a.id === 'claude:nopid-silent'), STALE_MS + 5000);
  assert.ok(gone, 'the session without a pid left after the silence period');
  await delay(1000); // well past the silence period for both
  const s = await state();
  assert.ok(s.agents.some(a => a.id === 'claude:live-silent'), 'the live process keeps its coordinator');
  assert.ok(!s.log.some(e => e.agentId === 'claude:nopid-silent' && e.key === 'AgentOffice.Log.TerminalClosed'),
    'a silence removal is not reported as a closed terminal');
  proc.kill();
  assert.ok(await waitFor(async () => !(await state()).agents.some(a => a.id === 'claude:live-silent'), 10000),
    'and leaves once the process ends');
});
