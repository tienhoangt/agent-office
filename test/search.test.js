'use strict';
// Transcript text search (lib/search-worker.js) and the /search/* endpoints on a real server over
// about 60 MB of generated transcripts (scripts/gen-transcripts.cjs): rules of what is searched,
// plain-text matching, cancellation, chat and reopen of sessions known only from the index, and the
// event loop staying responsive while a search runs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { searchText, snippetAround } = require('../lib/search-worker');
const { generate } = require('../scripts/gen-transcripts.cjs');

const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394;
const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-search-'));
const projects = path.join(tmp, 'projects');
const work = path.join(tmp, 'work'); // allowed root; the session folders inside it do not exist
const files = generate(projects, { mb: 60, projects: 5, seed: 7, cwdBase: work });
const asFiles = list => list.map(f => ({ sessionId: f.sessionId, transcript: f.file }));

// One session outside the allowed roots and one quiet for 20 minutes.
const OUTSIDE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const outsideFile = path.join(projects, 'C--elsewhere', `${OUTSIDE}.jsonl`);
fs.mkdirSync(path.dirname(outsideFile), { recursive: true });
fs.writeFileSync(outsideFile, JSON.stringify({ type: 'user', message: { role: 'user', content: 'ngoài danh sách kỳ lân xanh' },
  timestamp: new Date().toISOString(), cwd: 'C:\\elsewhere', sessionId: OUTSIDE }) + '\n');
const quiet = files[1];
const old = new Date(Date.now() - 20 * 60000);
fs.utimesSync(quiet.file, old, old);

