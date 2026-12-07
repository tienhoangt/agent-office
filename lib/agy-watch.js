// Antigravity CLI (agy) opened by the owner in a terminal of its own, shown as a coordinator with
// provider 'agy'. agy has no hooks, so this module watches what agy leaves on disk:
// - the running agy.exe processes (one background CIM query every PROCESS_MS): the only signal of
//   "open". presence/*.lock files are never removed when agy exits, so they are not used.
// - log/cli-<start time>.log, one per agy process: its workspace, the conversation it works on and
//   when a user message is sent. The log of a process is the one whose name is closest to the
//   process start time.
// - conversations/<id>.db and .db-wal sizes (not mtimes: other processes touch the .db-shm files)
//   and new lines of history.jsonl: activity, so the character works and then goes idle.
// On macOS and Linux the processes come from /proc or ps (lib/platform-process.js); the data folder
// is assumed to be the same ~/.gemini/antigravity-cli there (not yet confirmed on a real machine).
// Without a usable process list (the query keeps failing) only recent activity is
// shown: sessions from history.jsonl keyed by conversationId, else by workspace (two sessions in one
// workspace without a conversationId become one character), gone after 30 minutes of silence.
// Nothing of a prompt (history "display", log text) is kept or sent to the page: the activity shown
// is a fixed label.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const platformProcess = require('./platform-process');

