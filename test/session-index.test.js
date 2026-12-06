'use strict';
// The session index (lib/session-index.js): what one transcript yields, incremental rescans, the
// worker pool's limits and cancellation; and the chat turn rules shared through lib/transcript.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chatTurn, messageText, NOT_TYPED } = require('../lib/transcript');
const { readSessionMeta, scanProjects, createWorkerPool, createSessionIndex } = require('../lib/session-index');
const { generate } = require('../scripts/gen-transcripts.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-index-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const SID = '11111111-2222-4333-8444-555555555555';
const line = o => JSON.stringify(o);
// Lines in the shape Claude Code writes them (bookkeeping first, cwd from about line 5 on).
const realLines = [
  line({ type: 'last-prompt', leafUuid: 'x', sessionId: SID }),
  line({ type: 'mode', mode: 'default', sessionId: SID }),
  line({ type: 'permission-mode', permissionMode: 'default', sessionId: SID }),
  line({ type: 'session-owner', via: 'login', sessionId: SID }),
  line({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-01T01:00:00.000Z', sessionId: SID, content: 'x' }),
  line({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: '<system-reminder>nhắc</system-reminder>' }, uuid: 'u0', timestamp: '2026-12-01T01:00:01.000Z', cwd: 'D:\\Work\\proj', sessionId: SID }),
  line({ parentUuid: 'u0', isSidechain: false, type: 'user', message: { role: 'user', content: 'Sửa lỗi đăng nhập giúp mình' }, uuid: 'u1', timestamp: '2026-12-01T01:00:02.000Z', cwd: 'D:\\Work\\other', sessionId: SID }),
  line({ type: 'ai-title', aiTitle: 'Tiêu đề AI', sessionId: SID }),
  line({ parentUuid: 'u1', isSidechain: false, type: 'assistant', message: { model: 'claude-opus-5-5', id: 'msg_1', role: 'assistant', content: [{ type: 'thinking', thinking: 'nghĩ' }, { type: 'text', text: 'Đã sửa xong.' }] }, uuid: 'a1', timestamp: '2026-12-01T01:00:05.000Z', cwd: 'D:\\Work\\proj', sessionId: SID }),
  line({ parentUuid: 'a1', isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'kết quả tool' }] }, uuid: 'u2', timestamp: '2026-12-01T01:00:06.000Z', sessionId: SID }),
  line({ type: 'custom-title', customTitle: 'Tên cũ', sessionId: SID }),
  line({ type: 'custom-title', customTitle: 'Tên mới', sessionId: SID }),
  line({ parentUuid: 'u2', isSidechain: false, type: 'assistant', message: { model: 'claude-opus-5-5', id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: 'Xong.' }] }, uuid: 'a2', timestamp: '2026-12-01T02:30:00.000Z', sessionId: SID }),
];

test('chatTurn keeps the chat rules: typed user text and assistant text only', () => {
  assert.deepStrictEqual(chatTurn(realLines[6]), { role: 'user', text: 'Sửa lỗi đăng nhập giúp mình', t: Date.parse('2026-12-01T01:00:02.000Z'), id: null });
  assert.deepStrictEqual(chatTurn(realLines[8]), { role: 'assistant', text: 'Đã sửa xong.', t: Date.parse('2026-12-01T01:00:05.000Z'), id: 'msg_1' });
  assert.strictEqual(chatTurn(realLines[5]), null, 'system reminder');
  assert.strictEqual(chatTurn(realLines[9]), null, 'tool result');
  for (const l of realLines.slice(0, 5)) assert.strictEqual(chatTurn(l), null);
  const user = o => line({ type: 'user', message: { role: 'user', content: 'chào' }, timestamp: '2026-12-01T01:00:00Z', ...o });
  assert.strictEqual(chatTurn(user({ isSidechain: true })), null);
  assert.strictEqual(chatTurn(user({ isMeta: true })), null);
  assert.strictEqual(chatTurn(user({ isCompactSummary: true })), null);
  assert.strictEqual(chatTurn(line({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'x' }] } })), null);
  assert.strictEqual(chatTurn('{"type":"user", broken'), null);
  assert.strictEqual(chatTurn(user({ message: { role: 'user', content: 'x'.repeat(3000) } })).text.length, 2000);
  assert.strictEqual(chatTurn(user({ message: { role: 'user', content: 'x'.repeat(3000) } }), Infinity).text.length, 3000);
  assert.strictEqual(messageText([{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }]), 'a\n\nb');
  assert.ok(NOT_TYPED.test('<command-name>/clear</command-name>'));
});

