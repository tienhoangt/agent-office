'use strict';
// Linking a task to an existing session for follow-up only: the task store with a fake office
// (spies prove the office never opens, renames, moves or prompts the linked session), the bounded
// and cached run log from the history on disk, then a real server where a source re-sync through
// the webhook path refreshes a linked task without touching its prompt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createHistory } = require('../lib/history');
const { signedHeaders } = require('../lib/hook-auth');

const DAY = 86400000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmpDir = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// ---------- the task store with a fake office ----------
const tasks = require('../lib/tasks');
const TMP = tmpDir('office-task-link-');
const calls = { open: [], rename: [], move: [] };
const agents = new Map();
const left = new Map();       // sessionKey -> metadata of a session that left
const ramLog = [];
let history = null;

const meta = (c, present) => ({ sessionKey: c.sessionKey, provider: c.provider || 'claude', machine: c.machine || 'local', present,
  name: c.name, cwd: c.cwd || null, lastAt: c.updatedAt || c.lastAt || null, startedAt: c.startedAt || null, joinedAt: present ? c.joinedAt : null });
const ctx = {
  DATA_DIR: TMP,
  agents,
  list: () => [...agents.values()],
  coordinators: () => [...agents.values()].filter(a => a.kind === 'claude'),
  broadcast() {},
  moveCoordinator: (c, room) => { calls.move.push([c.sessionKey, room]); },
  roomName: key => require('../lib/appearance').roomName(key), // names of the default look
  renameSession: (key, name) => { calls.rename.push([key, name]); },
  openSession: async opts => { calls.open.push(opts); },
  allowedRoots: () => [TMP],
  getLog: () => ramLog,
  timezone: () => 'Asia/Bangkok',
  findSession: key => (agents.has(key) ? meta(agents.get(key), true) : left.has(key) ? meta(left.get(key), false) : null),
  searchSessions: () => [...[...agents.values()].map(c => meta(c, true)), ...[...left.values()].map(c => meta(c, false))],
  get history() { return history; },
};
tasks.init(ctx);

const act = (p, b) => tasks.actions[p](b).then(r => r.body);
const get = (p, q) => tasks.gets[p](new URLSearchParams(q));
const stored = () => JSON.parse(fs.readFileSync(path.join(TMP, 'tasks.json'), 'utf8')).tasks;
let seq = 0;
function coordinator(id, extra = {}) {
  const key = `claude:${id}`;
  const c = { id: key, kind: 'claude', sessionKey: key, sessionId: id, provider: 'claude', machine: 'local', name: `phien-${id}`,
    status: 'idle', updatedAt: Date.now(), joinedAt: Date.now() - 60000, dept: 2, room: 'dept2', ...extra };
  agents.set(key, c);
  return c;
}
const newTask = title => tasks.createTask({ source: 'manual', title: `${title} ${++seq}` });
const resetCalls = () => { calls.open.length = 0; calls.rename.length = 0; calls.move.length = 0; };

test('linking to a present session follows it without opening, renaming or moving anything', async () => {
  resetCalls();
  const c = coordinator('s-present');
  const task = newTask('Theo dõi');
  const out = await act('/tasks/link', { id: task.id, sessionKey: c.sessionKey });
  assert.strictEqual(out.task.status, 'running');
  assert.strictEqual(out.task.link.mode, 'track');
  assert.strictEqual(out.task.link.prevStatus, 'new');
  assert.strictEqual(out.task.link.sessionStartedAt, c.joinedAt, 'no history start: the coordinator joined then');
  assert.strictEqual(out.task.link.present, true);
  const ev = tasks.listTasks().find(t => t.id === task.id);
  assert.ok(ev, 'task listed');
  const saved = stored().find(t => t.id === task.id);
  assert.strictEqual(saved.events.at(-1).tag, 'LINK');
  assert.strictEqual(saved.events.at(-1).key, 'AgentOffice.Task.Event.Linked');

  // Renaming the task's session and moving its room never reach a tracked session.
  await act('/tasks/update', { id: task.id, sessionName: 'ten-moi' });
  const moved = await act('/tasks/assign', { id: task.id, room: 'dept4' });
  assert.strictEqual(moved.task.room, 'dept4');
  assert.strictEqual(moved.task.status, 'running', 'a linked task keeps following its session');
  assert.deepStrictEqual([calls.open, calls.rename, calls.move], [[], [], []]);

  const info = await get('/tasks/get', `id=${task.id}`);
  assert.strictEqual(info.session.present, true);
  assert.strictEqual(info.session.tracked, true);
  assert.strictEqual(info.session.name, c.name);
  const tracked = await get('/tasks/tracked', `sessionKey=${encodeURIComponent(c.sessionKey)}`);
  assert.deepStrictEqual(tracked.tasks.map(t => [t.id, t.tracked]), [[task.id, true]]);
});