const DEFAULTS = {
  pollMs: 3000,            // file scan; fs.watch only makes it come sooner
  processMs: 10000,        // CIM query interval
  processTimeoutMs: 15000,
  processFailLimit: 3,     // failed queries in a row before falling back to "recent activity"
  idleAfterMs: 20000,      // no activity this long: working -> idle
  recentMaxMs: 30 * 60000, // fallback sessions silent this long leave
  subagentTimeoutMs: 10 * 60000, // silent subagent marked done after 10m
  logMatchMs: 15000,       // log file name vs process start time
  rewatchMs: 30000,
  saveDelayMs: 2000,
  readMaxBytes: 4 * 1024 * 1024,
};
const LABEL = { working: 'Đang xử lý yêu cầu', idle: 'Rảnh' };
const SUBAGENT_LABEL = { working: 'Đang thực hiện', done: 'Hoàn thành' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBAGENT_CREATED_RE = /Created the following subagent:\s*\{[\s\S]*?"conversationId"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i;
const SENDER_RE = /\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;
const AGY_TOOL_MODE = {
  read_file: 'research', search_web: 'research', list_dir: 'research', grep_search: 'research', find_by_name: 'research',
  run_command: 'shell',
  edit_file: 'code', write_file: 'code',
  invoke_subagent: 'plan', run_workflow: 'plan', define_subagent: 'plan', send_message: 'plan',
};
const SAFE_TOOL_NAME = /^[\w.-]{1,64}$/;
const LOG_NAME = /^cli-(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.log$/;

// Antigravity transcript.jsonl encodes tool_calls[].args values as JSON strings (e.g. "\"Explore\"").
function unquoteArg(v) {
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try { const parsed = JSON.parse(s); if (typeof parsed === 'string') s = parsed; } catch { /* keep trimmed */ }
  }
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s || null;
}

function stepTimeMs(e, fallback) {
  const t = e && typeof e.created_at === 'string' ? Date.parse(e.created_at) : NaN;
  return Number.isFinite(t) ? t : fallback;
}
// agy subcommands: not an interactive session.
const SUBCOMMANDS = new Set(['acp', 'agent', 'agents', 'changelog', 'help', 'install', 'mcp', 'mic-serve', 'models']);
const PRINT_FLAGS = new Set(['-p', '--print', '--prompt', '--bg-updater']);

// Splits a Windows command line on spaces outside double quotes (enough to find flags).
function tokens(cmd) {
  return (String(cmd || '').match(/"[^"]*"|\S+/g) || []).map(t => t.replace(/^"|"$/g, ''));
}

// An agy process the owner works in: not started by another agy process (helpers, the updater),
// not a print-mode call (those are shown as calls of the Claude session that runs them) and not a
// subcommand.
function isInteractive(proc, agyPids) {
  if (agyPids.has(proc.ppid)) return false;
  const args = tokens(proc.commandLine).slice(1);
  if (args.some(a => PRINT_FLAGS.has(a.split('=')[0]))) return false;
  return !(args[0] && SUBCOMMANDS.has(args[0]));
}

// cli-20261206_130525.log -> local time in ms, or null.
function logStartTime(name) {
  const m = LOG_NAME.exec(name);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(t) ? t : null;
}

// glog prefix "I1206 13:05:29.785067" -> local time in ms (the year is the current one, or the
// previous one for a date that would lie in the future), or null.
function logLineTime(line, nowMs) {
  const m = /^[IWEF](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})/.exec(line);
  if (!m) return null;
  const year = new Date(nowMs).getFullYear();
  let t = new Date(year, +m[1] - 1, +m[2], +m[3], +m[4], +m[5], +m[6]).getTime();
  if (t > nowMs + 86400000) t = new Date(year - 1, +m[1] - 1, +m[2], +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(t) ? t : null;
}

const sameDir = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const localPath = v => (typeof v === 'string' && v && v.length <= 1024 && path.isAbsolute(v) && !/^[\\/]{2}/.test(v) && !v.includes('\0') ? v : null);
const wsKey = ws => `ws-${crypto.createHash('sha1').update(path.resolve(ws).toLowerCase()).digest('hex').slice(0, 12)}`;

// Complete lines appended since state.offset (state: { offset, rest }). A file shorter than the
// offset was replaced or truncated: start again at its end. Reads at most maxBytes per call.
function readNewLines(file, state, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < state.offset) { state.offset = size; state.rest = ''; return []; }
    if (size === state.offset) return [];
    const len = Math.min(size - state.offset, maxBytes);
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, state.offset);
    state.offset += n;
    const lines = (state.rest + buf.subarray(0, n).toString('utf8')).split('\n');
    state.rest = lines.pop().slice(-65536);
    return lines.map(l => l.replace(/\r$/, '')).filter(Boolean);
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch { return null; }
}

// One background query for every agy.exe: [{ pid, ppid, created, commandLine }], or null when the
// query failed. created is the process start in epoch ms.
const CIM_SCRIPT = "$r = @(Get-CimInstance -ClassName Win32_Process -Filter 'Name=''agy.exe''' -ErrorAction Stop | "
  + "Select-Object ProcessId,ParentProcessId,CommandLine,@{n='Created';e={if ($_.CreationDate) { [string]$_.CreationDate.ToFileTimeUtc() }}}); "
  + 'ConvertTo-Json -Compress -Depth 2 -InputObject $r';
function cimAgyProcesses(timeout = DEFAULTS.processTimeoutMs) {
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CIM_SCRIPT],
      { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err) return resolve(null);
        try { resolve(parseProcessRows(JSON.parse(stdout))); } catch { resolve(null); }
      });
  });
}

// Rows of the CIM query (or of a test file) -> process list; null when the shape is wrong.
function parseProcessRows(rows) {
  if (!Array.isArray(rows)) return null;
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const pid = Number(r.ProcessId ?? r.pid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    let created = Number(r.created);
    if (!Number.isFinite(created) && r.Created) created = Number(r.Created) / 1e4 - 11644473600000; // FILETIME
    out.push({
      pid, ppid: Number(r.ParentProcessId ?? r.ppid) || 0,
      created: Number.isFinite(created) ? Math.round(created) : 0,
      commandLine: typeof (r.CommandLine ?? r.commandLine) === 'string' ? (r.CommandLine ?? r.commandLine) : '',
    });
  }
  return out;
}