test('readSessionMeta takes cwd from the first line that has it, the first typed prompt and the last custom title', async () => {
  const dir = path.join(tmp, 'meta');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SID}.jsonl`);
  fs.writeFileSync(file, realLines.join('\n') + '\n');
  const m = await readSessionMeta(file, fs.statSync(file));
  assert.strictEqual(m.sessionId, SID);
  assert.strictEqual(m.cwd, 'D:\\Work\\proj');
  assert.strictEqual(m.startedAt, Date.parse('2026-12-01T01:00:00.000Z'));
  assert.strictEqual(m.lastAt, Date.parse('2026-12-01T02:30:00.000Z'));
  assert.strictEqual(m.title, 'Tên mới');
  assert.strictEqual(m.firstPrompt, 'Sửa lỗi đăng nhập giúp mình');
  // Without a custom title the AI title is used; a long first prompt is cut to 200 characters.
  const file2 = path.join(dir, 'second.jsonl');
  fs.writeFileSync(file2, [...realLines.slice(0, 6), line({ type: 'user', message: { role: 'user', content: 'y'.repeat(500) }, timestamp: '2026-12-01T01:00:00Z' }), realLines[7]].join('\n'));
  const m2 = await readSessionMeta(file2, fs.statSync(file2));
  assert.strictEqual(m2.title, 'Tiêu đề AI');
  assert.strictEqual(m2.firstPrompt.length, 200);
});

test('a rescan reads only transcripts whose size or mtime changed, and skips subagents', async () => {
  const projects = path.join(tmp, 'projects-scan');
  const files = generate(projects, { mb: 4, projects: 2, seed: 3 });
  // generate() adds a subagent transcript under the first session: never indexed.
  assert.ok(fs.existsSync(path.join(path.dirname(files[0].file), files[0].sessionId, 'subagents', 'agent-a1.jsonl')));
  const first = await scanProjects(projects);
  assert.strictEqual(first.reads, files.length);
  assert.strictEqual(first.entries.length, files.length);
  assert.ok(first.entries.every(e => !e.transcript.includes('subagents')));
  const again = await scanProjects(projects, first.entries);
  assert.strictEqual(again.reads, 0);
  fs.appendFileSync(files[0].file, line({ type: 'custom-title', customTitle: 'Đổi tên', sessionId: files[0].sessionId }) + '\n');
  const third = await scanProjects(projects, again.entries);
  assert.strictEqual(third.reads, 1);
  const before = first.entries.find(e => e.sessionId === files[0].sessionId);
  const grown = third.entries.find(e => e.sessionId === files[0].sessionId);
  assert.strictEqual(grown.title, 'Đổi tên');
  // Only the appended bytes were read: what came from the head of the file is kept.
  for (const k of ['cwd', 'firstPrompt', 'startedAt', 'lastAt']) assert.strictEqual(grown[k], before[k], k);
  // A later AI title does not replace a custom title.
  fs.appendFileSync(files[0].file, line({ type: 'ai-title', aiTitle: 'AI đặt', sessionId: files[0].sessionId }) + '\n');
  third.entries = (await scanProjects(projects, third.entries)).entries;
  assert.strictEqual(third.entries.find(e => e.sessionId === files[0].sessionId).title, 'Đổi tên');
  fs.rmSync(files[1].file);
  const fourth = await scanProjects(projects, third.entries);
  assert.strictEqual(fourth.reads, 0);
  assert.strictEqual(fourth.entries.length, files.length - 1);
  assert.deepStrictEqual(await scanProjects(path.join(tmp, 'missing')), { entries: [], reads: 0 });
});

test('the session index saves to disk, finds sessions by id and reloads the saved file', async () => {
  const projects = path.join(tmp, 'projects-store');
  const files = generate(projects, { mb: 1, projects: 1, seed: 4 });
  const file = path.join(tmp, 'store', 'session-index.json');
  const pool = createWorkerPool({ max: 2 });
  const idx = createSessionIndex({ projectsDir: projects, file, pool, intervalMs: 3600000, log: () => {} });
  await idx.start();
  assert.strictEqual(idx.list().length, files.length);
  assert.strictEqual(idx.get(files[0].sessionId).transcript, files[0].file);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, files.length);
  // A second index loads the file, and its scan in the worker re-reads nothing.
  const idx2 = createSessionIndex({ projectsDir: projects, file, pool, intervalMs: 3600000, log: () => {} });
  const r = await idx2.start();
  assert.strictEqual(r.reads, 0);
  assert.strictEqual(idx2.list().length, files.length);
});

test('the pool runs at most 2 workers and a new job of the same tab cancels the old one', async () => {
  const projects = path.join(tmp, 'projects-pool');
  const files = generate(projects, { mb: 6, projects: 1, seed: 5 }).map(f => ({ sessionId: f.sessionId, transcript: f.file }));
  const pool = createWorkerPool({ max: 2, queueMax: 8 });
  const job = q => ({ type: 'text', files, q, max: 100, timeoutMs: 10000 });
  const a1 = pool.run(job('không có ở đâu cả 1'), { tab: 'tab-a' });
  const b = pool.run(job('không có ở đâu cả 2'), { tab: 'tab-b' });
  const c = pool.run(job('không có ở đâu cả 3'), { tab: 'tab-c' });
  assert.deepStrictEqual(pool.stats(), { running: 2, queued: 1 });
  const a2 = pool.run(job('kỳ lân xanh'), { tab: 'tab-a' });
  await assert.rejects(a1, e => e.cancelled === true);
  const [rb, rc, ra2] = await Promise.all([b, c, a2]);
  assert.strictEqual(rb.results.length, 0);
  assert.strictEqual(rc.results.length, 0);
  assert.ok(ra2.results.length > 0);
  assert.deepStrictEqual(pool.stats(), { running: 0, queued: 0 });
  // A queue that is full is refused instead of growing.
  const small = createWorkerPool({ max: 1, queueMax: 1 });
  const p1 = small.run(job('x1'));
  const p2 = small.run(job('x2'));
  await assert.rejects(small.run(job('x3')), e => e.busy === true);
  await Promise.all([p1, p2]);
});