test('the periodic check keeps a linked task linked and notes only real session changes', async () => {
  const c = coordinator('s-check');
  const task = newTask('Kiểm tra');
  await act('/tasks/link', { id: task.id, sessionKey: c.sessionKey });
  const before = stored().find(t => t.id === task.id).events.length;
  for (let i = 0; i < 3; i++) tasks.check();
  let saved = stored().find(t => t.id === task.id);
  assert.ok(saved.link, 'still linked');
  assert.strictEqual(saved.status, 'running');
  assert.strictEqual(saved.events.length, before, 'no extra SESSION line for the state seen at link time');
  assert.ok(!saved.events.some(e => e.key === 'AgentOffice.Task.Event.DispatchLost'), 'never "dispatch lost"');

  agents.delete(c.sessionKey);
  tasks.check();
  tasks.check();
  saved = stored().find(t => t.id === task.id);
  assert.ok(saved.link, 'the link outlives the session');
  assert.strictEqual(saved.status, 'running');
  assert.strictEqual(saved.events.filter(e => e.key === 'AgentOffice.Task.Event.SessionLeft').length, 1);
  assert.ok(!saved.events.some(e => e.tag === 'WARN'));
});

test('a session on another machine is reported as such, without the "mark done" hint', async () => {
  const key = 'gemini@laptop-2:abc';
  agents.set(key, { id: key, kind: 'claude', sessionKey: key, sessionId: 'abc', provider: 'gemini', machine: 'laptop-2', name: 'xa',
    status: 'idle', updatedAt: Date.now(), joinedAt: Date.now() });
  const task = newTask('Máy khác');
  const out = await act('/tasks/link', { id: task.id, sessionKey: key });
  assert.strictEqual(out.task.link.machine, 'laptop-2');
  agents.delete(key);
  tasks.check();
  const saved = stored().find(t => t.id === task.id);
  const last = saved.events.at(-1);
  assert.strictEqual(last.key, 'AgentOffice.Task.Event.SessionLeftRemote');
  assert.match(last.text, /laptop-2/);
  assert.doesNotMatch(last.text, /Hoàn thành/);
});

test('linking is refused for unknown sessions and for tasks that own a dispatched session', async () => {
  const task = newTask('Từ chối');
  await assert.rejects(act('/tasks/link', { id: task.id, sessionKey: 'claude:khong-co' }), /Không tìm thấy phiên/);
  await assert.rejects(act('/tasks/link', { id: task.id, sessionKey: 'not a key' }), /Không tìm thấy phiên/);
  const c = coordinator('s-refuse');

  // A dispatch on its way.
  resetCalls();
  const pendingTask = newTask('Đang mở');
  await act('/tasks/dispatch', { id: pendingTask.id, room: 'dept1', dir: TMP });
  assert.strictEqual(calls.open.length, 1);
  await assert.rejects(act('/tasks/link', { id: pendingTask.id, sessionKey: c.sessionKey }), /phiên điều phối riêng/);

  // Its session starts: the task owns it now.
  const owned = coordinator('s-owned', { marker: calls.open[0].marker });
  tasks.onSessionStart(owned);
  assert.strictEqual(stored().find(t => t.id === pendingTask.id).sessionId, 's-owned');
  await assert.rejects(act('/tasks/link', { id: pendingTask.id, sessionKey: c.sessionKey }), /phiên điều phối riêng/);

  // Already linked elsewhere.
  await act('/tasks/link', { id: task.id, sessionKey: c.sessionKey });
  const other = coordinator('s-other');
  await assert.rejects(act('/tasks/link', { id: task.id, sessionKey: other.sessionKey }), /bỏ gắn trước/);
});

