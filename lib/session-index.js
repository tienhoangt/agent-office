// Index of every Claude Code session found under ~/.claude/projects, including sessions the office
// never saw through a hook, kept in data/session-index.json. Also the worker pool that runs the
// index scan and the transcript text search (lib/search-worker.js) off the event loop.
//
// The scan is incremental: a transcript is read again only when its size or mtime changed.
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Worker } = require('worker_threads');
const { chatTurn } = require('./transcript');

const SESSION_ID = /^[\w.-]{1,128}$/;
const HEAD_BYTES = 64 * 1024;      // cwd and startedAt come from the first lines that carry them
const FIRST_PROMPT_CHARS = 200;
const WORKER_FILE = path.join(__dirname, 'search-worker.js');
const SCAN_TIMEOUT_MS = 15 * 60000;

// One transcript, read as a stream: cwd and startedAt from the first line that has the field within
// the first 64 KB (real transcripts start with bookkeeping lines; cwd shows up around line 7), the
// first user turn, the last custom title (else the last AI-generated title) and the last time stamp.
// prev: the entry of an earlier read of this file when it only grew since (transcripts are
// append-only), so only the new bytes are read. A torn line at that offset fails to parse and is
// skipped.
async function readSessionMeta(file, st, prev = null) {
  const sessionId = path.basename(file).replace(/\.jsonl$/i, '');
  const grown = !!prev && st.size > prev.size && 'titleFrom' in prev; // an entry without titleFrom: read it all again
  const meta = { sessionId, transcript: file, cwd: null, title: null, titleFrom: null, firstPrompt: null, startedAt: null,
    lastAt: null, size: st.size, mtime: st.mtimeMs };
  if (grown) for (const k of ['cwd', 'title', 'titleFrom', 'firstPrompt', 'startedAt', 'lastAt']) meta[k] = prev[k] ?? null;
  let customTitle = meta.titleFrom === 'custom' ? meta.title : null;
  let aiTitle = meta.titleFrom === 'ai' ? meta.title : null;
  let bytes = grown ? prev.size : 0;
  const stream = fs.createReadStream(file, grown ? { start: prev.size } : {});
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const inHead = bytes < HEAD_BYTES;
      if (inHead) bytes += Buffer.byteLength(line) + 1;
      if (inHead && (meta.cwd === null || meta.startedAt === null) && (line.includes('"cwd":') || line.includes('"timestamp":'))) {
        let obj = null;
        try { obj = JSON.parse(line); } catch { /* a torn line */ }
        if (obj && meta.cwd === null && typeof obj.cwd === 'string' && obj.cwd) meta.cwd = obj.cwd;
        if (obj && meta.startedAt === null && typeof obj.timestamp === 'string') meta.startedAt = Date.parse(obj.timestamp) || null;
      }
      if (meta.firstPrompt === null && line.includes('"type":"user"')) {
        const turn = chatTurn(line, FIRST_PROMPT_CHARS);
        if (turn && turn.role === 'user') meta.firstPrompt = turn.text.replace(/\s+/g, ' ');
      }
      if (line.includes('"type":"custom-title"')) customTitle = titleOf(line, 'customTitle') ?? customTitle;
      else if (line.includes('"type":"ai-title"')) aiTitle = titleOf(line, 'aiTitle') ?? aiTitle;
      const ts = line.lastIndexOf('"timestamp":"');
      if (ts >= 0) {
        const t = Date.parse(line.slice(ts + 13, line.indexOf('"', ts + 13)));
        if (t) meta.lastAt = Math.max(meta.lastAt || 0, t);
      }
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  meta.title = customTitle || aiTitle;
  meta.titleFrom = customTitle ? 'custom' : aiTitle ? 'ai' : null;
  if (meta.lastAt === null) meta.lastAt = st.mtimeMs;
  if (meta.startedAt === null) meta.startedAt = meta.lastAt;
  return meta;
}

function titleOf(line, field) {
  try {
    const v = JSON.parse(line)[field];
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null;
  } catch { return null; }
}

// Walks <projectsDir>/<project>/<session>.jsonl (one level: subagent transcripts live deeper, in
// <session>/subagents/, and are left out). prev: earlier entries; unchanged files keep theirs.
// Returns { entries, reads } (reads: how many transcripts were read again).
async function scanProjects(projectsDir, prev = []) {
  const known = new Map(prev.map(e => [e.transcript, e]));
  const entries = [];
  let reads = 0;
  let dirs;
  try { dirs = await fs.promises.readdir(projectsDir, { withFileTypes: true }); } catch (e) {
    if (e.code === 'ENOENT') return { entries, reads };
    throw e;
  }
  for (const d of dirs) {
    if (!d.isDirectory() || d.name === 'subagents') continue;
    const dir = path.join(projectsDir, d.name);
    let files;
    try { files = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; } // removed meanwhile
    for (const f of files) {
      if (!f.isFile() || !/\.jsonl$/i.test(f.name) || !SESSION_ID.test(f.name.replace(/\.jsonl$/i, ''))) continue;
      const file = path.join(dir, f.name);
      let st;
      try { st = await fs.promises.stat(file); } catch { continue; }
      const old = known.get(file);
      if (old && old.size === st.size && old.mtime === st.mtimeMs) { entries.push(old); continue; }
      try {
        entries.push(await readSessionMeta(file, st, old));
        reads++;
      } catch { /* unreadable now (locked, removed): the next scan tries again */ }
    }
  }
  return { entries, reads };
}

