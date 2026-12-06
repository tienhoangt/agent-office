// Incremental transcript reading for the live map: session title, model, context size, recent output
// tokens and the coordinator's latest reply.
//
// Reading happens off the hook path: callers enqueue a file and a background timer drains the queue
// with one byte budget per tick, shared round-robin between the queued files. Transcripts are
// append-only JSONL, so each file keeps its read offset; lines are split on the "\n" byte (never
// inside a multi-byte UTF-8 character) and a partial line waits, as Buffers, for its newline.
'use strict';

const fs = require('fs');
const { idsIn } = require('./session-inbox');

const OUTPUT_WINDOW_MS = 60000;
const REPLY_SNAPSHOT_CHARS = 300;               // coordinator reply text kept in the live snapshot
const TRANSCRIPT_LINE_MAX = 16 * 1024 * 1024;   // longer lines are skipped
const MIN_SLICE = 64 * 1024;                    // smallest read per file and turn

function short(text, max = 60) {
  if (text == null) return '';
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// Text of the visible blocks of a message (tool calls, tool results and thinking are skipped).
function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n\n');
}

function newInfo() {
  return { offset: 0, started: false, restParts: [], restLen: 0, skipping: false, title: null, model: null,
    context: null, reply: null, outputs: new Map(), checkedAt: 0, outDone: 0, lastMsg: { id: null, out: 0 },
    inboxSeen: new Set() };
}

// One assistant message can span several lines that repeat its usage; keep the highest output count
// per message id, and only messages from the last minute.
function readAssistant(info, line) {
  let obj;
  try { obj = JSON.parse(line); } catch { return; }
  const m = obj.message || {};
  if (m.model && m.model.startsWith('claude-')) info.model = m.model;
  // Latest reply text of the main conversation (the coordinator's answer shown on the map).
  if (!obj.isSidechain && m.model !== '<synthetic>') {
    const text = messageText(m.content).trim();
    if (text) info.reply = { text: short(text, REPLY_SNAPSHOT_CHARS), t: Date.parse(obj.timestamp) || Date.now() };
  }
  const u = m.usage;
  if (!u) return;
  info.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  // Running output total: lines of one message come together and repeat its usage.
  if (m.id && m.id === info.lastMsg.id) info.lastMsg.out = Math.max(info.lastMsg.out, u.output_tokens || 0);
  else { info.outDone += info.lastMsg.out; info.lastMsg = { id: m.id, out: u.output_tokens || 0 }; }
  const t = Date.parse(obj.timestamp) || 0;
  if (t < Date.now() - OUTPUT_WINDOW_MS || !m.id) return;
  const prev = info.outputs.get(m.id);
  info.outputs.set(m.id, { t, out: Math.max(prev ? prev.out : 0, u.output_tokens || 0) });
}

// Ids of messages from the page (wrapMessage in lib/session-inbox.js) that reached the
// conversation; the server confirms socket deliveries with them.
const INBOX_SEEN_MAX = 200;
function readInboxIds(info, line) {
  for (const id of idsIn(line)) {
    info.inboxSeen.add(id);
    if (info.inboxSeen.size > INBOX_SEEN_MAX) info.inboxSeen.delete(info.inboxSeen.values().next().value);
  }
}

function readLine(info, line) {
  if (line.includes('"type":"custom-title"')) {
    const m = line.match(/"customTitle":"((?:[^"\\]|\\.)*)"/);
    if (m) try { info.title = JSON.parse(`"${m[1]}"`); } catch { /* malformed escape: keep the old title */ }
  } else if (line.includes('"type":"assistant"')) {
    readAssistant(info, line);
  } else if (line.includes('"type":"user"') && line.includes('AgentOffice')) {
    readInboxIds(info, line);
  }
}