test('dispatch refuses a linked task, also after the tracked session left', async () => {
  resetCalls();
  const c = coordinator('s-nodispatch');
  const task = newTask('Không điều phối');
  await act('/tasks/link', { id: task.id, sessionKey: c.sessionKey });
  await assert.rejects(act('/tasks/dispatch', { id: task.id, room: 'dept1', dir: TMP }), /bỏ gắn để điều phối/);
  agents.delete(c.sessionKey);
  left.set(c.sessionKey, { ...c, lastAt: Date.now() });
  await assert.rejects(act('/tasks/dispatch', { id: task.id, room: 'dept1', dir: TMP }), /bỏ gắn để điều phối/);
  assert.strictEqual(calls.open.length, 0);
});

test('unlink restores the status from before the link; a done task stays done', async () => {
  const c = coordinator('s-unlink');
  const waiting = newTask('Chờ');
  await act('/tasks/assign', { id: waiting.id, room: 'dept3' });
  assert.strictEqual((await act('/tasks/link', { id: waiting.id, sessionKey: c.sessionKey })).task.status, 'running');
  const back = await act('/tasks/unlink', { id: waiting.id });
  assert.strictEqual(back.task.status, 'assigned');
  assert.strictEqual(back.task.link, null);
  assert.strictEqual(stored().find(t => t.id === waiting.id).events.at(-1).tag, 'UNLINK');

  const finished = newTask('Xong');
  await act('/tasks/done', { id: finished.id });
  assert.strictEqual((await act('/tasks/link', { id: finished.id, sessionKey: c.sessionKey })).task.status, 'done');
  assert.strictEqual((await act('/tasks/unlink', { id: finished.id })).task.status, 'done');

  const runningThenDone = newTask('Gắn rồi xong');
  await act('/tasks/link', { id: runningThenDone.id, sessionKey: c.sessionKey });
  await act('/tasks/done', { id: runningThenDone.id });
  assert.strictEqual((await act('/tasks/unlink', { id: runningThenDone.id })).task.status, 'done');
  await assert.rejects(act('/tasks/unlink', { id: runningThenDone.id }), /chưa gắn/);
});

