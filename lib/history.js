// Office history on disk: data/history/YYYY-MM-DD.jsonl (one file per day in the office time
// zone), plus the saved office state (data/office-state.json) that lets a restarted server bring
// back its coordinators and the sessions that left.
//
// Writes never block the hook path: append() only buffers, and one append-mode write stream takes
// a batch every flushMs. A failing stream is logged once, replaced at a later batch (growing
// delay), and reported through status() so the page can warn. Records still buffered or in flight
// are merged into every read; a record can reach the file twice (a flushSync at exit after the
// stream already wrote it), so reads drop repeated ids.
'use strict';

const fs = require('fs');
const path = require('path');
const { isSessionKey, PROVIDERS } = require('./session-key');

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const DAY_MS = 86400000;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 60000;
const LEFT_INDEX_MAX = 5000;

// Calendar day ("2026-12-06") of a time in a time zone.
function dayFormatter(timeZone) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return t => f.format(new Date(t));
}

// Whole days from day a back to day b ("2026-12-06" - "2026-11-06" = 30).
const dayNumber = d => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / DAY_MS;
const daysBetween = (a, b) => dayNumber(a) - dayNumber(b);

// Newest first: later time, then the larger id.
const newerFirst = (x, y) => (y.t - x.t) || ((y.id || 0) - (x.id || 0));

// Cursor of a page: "<t>-<id>" (records older than that record) or "d:<day>" (records of that day
// and older). null: start from the newest record.
function parseCursor(before) {
  if (before === undefined || before === null || before === '') return null;
  const s = String(before);
  const d = /^d:(\d{4}-\d{2}-\d{2})$/.exec(s);
  if (d) return { day: d[1] };
  const m = /^(\d{1,15})-(\d{1,15})$/.exec(s);
  if (!m) throw new Error('invalid cursor');
  return { t: Number(m[1]), id: Number(m[2]) };
}
const olderThan = (r, c) => r.t < c.t || (r.t === c.t && (r.id || 0) < c.id);

function parseLine(line) {
  if (!line) return null;
  try {
    const r = JSON.parse(line);
    return r && typeof r === 'object' && Number.isFinite(r.t) ? r : null;
  } catch { return null; } // a line cut by a crash
}

