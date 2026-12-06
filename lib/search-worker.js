// Worker for lib/session-index.js's pool: one job per worker, given in workerData.job.
//   { type: 'index', projectsDir, prev }  -> scanProjects result (the session index)
//   { type: 'text', files, q, from, to, timeZone, max, timeoutMs } -> searchText result
// Required from the main thread (tests), it only exports searchText.
'use strict';

const fs = require('fs');
const readline = require('readline');
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { chatTurn } = require('./transcript');
const { dayFormatter } = require('./history');

const SNIPPET_SIDE = 80;

// Case-insensitive plain-text search (never a user regex) through the user and assistant text turns
// of the given transcripts, by the same rules as the chat dialog: tool results, system reminders
// and other lines the user did not type are skipped. One hit per turn.
// files: [{ sessionId, transcript }], newest first. from/to: YYYY-MM-DD days (office time zone) the
// turn must fall in, or null. Stops at max hits or after timeoutMs (partial: true).
async function searchText({ files, q, from = null, to = null, timeZone = 'Asia/Bangkok', max = 100, timeoutMs = 10000 }) {
  const needle = String(q).toLowerCase();
  // A line holds the text JSON-escaped; only quotes, backslashes and control characters change, so
  // without them in the query the raw line must contain it too: a cheap test before JSON.parse.
  const rawTest = !/["\\\u0000-\u001f]/.test(needle);
  const dayOf = dayFormatter(timeZone);
  const deadline = Date.now() + timeoutMs;
  const results = [];
  let partial = false;
  let scanned = 0;
  for (const f of files) {
    if (results.length >= max || partial) break;
    const stream = fs.createReadStream(f.transcript);
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (Date.now() > deadline) { partial = true; break; }
        if (!(line.includes('"type":"user"') || line.includes('"type":"assistant"'))) continue;
        if (rawTest && !line.toLowerCase().includes(needle)) continue;
        const turn = chatTurn(line, Infinity);
        if (!turn) continue;
        const lower = turn.text.toLowerCase();
        const at = lower.indexOf(needle);
        if (at < 0) continue;
        if (turn.t && ((from && dayOf(turn.t) < from) || (to && dayOf(turn.t) > to))) continue;
        results.push({ sessionId: f.sessionId, t: turn.t, role: turn.role, ...snippetAround(turn.text, at, needle.length) });
        if (results.length >= max) break;
      }
      scanned++;
    } catch { /* a transcript removed or locked meanwhile: skip it */ } finally {
      lines.close();
      stream.destroy();
    }
  }
  return { results, partial, scanned };
}

// About SNIPPET_SIDE characters on each side of the hit, whitespace flattened one-for-one so the
// hit offsets stay valid. hit: [start, length] inside the snippet.
function snippetAround(text, at, len) {
  const start = Math.max(0, at - SNIPPET_SIDE);
  const end = Math.min(text.length, at + len + SNIPPET_SIDE);
  return { snippet: text.slice(start, end).replace(/\s/g, ' '), hit: [at - start, len], cutStart: start > 0, cutEnd: end < text.length };
}

async function runJob(job) {
  if (job.type === 'index') return require('./session-index').scanProjects(job.projectsDir, job.prev);
  if (job.type === 'text') return searchText(job);
  throw new Error(`unknown job ${job.type}`);
}

if (!isMainThread && parentPort && workerData && workerData.job) {
  runJob(workerData.job).then(
    result => parentPort.postMessage({ ok: true, result }),
    e => parentPort.postMessage({ ok: false, error: (e && e.message) || String(e) }));
}

module.exports = { searchText, snippetAround };