let server;
let pageToken;
test.before(async () => {
  const env = { ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp, CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
    CLAUDE_OFFICE_PROJECTS_DIR: projects, CLAUDE_OFFICE_ROOTS: work };
  server = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
  pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
});
test.after(() => {
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function request(method, pathname, { token = true, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname, headers: {
      Host: `127.0.0.1:${PORT}`, ...(token ? { 'X-Office-Token': pageToken } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
const get = (p, opts) => request('GET', p, opts);
const qs = o => new URLSearchParams(o).toString();

test('text search skips tool results, system reminders and subagents', async () => {
  const r = await searchText({ files: asFiles(files), q: 'chỉ-trong-tool' });
  assert.strictEqual(r.results.length, 0);
  assert.strictEqual(r.scanned, files.length);
  assert.strictEqual(r.partial, false);
});

test('regex characters in the query are matched as plain text, in any case', async () => {
  const r = await searchText({ files: asFiles(files), q: 'A.B*(C)?[X]', max: 5 });
  assert.ok(r.results.length > 0);
  for (const h of r.results) {
    assert.strictEqual(h.role, 'user');
    assert.strictEqual(h.snippet.slice(h.hit[0], h.hit[0] + h.hit[1]), 'a.b*(c)?[x]');
  }
  // "a.b" as a regex would match "axb"; as text it must not.
  assert.strictEqual((await searchText({ files: asFiles(files.slice(0, 3)), q: 'kiểm tra axb*(c)' })).results.length, 0);
});

test('the search stops at max hits, honours the date range and reports a timeout as partial', async () => {
  const many = await searchText({ files: asFiles(files), q: 'kỳ lân xanh', max: 7 });
  assert.strictEqual(many.results.length, 7);
  assert.ok(many.results.every(h => h.role === 'assistant'));
  assert.strictEqual((await searchText({ files: asFiles(files), q: 'kỳ lân xanh', from: '2000-01-01', to: '2000-01-02' })).results.length, 0);
  const late = await searchText({ files: asFiles(files), q: 'không có', timeoutMs: 0 });
  assert.strictEqual(late.partial, true);
  assert.deepStrictEqual(snippetAround('abc', 1, 1), { snippet: 'abc', hit: [1, 1], cutStart: false, cutEnd: false });
  const long = snippetAround(`${'x'.repeat(200)}HIT\n${'y'.repeat(200)}`, 200, 3);
  assert.strictEqual(long.snippet.length, 80 + 3 + 80);
  assert.deepStrictEqual(long.hit, [80, 3]);
  assert.ok(long.cutStart && long.cutEnd && !long.snippet.includes('\n'));
});

test('search endpoints need the page token and validate their input', async () => {
  assert.strictEqual((await get('/search/sessions', { token: false })).status, 403);
  assert.strictEqual((await get('/search/text?q=abc', { token: false })).status, 403);
  const short = await get('/search/text?q=a');
  assert.strictEqual(short.status, 400);
  assert.strictEqual(short.json.errorKey, 'AgentOffice.Error.SearchQueryLength');
  assert.strictEqual((await get(`/search/text?${qs({ q: 'x'.repeat(201) })}`)).status, 400);
  assert.strictEqual((await get(`/search/sessions?${qs({ from: 'hôm-nay' })}`)).json.errorKey, 'AgentOffice.Error.SearchBadDate');
});

test('session search finds index-only sessions by title, prompt and folder, newest first', async () => {
  const all = (await get('/search/sessions')).json;
  assert.strictEqual(all.total, files.length + 1);
  assert.ok(all.results.length <= 50);
  for (let i = 1; i < all.results.length; i++) assert.ok(all.results[i - 1].lastAt >= all.results[i].lastAt);
  const named = (await get(`/search/sessions?${qs({ q: 'phiên đặt tên 4' })}`)).json.results;
  assert.deepStrictEqual(named.map(r => r.sessionId), [files[4].sessionId]);
  assert.strictEqual(named[0].name, 'Phiên đặt tên 4');
  const byPrompt = (await get(`/search/sessions?${qs({ q: 'Phiên 2:' })}`)).json.results;
  assert.deepStrictEqual(byPrompt.map(r => r.sessionId), [files[2].sessionId]);
  const byDir = (await get(`/search/sessions?${qs({ cwd: 'synthetic-3' })}`)).json.results;
  assert.ok(byDir.length > 0 && byDir.every(r => r.cwd.endsWith('synthetic-3')));
  const outside = (await get(`/search/sessions?${qs({ q: 'ngoài danh sách' })}`)).json.results[0];
  assert.strictEqual(outside.sessionId, OUTSIDE);
  assert.strictEqual(outside.canChat, false);
  assert.strictEqual(outside.canReopen, false);
  const fresh = (await get(`/search/sessions?${qs({ q: 'Phiên 0:' })}`)).json.results[0];
  assert.strictEqual(fresh.maybeOpen, true);
  assert.strictEqual(fresh.canReopen, false);
  const calm = (await get(`/search/sessions?${qs({ q: 'Phiên 1:' })}`)).json.results[0];
  assert.strictEqual(calm.maybeOpen, false);
  assert.strictEqual(calm.canReopen, true);
});

test('text search over 60 MB answers in under 3 s and keeps the event loop p99 under 100 ms', async () => {
  await get('/search/sessions'); // index ready
  await get('/debug/perf?reset=1');
  let t = Date.now();
  const hits = (await get(`/search/text?${qs({ q: 'Kỳ Lân Xanh', tab: 'perf' })}`)).json;
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  assert.strictEqual(hits.results.length, 100);
  assert.strictEqual(hits.partial, false);
  assert.ok(hits.results.every(h => hits.sessions[h.sessionId] && hits.sessions[h.sessionId].name));
  assert.ok(!hits.results.some(h => h.sessionId === OUTSIDE) || hits.sessions[OUTSIDE].canChat === false);
  t = Date.now();
  const none = (await get(`/search/text?${qs({ q: 'không hề có chuỗi này', tab: 'perf' })}`)).json;
  const fullScanMs = Date.now() - t;
  assert.strictEqual(none.results.length, 0);
  assert.ok(fullScanMs < 3000, `full scan took ${fullScanMs} ms`);
  assert.ok(none.files >= files.length - 2); // the default range is 30 days
  const perf = (await get('/debug/perf')).json;
  assert.ok(perf.eventLoopMs.p99 < 100, `event loop p99 ${perf.eventLoopMs.p99} ms`);
  // Search results never reach the live snapshot.
  assert.ok(!(await get('/state', { token: false })).text.includes('kỳ lân xanh'));
});

test('a newer search of the same tab cancels the older one', async () => {
  const first = get(`/search/text?${qs({ q: 'không hề có 1', tab: 'tab-x', requestId: 'r1' })}`);
  await new Promise(r => setTimeout(r, 60));
  const second = await get(`/search/text?${qs({ q: 'kỳ lân xanh', tab: 'tab-x', requestId: 'r2' })}`);
  const r1 = (await first).json;
  assert.deepStrictEqual([r1.requestId, r1.cancelled], ['r1', true]);
  assert.strictEqual(second.json.requestId, 'r2');
  assert.ok(second.json.results.length > 0);
});

test('an index-only session opens in chat; reopen waits for 10 quiet minutes', async () => {
  const fresh = files[0];
  const chat = (await get(`/session/messages?id=${fresh.sessionId}`)).json;
  assert.ok(chat.messages.length > 0);
  assert.ok(chat.messages.every(m => !m.text.includes('chỉ-trong-tool')));
  const busy = await request('POST', '/session/new', { body: { resume: fresh.sessionId } });
  assert.strictEqual(busy.status, 400);
  assert.strictEqual(busy.json.errorKey, 'AgentOffice.Error.SessionMaybeOpen');
  // Quiet for 20 minutes: the reopen gets past that check and stops at the launch, because the
  // generated session folder does not exist (no terminal is opened by this test).
  const calm = await request('POST', '/session/new', { body: { resume: quiet.sessionId } });
  assert.strictEqual(calm.json.errorKey, 'AgentOffice.Error.DirMissing');
  // Outside the allowed roots: no chat, no reopen.
  assert.strictEqual((await get(`/session/messages?id=${OUTSIDE}`)).json.errorKey, 'AgentOffice.Error.SessionNotFound');
});