// options: dir, days (0 turns history off), timeZone, now(), flushMs, maxBuffer, log(text).
function createHistory({ dir, days = 30, timeZone = 'Asia/Bangkok', now = Date.now, flushMs = 1000,
  maxBuffer = 20000, log = text => console.error(text) } = {}) {
  const enabled = Number.isFinite(days) && days > 0;
  const dayOf = dayFormatter(timeZone);
  let buffer = [];         // { day, rec } not handed to the stream yet
  let inflight = [];       // records written to the stream, not confirmed yet
  let stream = null;
  let streamDay = null;
  let timer = null;
  let failing = false;     // the last write failed; status().error
  let retryAt = 0;
  let retryMs = RETRY_MIN_MS;
  const left = new Map();  // sessionKey -> latest session-left record
  let leftLoaded = false;

  const fileOf = day => path.join(dir, `${day}.jsonl`);

  function append(rec) {
    if (!enabled || !rec || !Number.isFinite(rec.t)) return;
    buffer.push({ day: dayOf(rec.t), rec });
    if (buffer.length > maxBuffer) buffer.splice(0, buffer.length - maxBuffer); // disk gone for long: keep the newest
    if (rec.kind === 'session-left') noteLeft(rec);
    schedule(flushMs);
  }

  function schedule(ms) {
    if (timer) return;
    timer = setTimeout(flush, Math.max(0, ms));
    if (timer.unref) timer.unref();
  }

  function fail(e, s) {
    if (s && s !== stream) return; // an old stream that was already replaced
    if (!failing) log(`history write failed (retrying): ${e && e.message}`);
    failing = true;
    retryAt = now() + retryMs;
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    if (stream) { stream.destroy(); stream = null; streamDay = null; }
    // What was in flight may not be on disk: written again with the next batch.
    buffer = inflight.map(rec => ({ day: dayOf(rec.t), rec })).concat(buffer);
    inflight = [];
    schedule(retryAt - now());
  }

  function openStream(day) {
    if (stream && streamDay === day) return stream;
    if (stream) stream.end(); // a new day: the old file is complete
    fs.mkdirSync(dir, { recursive: true });
    const s = fs.createWriteStream(fileOf(day), { flags: 'a' });
    s.on('error', e => fail(e, s));
    stream = s;
    streamDay = day;
    return s;
  }

  function flush() {
    timer = null;
    if (!buffer.length) return;
    if (failing && now() < retryAt) return schedule(retryAt - now());
    const batch = buffer;
    buffer = [];
    try {
      // Consecutive records of one day go to that day's file in one write.
      for (let i = 0; i < batch.length;) {
        const day = batch[i].day;
        const recs = [];
        while (i < batch.length && batch[i].day === day) recs.push(batch[i++].rec);
        const s = openStream(day);
        inflight.push(...recs);
        s.write(recs.map(r => `${JSON.stringify(r)}\n`).join(''), e => {
          if (e) return; // the 'error' handler re-queues
          const done = new Set(recs);
          inflight = inflight.filter(r => !done.has(r));
          if (failing && s === stream) { failing = false; retryMs = RETRY_MIN_MS; log('history write recovered'); }
        });
      }
    } catch (e) {
      // openStream could not create the folder: nothing of this batch was handed over after it.
      const handed = new Set(inflight);
      buffer = batch.filter(b => !handed.has(b.rec)).concat(buffer);
      fail(e, null);
    }
  }

  // At exit: everything not confirmed goes to disk synchronously (may repeat a few lines).
  function flushSync() {
    if (!enabled) return;
    clearTimeout(timer);
    timer = null;
    const all = inflight.map(rec => ({ day: dayOf(rec.t), rec })).concat(buffer);
    inflight = [];
    buffer = [];
    if (stream) { stream.destroy(); stream = null; streamDay = null; }
    if (!all.length) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const byDay = new Map();
      for (const { day, rec } of all) byDay.set(day, (byDay.get(day) || '') + `${JSON.stringify(rec)}\n`);
      for (const [day, text] of byDay) fs.appendFileSync(fileOf(day), text);
    } catch (e) { log(`history final write failed: ${e.message}`); }
  }

  // Days that have a file, newest first.
  function listDays() {
    try {
      return fs.readdirSync(dir).map(f => (DAY_FILE.exec(f) || [])[1]).filter(Boolean).sort().reverse();
    } catch { return []; }
  }

  // Not yet on disk: records of that day, for reads.
  const unsaved = day => [...inflight.filter(r => dayOf(r.t) === day), ...buffer.filter(b => b.day === day).map(b => b.rec)];

  // Records of one day, newest first, without repeats. match: a text every wanted line contains
  // (cheap filter before parsing). text: the file content when already read.
  function dayRecords(day, text, match) {
    const seen = new Set();
    const out = [];
    const add = r => {
      if (!r) return;
      if (r.id !== undefined) { if (seen.has(r.id)) return; seen.add(r.id); }
      out.push(r);
    };
    for (const line of (text || '').split('\n')) if (!match || line.includes(match)) add(parseLine(line));
    for (const r of unsaved(day)) if (!match || JSON.stringify(r).includes(match)) add(r);
    return out.sort(newerFirst);
  }

  // Startup only (synchronous): the newest `limit` records that pass filter, newest first, and
  // the largest id seen in the files read.
  function recentSync(limit, filter = () => true) {
    const out = [];
    let maxId = 0;
    if (!enabled) return { records: out, maxId };
    for (const day of listDays()) {
      let text = '';
      try { text = fs.readFileSync(fileOf(day), 'utf8'); } catch (e) { log(`history read failed: ${e.message}`); continue; }
      for (const r of dayRecords(day, text)) {
        if (Number.isFinite(r.id) && r.id > maxId) maxId = r.id;
        if (out.length < limit && filter(r)) out.push(r);
      }
      if (out.length >= limit) break;
    }
    return { records: out, maxId };
  }

  // One page, newest first: { items, next } where next is the cursor of the following page or
  // null when nothing older is left. At most maxFiles day files are read per page.
  async function page({ before = null, limit = 200, filter = () => true, match = null, maxFiles = 7 } = {}) {
    if (!enabled) return { items: [], next: null };
    const cursor = parseCursor(before);
    const startDay = cursor ? cursor.day || dayOf(cursor.t) : null;
    const all = listDays();
    const today = dayOf(now());
    if (!all.includes(today) && unsaved(today).length) { all.unshift(today); all.sort().reverse(); }
    const candidates = all.filter(d => !startDay || d <= startDay);
    const items = [];
    let read = 0;
    for (const day of candidates) {
      if (read >= maxFiles) return { items, next: `d:${day}` };
      read++;
      let text = '';
      try { text = await fs.promises.readFile(fileOf(day), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      for (const r of dayRecords(day, text, match)) {
        if (cursor && cursor.t !== undefined && !olderThan(r, cursor)) continue;
        if (!filter(r)) continue;
        items.push(r);
        if (items.length >= limit) return { items, next: `${r.t}-${r.id || 0}` };
      }
    }
    return { items, next: null };
  }

  // Files older than the retention go away: with days = 30 the newest 30 days stay (today and the
  // 29 before it).
  async function prune() {
    if (!enabled) return [];
    const today = dayOf(now());
    const removed = [];
    for (const day of listDays()) {
      if (daysBetween(today, day) < days) continue;
      try { await fs.promises.unlink(fileOf(day)); removed.push(day); } catch (e) { log(`history prune failed: ${e.message}`); }
    }
    for (const [key, r] of left) if (daysBetween(today, dayOf(r.t)) >= days) left.delete(key);
    return removed;
  }

  function sizeBytes() {
    let n = 0;
    for (const day of listDays()) { try { n += fs.statSync(fileOf(day)).size; } catch { /* removed meanwhile */ } }
    return n;
  }

  // ---------- sessions that left (rebuilt from the session-left records) ----------
  function noteLeft(rec) {
    if (!rec || !isSessionKey(rec.sessionKey)) return;
    const old = left.get(rec.sessionKey);
    if (old && old.t > rec.t) return;
    left.delete(rec.sessionKey); // re-inserted last: Map order is "most recently left" last
    left.set(rec.sessionKey, rec);
    if (left.size > LEFT_INDEX_MAX) left.delete(left.keys().next().value);
  }

  // Reads every day file once (in the background at startup) for its session-left records.
  async function loadLeftIndex() {
    if (!enabled || leftLoaded) return;
    for (const day of listDays().reverse()) {
      let text = '';
      try { text = await fs.promises.readFile(fileOf(day), 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) if (line.includes('"session-left"')) noteLeft(parseLine(line));
    }
    leftLoaded = true;
  }

  // Newest first.
  const leftSessions = () => [...left.values()].sort(newerFirst);
  const findLeft = key => left.get(key) || null;

  return {
    enabled, append, flush, flushSync, recentSync, page, prune, sizeBytes, loadLeftIndex, leftSessions, findLeft,
    dayOf,
    status: () => ({ enabled, error: failing }),
  };
}

// ---------- saved office state ----------
const SESSION_ID = /^[\w.-]{1,128}$/;
const MACHINE = /^[a-z0-9-]{1,32}$/;
const DEPARTMENTS = 10;
const str = (v, max) => (typeof v === 'string' && v && v.length <= max ? v : null);
const time = v => (Number.isFinite(v) && v > 0 ? v : null);
const localAbs = v => (typeof v === 'string' && v.length <= 1024 && path.isAbsolute(v) && !/^[\\/]{2}/.test(v) && !v.includes('\0') ? v : null);

// Shared fields of a coordinator or a session that left; null when the identity is invalid.
function cleanSession(s) {
  if (!s || typeof s !== 'object') return null;
  if (!isSessionKey(s.sessionKey) || !SESSION_ID.test(String(s.sessionId))) return null;
  if (!PROVIDERS.includes(s.provider) || !MACHINE.test(String(s.machine))) return null;
  return {
    sessionKey: s.sessionKey, sessionId: s.sessionId, provider: s.provider, machine: s.machine,
    name: str(s.name, 200), cwd: localAbs(s.cwd), transcript: localAbs(s.transcript),
    pid: Number.isInteger(s.pid) && s.pid > 0 ? s.pid : null, pidCreated: str(s.pidCreated, 40),
  };
}

// The saved state, checked field by field. A missing, unreadable or malformed file is an empty
// state (the office starts as it did before history existed).
function loadOfficeState(file, log = text => console.error(text)) {
  const empty = { seq: 0, recentSessions: [], coordinators: [] };
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') log(`office-state.json unreadable, starting empty: ${e.message}`);
    return empty;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { log('office-state.json malformed, starting empty'); return empty; }
  const list = v => (Array.isArray(v) ? v : []);
  return {
    seq: Number.isSafeInteger(raw.seq) && raw.seq > 0 ? raw.seq : 0,
    recentSessions: list(raw.recentSessions).slice(0, 50).map(r => {
      const s = cleanSession(r);
      return s && time(r.leftAt) ? { ...s, leftAt: r.leftAt, defaultName: str(r.defaultName, 200) } : null;
    }).filter(Boolean),
    coordinators: list(raw.coordinators).slice(0, 200).map(c => {
      const s = cleanSession(c);
      if (!s || !time(c.lastSeen)) return null;
      return {
        ...s, lastSeen: c.lastSeen, joinedAt: time(c.joinedAt) || c.lastSeen,
        dept: Number.isInteger(c.dept) && c.dept >= 0 && c.dept < DEPARTMENTS ? c.dept : null, pinHall: c.pinHall === true,
      };
    }).filter(Boolean),
  };
}

// Writes build() to file at most every delayMs after touch(), atomically (temp file + rename),
// and only when the content changed. flushSync() writes at once (exit).
function createStateSaver({ file, build, delayMs = 5000, log = text => console.error(text) }) {
  let timer = null;
  let last = '';
  let writing = false;
  let failed = false;
  const tmp = `${file}.tmp`;

  function text() {
    try { return JSON.stringify(build(), null, 1); } catch (e) { log(`office state not built: ${e.message}`); return null; }
  }
  const ok = () => { if (failed) log('office-state.json write recovered'); failed = false; };
  const bad = e => { if (!failed) log(`office-state.json write failed: ${e.message}`); failed = true; };

  async function save() {
    timer = null;
    if (writing) return touch(); // one write at a time; the next one picks up the change
    const t = text();
    if (t === null || t === last) return;
    writing = true;
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(tmp, t);
      await fs.promises.rename(tmp, file);
      last = t;
      ok();
    } catch (e) { bad(e); } finally { writing = false; }
  }

  function touch() {
    if (timer) return;
    timer = setTimeout(() => { save().catch(bad); }, delayMs);
    if (timer.unref) timer.unref();
  }

  function flushSync() {
    clearTimeout(timer);
    timer = null;
    const t = text();
    if (t === null || t === last) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, t);
      fs.renameSync(tmp, file);
      last = t;
    } catch (e) { bad(e); }
  }

  return { touch, save, flushSync };
}

module.exports = { createHistory, loadOfficeState, createStateSaver, parseCursor, dayFormatter };
