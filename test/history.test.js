'use strict';
// History on disk (lib/history.js): batched writes, one file per day, retention, reading back
// newest first, write failures, the saved office state; then a real server restarted on the test
// port keeps its coordinators, departments, log and session timelines.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createHistory, loadOfficeState, createStateSaver, parseCursor } = require('../lib/history');
const { signedHeaders } = require('../lib/hook-auth');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmpDir = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const lines = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 6, 12, 0, 0); // 2026-12-06 12:00 UTC
const quiet = () => {};

test('records are buffered and written in one batch per flush interval', async () => {
  const dir = tmpDir('office-hist-');
  const h = createHistory({ dir, timeZone: 'UTC', now: () => T0, flushMs: 60, log: quiet });
  for (let i = 1; i <= 3; i++) h.append({ id: i, t: T0 + i, kind: 'tool', text: `line ${i}` });
  const file = path.join(dir, '2026-12-06.jsonl');
  assert.ok(!fs.existsSync(file), 'nothing is written on the caller\'s path');
  await sleep(200);
  assert.deepStrictEqual(lines(file).map(r => r.id), [1, 2, 3]);
  h.append({ id: 4, t: T0 + 4, kind: 'tool', text: 'line 4' });
  await sleep(200);
  assert.deepStrictEqual(lines(file).map(r => r.id), [1, 2, 3, 4], 'the next batch is appended to the same file');
  h.flushSync();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a new day goes to a new file (office time zone)', async () => {
  const dir = tmpDir('office-hist-');
  let clock = Date.UTC(2026, 11, 6, 16, 59, 0); // 23:59 in Asia/Bangkok
  const h = createHistory({ dir, timeZone: 'Asia/Bangkok', now: () => clock, flushMs: 30, log: quiet });
  h.append({ id: 1, t: clock, kind: 'prompt', text: 'before midnight' });
  await sleep(100);
  clock += 2 * 60000; // 00:01 the next day
  h.append({ id: 2, t: clock, kind: 'prompt', text: 'after midnight' });
  await sleep(100);
  assert.deepStrictEqual(lines(path.join(dir, '2026-12-06.jsonl')).map(r => r.id), [1]);
  assert.deepStrictEqual(lines(path.join(dir, '2026-12-07.jsonl')).map(r => r.id), [2]);
  h.flushSync();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('files older than the retention are removed, a 29-day-old file stays', async () => {
  const dir = tmpDir('office-hist-');
  for (const d of ['2026-12-06', '2026-11-07', '2026-11-06', '2026-10-01']) fs.writeFileSync(path.join(dir, `${d}.jsonl`), '');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a history file');
  const h = createHistory({ dir, days: 30, timeZone: 'UTC', now: () => T0, log: quiet });
  const removed = await h.prune();
  assert.deepStrictEqual(removed.sort(), ['2026-10-01', '2026-11-06']);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['2026-11-07.jsonl', '2026-12-06.jsonl', 'notes.txt']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pages read back newest first across days, filter by session, and stop after maxFiles files', async () => {
  const dir = tmpDir('office-hist-');
  let id = 0;
  const day = (n, recs) => fs.writeFileSync(path.join(dir, `2026-12-0${n}.jsonl`),
    recs.map(([t, key]) => JSON.stringify({ id: ++id, t, sessionKey: key, kind: 'tool', text: `r${id}` })).join('\n') + '\n');
  day(4, [[T0 - 2 * DAY, 'claude:a'], [T0 - 2 * DAY + 1, 'claude:b']]);
  day(5, [[T0 - DAY, 'claude:a'], [T0 - DAY, 'claude:a']]); // same millisecond: the id orders them
  day(6, [[T0, 'claude:a'], [T0 + 1, 'claude:b']]);
  fs.appendFileSync(path.join(dir, '2026-12-06.jsonl'), '{"id": 99, "t": 1, broken\n'); // cut by a crash
  const h = createHistory({ dir, timeZone: 'UTC', now: () => T0 + 10, log: quiet });
  const recent = h.recentSync(3);
  assert.deepStrictEqual(recent.records.map(r => r.id), [6, 5, 4]);
  assert.strictEqual(recent.maxId, 6, 'max id over the files read');
  h.append({ id: 7, t: T0 + 5, sessionKey: 'claude:a', kind: 'done', text: 'not flushed yet' });

  const onlyA = { filter: r => r.sessionKey === 'claude:a', match: '"sessionKey":"claude:a"' };
  const seen = [];
  let before = null;
  for (let i = 0; i < 5; i++) {
    const p = await h.page({ ...onlyA, before, limit: 2 });
    seen.push(...p.items.map(r => r.id));
    if (!p.next) break;
    before = p.next;
  }
  assert.deepStrictEqual(seen, [7, 5, 4, 3, 1], 'newest first, unsaved records included, broken line skipped');

  const firstFile = await h.page({ limit: 50, maxFiles: 1 });
  assert.deepStrictEqual(firstFile.items.map(r => r.id), [7, 6, 5]);
  assert.strictEqual(firstFile.next, 'd:2026-12-05', 'the next page starts at the following day file');
  const rest = await h.page({ limit: 50, before: firstFile.next });
  assert.deepStrictEqual(rest.items.map(r => r.id), [4, 3, 2, 1]);
  assert.strictEqual(rest.next, null);
  assert.throws(() => parseCursor('../etc'), /invalid cursor/);
  h.flushSync();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failing write is reported once, retried later, and recovers without losing records', async () => {
  const base = tmpDir('office-hist-');
  const dir = path.join(base, 'history');
  fs.writeFileSync(dir, 'a file where the folder should be');
  const logged = [];
  const h = createHistory({ dir, timeZone: 'UTC', now: Date.now, flushMs: 20, log: t => logged.push(t) });
  h.append({ id: 1, t: Date.now(), kind: 'tool', text: 'a' });
  await sleep(100);
  h.append({ id: 2, t: Date.now(), kind: 'tool', text: 'b' });
  await sleep(100);
  assert.strictEqual(h.status().error, true);
  assert.strictEqual(logged.filter(t => /write failed/.test(t)).length, 1, 'logged once');
  fs.rmSync(dir);
  await sleep(1500); // first retry after 1 s
  assert.strictEqual(h.status().error, false);
  assert.ok(logged.some(t => /recovered/.test(t)));
  const file = fs.readdirSync(dir).map(f => path.join(dir, f))[0];
  assert.deepStrictEqual(lines(file).map(r => r.id).sort(), [1, 2]);
  h.flushSync();
  fs.rmSync(base, { recursive: true, force: true });
});

test('flushSync writes what is buffered; a line written twice is read once', async () => {
  const dir = tmpDir('office-hist-');
  const h = createHistory({ dir, timeZone: 'UTC', now: () => T0, flushMs: 60000, log: quiet });
  h.append({ id: 1, t: T0, kind: 'prompt', text: 'x' });
  h.flushSync();
  fs.appendFileSync(path.join(dir, '2026-12-06.jsonl'), `${JSON.stringify({ id: 1, t: T0, kind: 'prompt', text: 'x' })}\n`);
  const p = await h.page({});
  assert.deepStrictEqual(p.items.map(r => r.id), [1]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('history can be turned off (days = 0): nothing is written or read', async () => {
  const dir = path.join(tmpDir('office-hist-'), 'history');
  const h = createHistory({ dir, days: 0, timeZone: 'UTC', flushMs: 10, log: quiet });
  h.append({ id: 1, t: Date.now(), kind: 'tool', text: 'x' });
  await sleep(50);
  h.flushSync();
  assert.ok(!fs.existsSync(dir));
  assert.deepStrictEqual((await h.page({})).items, []);
  assert.strictEqual(h.enabled, false);
});

test('session-left records build the list of sessions that left', async () => {
  const dir = tmpDir('office-hist-');
  const left = (id, t, key) => JSON.stringify({ id, t, kind: 'session-left', sessionKey: key, sessionId: key.split(':').pop(), provider: 'claude', machine: 'local' });
  fs.writeFileSync(path.join(dir, '2026-12-05.jsonl'), `${left(1, T0 - DAY, 'claude:a')}\n${left(2, T0 - DAY, 'claude:b')}\n`);
  fs.writeFileSync(path.join(dir, '2026-12-06.jsonl'), `${left(3, T0, 'claude:a')}\n{"id":4,"t":${T0},"kind":"tool"}\n`);
  const h = createHistory({ dir, timeZone: 'UTC', now: () => T0, log: quiet });
  await h.loadLeftIndex();
  assert.deepStrictEqual(h.leftSessions().map(r => [r.sessionKey, r.id]), [['claude:a', 3], ['claude:b', 2]]);
  h.append({ id: 5, t: T0 + 1, kind: 'session-left', sessionKey: 'gemini@laptop:z', sessionId: 'z', provider: 'gemini', machine: 'laptop' });
  assert.strictEqual(h.leftSessions()[0].sessionKey, 'gemini@laptop:z');
  assert.strictEqual(h.findLeft('claude:b').id, 2);
  h.flushSync();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a broken office-state.json starts empty; bad entries are dropped field by field', () => {
  const dir = tmpDir('office-state-');
  const file = path.join(dir, 'office-state.json');
  const logged = [];
  fs.writeFileSync(file, '{"coordinators": [');
  assert.deepStrictEqual(loadOfficeState(file, t => logged.push(t)), { seq: 0, recentSessions: [], coordinators: [] });
  assert.strictEqual(logged.length, 1);
  fs.writeFileSync(file, '[1,2]');
  assert.deepStrictEqual(loadOfficeState(file, quiet).coordinators, []);
  assert.deepStrictEqual(loadOfficeState(path.join(dir, 'missing.json'), quiet).coordinators, []);
  const good = { sessionKey: 'claude:s1', sessionId: 's1', provider: 'claude', machine: 'local', lastSeen: 5, dept: 2, cwd: path.resolve('/w') };
  fs.writeFileSync(file, JSON.stringify({ seq: 41, coordinators: [
    good,
    { ...good, sessionKey: 'claude@local:s1' },         // not a session key
    { ...good, provider: 'evil' },
    { ...good, sessionKey: 'claude:s2', sessionId: 's2', dept: 10, cwd: '\\\\server\\share', pid: -1 },
    { ...good, lastSeen: 'yesterday' },
  ] }));
  const s = loadOfficeState(file, quiet);
  assert.strictEqual(s.seq, 41);
  assert.deepStrictEqual(s.coordinators.map(c => [c.sessionKey, c.dept, c.cwd, c.pid]),
    [['claude:s1', 2, path.resolve('/w'), null], ['claude:s2', null, null, null]]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the state saver writes atomically, only when the content changed', async () => {
  const dir = tmpDir('office-state-');
  const file = path.join(dir, 'office-state.json');
  let value = { n: 1 };
  const saver = createStateSaver({ file, build: () => value, delayMs: 20, log: quiet });
  saver.touch();
  await sleep(100);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { n: 1 });
  const mtime = fs.statSync(file).mtimeMs;
  await sleep(30);
  saver.touch();
  await sleep(100);
  assert.strictEqual(fs.statSync(file).mtimeMs, mtime, 'unchanged state is not rewritten');
  value = { n: 2 };
  saver.flushSync();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { n: 2 });
  assert.ok(!fs.existsSync(`${file}.tmp`));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- a real server, restarted ----------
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

async function stopServer(child) {
  const exited = new Promise(r => child.once('exit', r));
  child.kill();
  await exited;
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

test('a restarted server keeps coordinators, departments, log, timeline and the sessions that left', async () => {
  const tmp = tmpDir('office-restart-');
  const data = path.join(tmp, 'data');
  const env = {
    ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
    CLAUDE_OFFICE_DATA_DIR: data, CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
    CLAUDE_OFFICE_ROOTS: tmp, CLAUDE_OFFICE_STATE_SAVE_MS: '100',
  };
  let server = await startServer(env);
  try {
    const hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
    const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const hook = p => request('POST', '/event', { headers: signedHeaders(hookToken, JSON.stringify(p)).headers, body: p });
    const page = p => request('GET', p, { headers: { 'X-Office-Token': pageToken } });
    const state = async () => (await request('GET', '/state')).json;
    const A = 'aaaaaaaa-1111-4222-8333-944455556666';
    const B = 'bbbbbbbb-1111-4222-8333-944455556666';

    await hook({ hook_event_name: 'SessionStart', session_id: A, cwd: tmp });
    await hook({ hook_event_name: 'UserPromptSubmit', session_id: A, prompt: 'Viết test cho lịch sử' });
    await hook({ hook_event_name: 'PreToolUse', session_id: A, tool_name: 'Agent', tool_use_id: 'call-1',
      tool_input: { subagent_type: 'Explore', description: 'Tìm chỗ ghi log' } });
    await hook({ hook_event_name: 'PreToolUse', session_id: A, tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: path.join(tmp, 'x.js') } });
    await hook({ hook_event_name: 'SessionStart', session_id: B, cwd: tmp });
    await hook({ hook_event_name: 'SessionEnd', session_id: B });
    assert.strictEqual((await request('POST', '/move', { headers: { 'X-Office-Token': pageToken }, body: { id: `claude:${A}`, room: 'dept3' } })).status, 200);
    const before = await state();
    const maxId = Math.max(...before.log.map(e => e.id));
    assert.ok(before.agents.some(a => a.kind === 'subagent' && a.sessionKey === `claude:${A}`));
    assert.ok(before.log.every(e => e.kind), 'log entries carry their kind');

    assert.strictEqual((await request('GET', `/session/timeline?id=claude:${A}`)).status, 403, 'timeline needs the page token');
    await sleep(1600); // history batch (1 s) and saved state (100 ms)
    await stopServer(server);
    server = null;

    const files = fs.readdirSync(path.join(data, 'history'));
    assert.strictEqual(files.length, 1);
    assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.jsonl$/);
    const recs = lines(path.join(data, 'history', files[0]));
    assert.ok(recs.every(r => !String(r.text || '').includes('Viết test cho lịch sử') || r.text.length < 80), 'prompts are short');
    const left = recs.find(r => r.kind === 'session-left');
    assert.strictEqual(left.sessionKey, `claude:${B}`);
    assert.strictEqual(left.cwd, tmp);
    assert.strictEqual(left.provider, 'claude');
    assert.strictEqual(left.machine, 'local');

    server = await startServer(env);
    const after = await state();
    const a = after.agents.find(x => x.id === `claude:${A}`);
    assert.ok(a, 'the coordinator is back');
    assert.strictEqual(a.status, 'idle');
    assert.strictEqual(a.activityKey, 'AgentOffice.Activity.RestoredAfterRestart');
    assert.strictEqual(a.room, 'dept3', 'in the department it had');
    assert.strictEqual(a.provider, 'claude');
    assert.strictEqual(a.machine, 'local');
    assert.ok(!after.agents.some(x => x.kind === 'subagent'), 'subagents are not restored');
    assert.ok(!after.agents.some(x => x.id === `claude:${B}`), 'a session that left stays gone');
    assert.deepStrictEqual(after.log.map(e => e.id), before.log.map(e => e.id), 'the log is back');
    assert.ok(after.log.some(e => e.key === 'AgentOffice.Log.PromptReceived' && e.agentId === `claude:${A}`));

    // New ids continue after the old ones.
    await hook({ hook_event_name: 'UserPromptSubmit', session_id: A, prompt: 'tiếp tục' });
    const again = await state();
    assert.ok(again.log[0].id > maxId, `new id ${again.log[0].id} > ${maxId}`);
    assert.strictEqual(again.agents.filter(x => x.id === `claude:${A}`).length, 1, 'one coordinator, not two');

    const tl = await page(`/session/timeline?id=${encodeURIComponent(`claude:${A}`)}&kinds=prompt,delegate`);
    assert.strictEqual(tl.status, 200);
    assert.deepStrictEqual(tl.json.items.map(r => r.kind), ['prompt', 'delegate', 'prompt'], 'newest first, filtered');
    assert.strictEqual(tl.json.items[0].args.prompt, 'tiếp tục');
    const all = await page(`/session/timeline?id=${A}`);
    assert.ok(all.json.items.some(r => r.kind === 'tool' && r.agentId === `claude:${A}`));
    assert.ok(all.json.items.some(r => r.agentId.startsWith(`sub:claude:${A}:`) || r.kind === 'delegate'));
    assert.strictEqual((await page(`/session/timeline?id=${A}&before=nonsense`)).status, 400);

    const older = await page(`/log/history?agent=${encodeURIComponent(`claude:${A}`)}&before=${encodeURIComponent(`${again.log[0].t}-${again.log[0].id}`)}`);
    assert.strictEqual(older.status, 200);
    assert.ok(older.json.items.length >= 3);
    assert.ok(older.json.items.every(r => r.agentId === `claude:${A}` && r.id < again.log[0].id));

    const leftList = await page('/session/left?page=0');
    assert.strictEqual(leftList.status, 200);
    assert.deepStrictEqual(leftList.json.items.map(r => [r.sessionKey, r.canReopen]), [[`claude:${B}`, true]]);
    assert.strictEqual(leftList.json.pages, 1);
    assert.strictEqual(after.recentSessions[0].sessionKey, `claude:${B}`, 'the recent list is back too');
    const chat = await page(`/session/messages?id=${encodeURIComponent(`claude:${B}`)}`);
    assert.strictEqual(chat.status, 200, 'a session that left is found by its key');

    // A broken saved state: the server still starts, with nothing restored.
    await stopServer(server);
    server = null;
    fs.writeFileSync(path.join(data, 'office-state.json'), '{"coordinators": [ broken');
    fs.rmSync(path.join(data, 'history'), { recursive: true, force: true });
    server = await startServer(env);
    assert.deepStrictEqual((await state()).agents.filter(x => x.kind === 'claude'), []);
  } finally {
    if (server) await stopServer(server);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLAUDE_OFFICE_HISTORY_DAYS=0 keeps the office in RAM only', async () => {
  const tmp = tmpDir('office-nohist-');
  const data = path.join(tmp, 'data');
  const env = {
    ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
    CLAUDE_OFFICE_DATA_DIR: data, CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
    CLAUDE_OFFICE_ROOTS: tmp, CLAUDE_OFFICE_HISTORY_DAYS: '0', CLAUDE_OFFICE_STATE_SAVE_MS: '50',
  };
  const server = await startServer(env);
  try {
    const hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
    const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const body = { hook_event_name: 'UserPromptSubmit', session_id: 'ram-only', prompt: 'x' };
    await request('POST', '/event', { headers: signedHeaders(hookToken, JSON.stringify(body)).headers, body });
    await sleep(1300);
    assert.ok(!fs.existsSync(path.join(data, 'history')));
    assert.ok(!fs.existsSync(path.join(data, 'office-state.json')));
    const tl = await request('GET', '/session/timeline?id=ram-only', { headers: { 'X-Office-Token': pageToken } });
    assert.strictEqual(tl.json.enabled, false);
    assert.deepStrictEqual(tl.json.items.map(r => r.kind), ['prompt'], 'the lines still in memory');
  } finally {
    await stopServer(server);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