// Runs jobs of lib/search-worker.js, one worker per job, at most `max` at a time across the
// server. A job started with a tab id cancels the earlier job of the same tab (queued or running),
// so one tab typing fast never holds the slots another tab needs.
function createWorkerPool({ max = 2, queueMax = 8, hardTimeoutMs = 20000, workerFile = WORKER_FILE } = {}) {
  const queue = [];
  const running = new Set();
  const byTab = new Map(); // tab -> its current task

  function cancelled() { return Object.assign(new Error('cancelled'), { cancelled: true }); }

  function finish(task, err, result) {
    if (task.done) return;
    task.done = true;
    clearTimeout(task.timer);
    running.delete(task);
    if (task.tab && byTab.get(task.tab) === task) byTab.delete(task.tab);
    if (task.worker) task.worker.terminate().catch(() => {});
    if (err) task.reject(err); else task.resolve(result);
    pump();
  }

  function pump() {
    while (running.size < max && queue.length) start(queue.shift());
  }

  function start(task) {
    running.add(task);
    let worker;
    try { worker = new Worker(workerFile, { workerData: { job: task.job } }); } catch (e) { return finish(task, e); }
    task.worker = worker;
    task.timer = setTimeout(() => finish(task, new Error('search worker timed out')), task.timeoutMs);
    worker.once('message', m => (m && m.ok ? finish(task, null, m.result) : finish(task, new Error((m && m.error) || 'search worker failed'))));
    worker.once('error', e => finish(task, e));
    worker.once('exit', code => finish(task, new Error(`search worker exited (${code})`)));
  }

  // timeoutMs: the worker is stopped after this long (a text search ends itself at its own limit
  // first; the first index scan of a large folder may need minutes).
  function run(job, { tab = null, timeoutMs = hardTimeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const task = { job, tab, timeoutMs, resolve, reject, done: false, worker: null, timer: null };
      if (tab) {
        const old = byTab.get(tab);
        if (old) {
          const i = queue.indexOf(old);
          if (i >= 0) queue.splice(i, 1);
          finish(old, cancelled());
        }
        byTab.set(tab, task);
      }
      if (queue.length >= queueMax) {
        if (tab) byTab.delete(tab);
        return reject(Object.assign(new Error('busy'), { busy: true }));
      }
      queue.push(task);
      pump();
    });
  }

  return { run, stats: () => ({ running: running.size, queued: queue.length }) };
}

// The index kept in memory and in data/session-index.json, refreshed in the pool at start and every
// intervalMs. log(text) reports failures (the index then keeps what it had).
function createSessionIndex({ projectsDir, file, pool, intervalMs = 10 * 60000, log = t => console.error(t) }) {
  let entries = new Map(); // transcript path -> entry
  let bySession = new Map(); // session id -> newest entry with that id
  let scanning = null;
  let scannedAt = 0;
  let ready;

  function setEntries(list) {
    entries = new Map(list.map(e => [e.transcript, e]));
    bySession = new Map();
    for (const e of list) {
      const old = bySession.get(e.sessionId);
      if (!old || (e.lastAt || 0) > (old.lastAt || 0)) bySession.set(e.sessionId, e);
    }
  }

  async function load() {
    try {
      const saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (saved && Array.isArray(saved.entries)) setEntries(saved.entries.filter(validEntry));
    } catch (e) {
      if (e.code !== 'ENOENT') log(`session index unreadable, rebuilding: ${e.message}`);
    }
  }

  async function save() {
    const tmp = `${file}.tmp`;
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, entries: [...entries.values()] }));
    await fs.promises.rename(tmp, file);
  }

  // One scan at a time; a call during a scan shares it.
  function refresh() {
    if (scanning) return scanning;
    scanning = pool.run({ type: 'index', projectsDir, prev: [...entries.values()] }, { timeoutMs: SCAN_TIMEOUT_MS })
      .then(async r => {
        setEntries(r.entries.filter(validEntry));
        scannedAt = Date.now();
        try { await save(); } catch (e) { log(`session index write failed: ${e.message}`); }
        return r;
      })
      .catch(e => { log(`session index scan failed: ${e.message}`); return null; })
      .finally(() => { scanning = null; });
    return scanning;
  }

  function start() {
    ready = load().then(refresh);
    setInterval(() => { refresh(); }, intervalMs).unref();
    return ready;
  }

  return {
    start, refresh,
    ready: () => ready || Promise.resolve(),
    get: id => bySession.get(id) || null,
    list: () => [...entries.values()],
    status: () => ({ indexing: !!scanning, scannedAt, sessions: entries.size }),
  };
}

function validEntry(e) {
  return !!e && typeof e.transcript === 'string' && typeof e.sessionId === 'string' && SESSION_ID.test(e.sessionId)
    && Number.isFinite(e.size) && Number.isFinite(e.mtime);
}

module.exports = { readSessionMeta, scanProjects, createWorkerPool, createSessionIndex, SESSION_ID };