test('the link survives a save and a reload (normalizeTask keeps and checks it)', async () => {
  const c = coordinator('s-reload');
  const task = newTask('Tải lại');
  await act('/tasks/link', { id: task.id, sessionKey: c.sessionKey });
  const file = path.join(TMP, 'tasks.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const broken = newTask('Khóa hỏng');
  data.tasks = JSON.parse(fs.readFileSync(file, 'utf8')).tasks;
  data.tasks.find(t => t.id === broken.id).link = { mode: 'track', sessionKey: 'claude@local:x', linkedAt: 1 };
  fs.writeFileSync(file, JSON.stringify(data));
  tasks.init(ctx); // reloads tasks.json
  const reloaded = tasks.listTasks().find(t => t.id === task.id);
  assert.strictEqual(reloaded.link.sessionKey, c.sessionKey);
  assert.strictEqual(reloaded.link.prevStatus, 'new');
  assert.strictEqual(reloaded.status, 'running');
  assert.strictEqual(tasks.listTasks().find(t => t.id === broken.id).link, null, 'an invalid session key is dropped');
});

test('a linked run log reads history from the session start: 7 day files at most, cached on reload', async () => {
  const dir = path.join(TMP, 'history');
  history = createHistory({ dir, days: 30, timeZone: 'Asia/Bangkok', log: () => {} });
  const key = 'claude:s-log';
  const now = Date.now();
  let id = 1000;
  for (let d = 0; d < 9; d++) {
    const t = now - d * DAY - 3600000;
    const recs = [
      { id: ++id, t, kind: 'tool', agentId: key, sessionKey: key, who: 'Claude', text: `Read ngay-${d}.js` },
      { id: ++id, t: t + 1, kind: 'tool', agentId: 'claude:khac', sessionKey: 'claude:khac', who: 'Khác', text: 'Read khac.js' },
    ];
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${history.dayOf(t)}.jsonl`), recs.map(r => `${JSON.stringify(r)}\n`).join(''));
  }
  left.set(key, { sessionKey: key, name: 'phien-log', startedAt: now - 20 * DAY, lastAt: now });
  const task = newTask('Log');
  await act('/tasks/link', { id: task.id, sessionKey: key });
  ramLog.unshift({ id: 5000, t: Date.now() + 5, agentId: `sub:${key}:a1`, who: 'Explore', text: 'Grep chuoi', kind: 'tool' });

  const reads = [];
  const real = fs.promises.readFile;
  fs.promises.readFile = function (file, ...rest) { if (String(file).startsWith(dir)) reads.push(file); return real.call(this, file, ...rest); };
  try {
    const first = await get('/tasks/get', `id=${task.id}`);
    assert.strictEqual(reads.length, 7, 'at most 7 day files');
    const lines = first.log.filter(e => e.who);
    assert.ok(lines.some(e => e.text === 'Read ngay-0.js'));
    assert.ok(lines.some(e => e.text === 'Read ngay-6.js'));
    assert.ok(!lines.some(e => e.text === 'Read ngay-7.js'), 'older day files are not read');
    assert.ok(!lines.some(e => e.who === 'Khác'), 'only the linked session');
    assert.ok(lines.some(e => e.text === 'Grep chuoi' && !e.beforeLink), 'RAM lines of its subagents, after the link');
    const old = lines.filter(e => e.t < first.task.receivedAt);
    assert.ok(old.length >= 6, 'lines from before the task was received');
    assert.ok(old.every(e => e.beforeLink === true), 'marked "before the link"');
    assert.strictEqual(first.session.present, false);
    assert.strictEqual(first.session.tracked, true);

    const second = await get('/tasks/get', `id=${task.id}`);
    assert.strictEqual(reads.length, 7, 'the second load comes from the cache');
    assert.deepStrictEqual(second.log, first.log);
  } finally {
    fs.promises.readFile = real;
    history = null;
  }
});

test('the session picker ranks sessions naming the external id first, as suggestions', async () => {
  coordinator('s-plain', { name: 'khac', cwd: path.join(TMP, 'other') });
  coordinator('s-hint', { name: 'fix', cwd: path.join(TMP, 'abc-123-fix') });
  const task = tasks.createTask({ source: 'jira', externalId: 'ABC-123', title: 'Lỗi đăng nhập' });
  const out = await get('/tasks/linkable-sessions', `taskId=${task.id}`);
  assert.strictEqual(out.items[0].sessionKey, 'claude:s-hint');
  assert.strictEqual(out.items[0].suggested, true);
  assert.ok(out.items.slice(1).every(s => !s.suggested));
  assert.ok(out.items.every(s => !('firstPrompt' in s)), 'metadata only');
  const hooked = tasks.createTask({ source: 'webhook', externalId: 'ci:ABC-123', title: 'Từ webhook' });
  const viaHook = await get('/tasks/linkable-sessions', `taskId=${hooked.id}`);
  assert.strictEqual(viaHook.items[0].sessionKey, 'claude:s-hint', 'a webhook id matches without its "<hook>:" prefix');
  assert.strictEqual(viaHook.items[0].suggested, true);
});

test('a source re-sync of a linked task updates title, description, url and meta, never the prompt', () => {
  const c = coordinator('s-sync');
  const first = tasks.createTask({ source: 'jira', externalId: 'SYNC-1', title: 'Cũ', description: 'mô tả', prompt: 'prompt gốc', meta: { a: '1' } });
  return act('/tasks/link', { id: first.id, sessionKey: c.sessionKey }).then(() => {
    const same = tasks.createTask({ source: 'jira', externalId: 'SYNC-1', title: 'Cũ', description: 'mô tả', prompt: 'prompt gốc', meta: { a: '1' } });
    assert.strictEqual(same.events.length, stored().find(t => t.id === first.id).events.length, 'unchanged content: nothing written');
    tasks.createTask({ source: 'jira', externalId: 'SYNC-1', title: 'Mới', description: 'mô tả 2', prompt: 'prompt ĐỘC', url: 'https://x.test/1', meta: { a: '2' } });
    const saved = stored().find(t => t.id === first.id);
    assert.deepStrictEqual([saved.title, saved.description, saved.url, saved.meta.a], ['Mới', 'mô tả 2', 'https://x.test/1', '2']);
    assert.strictEqual(saved.prompt, 'prompt gốc');
    assert.strictEqual(saved.sourcePrompt, 'prompt gốc');
    assert.strictEqual(saved.events.at(-1).tag, 'SYNC');
    assert.strictEqual(tasks.createTask({ source: 'jira', externalId: 'GONE-1', title: 'x' }, { updateOnly: true }), null, 'updateOnly never creates');
  });
});

// ---------- a real server: re-sync through the webhook path (pushTask) ----------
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

test('a real server: webhook re-sync refreshes a linked task, keeps its prompt, and reads old seen lists', async () => {
  const tmp = tmpDir('office-task-link-srv-');
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data, { recursive: true });
  // An old sources.json: seen ids as plain strings; the legacy item's task waits in the queue.
  fs.writeFileSync(path.join(data, 'sources.json'), JSON.stringify({
    channels: { webhook: { enabled: true, route: 'queue', names: ['ci'] } },
    state: { seen: { webhook: ['ci:legacy-1', 'ci:deleted-1'] }, cursors: { gchat: {} } },
  }));
  const t0 = Date.now() - 60000;
  fs.writeFileSync(path.join(data, 'tasks.json'), JSON.stringify({ seq: 1, tasks: [{
    id: 'TASK-1', source: 'webhook', externalId: 'ci:legacy-1', title: 'Cũ', description: 'cũ', prompt: 'p', sourcePrompt: 'p',
    status: 'new', receivedAt: t0, updatedAt: t0, events: [], meta: {},
  }] }));
  const env = {
    ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
    CLAUDE_OFFICE_DATA_DIR: data, CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'), CLAUDE_OFFICE_ROOTS: tmp,
  };
  const server = await startServer(env);
  try {
    const hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
    const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const hook = p => request('POST', '/event', { headers: signedHeaders(hookToken, JSON.stringify(p)).headers, body: p });
    const page = p => request('GET', p, { headers: { 'X-Office-Token': pageToken } });
    const post = (p, body) => request('POST', p, { headers: { 'X-Office-Token': pageToken }, body });
    const webhook = body => request('POST', '/hooks/ci', { body });
    const saved = () => JSON.parse(fs.readFileSync(path.join(data, 'tasks.json'), 'utf8')).tasks;
    const byExt = ext => saved().find(t => t.externalId === ext);

    const S = 'cccccccc-1111-4222-8333-944455556666';
    await hook({ hook_event_name: 'SessionStart', session_id: S, cwd: tmp });
    await hook({ hook_event_name: 'PreToolUse', session_id: S, tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: path.join(tmp, 'truoc.js') } });

    // Session list: page token only, never in the snapshot.
    assert.strictEqual((await request('GET', '/tasks/linkable-sessions')).status, 403);
    const pick = await page('/tasks/linkable-sessions?taskId=TASK-1');
    assert.strictEqual(pick.status, 200);
    assert.ok(pick.json.items.some(s => s.sessionKey === `claude:${S}` && s.present));
    const snap = JSON.stringify((await request('GET', '/state')).json);
    assert.ok(!snap.includes('linkable') && !snap.includes('"suggested"'));

    // A new item, then linked to the running session.
    assert.strictEqual((await webhook({ id: 'T1', title: 'Phiếu một', text: 'mô tả một' })).json.duplicate, false);
    const t1 = byExt('ci:T1');
    const linked = await post('/tasks/link', { id: t1.id, sessionKey: `claude:${S}` });
    assert.strictEqual(linked.status, 200, JSON.stringify(linked.json));
    assert.strictEqual(linked.json.task.status, 'running');
    const promptBefore = byExt('ci:T1').prompt;
    const eventsBefore = byExt('ci:T1').events.length;

    // Same content: skipped.
    assert.strictEqual((await webhook({ id: 'T1', title: 'Phiếu một', text: 'mô tả một' })).json.duplicate, true);
    assert.strictEqual(byExt('ci:T1').events.length, eventsBefore);

    // New title (the webhook prompt embeds it, so the source prompt changes too).
    assert.strictEqual((await webhook({ id: 'T1', title: 'Phiếu một (sửa)', text: 'mô tả một' })).json.duplicate, true);
    const after = byExt('ci:T1');
    assert.strictEqual(after.title, 'Phiếu một (sửa)');
    assert.strictEqual(after.events.at(-1).tag, 'SYNC');
    assert.strictEqual(after.prompt, promptBefore, 'prompt unchanged while linked');
    assert.strictEqual(after.sourcePrompt, promptBefore, 'sourcePrompt unchanged while linked');
    assert.ok(after.link && after.status === 'running');

    const detail = await page(`/tasks/get?id=${t1.id}`);
    assert.strictEqual(detail.json.session.present, true);
    assert.ok(detail.json.log.some(e => e.beforeLink && /Read/.test(e.text)), 'the log has the part before the link');
    const list = await page('/tasks/list');
    assert.strictEqual(list.json.tasks.find(t => t.id === t1.id).link.name.length > 0, true, 'the board row carries the session chip');

    // An unlinked waiting task keeps the old behavior: it follows the source, prompt included.
    await webhook({ id: 'T2', title: 'Hai', text: 'x' });
    const p2 = byExt('ci:T2').prompt;
    await webhook({ id: 'T2', title: 'Hai (sửa)', text: 'x' });
    assert.strictEqual(byExt('ci:T2').title, 'Hai (sửa)');
    assert.notStrictEqual(byExt('ci:T2').prompt, p2);

    // An old seen entry (no fingerprint) counts as changed once; a deleted task is not re-created.
    await webhook({ id: 'legacy-1', title: 'Cũ đã sửa', text: 'cũ' });
    assert.strictEqual(byExt('ci:legacy-1').title, 'Cũ đã sửa');
    const count = saved().length;
    assert.strictEqual((await webhook({ id: 'deleted-1', title: 'Đã xoá', text: 'x' })).json.duplicate, true);
    assert.strictEqual(saved().length, count, 'a deleted task is not re-created');
    await sleep(50);
    const seen = JSON.parse(fs.readFileSync(path.join(data, 'sources.json'), 'utf8')).state.seen.webhook;
    assert.ok(seen.every(e => typeof e === 'object' && typeof e.id === 'string'), 'seen entries are { id, fp } now');
    assert.ok(seen.find(e => e.id === 'ci:legacy-1').fp, 'the legacy entry has a fingerprint now');

    // Dispatch is refused while linked; unlink restores the status from before.
    const disp = await post('/tasks/dispatch', { id: t1.id, room: 'dept1', dir: tmp });
    assert.strictEqual(disp.status, 400);
    assert.strictEqual(disp.json.errorKey, 'AgentOffice.Error.TaskLinked');
    const un = await post('/tasks/unlink', { id: t1.id });
    assert.strictEqual(un.json.task.status, 'new');
  } finally {
    const exited = new Promise(r => server.once('exit', r));
    server.kill();
    await exited;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test.after(() => { fs.rmSync(TMP, { recursive: true, force: true }); });