// Feeds a chunk of bytes into the line splitter of info.
function feed(info, buf) {
  let start = 0;
  for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10, start)) {
    const piece = buf.subarray(start, nl);
    start = nl + 1;
    if (info.skipping) { info.skipping = false; info.restParts = []; info.restLen = 0; continue; }
    const line = info.restLen ? Buffer.concat([...info.restParts, piece]) : piece;
    info.restParts = [];
    info.restLen = 0;
    if (line.length) readLine(info, line.toString('utf8'));
  }
  if (start < buf.length && !info.skipping) {
    const tail = buf.subarray(start);
    info.restParts.push(Buffer.from(tail)); // a copy, so the whole read buffer is not kept alive
    info.restLen += tail.length;
    // A line longer than TRANSCRIPT_LINE_MAX (or a file with no newline) is dropped, not buffered.
    if (info.restLen > TRANSCRIPT_LINE_MAX) { info.restParts = []; info.restLen = 0; info.skipping = true; }
  }
}

// Reads at most `budget` new bytes of file into info. On the first read with tailBytes, a large file
// is read from its last tailBytes only (the cut first line is skipped). Returns the bytes read.
function readSome(file, info, budget, tailBytes = 0) {
  let fd;
  let read = 0;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (!info.started) {
      info.started = true;
      if (tailBytes && size > tailBytes) { info.offset = size - tailBytes; info.skipping = true; }
    }
    if (size < info.offset) { // rewritten or truncated: start over
      info.offset = 0; info.restParts = []; info.restLen = 0; info.skipping = false;
    }
    const len = Math.min(budget, size - info.offset);
    if (len > 0) {
      const buf = Buffer.allocUnsafe(len);
      read = fs.readSync(fd, buf, 0, len, info.offset);
      info.offset += read;
      feed(info, read === len ? buf : buf.subarray(0, read));
    }
    info.done = info.offset >= size;
  } catch {
    info.done = true; // transcript missing or unreadable: keep what we have
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ }
  }
  return read;
}

function pruneOutputs(info, at = Date.now()) {
  const cutoff = at - OUTPUT_WINDOW_MS;
  for (const [id, o] of info.outputs) if (o.t < cutoff) info.outputs.delete(id);
}

// Queue of transcripts waiting to be read. infos is the shared file -> info map.
function createScanQueue(infos, { budget, tailBytes }) {
  const queue = [];            // file paths in round-robin order
  const queued = new Map();    // file -> { tail }
  let lastTickBytes = 0;
  let maxTickBytes = 0;

  function info(file) {
    let i = infos.get(file);
    if (!i) { i = newInfo(); infos.set(file, i); }
    return i;
  }

  // tail: read only the end of a large file the first time (main session transcripts).
  function enqueue(file, { tail = false } = {}) {
    if (!file) return null;
    const i = info(file);
    i.checkedAt = Date.now();
    if (!queued.has(file)) { queued.set(file, { tail }); queue.push(file); }
    return i;
  }

  // Reads up to the tick budget across the queued files. Returns the files that got new bytes.
  function drain(limit = budget) {
    const changed = new Set();
    let left = limit;
    while (left > 0 && queue.length) {
      const file = queue.shift();
      const opts = queued.get(file);
      const i = info(file);
      const slice = Math.min(left, Math.max(MIN_SLICE, Math.ceil(limit / (queue.length + 1))));
      const n = readSome(file, i, slice, opts.tail ? tailBytes : 0);
      left -= n;
      if (n) changed.add(file);
      // A read that returns nothing (file shrinking under us, odd file system) ends this file's
      // turn for now instead of spinning; the next enqueue tries again.
      if (i.done || !n) queued.delete(file);
      else queue.push(file); // more to read: back of the line
    }
    for (const i of infos.values()) pruneOutputs(i);
    lastTickBytes = limit - left;
    maxTickBytes = Math.max(maxTickBytes, lastTickBytes);
    return changed;
  }

  return {
    enqueue, drain, info,
    get size() { return queue.length; },
    stats: () => ({ queued: queue.length, lastTickBytes, maxTickBytes }),
  };
}

module.exports = { createScanQueue, newInfo, readSome, messageText, short, OUTPUT_WINDOW_MS };