// home: the agy data folder (~/.gemini/antigravity-cli). stateFile: where the history offset is
// kept. listProcesses: async () => process list | null, or null when there is no way to list them.
// upsert / remove / upsertSubagent: external-session methods of the server.
function createAgyWatcher({
  home, stateFile, listProcesses, upsert, remove, upsertSubagent = null,
  hasHookSession = null, registerSubagentConv = null, now = Date.now, options = {},
}) {
  const o = { ...DEFAULTS, ...options };
  const historyFile = path.join(home, 'history.jsonl');
  const logDir = path.join(home, 'log');
  const convDir = path.join(home, 'conversations');
  const brainDir = path.join(home, 'brain');
  const procs = new Map();     // `${pid}-${created}` -> process session
  const recent = new Map();    // fallback sessions, keyed by conversationId or workspace hash
  const dbSizes = new Map();   // file -> last seen size
  const history = { offset: 0, rest: '' };
  const published = new Map(); // sessionId -> signature last sent to upsert
  const logged = new Set();
  let processesKnown = !!listProcesses;
  let failures = 0;
  let querying = false;
  let watcher = null;
  let watchTriedAt = 0;
  let timers = [];
  let scanSoon = null;
  let saveTimer = null;
  let savedOffset = -1;
  let modelCache = { at: 0, model: null };

  function logOnce(what, e) {
    const key = `${what}:${(e && e.code) || (e && e.message) || e}`;
    if (logged.has(key) || logged.size > 50) return;
    logged.add(key);
    console.error(`agy watch: ${what}:`, (e && e.message) || e);
  }

  // ---------- history offset: survives restarts, never replays old lines ----------
  function loadOffset() {
    const size = fileSize(historyFile);
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')).historyOffset; } catch (e) {
      if (e.code !== 'ENOENT') logOnce('state file unreadable', e);
    }
    // A saved offset past the end means the file was rotated: start at its end.
    history.offset = size === null ? 0 : Number.isInteger(saved) && saved >= 0 && saved <= size ? saved : size;
    savedOffset = saved === history.offset ? saved : -1; // a new start point is written soon
    saveOffsetSoon();
  }

  function saveOffsetSoon() {
    if (saveTimer || history.offset === savedOffset) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveOffset();
    }, o.saveDelayMs);
    saveTimer.unref();
  }

  function saveOffset() {
    if (history.offset === savedOffset) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ historyOffset: history.offset }));
      fs.renameSync(tmp, stateFile);
      savedOffset = history.offset;
    } catch (e) { logOnce('state file write failed', e); }
  }

  // The model agy uses by default ("model" in its settings), read at most once a minute.
  function defaultModel() {
    if (now() - modelCache.at < 60000) return modelCache.model;
    let model = null;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')).model;
      if (typeof m === 'string' && m.trim()) model = m.trim().slice(0, 60);
    } catch { /* no settings: unknown */ }
    modelCache = { at: now(), model };
    return model;
  }

  const touch = (s, t) => { if (Number.isFinite(t) && t > s.lastActivity) s.lastActivity = Math.min(t, now()); };

  // ---------- per-process log ----------
  function matchLog(s) {
    let names;
    try { names = fs.readdirSync(logDir); } catch { return; }
    const taken = new Set([...procs.values()].map(p => p.log && p.log.file).filter(Boolean));
    let best = null;
    for (const name of names) {
      const t = logStartTime(name);
      const file = path.join(logDir, name);
      if (t === null || taken.has(file)) continue;
      const d = Math.abs(t - s.created);
      if (d <= o.logMatchMs && (!best || d < best.d)) best = { file, d };
    }
    if (best) s.log = { file: best.file, offset: 0, rest: '' };
  }

  function readLog(s) {
    if (!s.log) matchLog(s);
    if (!s.log) return;
    let lines;
    try { lines = readNewLines(s.log.file, s.log, o.readMaxBytes); } catch (e) {
      if (e.code !== 'ENOENT') logOnce('log unreadable', e);
      return;
    }
    for (const line of lines) {
      let m = /Initializing CLI store manager for workspace (.+?)\s*$/.exec(line);
      if (m && localPath(m[1])) s.cwd = m[1];
      m = /\b(?:Created|Streaming|Sending user message to|Forwarding user message to) conversation ([0-9a-f-]{36})\b/i.exec(line);
      if (m && UUID.test(m[1])) s.conv = m[1].toLowerCase();
      m = /selected model override to backend: label="([^"]{1,60})"/.exec(line);
      if (m) s.model = m[1];
      if (/Sending user message to conversation|HandleUserInput called|streamGenerateContent/.test(line)) {
        touch(s, logLineTime(line, now()) ?? now());
      }
    }
  }

  // A conversation database that grew: its session is working.
  function readDb(s) {
    if (!s.conv) return;
    for (const ext of ['.db', '.db-wal']) {
      const file = path.join(convDir, s.conv + ext);
      const size = fileSize(file);
      if (size === null) continue;
      const before = dbSizes.get(file);
      dbSizes.set(file, size);
      if (before !== undefined && before !== size) touch(s, now());
    }
  }

  // ---------- transcript.jsonl: real Antigravity subagents (invoke_subagent) ----------
  const transcriptFileOf = convId => path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');

  function parentTargetId(s) {
    if (s.conv && hasHookSession && hasHookSession('agy', s.conv)) return s.conv;
    return s.sessionId;
  }

  function readSubagentTranscript(s, sub) {
    if (sub.status !== 'working') return;
    if (!sub.transcript) sub.transcript = { file: transcriptFileOf(sub.id), offset: 0, rest: '' };
    let lines;
    try { lines = readNewLines(sub.transcript.file, sub.transcript, o.readMaxBytes); } catch (e) {
      if (e.code !== 'ENOENT') logOnce('subagent transcript unreadable', e);
      return;
    }
    for (const line of lines) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== 'object') continue;
      const t = stepTimeMs(e, now());
      if (t > sub.lastActivity) sub.lastActivity = Math.min(t, now());
      touch(s, t);
      if (e.type === 'PLANNER_RESPONSE') {
        if (typeof e.model === 'string' && e.model.trim()) sub.model = e.model.trim().slice(0, 60);
        const calls = Array.isArray(e.tool_calls) ? e.tool_calls : [];
        if (calls.length) {
          const lastTool = calls[calls.length - 1] && typeof calls[calls.length - 1].name === 'string' ? calls[calls.length - 1].name : null;
          if (lastTool && SAFE_TOOL_NAME.test(lastTool)) {
            sub.tool = lastTool;
            sub.mode = AGY_TOOL_MODE[lastTool] || null;
          }
          if (calls.some(c => c && c.name === 'send_message')) sub.sentReply = true;
        } else if (e.status === 'DONE' && sub.sentReply) {
          sub.status = 'done';
        }
      }
    }
    if (sub.status === 'working' && now() - sub.lastActivity > o.subagentTimeoutMs) sub.status = 'done';
  }

  function publishSubagents(s) {
    if (!upsertSubagent || !s.subagents || !s.subagents.size) return;
    const targetParent = parentTargetId(s);
    for (const sub of s.subagents.values()) {
      if (sub.historicalDone) continue;
      if (registerSubagentConv && !sub.registered) {
        sub.registered = true;
        try { registerSubagentConv(sub.id, 'agy', targetParent); } catch { /* ignore */ }
      }
      const activity = sub.status === 'done'
        ? SUBAGENT_LABEL.done
        : sub.tool ? `${sub.tool}` : (sub.role || SUBAGENT_LABEL.working);
      const sig = `${targetParent}|${sub.status}|${sub.type}|${sub.role || ''}|${sub.tool || ''}|${sub.model || ''}`;
      if (sub.publishedSig === sig) continue;
      try {
        const res = upsertSubagent({
          provider: 'agy',
          sessionId: targetParent,
          subagentId: sub.id,
          type: sub.type,
          name: sub.role || sub.type,
          description: sub.role || '',
          status: sub.status,
          activity,
          mode: sub.status === 'done' ? null : (sub.mode || 'plan'),
          tool: sub.status === 'done' ? null : sub.tool,
          model: sub.model || s.model || defaultModel(),
        });
        if (res || sub.status === 'done') sub.publishedSig = sig;
      } catch (e) { logOnce('subagent upsert failed', e); }
    }
  }

  function readTranscript(s) {
    if (!s.conv) return;
    if (!s.transcript || s.transcript.conv !== s.conv) {
      s.transcript = { conv: s.conv, file: transcriptFileOf(s.conv), offset: 0, rest: '', primed: false };
      s.pendingInvokes = [];
      s.subagents = new Map();
    }
    let lines;
    try { lines = readNewLines(s.transcript.file, s.transcript, o.readMaxBytes); } catch (e) {
      if (e.code !== 'ENOENT') logOnce('transcript unreadable', e);
      return;
    }
    const priming = !s.transcript.primed;
    for (const line of lines) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== 'object') continue;
      const t = stepTimeMs(e, now());
      if (e.type === 'PLANNER_RESPONSE') {
        if (typeof e.model === 'string' && e.model.trim()) s.model = e.model.trim().slice(0, 60);
        if (!priming) touch(s, t);
        const calls = Array.isArray(e.tool_calls) ? e.tool_calls : [];
        for (const tc of calls) {
          if (!tc || tc.name !== 'invoke_subagent') continue;
          const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
          const type = (unquoteArg(args.TypeName) || 'subagent').slice(0, 64);
          const role = unquoteArg(args.Role);
          const model = unquoteArg(args.Model);
          s.pendingInvokes.push({ type, role: role ? role.slice(0, 60) : null, model: model && model !== 'inherit' ? model.slice(0, 60) : null, at: t });
          if (s.pendingInvokes.length > 50) s.pendingInvokes.shift();
        }
      } else if (e.type === 'GENERIC' && typeof e.content === 'string') {
        const m = SUBAGENT_CREATED_RE.exec(e.content);
        if (m) {
          const subId = m[1].toLowerCase();
          const inv = s.pendingInvokes.shift() || { type: 'subagent', role: null, model: null };
          if (!s.subagents.has(subId)) {
            s.subagents.set(subId, {
              id: subId, type: inv.type, role: inv.role, model: inv.model,
              status: 'working', startedAt: t, lastActivity: t, tool: null, mode: 'plan',
              transcript: null, sentReply: false, publishedSig: null, registered: false, historicalDone: false,
            });
          }
          if (!priming) touch(s, t);
        }
      } else if (e.type === 'SYSTEM_MESSAGE' && typeof e.content === 'string') {
        SENDER_RE.lastIndex = 0;
        let sm;
        while ((sm = SENDER_RE.exec(e.content)) !== null) {
          const sub = s.subagents.get(sm[1].toLowerCase());
          if (sub) {
            sub.status = 'done';
            if (priming) sub.historicalDone = true;
          }
        }
        if (!priming) touch(s, t);
      }
    }
    if (priming) {
      s.transcript.primed = true;
      // Historical subagents from earlier turns that are stale are never replayed.
      for (const sub of s.subagents.values()) {
        if (sub.status === 'working' && now() - sub.startedAt > o.subagentTimeoutMs) {
          sub.status = 'done';
          sub.historicalDone = true;
        }
      }
    }
    for (const sub of s.subagents.values()) readSubagentTranscript(s, sub);
  }

  // ---------- history.jsonl ----------
  function readHistory() {
    let lines;
    try { lines = readNewLines(historyFile, history, o.readMaxBytes); } catch (e) {
      if (e.code !== 'ENOENT') logOnce('history unreadable', e);
      return;
    }
    saveOffsetSoon();
    for (const line of lines) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== 'object') continue;
      const t = Number(e.timestamp);
      const ws = localPath(e.workspace);
      const conv = typeof e.conversationId === 'string' && UUID.test(e.conversationId) ? e.conversationId.toLowerCase() : null;
      if (!Number.isFinite(t) || (!ws && !conv)) continue;
      if (processesKnown) {
        const all = [...procs.values()];
        const s = (conv && all.find(p => p.conv === conv))
          || all.filter(p => ws && sameDir(p.cwd, ws)).sort((a, b) => b.lastActivity - a.lastActivity)[0];
        if (!s) continue;
        if (conv && !s.conv) s.conv = conv;
        touch(s, t);
      } else {
        if (now() - t > o.recentMaxMs) continue;
        const key = conv || wsKey(ws);
        let s = recent.get(key);
        if (!s) recent.set(key, s = { sessionId: key, cwd: ws, conv, lastActivity: 0 });
        if (ws) s.cwd = ws;
        touch(s, t);
      }
    }
  }

  // ---------- publish to the office ----------
  function publish(s) {
    // If official agy hooks already own this conversation as a coordinator, yield coordinator
    // ownership so the user never sees two characters for the same session.
    if (s.conv && hasHookSession && hasHookSession('agy', s.conv)) {
      if (published.has(s.sessionId)) unpublish(s.sessionId);
      s.yieldedToHook = true;
      publishSubagents(s);
      return;
    }
    const status = now() - s.lastActivity < o.idleAfterMs ? 'working' : 'idle';
    const model = s.model || defaultModel();
    const sig = `${status}|${s.cwd || ''}|${model || ''}`;
    if (published.get(s.sessionId) !== sig) {
      try {
        upsert({ provider: 'agy', sessionId: s.sessionId, cwd: s.cwd || null, status, activity: LABEL[status], model });
        published.set(s.sessionId, sig);
      } catch (e) { logOnce('upsert failed', e); }
    }
    publishSubagents(s);
  }

  function unpublish(sessionId) {
    published.delete(sessionId);
    try { remove(`agy:${sessionId}`); } catch (e) { logOnce('remove failed', e); }
  }

  // ---------- one scan of the files (poll tick, or soon after a change) ----------
  function scan() {
    try {
      for (const s of procs.values()) readLog(s);
      readHistory();
      for (const s of procs.values()) { readDb(s); readTranscript(s); publish(s); }
      if (!processesKnown) {
        for (const [key, s] of recent) {
          if (now() - s.lastActivity > o.recentMaxMs) { recent.delete(key); unpublish(s.sessionId); }
          else { readDb(s); readTranscript(s); publish(s); }
        }
      }
    } catch (e) { logOnce('scan failed', e); }
  }

  // ---------- process list ----------
  function applyProcesses(list) {
    const agyPids = new Set(list.map(p => p.pid));
    const live = new Set();
    for (const p of list) {
      if (!isInteractive(p, agyPids)) continue;
      const key = `${p.pid}-${p.created}`;
      live.add(key);
      if (procs.has(key)) continue;
      // A new process counts as active from its start, so it shows up working until it settles.
      procs.set(key, { sessionId: key, pid: p.pid, created: p.created, cwd: null, conv: null, model: null, log: null,
        transcript: null, pendingInvokes: [], subagents: new Map(), yieldedToHook: false,
        lastActivity: Math.min(p.created || 0, now()) });
    }
    for (const [key, s] of procs) {
      if (live.has(key)) continue;
      procs.delete(key);
      unpublish(s.sessionId);
      if (s.yieldedToHook && s.conv) unpublish(s.conv);
    }
    // Processes are the truth again: drop what was shown from history alone.
    for (const s of recent.values()) unpublish(s.sessionId);
    recent.clear();
  }

  async function refreshProcesses() {
    if (!listProcesses || querying) return; // the previous query is still running: skip this beat
    querying = true;
    let list = null;
    try { list = await listProcesses(); } catch (e) { logOnce('process query failed', e); }
    finally { querying = false; }
    try {
      if (!Array.isArray(list)) {
        if (++failures >= o.processFailLimit && processesKnown) {
          processesKnown = false;
          logOnce('process query keeps failing, showing recent activity only', 'fallback');
          for (const s of procs.values()) unpublish(s.sessionId);
          procs.clear();
        }
        return;
      }
      failures = 0;
      processesKnown = true;
      applyProcesses(list);
      scan();
    } catch (e) { logOnce('process update failed', e); }
  }

  // ---------- fs.watch, with the poll as the fallback ----------
  function startWatch() {
    watchTriedAt = now();
    if (watcher || fileSize(home) === null) return;
    try {
      watcher = fs.watch(home, { recursive: true, persistent: false }, () => {
        if (scanSoon) return;
        scanSoon = setTimeout(() => { scanSoon = null; scan(); }, 200);
        scanSoon.unref();
      });
      // An unhandled 'error' (e.g. the folder was deleted) would take the whole server down.
      watcher.on('error', e => {
        logOnce('watch stopped, polling only', e);
        try { watcher.close(); } catch { /* already closed */ }
        watcher = null;
      });
    } catch (e) {
      watcher = null;
      if (e.code !== 'ENOENT') logOnce('watch unavailable, polling only', e);
    }
  }

  function start() {
    loadOffset();
    startWatch();
    timers.push(setInterval(() => {
      try {
        if (!watcher && now() - watchTriedAt > o.rewatchMs) startWatch();
      } catch (e) { logOnce('rewatch failed', e); }
      scan();
    }, o.pollMs));
    timers.push(setInterval(() => { refreshProcesses(); }, o.processMs));
    for (const t of timers) t.unref();
    refreshProcesses();
    scan();
  }

  function stop() {
    for (const t of timers) clearInterval(t);
    timers = [];
    clearTimeout(scanSoon);
    scanSoon = null;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    saveOffset();
    if (watcher) { try { watcher.close(); } catch { /* already closed */ } watcher = null; }
  }

  function status() {
    return {
      mode: processesKnown ? 'process' : 'recent',
      sessions: processesKnown ? procs.size : recent.size,
      watching: !!watcher,
    };
  }

  return { start, stop, scan, refreshProcesses, status, historyState: history };
}

