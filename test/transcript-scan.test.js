'use strict';
// Background transcript scan: global byte budget per tick, tail start for large main transcripts,
// long lines split across ticks, workflow agent files read from the start.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createScanQueue } = require('../lib/transcript-scan');

const MB = 1024 * 1024;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-scan-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const assistant = (id, out, text, model = 'claude-opus-5-5') => JSON.stringify({
  type: 'assistant', timestamp: new Date().toISOString(),
  message: { id, model, content: [{ type: 'text', text }],
    usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: out } },
}) + '\n';

const filler = n => JSON.stringify({ type: 'user', message: { content: 'x'.repeat(n) } }) + '\n';

// Writes ~size bytes of filler lines, then the given tail lines.
function makeTranscript(name, size, tailLines) {
  const file = path.join(tmp, name);
  const fd = fs.openSync(file, 'w');
  const line = filler(64 * 1024);
  for (let written = 0; written < size; written += line.length) fs.writeSync(fd, line);
  for (const l of tailLines) fs.writeSync(fd, l);
  fs.closeSync(fd);
  return file;
}

function drainAll(q, limit) {
  const ticks = [];
  for (let i = 0; i < 1000 && q.size; i++) { q.drain(limit); ticks.push(q.stats().lastTickBytes); }
  return ticks;
}

test('50 MB main transcript: each tick reads at most 4 MB, result has model, context and reply', () => {
  const file = makeTranscript('big.jsonl', 50 * MB, [
    JSON.stringify({ type: 'custom-title', customTitle: 'Phiên thử' }) + '\n',
    assistant('m1', 42, 'Câu trả lời cuối'),
  ]);
  const infos = new Map();
  const q = createScanQueue(infos, { budget: 4 * MB, tailBytes: 8 * MB });
  q.enqueue(file, { tail: true });
  const ticks = drainAll(q, 4 * MB);
  assert.ok(ticks.length >= 2, 'the 8 MB tail takes more than one tick');
  assert.ok(ticks.every(b => b <= 4 * MB), `tick sizes ${ticks}`);
  const info = infos.get(file);
  assert.strictEqual(info.model, 'claude-opus-5-5');
  assert.strictEqual(info.context, 115);
  assert.strictEqual(info.reply.text, 'Câu trả lời cuối');
  assert.strictEqual(info.title, 'Phiên thử');
  assert.ok(info.offset === fs.statSync(file).size);
});

test('budget is shared round-robin across files, never exceeded in total', () => {
  const files = [1, 2, 3].map(i => makeTranscript(`rr${i}.jsonl`, 6 * MB, [assistant(`r${i}`, i, `reply ${i}`)]));
  const infos = new Map();
  const q = createScanQueue(infos, { budget: 4 * MB, tailBytes: 8 * MB });
  for (const f of files) q.enqueue(f);
  q.drain(4 * MB);
  assert.ok(q.stats().lastTickBytes <= 4 * MB);
  // Every file got some bytes in the first tick.
  for (const f of files) assert.ok(infos.get(f).offset > 0, `${path.basename(f)} was not read`);
  drainAll(q, 4 * MB);
  for (const [i, f] of files.entries()) assert.strictEqual(infos.get(f).reply.text, `reply ${i + 1}`);
});

test('a tail start in the middle of a line skips that cut line', () => {
  // One long line straddles the tail start; a valid assistant line follows.
  const file = path.join(tmp, 'cut.jsonl');
  fs.writeFileSync(file, filler(3 * MB) + assistant('c1', 7, 'after the cut'));
  const infos = new Map();
  const q = createScanQueue(infos, { budget: 4 * MB, tailBytes: 1 * MB });
  q.enqueue(file, { tail: true });
  drainAll(q, 4 * MB);
  const info = infos.get(file);
  assert.strictEqual(info.reply.text, 'after the cut');
  assert.strictEqual(info.restLen, 0);
});

test('a 6 MB line is joined across ticks and parsed once complete', () => {
  const big = 'y'.repeat(6 * MB);
  const file = path.join(tmp, 'long-line.jsonl');
  fs.writeFileSync(file, assistant('l1', 3, big) + assistant('l2', 4, 'next'));
  const infos = new Map();
  const q = createScanQueue(infos, { budget: 4 * MB, tailBytes: 8 * MB });
  q.enqueue(file);
  q.drain(4 * MB);
  assert.strictEqual(infos.get(file).reply, null, 'nothing parsed from half a line');
  drainAll(q, 4 * MB);
  const info = infos.get(file);
  assert.strictEqual(info.reply.text, 'next');
  assert.strictEqual(info.outDone, 3, 'the long message counted once');
});

test('workflow agent files are read from the start, so output totals are complete', () => {
  const lines = [];
  for (let i = 0; i < 40; i++) lines.push(assistant(`w${i}`, 100, 'step'));
  const file = makeTranscript('agent-abc.jsonl', 0, lines);
  fs.appendFileSync(file, filler(9 * MB)); // grows past the tail size afterwards
  const infos = new Map();
  const q = createScanQueue(infos, { budget: 4 * MB, tailBytes: 8 * MB });
  q.enqueue(file); // no tail option
  drainAll(q, 4 * MB);
  const info = infos.get(file);
  assert.strictEqual(info.outDone + info.lastMsg.out, 4000);
});

test('appended bytes are picked up on the next enqueue; a truncated file starts over', () => {
  const file = path.join(tmp, 'grow.jsonl');
  fs.writeFileSync(file, assistant('g1', 1, 'first'));
  const infos = new Map();
  const q = createScanQueue(infos, { budget: 4 * MB, tailBytes: 8 * MB });
  q.enqueue(file); drainAll(q, 4 * MB);
  fs.appendFileSync(file, assistant('g2', 2, 'second'));
  q.enqueue(file); drainAll(q, 4 * MB);
  assert.strictEqual(infos.get(file).reply.text, 'second');
  fs.writeFileSync(file, assistant('g3', 3, 'rewritten'));
  q.enqueue(file); drainAll(q, 4 * MB);
  assert.strictEqual(infos.get(file).reply.text, 'rewritten');
});

test('a multi-byte character split by a tick boundary is not corrupted', () => {
  const file = path.join(tmp, 'utf8.jsonl');
  const text = 'Tiếng Việt có dấu ' + 'ă'.repeat(200000);
  fs.writeFileSync(file, assistant('u1', 1, text));
  const infos = new Map();
  const q = createScanQueue(infos, { budget: 64 * 1024, tailBytes: 8 * MB });
  q.enqueue(file);
  drainAll(q, 64 * 1024 + 1); // odd budget so some boundary falls inside a 2-byte character
  assert.ok(infos.get(file).reply.text.startsWith('Tiếng Việt có dấu ăăă'));
  assert.ok(!infos.get(file).reply.text.includes('�'));
});