// ---------- module interface (server.js) ----------
// CLAUDE_OFFICE_AGY_HOME: the agy data folder; an empty value or "off" turns the module off.
// CLAUDE_OFFICE_AGY_PROCESS_FILE (tests only): a JSON file with the process list to use instead of
// the CIM query.
let watcherInstance = null;

function processLister() {
  const file = process.env.CLAUDE_OFFICE_AGY_PROCESS_FILE;
  if (file) {
    return async () => {
      try { return parseProcessRows(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) {
        return e.code === 'ENOENT' ? [] : null;
      }
    };
  }
  return process.platform === 'win32' ? () => cimAgyProcesses() : unixAgyProcesses;
}

// macOS/Linux: the agy processes out of the full process list (lib/platform-process.js: /proc or
// ps), in the shape of the CIM rows; created is already epoch ms.
const isAgyProcess = p => p.name === 'agy' || path.posix.basename(String(p.args || '').split(/\s+/)[0]) === 'agy';
async function unixAgyProcesses() {
  const list = await platformProcess.listProcesses();
  if (!Array.isArray(list)) return null;
  return list.filter(isAgyProcess).map(p => ({ pid: p.pid, ppid: p.ppid, created: p.created, commandLine: p.args }));
}

module.exports = {
  name: 'agyWatch',
  init(ctx) {
    const env = process.env.CLAUDE_OFFICE_AGY_HOME;
    // Windows drops an empty variable from the environment, so "off" turns the module off too.
    if (env !== undefined && (env.trim() === '' || env.trim().toLowerCase() === 'off')) return;
    const home = path.resolve(env || path.join(os.homedir(), '.gemini', 'antigravity-cli'));
    watcherInstance = createAgyWatcher({
      home,
      stateFile: path.join(ctx.DATA_DIR, 'agy-watch.json'),
      listProcesses: processLister(),
      upsert: ctx.upsertExternalSession,
      upsertSubagent: ctx.upsertExternalSubagent,
      hasHookSession: ctx.hasExternalHookSession,
      registerSubagentConv: ctx.registerSubagentConversation,
      remove: ctx.removeExternalSession,
    });
    watcherInstance.start();
  },
  snapshot() {
    return { agyWatch: watcherInstance ? { enabled: true, ...watcherInstance.status() } : { enabled: false } };
  },
  createAgyWatcher, isInteractive, logStartTime, logLineTime, parseProcessRows, isAgyProcess, unquoteArg,
};
