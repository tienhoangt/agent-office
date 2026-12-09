// Claude Office — tiny local server (no dependencies).
// POST /event  : receives Claude Code hook payloads (JSON) and updates office state.
// POST /event/socket, /event/ack : the session inbox address and acks from the hook (signed, lib/hook-auth.js).
// GET  /events : Server-Sent Events stream pushing the full state to browsers.
// GET  /state  : current state snapshot (JSON).
// GET  /debug  : short summaries of the last raw hook payloads.
// Everything else is served from ./public.
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const net = require('net');

// Last resort: a bug in one handler or timer must not take the whole office down.
process.on('uncaughtException', e => console.error('uncaught exception (kept running):', e && e.stack || e));
process.on('unhandledRejection', e => console.error('unhandled rejection (kept running):', e && e.stack || e));

const PORT = Number(process.env.PORT) || 4317;
const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
// Saved state (names.json, tasks.json, sources.json). CLAUDE_OFFICE_DATA_DIR moves it, so a test
// instance does not overwrite what the live office (port 4317) uses.
const DATA_DIR = path.resolve(process.env.CLAUDE_OFFICE_DATA_DIR || path.join(__dirname, 'data'));
if (PORT !== 4317 && !process.env.CLAUDE_OFFICE_DATA_DIR) {
  console.error(`warning: port ${PORT} uses the live data folder ${DATA_DIR}; set CLAUDE_OFFICE_DATA_DIR for a test instance`);
}
const MAX_BODY = 1024 * 1024;
const DONE_TO_IDLE_MS = 15000;          // coordinator: done -> idle
const SUBAGENT_LEAVE_MS = 20000;        // finished subagents leave the office
// Sessions whose claude process is unknown leave after this much silence. A session with a known
// pid stays while the process lives and leaves within LIVENESS_TICK_MS once it is gone. Both can be
// shortened by env for tests only.
const STALE_SESSION_MS = Number(process.env.CLAUDE_OFFICE_STALE_MS) > 0 ? Number(process.env.CLAUDE_OFFICE_STALE_MS) : 30 * 60000;
const LIVENESS_TICK_MS = Number(process.env.CLAUDE_OFFICE_LIVENESS_MS) > 0 ? Number(process.env.CLAUDE_OFFICE_LIVENESS_MS) : 5000;
const TRANSCRIPT_RECHECK_MS = 5000;
const MAX_LOG = 300;
const CONTEXT_WINDOW = 200000;

// Room capacities (the page draws the same numbers of seats).
// Each department has one coordinator desk plus DEPT_SEATS subagent desks.
const HALL_SEATS = 50;
const DEPARTMENTS = 10;
const DEPT_SEATS = 6;
const DEPT_HUES = [210, 140, 275, 175, 345, 30, 55, 195, 315, 95];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---------- transcript info: session title, model, token usage ----------
// Read off the hook path (lib/transcript-scan.js): events only enqueue a transcript, a background
// tick reads at most SCAN_BUDGET_BYTES in total, and agents show what has been read so far.
const { createScanQueue, short, OUTPUT_WINDOW_MS } = require('./lib/transcript-scan');
const { chatTurn, CHAT_TEXT_CHARS } = require('./lib/transcript');
const { ASYNC_EVENTS } = require('./lib/hook-manifest');
const { ATTENTION_EVENTS, notificationKind, toolKey, endsAttention } = require('./lib/attention');
const hookAuth = require('./lib/hook-auth');
const { createInbox, wrapMessage: inboxWrap, idsIn: inboxIdsIn, hhmm: hhmmText } = require('./lib/session-inbox');
const claudeLaunch = require('./lib/claude-launch');
const terminalLaunch = require('./lib/terminal-launch');
const platformProcess = require('./lib/platform-process');
const { msg, isMsg, labelError, errorMsg, keyed } = require('./lib/labels');
const appearance = require('./lib/appearance');
const { sessionsToRemove } = require('./lib/session-liveness');
const { sessionKey, parseSessionKey, isSessionKey } = require('./lib/session-key');
const { createHistory, loadOfficeState, createStateSaver, dayFormatter } = require('./lib/history');
const { createWorkerPool, createSessionIndex } = require('./lib/session-index');
const machines = require('./lib/machines');
const SERVER_STARTED_AT = Date.now();
// Setup (lib/setup.js): data/office-config.json, read again whenever the file changes (the CLI writes
// it directly). Precedence everywhere: environment variable > config > the old default.
const setup = require('./lib/setup');
const setupRoutes = require('./lib/setup-routes');
const INSTANCE_ID = crypto.randomBytes(16).toString('hex'); // whoami: which server answers on the port
let officeConfigCache = { mtimeMs: -1, config: {} };
function officeConfig() {
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(path.join(DATA_DIR, 'office-config.json')).mtimeMs; } catch { /* no config */ }
  if (mtimeMs !== officeConfigCache.mtimeMs) {
    officeConfigCache = { mtimeMs, config: setup.readConfig(DATA_DIR) };
    configChanged();
  }
  return officeConfigCache.config;
}
// A config change applies at once: roots and the ccusage warning are worked out again.
function configChanged() {
  try { rootsCache.at = 0; costs.warning = null; } catch { /* called before those exist: nothing cached yet */ }
}
const transcripts = new Map(); // file -> info (see newInfo in lib/transcript-scan.js)
const SCAN_BUDGET_BYTES = 4 * 1024 * 1024;     // all transcripts together, per tick
const SCAN_TAIL_BYTES = 8 * 1024 * 1024;       // a large main transcript is first read from here
const SCAN_TICK_MS = 1000;
const scanQueue = createScanQueue(transcripts, { budget: SCAN_BUDGET_BYTES, tailBytes: SCAN_TAIL_BYTES });

// ---------- numbers for GET /debug/perf ----------
const { monitorEventLoopDelay } = require('perf_hooks');
// Last `max` samples of a duration in ms.
function samples(max = 2000) {
  const v = [];
  return {
    add(x) { if (Number.isFinite(x)) { v.push(x); if (v.length > max) v.shift(); } },
    reset() { v.length = 0; },
    summary() {
      if (!v.length) return { count: 0 };
      const s = [...v].sort((a, b) => a - b);
      const at = q => +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(2);
      return { count: s.length, p50: at(0.5), p95: at(0.95), max: +s[s.length - 1].toFixed(2) };
    },
  };
}
const perf = {
  since: Date.now(),
  loop: monitorEventLoopDelay({ resolution: 10 }),
  handleMs: samples(),        // handleEvent
  hookRoundTripMs: samples(), // hook process start (X-Office-Hook-T0) -> answer sent
  scanMs: samples(),          // one background scan tick
  broadcasts: [],             // send times, last minute
  snapshotBytes: 0,
};
perf.loop.enable();

function perfReport() {
  const ms = ns => +(ns / 1e6).toFixed(2);
  const minuteAgo = Date.now() - 60000;
  while (perf.broadcasts.length && perf.broadcasts[0] < minuteAgo) perf.broadcasts.shift();
  return {
    since: perf.since,
    eventLoopMs: { p50: ms(perf.loop.percentile(50)), p99: ms(perf.loop.percentile(99)), max: ms(perf.loop.max) },
    handleEventMs: perf.handleMs.summary(),
    hookRoundTripMs: perf.hookRoundTripMs.summary(),
    scanTickMs: perf.scanMs.summary(),
    scan: scanQueue.stats(),
    broadcastsLastMinute: perf.broadcasts.length,
    snapshotBytes: perf.snapshotBytes,
    viewers: clients.size,
    historyBytes: history.sizeBytes(),
    ccusage: costs.warning ? costs.warning.text : null,
  };
}

function resetPerf() {
  perf.since = Date.now();
  perf.loop.reset();
  for (const k of ['handleMs', 'hookRoundTripMs', 'scanMs']) perf[k].reset();
}
const CHAT_TURNS = 30;              // turns returned by /session/messages
const CHAT_SCAN_MAX_BYTES = 32 * 1024 * 1024; // read at most this much of a transcript tail
// Transcripts the hook may point at. CLAUDE_OFFICE_PROJECTS_DIR replaces it (tests only).
const PROJECTS_DIR = path.resolve(process.env.CLAUDE_OFFICE_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects'));

function tokensPerMinute() {
  const cutoff = Date.now() - OUTPUT_WINDOW_MS;
  let sum = 0;
  for (const info of transcripts.values()) for (const o of info.outputs.values()) if (o.t >= cutoff) sum += o.out;
  return sum;
}

// Copy model and context size (and a coordinator's latest reply) from a transcript scan onto an agent.
function applyTranscript(agent, info) {
  if (!info) return;
  if (info.model) agent.model = prettyModel(info.model);
  if (info.context !== null) agent.context = info.context;
  if (agent.kind === 'claude' && info.reply) agent.reply = info.reply;
}

// Last user/assistant text turns of a transcript, read backwards from its end so a large
// transcript costs only the tail that holds those turns. Lines are split on the "\n" byte,
// which never occurs inside a multi-byte UTF-8 character.
function readChatTurns(file, limit = CHAT_TURNS) {
  const out = [];
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    let pos = size;
    let carry = Buffer.alloc(0);
    while (pos > 0 && out.length < limit && size - pos < CHAT_SCAN_MAX_BYTES) {
      const len = Math.min(1024 * 1024, pos);
      pos -= len;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, pos);
      const data = Buffer.concat([buf, carry]);
      let start = 0;
      if (pos > 0) {
        const nl = data.indexOf(10);
        if (nl < 0) { carry = data; continue; }
        carry = data.subarray(0, nl); // may be the tail of a line that starts in an earlier chunk
        start = nl + 1;
      } else carry = Buffer.alloc(0);
      const lines = data.subarray(start).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        const turn = chatTurn(lines[i]);
        if (!turn) continue;
        const later = out[out.length - 1];
        // One assistant message can be written as several lines (one per content block).
        if (later && turn.id && later.id === turn.id) later.text = `${turn.text}\n\n${later.text}`.slice(0, CHAT_TEXT_CHARS);
        else out.push(turn);
      }
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return out.reverse().map(({ role, text, t }) => ({ role, text, t }));
}

// ---------- session names chosen on the page (data/names.json, keyed by session id) ----------
const NAMES_FILE = path.join(DATA_DIR, 'names.json');
const SESSION_NAME_MAX = 60;
const names = new Map();
try {
  const saved = JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8'));
  for (const [id, name] of Object.entries(saved || {})) if (typeof name === 'string' && name) names.set(id, name);
} catch (e) {
  if (e.code !== 'ENOENT') console.error('names.json unreadable, starting without custom names:', e.message);
}

// names.json keeps the raw session id for local Claude sessions (as before) and the session key
// for every other session.
const isLocalClaude = k => !!k && k.provider === 'claude' && (k.machine || 'local') === 'local';
const nameKeyOf = k => (isLocalClaude(k) ? k.sessionId : k.sessionKey);

// Custom name, else the transcript title, else the folder name.
function sessionName(c, info, fallback) {
  return names.get(nameKeyOf(c)) || (info && info.title) || (c.cwd ? path.basename(c.cwd) : null) || fallback;
}

// A session reference from a page or module: a session key, or the raw id of a local Claude
// session. Returns { sessionKey, sessionId, provider, machine }; throws on anything else.
function sessionRef(ref) {
  if (typeof ref === 'string' && /^[\w.-]{1,128}$/.test(ref)) return { sessionKey: claudeId(ref), sessionId: ref, provider: 'claude', machine: 'local' };
  const k = parseSessionKey(ref);
  if (!k) throw labelError('AgentOffice.Error.BadSessionId');
  return { sessionKey: ref, ...k };
}

// Sets (or, with an empty name, clears) the display name of a session. Works for sessions that are
// not in the office yet too: the name is applied when the session first shows up.
// ref: a session key or the raw id of a local Claude session (see sessionRef).
function renameSession(ref, name) {
  const s = sessionRef(ref);
  const nameKey = nameKeyOf(s);
  const clean = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SESSION_NAME_MAX);
  if (clean) names.set(nameKey, clean); else names.delete(nameKey);
  try {
    fs.mkdirSync(path.dirname(NAMES_FILE), { recursive: true });
    const tmp = `${NAMES_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(names), null, 2));
    fs.renameSync(tmp, NAMES_FILE);
  } catch (e) {
    console.error('names.json write failed:', e.message);
    throw labelError('AgentOffice.Error.RenameSaveFailed');
  }
  const c = agents.get(s.sessionKey);
  if (c) c.name = sessionName(c, c.transcript ? transcripts.get(c.transcript) : null, c.name || 'Claude');
  const r = recentSessions.find(x => x.sessionKey === s.sessionKey);
  if (r) r.name = clean || r.defaultName || r.name;
  return { sessionId: s.sessionId, sessionKey: s.sessionKey, name: c ? c.name : clean || null };
}

// <session>.jsonl -> <session>/subagents/agent-<id>.jsonl or <session>/subagents/workflows/<run>/agent-<id>.jsonl
function subagentTranscript(mainTranscript, agentId) {
  if (!mainTranscript || !agentId) return null;
  const dir = path.join(mainTranscript.replace(/\.jsonl$/, ''), 'subagents');
  const name = `agent-${agentId}.jsonl`;
  const direct = path.join(dir, name);
  if (fs.existsSync(direct)) return direct;
  try {
    for (const run of fs.readdirSync(path.join(dir, 'workflows'))) {
      const f = path.join(dir, 'workflows', run, name);
      if (fs.existsSync(f)) return f;
    }
  } catch { /* no workflows folder */ }
  return null;
}

// claude-opus-5-5 -> Opus 5.5
function prettyModel(id) {
  if (typeof id !== 'string' || !id) return null;
  if (/^[a-z]+$/i.test(id)) return id[0].toUpperCase() + id.slice(1); // alias such as "sonnet"
  const m = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/i);
  if (!m) return id;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

// ---------- state ----------
/** @type {Map<string, any>} */
const agents = new Map();
const log = [];
const clients = new Set();
const timers = new Map();
const rawEvents = [];
let seq = 0;

// ---------- history on disk (lib/history.js) ----------
// Every log entry and every session that leaves is appended to data/history/YYYY-MM-DD.jsonl (days
// in the office time zone) in batches; the coordinators and the recent sessions are saved to
// data/office-state.json, so a restart brings them back (restoreOffice). CLAUDE_OFFICE_HISTORY_DAYS
// (default 30) is how many days of files stay; 0 turns history and the restore off (RAM only, as
// before).
const OFFICE_TZ = process.env.CLAUDE_OFFICE_TZ || 'Asia/Bangkok';
const HISTORY_DAYS = (v => (v === undefined || v === '' || !(Number(v) >= 0) ? 30 : Math.floor(Number(v))))(process.env.CLAUDE_OFFICE_HISTORY_DAYS);
const STATE_FILE = path.join(DATA_DIR, 'office-state.json');
// Saved-state write delay; shortened by env for tests only.
const STATE_SAVE_MS = Number(process.env.CLAUDE_OFFICE_STATE_SAVE_MS) > 0 ? Number(process.env.CLAUDE_OFFICE_STATE_SAVE_MS) : 5000;
const history = createHistory({ dir: path.join(DATA_DIR, 'history'), days: HISTORY_DAYS, timeZone: OFFICE_TZ });
const stateSaver = createStateSaver({ file: STATE_FILE, delayMs: STATE_SAVE_MS, build: () => officeState() });

const SUBAGENT_TOOLS = new Set(['Task', 'Agent', 'invoke_subagent']);
const MODE_BY_TOOL = {
  Read: 'research', Grep: 'research', Glob: 'research', WebFetch: 'research', WebSearch: 'research',
  read_file: 'research', read_many_files: 'research', search_web: 'research', google_web_search: 'research',
  web_fetch: 'research', list_dir: 'research', grep_search: 'research', find_by_name: 'research',
  Bash: 'shell', PowerShell: 'shell', run_command: 'shell', run_shell_command: 'shell', shell: 'shell',
  Edit: 'code', Write: 'code', MultiEdit: 'code', NotebookEdit: 'code',
  edit_file: 'code', write_file: 'code', replace: 'code', apply_patch: 'code',
  Task: 'plan', Agent: 'plan', invoke_subagent: 'plan', run_workflow: 'plan', define_subagent: 'plan',
};

function now() { return Date.now(); }
// Agent id of a local Claude session (lib/session-key.js): "claude:<id>".
function claudeId(sessionId) { return sessionKey({ sessionId: sessionId || 'default' }); }
// Session key of a hook event. provider and machine are set by whoever received the event (local
// hooks: claude@local), never taken from the payload.
function eventKey(p) { return sessionKey({ provider: p.provider, machine: p.machine, sessionId: p.session_id || 'default' }); }
function list() { return [...agents.values()]; }
function coordinators() { return list().filter(a => a.kind === 'claude'); }

function hashHue(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function freeSeat(room, max) {
  const used = new Set(list().filter(a => a.room === room).map(a => a.seat));
  for (let s = 0; s < max; s++) if (!used.has(s)) return s;
  return null;
}

function hallSeat() {
  const s = freeSeat('hall', HALL_SEATS);
  return s === null ? list().filter(a => a.room === 'hall').length % HALL_SEATS : s;
}

function freeDept() {
  const used = new Set(coordinators().map(a => a.dept).filter(d => d !== null));
  for (let d = 0; d < DEPARTMENTS; d++) if (!used.has(d)) return d;
  return null;
}

// Room names and department colours are set on the appearance page (lib/appearance.js).
const roomName = key => appearance.roomName(key);
// The ring hue of a department's coordinator: the hue of the room's colour, else the built-in one.
function deptHue(d) {
  const h = appearance.roomHue(`dept${d}`);
  return h === null ? DEPT_HUES[d] : h;
}
// After a room colour change: the coordinator of department d and its subagents take the new hue.
function rehueDept(d) {
  const c = coordinators().find(o => o.dept === d);
  if (!c) return;
  c.hue = deptHue(d);
  for (const a of list()) if (a.parent === c.id) a.hue = c.hue;
}

// A coordinator sits at the coordinator desk (seat -1) of its own department; without one it sits in the hall.
function giveDept(c, d) {
  c.dept = d;
  c.hue = deptHue(d);
  c.room = `dept${d}`;
  c.seat = -1;
}

function seatCoordinator(c) {
  const d = freeDept();
  if (d !== null) return giveDept(c, d);
  c.dept = null;
  c.hue = hashHue(c.sessionId);
  c.seat = hallSeat();
  c.room = 'hall';
}

// A subagent works in its coordinator's department; without a department (or when it is full) it goes to the hall.
function seatSubagent(a) {
  const parent = agents.get(a.parent);
  a.hue = parent ? parent.hue : hashHue(a.sessionId);
  if (parent && parent.dept !== null) {
    const room = `dept${parent.dept}`;
    const s = freeSeat(room, DEPT_SEATS);
    if (s !== null) { a.room = room; a.seat = s; return; }
  }
  a.seat = hallSeat();
  a.room = 'hall';
}

// When a department frees up, give it to the oldest coordinator still sitting in the hall
// (except coordinators moved to the hall by hand).
function rebalanceDepartments() {
  for (const c of coordinators().sort((x, y) => x.joinedAt - y.joinedAt)) {
    if (c.dept !== null || c.pinHall) continue;
    const d = freeDept();
    if (d === null) return;
    giveDept(c, d);
  }
}

function sendToHall(c) {
  c.dept = null;
  c.hue = hashHue(c.sessionId);
  c.room = null; // so hallSeat() does not count this coordinator's own current seat as taken
  c.seat = hallSeat();
  c.room = 'hall';
}

// Move a coordinator (and its subagents) to department k or to the hall, chosen by the user.
// An occupied department is swapped: its coordinator takes the mover's old place.
function moveCoordinator(c, target) {
  const moved = new Set([c.id]);
  if (target === 'hall') {
    if (c.dept === null) return moved;
    sendToHall(c);
    c.pinHall = true;
  } else {
    const k = Number(String(target).replace(/^dept/, ''));
    if (!Number.isInteger(k) || k < 0 || k >= DEPARTMENTS) throw new Error('unknown room');
    if (c.dept === k) return moved;
    const other = coordinators().find(o => o.dept === k);
    const oldDept = c.dept;
    giveDept(c, k);
    c.pinHall = false;
    if (other) {
      moved.add(other.id);
      if (oldDept !== null) giveDept(other, oldDept);
      else sendToHall(other);
    }
  }
  rebalanceDepartments();
  // Re-seat the subagents of every coordinator whose room changed.
  const subs = list().filter(a => a.kind === 'subagent' && moved.has(a.parent));
  for (const s of subs) s.room = null;
  for (const s of subs) seatSubagent(s);
  for (const id of moved) {
    const m = agents.get(id);
    addLog(m, msg('AgentOffice.Log.MovedTo', { room: roomName(m.dept === null ? 'hall' : `dept${m.dept}`) }), m.status);
  }
  return moved;
}

// A coordinator object (not seated, not in agents yet). Its id is its session key.
function newCoordinator(key, { provider, machine, sessionId }) {
  const c = {
    id: key, kind: 'claude', provider, machine, sessionKey: key, type: 'coordinator',
    name: provider === 'claude' ? 'Claude' : provider, model: null,
    sessionId, status: 'idle', activity: null, mode: null, tool: null, context: null,
    dept: null, room: null, seat: 0, hue: 0, joinedAt: now(), updatedAt: now(),
  };
  setActivity(c, msg('AgentOffice.Activity.WaitingForCommand'));
  return c;
}

function ensureClaude(p) {
  const sessionId = p.session_id || 'default';
  const id = eventKey(p);
  let c = agents.get(id);
  if (!c) {
    c = newCoordinator(id, { provider: p.provider, machine: p.machine, sessionId });
    if (p.provider !== 'claude') c.hookDriven = true;
    agents.set(id, c);
    seatCoordinator(c);
    c.isNew = true; // modules hear about it once the event is applied (see emitModules)
  }
  c.lastSeen = now();
  if (p.provider !== 'claude') c.hookDriven = true;
  if (p.transcript_path) c.transcript = p.transcript_path;
  if (p.cwd) c.cwd = p.cwd;
  if (p.model) c.model = p.model;
  // What the transcript scan has read so far; the background tick reads the rest.
  const info = scanQueue.enqueue(c.transcript, { tail: true });
  c.name = sessionName(c, info, c.name);
  applyTranscript(c, info);
  applyCost(c);
  return c;
}

// coordinator: the session it works for. Its id is "sub:<session key>:<agent or call id>", so the
// same agent id in two sessions (two machines, two providers) is two subagents. provider: the
// workflow runner and gemini/agy calls carry their own, other subagents their session's.
function createSubagent(coordinator, { ref, type, description, agentId, toolUseId, background, model, provider }) {
  const key = `sub:${coordinator.sessionKey}:${ref}`;
  const old = agents.get(key);
  if (old) removeAgent(old); // a repeated key must not leave the old leave-timer or watch behind
  const a = {
    id: key, kind: 'subagent', type: type || 'subagent', name: displayName(type, agentId),
    model: model || null, description: description || '',
    provider: provider || (type === 'workflow-subagent' ? 'workflow' : coordinator.provider), machine: coordinator.machine,
    sessionKey: coordinator.sessionKey, sessionId: coordinator.sessionId,
    agentId: agentId || null, toolUseId: toolUseId || null, background: !!background,
    parent: coordinator.id, status: 'working', activity: null, mode: 'plan',
    tool: null, context: null, room: null, seat: 0, hue: 0, joinedAt: now(), updatedAt: now(),
  };
  setActivity(a, description || msg('AgentOffice.Activity.TakingTask'));
  agents.set(key, a);
  seatSubagent(a);
  return a;
}

// Workflow (ultracode) agents all share one type, so add a short id suffix to tell them apart.
function displayName(type, agentId) {
  if (type === 'workflow-subagent' && agentId) return `workflow·${String(agentId).slice(-4)}`;
  return type || 'subagent';
}

// Model and context size of a subagent come from its own transcript, once it exists.
function refreshSubagent(sub) {
  if (!sub.agentId) return;
  const coordinator = agents.get(sub.parent);
  if (!sub.transcript && coordinator) sub.transcript = subagentTranscript(coordinator.transcript, sub.agentId);
  applyTranscript(sub, scanQueue.enqueue(sub.transcript));
}

function findSubagent(pred) {
  for (const a of agents.values()) if (a.kind === 'subagent' && pred(a)) return a;
  return null;
}

function removeAgent(a) {
  clearTimeout(timers.get(a.id));
  timers.delete(a.id);
  externalWatches.delete(a.id);
  agents.delete(a.id);
}

// What an agent is doing: plain text (user content, e.g. a subagent's description) or
// msg(key, args). The page shows activityKey translated, else the text.
function setActivity(agent, activity) {
  const m = isMsg(activity) ? activity : null;
  agent.activity = m ? m.text : activity;
  agent.activityKey = m ? m.key : null;
  agent.activityArgs = m && m.args ? m.args : null;
}

// error: the new state is a failure (the page shows it red). Any later status clears it.
// activity: see setActivity.
function setStatus(agent, status, activity, mode, error = false) {
  agent.status = status;
  agent.error = error;
  if (activity !== undefined) setActivity(agent, activity);
  if (mode !== undefined) agent.mode = mode;
  if (status !== 'working') agent.tool = null;
  agent.updatedAt = now();
  clearTimeout(timers.get(agent.id));
  timers.delete(agent.id);
  if (status === 'done') {
    const delay = agent.kind === 'claude' ? DONE_TO_IDLE_MS : SUBAGENT_LEAVE_MS;
    timers.set(agent.id, setTimeout(() => {
      timers.delete(agent.id);
      if (agent.kind === 'claude') setStatus(agent, 'idle', msg('AgentOffice.Activity.WaitingForCommand'), null);
      else agents.delete(agent.id);
      broadcast();
    }, delay));
  }
}

// Only a short, non-sensitive hint of what a tool is doing is exposed to the page (as msg: the tool
// name and the hint are arguments, never translated).
function toolDetail(tool, input = {}) {
  const file = input.file_path || input.notebook_path || input.path;
  if (file) return msg('AgentOffice.Activity.ToolFile', { tool, file: path.basename(String(file)) });
  if (input.command) return msg('AgentOffice.Activity.ToolCommand', { tool, detail: short(input.command, 40) });
  if (input.pattern) return msg('AgentOffice.Activity.ToolQuery', { tool, detail: short(input.pattern, 30) });
  if (input.description) return msg('AgentOffice.Activity.ToolCommand', { tool, detail: short(input.description, 40) });
  if (input.query) return msg('AgentOffice.Activity.ToolQuery', { tool, detail: short(input.query, 30) });
  if (input.url) return msg('AgentOffice.Activity.ToolUrl', { tool, url: short(input.url, 40) });
  return msg('AgentOffice.Activity.Tool', { tool });
}

// ---------- Gemini CLI / Antigravity CLI calls shown as pseudo-subagents ----------
// A shell command that runs `gemini ... -p` or `agy ... -p` gets its own character, keyed by the
// tool call. A foreground call finishes with its PostToolUse (or the session's Stop, or after
// EXTERNAL_MAX_MS); a background call is followed through the output file Claude Code writes until
// the file reports "[exited with code N]".
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
// Parsing of gemini / agy calls inside shell commands: lib/external-cli.js.
const { geminiCall, nearMissShape, GEMINI_COMMAND_MAX } = require('./lib/external-cli');
const EXTERNAL_POLL_MS = 5000;
const EXTERNAL_MAX_MS = 20 * 60000;
const EXIT_LINE = /\[exited with code (-?\d+)\]/;

// agy's default model (when a call has no -m): the "model" of its settings file, read at most once
// a minute. Unknown stays null rather than a guessed name.
const AGY_SETTINGS = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
let agyModelCache = { at: 0, model: null };
function agyDefaultModel() {
  if (now() - agyModelCache.at < 60000) return agyModelCache.model;
  let model = null;
  try {
    const m = JSON.parse(fs.readFileSync(AGY_SETTINGS, 'utf8')).model;
    if (typeof m === 'string' && m.trim()) model = m.trim().slice(0, 60);
  } catch { /* no settings: unknown */ }
  agyModelCache = { at: now(), model };
  return model;
}

// gemini/agy commands the parser did not recognise, kept as shapes only (no values: see
// commandShape), deduplicated, so new call forms can be learned. New shapes are appended to
// data/near-miss.jsonl, which survives restarts; /debug lists them.
const NEAR_MISS_FILE = path.join(DATA_DIR, 'near-miss.jsonl');
const NEAR_MISS_MAX = 100;
const nearMisses = new Map(); // shape -> { shape, count, first, last }
try {
  for (const line of fs.readFileSync(NEAR_MISS_FILE, 'utf8').split('\n')) {
    try {
      const e = JSON.parse(line);
      if (typeof e.shape === 'string' && nearMisses.size < NEAR_MISS_MAX && !nearMisses.has(e.shape)) {
        nearMisses.set(e.shape, { shape: e.shape, count: 0, first: e.t || null, last: e.t || null });
      }
    } catch { /* blank or partial line */ }
  }
} catch (e) { if (e.code !== 'ENOENT') console.error('near-miss.jsonl unreadable:', e.message); }

function noteNearMiss(command) {
  const shape = nearMissShape(command);
  if (!shape) return;
  const known = nearMisses.get(shape);
  if (known) { known.count++; known.last = now(); return; }
  if (nearMisses.size >= NEAR_MISS_MAX) return;
  nearMisses.set(shape, { shape, count: 1, first: now(), last: now() });
  fs.appendFile(NEAR_MISS_FILE, JSON.stringify({ t: now(), shape }) + '\n', e => {
    if (e) console.error('near-miss.jsonl write failed:', e.message);
  });
}

function startExternalCall(claude, p, call) {
  const sub = createSubagent(claude, {
    ref: `ext:${p.tool_use_id || ++seq}`, type: call.kind, description: short(call.prompt || `${call.kind} -p`, 80),
    toolUseId: p.tool_use_id, background: (p.tool_input || {}).run_in_background === true,
    model: call.model || (call.kind === 'agy' ? agyDefaultModel() : null),
    provider: call.kind === 'agy' || call.kind === 'gemini' ? call.kind : undefined,
  });
  sub.external = true; // not a Claude agent: never bound to SubagentStart/Stop, no transcript
  sub.name = `${call.kind}-${crypto.randomBytes(2).toString('hex')}`;
  sub.tool = call.kind;
  sub.mode = 'shell';
  addLog(sub, msg('AgentOffice.Log.CallingCli', { cli: call.kind, prompt: short(call.prompt || '', 50) }), 'working', p.tool_name, 'external');
}

let responseShapeLogged = false;
// Shape only (keys, types, lengths) so the format can be learned without printing any content.
function logResponseShape(resp) {
  if (responseShapeLogged) return;
  responseShapeLogged = true;
  const shape = v => (typeof v === 'string' ? `string(${v.length})` : Array.isArray(v) ? `array(${v.length})` : v === null ? 'null' : typeof v);
  const desc = resp && typeof resp === 'object' && !Array.isArray(resp)
    ? Object.fromEntries(Object.entries(resp).map(([k, v]) => [k, shape(v)])) : shape(resp);
  console.log('background shell tool_response shape:', JSON.stringify(desc));
}

// Output file of a background shell call, from "... Output is being written to: <path>".
function backgroundOutputFile(resp) {
  const texts = typeof resp === 'string' ? [resp]
    : resp && typeof resp === 'object' ? [resp.stdout, resp.output, resp.result, resp.message, JSON.stringify(resp)] : [];
  for (const t of texts) {
    if (typeof t !== 'string') continue;
    // In the JSON.stringify fallback the path ends at the closing quote of its JSON string, and
    // line breaks are the two characters \r / \n.
    const m = t.match(/Output is being written to:\s*("?)([^"\r\n]+?)\1\s*(?=\\r|\\n|[\r\n"]|$)/);
    if (!m) continue;
    const raw = m[2].trim().replace(/\\\\/g, '\\').replace(/\.$/, '');
    if (!path.isAbsolute(raw) || /^[\\/]{2}/.test(raw) || raw.includes('\0')) return null; // no UNC or device paths
    const file = path.resolve(raw);
    // Only files under the temp folder or ~/.claude.
    const allowed = [os.tmpdir(), path.join(os.homedir(), '.claude')]
      .some(root => file.toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep));
    return allowed ? file : null;
  }
  return null;
}

const externalWatches = new Map(); // agent id -> { file, size, since }
let externalTimer = null;

const EXTERNAL_WATCH_MAX = 50;

function finishExternal(sub, exitCode, note, failedFlag) {
  externalWatches.delete(sub.id);
  if (!agents.has(sub.id) || sub.status === 'done') return;
  const failed = failedFlag || (exitCode !== null && exitCode !== 0);
  const text = note || (failed ? msg('AgentOffice.Activity.ExitError', { code: exitCode }) : msg('AgentOffice.Activity.Completed'));
  setStatus(sub, 'done', text, null, failed);
  if (failed) setAttention(sub, 'error', { detail: text });
  addLog(sub, text, 'done', undefined, failed ? 'error' : 'done');
}

function watchExternal(sub, file) {
  if (externalWatches.size >= EXTERNAL_WATCH_MAX) return false;
  externalWatches.set(sub.id, { file, size: -1, since: now() });
  if (!externalTimer) {
    externalTimer = setInterval(() => {
      try { pollExternalWatches(); } catch (e) { console.error('external watch poll failed:', e.message); }
    }, EXTERNAL_POLL_MS);
    externalTimer.unref();
  }
  return true;
}

function pollExternalWatches() {
  let changed = false;
  for (const [id, w] of externalWatches) {
    const sub = agents.get(id);
    if (!sub) { externalWatches.delete(id); continue; }
    if (now() - w.since > EXTERNAL_MAX_MS) { finishExternal(sub, null, msg('AgentOffice.Activity.WatchTimeout')); changed = true; continue; }
    let fd;
    try {
      const size = fs.statSync(w.file).size;
      if (size === w.size) continue;
      w.size = size;
      const len = Math.min(size, 4096); // the exit line is the last thing written
      const buf = Buffer.alloc(len);
      fd = fs.openSync(w.file, 'r');
      fs.readSync(fd, buf, 0, len, size - len);
      const m = buf.toString('utf8').match(EXIT_LINE);
      if (m) { finishExternal(sub, Number(m[1]), null); changed = true; }
    } catch { /* not written yet: keep polling until the time limit */ }
    finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ } }
  }
  if (!externalWatches.size) { clearInterval(externalTimer); externalTimer = null; }
  if (changed) broadcast();
}

// Same tool call: a missing tool_use_id is stored as null, so compare null and undefined as equal.
const sameToolUse = (a, p) => (a.toolUseId ?? null) === (p.tool_use_id ?? null);

// PostToolUse of a shell call: finish (or start following) the pseudo-subagent it created.
function endExternalCall(p, failed) {
  const key = eventKey(p);
  const sub = findSubagent(a => a.external && a.sessionKey === key && a.status !== 'done' && sameToolUse(a, p));
  if (!sub || externalWatches.has(sub.id)) return;
  if (sub.background && !failed) {
    const file = backgroundOutputFile(p.tool_response);
    if (file && watchExternal(sub, file)) { setStatus(sub, 'working', msg('AgentOffice.Activity.RunningInBackground', { description: sub.description })); return; }
    if (!file) logResponseShape(p.tool_response);
    return finishExternal(sub, null, msg('AgentOffice.Activity.BackgroundUntracked'));
  }
  finishExternal(sub, failed ? 1 : 0, failed ? msg('AgentOffice.Activity.Failed') : null);
}

// The coordinator's turn ended: foreground work it started cannot still be running (an interrupt
// sends no PostToolUse). Background subagents and background shell calls keep going.
function finishForegroundWork(key) {
  for (const a of list()) {
    if (a.kind !== 'subagent' || a.sessionKey !== key || a.status !== 'working' || a.background) continue;
    const ended = msg('AgentOffice.Activity.EndedWithTurn');
    clearAttention(a); // an interrupted turn closes the permission prompts of its foreground work
    if (a.external) finishExternal(a, null, ended);
    else if (a.toolUseId) { setStatus(a, 'done', ended, null); addLog(a, ended, 'done', undefined, 'done'); }
  }
}

// text: plain text or msg(key, args); a log entry carries key/args for the page and the
// Vietnamese text for everything else. kind (history and the session timeline): prompt, tool,
// delegate, external, attention, error, done or session; without one, a tool call is 'tool' and
// anything else 'session'. Every entry also goes to the history on disk with its session.
const LOG_KINDS = new Set(['prompt', 'tool', 'delegate', 'external', 'attention', 'error', 'done', 'session']);
function addLog(agent, text, status, tool, kind) {
  const m = isMsg(text) ? text : null;
  const entry = { id: ++seq, t: now(), who: agent.name, agentId: agent.id, text: m ? m.text : text,
    key: m ? m.key : undefined, args: m && m.args ? m.args : undefined, status, tool: tool || undefined,
    kind: LOG_KINDS.has(kind) ? kind : tool ? 'tool' : 'session' };
  log.unshift(entry);
  if (log.length > MAX_LOG) log.length = MAX_LOG;
  history.append({ ...entry, sessionKey: agent.sessionKey || null, sessionId: agent.sessionId || null,
    provider: agent.provider || null, machine: agent.machine || null });
}

// ---------- attention flags (lib/attention.js) ----------
// agent.attention = null | { kind, since, detail, detailKey, detailArgs } is public (snapshot);
// detail is a short label like the activity. The Notification text (attentionMessage) and the call
// a permission is for (attentionCall) stay on the server: GET /session/attention, page token.
const ERROR_ATTENTION_MS = Number(process.env.CLAUDE_OFFICE_ERROR_ATTENTION_MS) || 2 * 60000;
const ATTENTION_LOG = {
  permission: 'AgentOffice.Log.AttentionPermission', question: 'AgentOffice.Log.AttentionQuestion',
  idle: 'AgentOffice.Log.AttentionIdle', quota: 'AgentOffice.Log.AttentionQuota',
};

// The same kind for the same call keeps its time (a repeated report is not a new prompt).
function setAttention(a, kind, { detail = null, call = null, message = null } = {}) {
  if (!a.attention || a.attention.kind !== kind || a.attentionCall !== call) {
    const m = isMsg(detail) ? detail : null;
    a.attention = { kind, since: now(), detail: m ? m.text : null, detailKey: m ? m.key : null, detailArgs: m && m.args ? m.args : null };
    a.attentionCall = call;
    a.attentionMessage = null;
    if (kind === 'error') {
      const att = a.attention;
      setTimeout(() => { if (a.attention === att) { clearAttention(a); broadcast(); } }, ERROR_ATTENTION_MS).unref();
    }
  }
  if (message) a.attentionMessage = message;
}

function clearAttention(a) {
  a.attention = null;
  a.attentionCall = null;
  a.attentionMessage = null;
}

// GET /session/attention?id=<agent id>: the flag of one agent with its Notification text.
function sessionAttention(params) {
  const a = agents.get(String(params.get('id') || ''));
  if (!a) throw labelError('AgentOffice.Error.AgentNotFound');
  return { id: a.id, attention: a.attention || null, message: a.attention ? a.attentionMessage || null : null };
}

// ---------- hook payload -> state ----------
// ts: when the hook of this event started (see hookStartTime), or null.
// Synchronous hooks are always applied: parallel tool calls legitimately fire their hooks at the
// same time, in any order. Only an async event (lib/hook-manifest.js) can be late in a way that
// matters: one older than the newest event of its session, or than the session's end, is dropped
// (a late SessionStart must not reset a working session, nor bring back one that already ended).
const ENDED_SESSION_KEEP_MS = 10 * 60000;
const endedSessions = new Map(); // session key -> hook start time of its SessionEnd (pruned by housekeeping)
// Subagent conversation IDs (e.g. Antigravity invoke_subagent) mapped to their parent session so
// hooks firing inside a subagent conversation route to the subagent rather than creating a coordinator.
const SUBAGENT_CONV_MAX = 500;
const subagentConvs = new Map(); // subConvId -> { provider, sessionId, at }
function registerSubagentConversation(subConvId, provider, parentSessionId) {
  if (typeof subConvId !== 'string' || !SESSION_ID.test(subConvId)) return;
  if (typeof parentSessionId !== 'string' || !SESSION_ID.test(parentSessionId)) return;
  if (subagentConvs.size >= SUBAGENT_CONV_MAX) {
    const oldest = subagentConvs.keys().next().value;
    if (oldest) subagentConvs.delete(oldest);
  }
  subagentConvs.set(subConvId, { provider, sessionId: parentSessionId, at: now() });
}
// nonce: of the signed hook request; messages handed to the hook in the answer are issued with it.
function handleEvent(p, ts = null, nonce = null) {
  // Re-route hooks emitted by a known Antigravity subagent conversation to its parent session.
  if (p.provider !== 'claude' && !p.agent_id && p.session_id && subagentConvs.has(p.session_id)) {
    const link = subagentConvs.get(p.session_id);
    if (link && link.provider === p.provider) {
      const subId = p.session_id;
      const mappedEv = p.hook_event_name === 'Stop' ? 'SubagentStop'
        : p.hook_event_name === 'SessionStart' ? 'SubagentStart' : p.hook_event_name;
      p = { ...p, session_id: link.sessionId, agent_id: subId, hook_event_name: mappedEv };
    }
  }
  const ev = p.hook_event_name || p.event || 'Unknown';
  rawEvents.unshift({ t: now(), ev, tool: p.tool_name, agent_id: p.agent_id, agent_type: p.agent_type,
    session: p.session_id, tool_use_id: p.tool_use_id, notification_type: p.notification_type, keys: p.keys });
  if (rawEvents.length > 200) rawEvents.length = 200;

  const key = eventKey(p);
  // Subagents are looked up by agent_id within their own session only.
  const subOf = agentId => findSubagent(a => a.sessionKey === key && a.agentId === agentId);
  if (ts && ASYNC_EVENTS.has(ev)) {
    const known = agents.get(key);
    // A report (PermissionRequest, Notification) is ordered against the events of its own agent
    // only: a newer event of a parallel subagent must not drop the main conversation's report.
    const report = ATTENTION_EVENTS.has(ev);
    const self = report && p.agent_id ? subOf(p.agent_id) : known;
    const selfTs = self ? (report ? self.eventTs : self.lastEventTs) : 0;
    const newest = Math.max(selfTs || 0, endedSessions.get(key) || 0);
    if (ts < newest) {
      rawEvents[0].stale = true;
      return { claude: known || { id: key }, hookOutput: null };
    }
  }
  const claude = ensureClaude(p);
  if (ts) claude.lastEventTs = Math.max(claude.lastEventTs || 0, ts);
  if (ts && ev === 'SessionEnd') endedSessions.set(key, ts);
  let insideSub = p.agent_id ? subOf(p.agent_id) : null;
  // A subagent whose SubagentStart was missed (server restarted, hook added mid-run) still gets a character.
  if (p.agent_id && !insideSub && ev !== 'SubagentStart' && ev !== 'SubagentStop') {
    insideSub = createSubagent(claude, { ref: p.agent_id, type: p.agent_type, agentId: p.agent_id });
  }
  if (insideSub) refreshSubagent(insideSub);
  const owner = insideSub || claude;
  const tool = p.tool_name;
  const input = p.tool_input || {};
  let deliverOnStop = false;
  if (ts) owner.eventTs = Math.max(owner.eventTs || 0, ts);
  // Attention flags (lib/attention.js). An event of a subagent the office does not know (only a
  // SubagentStop can be one) is not the coordinator's own event.
  const ownEvent = !(p.agent_id && !insideSub);
  const hadPermission = !!(owner.attention && owner.attention.kind === 'permission');
  if (ownEvent && endsAttention(owner.attention, ev, { notificationType: p.notification_type,
    sameCall: ev === 'PreToolUse' && owner.attentionCall === toolKey(tool, toolDetail(tool, input).text) })) clearAttention(owner);
  // Idle and quota flags of the coordinator end with any event of its session.
  if (owner !== claude && claude.attention && (claude.attention.kind === 'idle' || claude.attention.kind === 'quota')
    && !ATTENTION_EVENTS.has(ev)) clearAttention(claude);

  switch (ev) {
    case 'SessionStart':
      setStatus(claude, 'idle', msg('AgentOffice.Activity.JustArrived'), null);
      addLog(claude, msg('AgentOffice.Log.SessionStarted'), 'idle', undefined, 'session');
      break;

    case 'UserPromptSubmit':
      setStatus(claude, 'working', msg('AgentOffice.Activity.ReadingRequest'), 'plan');
      addLog(claude, msg('AgentOffice.Log.PromptReceived', { prompt: short(p.prompt, 50) }), 'working', undefined, 'prompt');
      // A message sent through the session's inbox socket opened this turn: it arrived.
      if (INBOX_ON && p.provider === 'claude' && !p.agent_id) confirmSeen(claude, new Set(inboxIdsIn(p.prompt)));
      break;

    case 'PreInvocation':
    case 'PostInvocation':
      setStatus(owner, 'working', msg('AgentOffice.Activity.Thinking'), 'plan');
      break;

    case 'PreToolUse': {
      setStatus(owner, 'working', toolDetail(tool, input), MODE_BY_TOOL[tool] || null);
      owner.tool = tool;
      if (tool === 'Workflow' && !insideSub) noteWorkflowLaunch(claude, input);
      if (SUBAGENT_TOOLS.has(tool) && !insideSub) {
        const type = input.subagent_type || input.name || 'general-purpose';
        const sub = createSubagent(claude, {
          ref: p.tool_use_id || ++seq, type, description: short(input.description, 50),
          toolUseId: p.tool_use_id, background: input.run_in_background === true,
          model: input.model ? prettyModel(input.model) || input.model : null,
        });
        addLog(claude, msg('AgentOffice.Log.Delegated', { name: sub.name, description: short(input.description, 40) }), 'working', undefined, 'delegate');
      } else {
        addLog(owner, toolDetail(tool, input), 'working', tool, 'tool');
        const call = SHELL_TOOLS.has(tool) ? geminiCall(input.command) : null;
        if (call) startExternalCall(claude, p, call);
        else if (SHELL_TOOLS.has(tool)) noteNearMiss(input.command);
      }
      break;
    }

    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const failed = ev === 'PostToolUseFailure';
      if (SUBAGENT_TOOLS.has(tool) && !insideSub) {
        const sub = findSubagent(a => !a.external && a.sessionKey === key && a.status !== 'done' && sameToolUse(a, p));
        // Background subagents return immediately; their SubagentStop marks them done.
        if (sub && !sub.background) {
          setStatus(sub, 'done', msg(failed ? 'AgentOffice.Activity.Failed' : 'AgentOffice.Activity.Completed'), undefined, failed);
          if (failed) setAttention(sub, 'error', { detail: msg('AgentOffice.Log.EndedWithError') });
          addLog(sub, msg(failed ? 'AgentOffice.Log.EndedWithError' : 'AgentOffice.Log.HandedOver'), 'done', undefined, failed ? 'error' : 'done');
        }
        setStatus(claude, 'working', msg('AgentOffice.Activity.ReviewingSubagent'), 'plan');
        claude.tool = null;
      } else {
        setStatus(owner, 'working', failed ? msg('AgentOffice.Activity.ToolFailed', { tool }) : msg('AgentOffice.Activity.Thinking'), undefined, failed);
        owner.tool = null;
        // A refused permission and an interrupt (Esc) also end as a failure: not an error to report.
        if (failed && !hadPermission && !p.is_interrupt) {
          setAttention(owner, 'error', { detail: msg('AgentOffice.Activity.ToolFailed', { tool }) });
          addLog(owner, msg('AgentOffice.Activity.ToolFailed', { tool }), owner.status, tool, 'error');
        }
        if (SHELL_TOOLS.has(tool)) endExternalCall(p, failed);
      }
      break;
    }

    case 'SubagentStart': {
      let sub = subOf(p.agent_id);
      if (!sub) {
        // Bind to the oldest pending subagent of the same type spawned by the Task/Agent tool.
        // Fall back to any pending one only when the payload has no type (never steal for workflow agents).
        const pending = list().filter(a => a.kind === 'subagent' && !a.external && !a.agentId && a.sessionKey === key);
        sub = pending.find(a => a.type === p.agent_type) || (p.agent_type ? null : pending[0]);
        if (sub) sub.agentId = p.agent_id;
        else sub = createSubagent(claude, { ref: p.agent_id, type: p.agent_type, agentId: p.agent_id });
      }
      refreshSubagent(sub);
      setStatus(sub, 'working', sub.description || msg('AgentOffice.Activity.ReadingBrief'), 'plan');
      break;
    }

    case 'SubagentStop': {
      const sub = p.agent_id ? subOf(p.agent_id)
        : findSubagent(a => !a.external && a.sessionKey === key && a.status === 'working');
      if (sub && sub.status !== 'done') {
        refreshSubagent(sub);
        setStatus(sub, 'done', msg('AgentOffice.Activity.Completed'), null);
        addLog(sub, msg('AgentOffice.Activity.Completed'), 'done', undefined, 'done');
      }
      break;
    }

    case 'Stop':
      if (!p.agent_id) finishForegroundWork(key);
      // A soft stop asked from the page wins over the inbox: the turn ends.
      if (claude.stopRequested) { claude.stopRequested = false; claude.stopping = false; }
      else if (!p.agent_id && nonce && INBOX_ON && inbox.hasQueued(key)) {
        // Messages are waiting: the answer blocks the stop and Claude goes on with them. Only queued
        // messages block, so a Stop that comes back with stop_hook_active and an empty inbox ends
        // the turn (no loop); a message that is never acknowledged fails after 3 issues.
        deliverOnStop = true;
        setStatus(claude, 'working', msg('AgentOffice.Activity.ReadingOwnerMessage'), 'plan');
        break;
      }
      setStatus(claude, 'done', msg('AgentOffice.Activity.TaskDone'), null);
      addLog(claude, msg('AgentOffice.Log.TaskEnded'), 'done', undefined, 'done');
      break;

    case 'SessionEnd':
      addLog(claude, msg('AgentOffice.Log.LeftOffice'), 'idle', undefined, 'session');
      removeSession(key);
      break;

    // Reports only (async hooks): the office never answers allow/deny.
    case 'PermissionRequest': {
      const detail = toolDetail(tool, input);
      const known = owner.attention && owner.attention.kind === 'permission' && owner.attentionCall === toolKey(tool, detail.text);
      setAttention(owner, 'permission', { detail, call: toolKey(tool, detail.text) });
      if (!known) addLog(owner, msg('AgentOffice.Log.PermissionRequested', { detail }), owner.status, tool, 'attention');
      break;
    }

    case 'Notification': {
      const kind = notificationKind(p.notification_type);
      if (!kind) { addLog(owner, msg('AgentOffice.Log.Notification', { type: p.notification_type || '?' }), owner.status); break; }
      // The ~6 s reminder of a prompt PermissionRequest already flagged keeps that flag (and its
      // time, so the page does not notify twice); without agent_id it may be a subagent's prompt.
      const waiting = kind === 'permission' && [owner, ...(p.agent_id ? [] : list().filter(a => a.sessionKey === key))]
        .find(a => a.attention && a.attention.kind === 'permission');
      if (waiting) { if (p.message) waiting.attentionMessage = p.message; break; }
      const fresh = !owner.attention || owner.attention.kind !== kind;
      setAttention(owner, kind, { message: p.message });
      if (fresh) addLog(owner, msg(ATTENTION_LOG[kind]), owner.status, undefined, 'attention');
      break;
    }

    default:
      addLog(owner, ev, owner.status);
  }

  // Soft stop asked from the page: the next tool hook of the session answers continue:false,
  // which makes Claude Code stop the turn. A new prompt from the user cancels the request.
  let hookOutput = null;
  if (ev === 'UserPromptSubmit' && claude.stopRequested) { claude.stopRequested = false; claude.stopping = false; }
  if (claude.stopRequested && STOPPABLE_EVENTS.has(ev)) {
    hookOutput = { continue: false, stopReason: 'Dừng từ AgentOffice' };
    if (!p.agent_id) {
      claude.stopRequested = false;
      claude.stopping = false;
      setStatus(claude, 'idle', msg('AgentOffice.Activity.StoppedFromOffice'), null);
      addLog(claude, msg('AgentOffice.Activity.StoppedFromOffice'), 'idle', undefined, 'session');
    }
  }
  // Messages from the page, handed to the main conversation (never to a subagent's hooks) at a tool
  // boundary or when Claude is about to stop. The hook acknowledges what it printed.
  let inboxIds = null;
  const toolEnd = ev === 'PostToolUse' || ev === 'PostToolUseFailure';
  if (!hookOutput && !p.agent_id && nonce && INBOX_ON && (toolEnd || deliverOnStop)) {
    const taken = inbox.take(key, nonce, inboxWrap, HOOK_TEXT_MAX);
    if (taken.length) {
      const text = taken.map(inboxWrap).join('\n\n');
      hookOutput = deliverOnStop ? { decision: 'block', reason: text }
        : { hookSpecificOutput: { hookEventName: ev, additionalContext: text } };
      inboxIds = taken.map(m => m.id);
      addLog(claude, msg('AgentOffice.Log.InboxHandedOver', { n: taken.length, ids: inboxIds.map(i => `#${i}`).join(', ') }), claude.status);
    } else if (deliverOnStop) {
      // Nothing fitted after all (cannot happen with one message under the limit): stop normally.
      setStatus(claude, 'done', msg('AgentOffice.Activity.TaskDone'), null);
      addLog(claude, msg('AgentOffice.Log.TaskEnded'), 'done', undefined, 'done');
    }
  }
  broadcast();
  return { claude, hookOutput, inboxIds };
}

// ---------- messages to an open session (lib/session-inbox.js) ----------
// CLAUDE_OFFICE_INBOX=0 turns the inbox off: /session/message only reopens sessions with --resume,
// as before. CLAUDE_OFFICE_SOCKET=0 turns off only the delivery through Claude Code's own inbox
// socket (the server then ignores /event/socket and never asks a hook for it).
const INBOX_ON = process.env.CLAUDE_OFFICE_INBOX !== '0';
const SOCKET_ON = INBOX_ON && process.env.CLAUDE_OFFICE_SOCKET !== '0';
// Hook output text cap: one message of up to MESSAGE_MAX characters plus its fixed header always
// fits (Claude Code itself takes up to 10,000).
const HOOK_TEXT_MAX = 4200;
const inbox = createInbox({ textMax: 4000 });
// Inbox timers (ack timeout, ttl, silent or gone sessions) and confirmation of socket deliveries
// from the session's transcript.
const INBOX_TICK_MS = 2000;
// Inbox boxes are keyed by session key.
function inboxTick() {
  const lastSeenOf = key => {
    const c = agents.get(key);
    return c && c.provider === 'claude' ? c.lastSeen || 0 : null;
  };
  const changed = inbox.tick(lastSeenOf);
  for (const key of inbox.sessions()) {
    if (!inbox.issuedVia(key, 'socket').length) continue;
    // The session may have left meanwhile: its transcript is still known from recentSessions.
    const c = agents.get(key);
    const recent = c ? null : recentSessions.find(r => r.sessionKey === key);
    const file = c ? c.transcript : recent && recent.transcript;
    const info = file ? scanQueue.enqueue(file, { tail: true }) : null;
    if (info && confirmSeen(c || { sessionKey: key }, info.inboxSeen)) changed.add(key);
  }
  if (changed.size) broadcast();
}

// Socket messages the conversation shows (ids: a Set) are delivered. Returns how many.
function confirmSeen(c, ids) {
  if (!ids.size) return 0;
  const pending = inbox.issuedVia(c.sessionKey, 'socket').filter(id => ids.has(id));
  const n = pending.length ? inbox.seen(c.sessionKey, ids) : 0;
  if (n && c.id) addLog(c, msg('AgentOffice.Log.InboxDelivered', { n, ids: pending.map(i => `#${i}`).join(', ') }), c.status);
  return n;
}
if (INBOX_ON) {
  setInterval(() => {
    try { inboxTick(); } catch (e) { console.error('inbox tick failed:', e.message); }
  }, INBOX_TICK_MS).unref();
}

const STOPPABLE_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart']);

// Sessions that left recently (kept in RAM and in office-state.json), so the page can reopen them
// with claude --resume. The longer list comes from the session-left records of the history.
const recentSessions = [];
const RECENT_MAX = 20;

// A coordinator left: one session-left record in the history (any provider, any machine).
function noteSessionLeft(c) {
  const info = c.transcript ? transcripts.get(c.transcript) : null;
  history.append({ id: ++seq, t: now(), kind: 'session-left', sessionKey: c.sessionKey, sessionId: c.sessionId,
    provider: c.provider, machine: c.machine || 'local', name: c.name, cwd: c.cwd || null, transcript: c.transcript || null,
    pid: c.pid || null, pidCreated: c.pidCreated || null, startedAt: c.joinedAt || null,
    defaultName: (info && info.title) || (c.cwd ? path.basename(c.cwd) : null) });
}

function removeSession(key) {
  const c = agents.get(key);
  if (c) noteSessionLeft(c);
  // Only a local Claude session can be reopened with --resume.
  if (c && c.cwd && isLocalClaude(c)) {
    const i = recentSessions.findIndex(r => r.sessionKey === key);
    if (i >= 0) recentSessions.splice(i, 1);
    const info = c.transcript ? transcripts.get(c.transcript) : null;
    recentSessions.unshift({
      sessionKey: key, sessionId: c.sessionId, provider: c.provider, machine: c.machine || 'local',
      name: c.name, cwd: c.cwd, leftAt: now(), transcript: c.transcript || null, pid: c.pid || null,
      pidCreated: c.pidCreated || null,
      defaultName: (info && info.title) || path.basename(c.cwd),
    });
    recentSessions.length = Math.min(recentSessions.length, RECENT_MAX);
  }
  for (const a of list()) if (a.sessionKey === key) removeAgent(a);
  messagingSockets.delete(key);
  // What the session did not get yet can only reach it by reopening it (the page offers that).
  inbox.sessionGone(key);
  rebalanceDepartments();
}

// ---------- coordinators of other CLIs (agy, later Gemini CLI): lib/external-session.js ----------
// Their module owns their lifetime (housekeeping leaves them alone); they never enter recentSessions.
const { createExternalSessions } = require('./lib/external-session');
const externalSessions = createExternalSessions({
  agents, now, seatCoordinator, createSubagent, removeAgent, rebalanceDepartments, setStatus, addLog, broadcast,
  nameFor: key => names.get(key) || null,
  onLeft: noteSessionLeft,
});
// upsertExternalSession({ provider, sessionId, cwd, status, activity, model }) -> agent
const upsertExternalSession = payload => externalSessions.upsert(payload);
// upsertExternalSubagent({ provider, sessionId, subagentId, type, name, status, activity, mode, tool, model }) -> subagent|null
const upsertExternalSubagent = payload => externalSessions.upsertSubagent(payload);
// hasExternalHookSession(provider, sessionId) -> true when hooks already own this coordinator
const hasExternalHookSession = (provider, sessionId) => externalSessions.hasHookSession(provider, sessionId);
// removeExternalSession(agentId) -> true when it was in the office
const removeExternalSession = id => externalSessions.remove(id);

// Actions that drive a claude process (chat, resume, kill, stop) refuse other providers here, not
// only by hiding buttons on the page.
const CLAUDE_ONLY = 'AgentOffice.Error.ClaudeOnly';
// A Claude session on another machine (lib/machines.js) is only watched, chatted with through its
// hooks and soft-stopped: no kill, no reopen, no inbox socket, no file of its own.
const remoteError = c => labelError('AgentOffice.Error.RemoteMachine', { machine: machineStore.nameOf(c.machine) || c.machine });
function requireClaude(c) {
  if (c && c.provider === 'claude' && !isLocalClaude(c)) throw remoteError(c);
  if (c && !isLocalClaude(c)) throw labelError(CLAUDE_ONLY);
  return c;
}
// Chat (through the hook inbox) and soft stop: any Claude session that sends hook events.
function requireHookSession(c) {
  if (c && c.provider !== 'claude') throw labelError(CLAUDE_ONLY);
  return c;
}

// A foreground gemini/agy call whose PostToolUse never came would stay "working" (sessions closed
// without SessionEnd: see livenessTick). Caches of things that are gone are pruned.
const TRANSCRIPT_CACHE_MS = 10 * 60000;
function housekeeping() {
  let changed = false;
  for (const a of list()) {
    if (a.external && !a.background && a.status === 'working' && now() - a.joinedAt > EXTERNAL_MAX_MS) {
      finishExternal(a, null, msg('AgentOffice.Activity.NoEndAfter20Min'));
      changed = true;
    }
  }
  for (const [id, t] of lastResumeAt) if (now() - t > RESEND_GUARD_MS) lastResumeAt.delete(id);
  for (const [id, t] of endedSessions) if (now() - t > ENDED_SESSION_KEEP_MS) endedSessions.delete(id);
  const inUse = new Set(list().map(a => a.transcript).filter(Boolean));
  for (const [file, info] of transcripts) {
    if (!inUse.has(file) && now() - info.checkedAt > TRANSCRIPT_CACHE_MS) transcripts.delete(file);
  }
  const liveTranscripts = coordinators().map(c => c.transcript).filter(Boolean);
  for (const [dir, run] of workflowRuns) {
    const sessionGone = !liveTranscripts.some(t => run.sessionTranscript === t);
    // A finished run is kept until its journal is too old to be picked up again as a new run.
    const expired = run.finishedAt && now() - run.lastChange > WORKFLOW_MAX_AGE_MS + 60000;
    if (sessionGone || expired) workflowRuns.delete(dir);
  }
  if (changed) broadcast();
}
setInterval(() => {
  try { housekeeping(); } catch (e) { console.error('housekeeping failed:', e.message); }
}, 60000).unref();

// Claude coordinators that left without SessionEnd (terminal window closed, process killed, crash):
// a known claude pid that no longer exists makes the coordinator say goodbye within one tick; with
// no known pid, the old silence rule (STALE_SESSION_MS) applies. A live process keeps its
// coordinator however long it is silent. Subagents leave with it (removeSession), and the end is
// recorded like a SessionEnd so a late async event cannot bring the session back.
function livenessTick() {
  // Asked by agent id (the session key), so the answer names the exact session.
  const byKey = coordinators().map(c => ({ provider: c.provider, hookDriven: !!c.hookDriven, pid: c.pid, lastSeen: c.lastSeen, sessionId: c.id }));
  const leaving = sessionsToRemove(byKey, { now: now(), staleMs: STALE_SESSION_MS });
  for (const { sessionId: key, reason } of leaving) {
    const c = agents.get(key);
    if (!c) continue;
    endedSessions.set(key, now());
    if (reason === 'gone') addLog(c, msg('AgentOffice.Log.TerminalClosed'), 'idle', undefined, 'session');
    removeSession(key);
  }
  if (leaving.length) broadcast();
}
setInterval(() => {
  try { livenessTick(); } catch (e) { console.error('liveness check failed:', e.message); }
}, LIVENESS_TICK_MS).unref();

// ---------- session control: find the claude process, open new sessions ----------
const { spawn } = require('child_process');
const IS_WINDOWS = process.platform === 'win32';

// Secrets kept in files inside the user's profile, created once and never logged:
// - page token: served inside our own pages; page actions and sensitive GETs must send it back.
//   Kept across restarts so a tab that is already open keeps working.
// - hook token: hooks/send-event.cjs reads it and sends it with every event, so a web page cannot
//   post fake events to /event.
const PAGE_TOKEN = loadToken(path.join(os.homedir(), '.claude', '.office-page-token'), 24, 'page token');
const HOOK_TOKEN = loadToken(path.join(os.homedir(), '.claude', '.office-hook-token'), 32, 'hook token');
// Keys of the other machines (lib/machines.js), data/machines.json.
const machineStore = machines.createMachineStore({ file: path.join(DATA_DIR, 'machines.json') });

// Reads a hex token of `bytes` random bytes from file, or writes a new one when the file is
// missing or malformed.
function loadToken(file, bytes, label) {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (new RegExp(`^[a-f0-9]{${bytes * 2}}$`).test(t)) return t;
    console.error(`${label} file is malformed, writing a new one`);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`${label} file unreadable, writing a new one:`, e.code || e.message);
  }
  const t = crypto.randomBytes(bytes).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, t, { encoding: 'utf8', mode: 0o600 });
  console.log(`${label} created: ${file}`);
  return t;
}

function tokenEquals(given, expected) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Process queries (lib/platform-process.js): CIM through PowerShell on Windows, /proc or ps on
// macOS and Linux. A hook runs as claude -> shell -> node (hook); the hook sends its parent pid and
// findClaudePid walks up from there to the claude process. This only works while the hook's
// process chain is alive, which is why the SessionStart hook does the same walk itself and sends
// the result (see hooks/send-event.cjs). processInfo: { name, created }, {} when there is no such
// process, null when the query failed. claudeProcessState: 'gone' | 'claude' | 'other' | 'unknown'
// before killing or reopening a session; a failed query is 'unknown', never "gone", and a claude
// that reuses the pid of the original process (other start time) is 'other'.
const { findClaudePid, processInfo, processState: claudeProcessState } = platformProcess;

// The pid of a session's claude process. Claude Code gives its hooks CLAUDE_PID (the hook forwards
// it as X-Office-Claude-Pid); a newer value replaces an older one. Without it, walk up from the
// hook's parent. Runs after the hook got its answer.
async function trackClaudePid(claude, headers) {
  if (!isLocalClaude(claude)) return; // a pid of another machine or CLI means nothing here
  if (!agents.has(claude.id)) return; // the session already left (e.g. SessionEnd)
  // One claude process per session: a pid another session already has is a wrong match.
  const usable = pid => (pid && !coordinators().some(o => o !== claude && o.pid === pid) ? pid : null);
  const header = String(headers['x-office-claude-pid'] || '');
  const claudePid = /^\d{1,10}$/.test(header) ? Number(header) : 0;
  if (claudePid) {
    if (claudePid === claude.pid || !usable(claudePid)) return;
    claude.pid = claudePid;
    claude.pidCreated = null;
    broadcast();
    const info = await processInfo(claudePid);
    // Only if no newer pid arrived meanwhile.
    if (claude.pid === claudePid && platformProcess.isClaudeProcess(info)) claude.pidCreated = info.created || null;
    return;
  }
  const ppidHeader = String(headers['x-office-hook-ppid'] || '');
  const ppid = /^\d{1,10}$/.test(ppidHeader) ? Number(ppidHeader) : 0;
  if (claude.pid || !ppid || claude.pidLookup) return;
  // Older Claude Code without CLAUDE_PID (works only if the lookup finishes before the hook
  // process chain exits).
  claude.pidLookup = true;
  const found = await findClaudePid(ppid);
  if (!claude.pid && agents.has(claude.id) && found && usable(found.pid)) {
    claude.pid = found.pid;
    claude.pidCreated = found.created;
    broadcast();
  }
  if (claude.pid) claude.pidLookup = false;
  else setTimeout(() => { claude.pidLookup = false; }, 60000).unref(); // retry later
}

// Folders a new session may start in: CLAUDE_OFFICE_ROOTS (";"-separated), else the roots of
// data/office-config.json, else every repo under D:\Project\git (except the old "hrm" folder) and
// D:\Brainstorm (lib/setup.js effectiveRoots). Cached: the snapshot (sent on every event) includes the list.
const ROOTS_CACHE_MS = 30000;
let rootsCache = { at: 0, roots: [] };
function allowedRoots() {
  const config = officeConfig(); // a changed config resets the cache
  if (now() - rootsCache.at < ROOTS_CACHE_MS) return rootsCache.roots.slice();
  const roots = setup.effectiveRoots(process.env, config);
  rootsCache = { at: now(), roots };
  return roots.slice();
}

// dir is one of the allowed roots or inside one (compared as text, before touching the disk).
// Case is ignored only where the file system usually ignores it (Windows, macOS): on Linux /a/Proj
// and /a/proj are different folders.
const foldCase = process.platform === 'linux' ? s => s : s => s.toLowerCase();
function underAllowedRoot(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || /^[\\/]{2}/.test(dir)) return false;
  const d = foldCase(path.resolve(dir));
  return allowedRoots().some(r => {
    const root = foldCase(path.resolve(r));
    return d === root || d.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  });
}

// A folder a terminal may be opened in: an existing local folder whose path has no characters
// cmd.exe or the launch script treat specially.
function checkLaunchDir(dir) {
  if (typeof dir !== 'string' || !dir || dir.length > 260 || !path.isAbsolute(dir)
    || /^[\\/]{2}/.test(dir) || /[;%"\u0000-\u001f\u007f]/.test(dir)) {
    throw labelError('AgentOffice.Error.BadDir');
  }
  let st;
  try { st = fs.statSync(dir); } catch { throw labelError('AgentOffice.Error.DirMissing'); }
  if (!st.isDirectory()) throw labelError('AgentOffice.Error.DirMissing');
}

// The program that runs claude (lib/claude-launch.js): CLAUDE_OFFICE_CLAUDE_EXE, else the native
// install, else claude.exe on PATH, else an npm claude.cmd resolved to the program it starts (never
// run through cmd.exe). macOS/Linux: lib/terminal-launch.js. Throws an error that says how to fix it.
function claudeProgram() {
  if (!IS_WINDOWS) {
    return terminalLaunch.resolveClaudeUnix({
      override: process.env.CLAUDE_OFFICE_CLAUDE_EXE || '', homedir: os.homedir(), pathEnv: process.env.PATH || '',
    });
  }
  return claudeLaunch.resolveClaude({
    override: process.env.CLAUDE_OFFICE_CLAUDE_EXE || officeConfig().claudeExe || '', homedir: os.homedir(), pathEnv: process.env.PATH || '',
    nodeExe: process.execPath,
  });
}

const PROMPT_FILE_TTL_MS = 10 * 60000; // fallback cleanup if the terminal never starts
const LAUNCH_MARKER = claudeLaunch.LAUNCH_MARKER;

// Opens a new terminal window running claude in dir (Windows Terminal, else a PowerShell window).
// The command goes through cmd.exe, whose command line is capped at 8191 characters, so the prompt
// is not put on it: it goes to a temp file that the (short) -EncodedCommand script reads and deletes
// before starting claude (lib/claude-launch.js). Nothing but the fixed title and the base64 script
// reaches the cmd.exe line; the prompt only ever reaches the argv of an .exe.
// macOS/Linux (lib/terminal-launch.js): the terminal is spawned from an argv without a shell and runs
// a fixed script that reads and deletes the same temp file, then execs claude.
// marker (hex): set as CLAUDE_OFFICE_MARKER for claude; its hooks forward it so the server can tie
// the new session to whoever opened it (lib/tasks.js).
function openSession({ dir, prompt, resume, marker } = {}) {
  checkLaunchDir(dir);
  if (resume && !UUID.test(String(resume))) throw labelError('AgentOffice.Error.BadSessionId');
  if (resume && externalSessions.hasSessionId(String(resume))) throw labelError(CLAUDE_ONLY);
  if (prompt !== undefined && prompt !== null && typeof prompt !== 'string') throw labelError('AgentOffice.Error.BadPrompt');
  const program = claudeProgram();
  // Unix: the terminal is chosen before the prompt file is written, so a missing one leaves nothing.
  const unixCmd = IS_WINDOWS ? null : promptFile => terminalLaunch.commandArgv({ dir, exe: program.exe, args: program.args, resume, promptFile, marker });
  if (unixCmd) terminalLaunch.terminalArgv(unixCmd(null)); // throws when no terminal can be used
  let promptFile = null;
  if (prompt) {
    promptFile = path.join(os.tmpdir(), `claude-office-prompt-${crypto.randomBytes(8).toString('hex')}.txt`);
    fs.writeFileSync(promptFile, prompt, { encoding: 'utf8', mode: 0o600 });
    const file = promptFile;
    setTimeout(() => fs.rm(file, { force: true }, () => {}), PROMPT_FILE_TTL_MS).unref();
  }
  if (unixCmd) {
    const [exe, ...argv] = terminalLaunch.terminalArgv(unixCmd(promptFile));
    const child = spawn(exe, argv, { cwd: dir, detached: true, stdio: 'ignore', shell: false });
    child.on('error', e => console.error('terminal launch failed:', e.message)); // must not crash the server
    child.unref();
    return;
  }
  const script = claudeLaunch.launchScript({ dir, exe: program.exe, args: program.args, resume, promptFile, marker });
  const hasWt = fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe'));
  // The folder is set by the script.
  const child = spawn('cmd.exe', ['/d', '/s', '/c', claudeLaunch.launchCommand(script, hasWt)], {
    cwd: dir, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
  });
  child.on('error', e => console.error('terminal launch failed:', e.message)); // must not crash the server
  child.unref();
}

async function killSession(c) {
  requireClaude(c);
  const pid = c.pid;
  if (!pid) throw labelError('AgentOffice.Error.PidUnknown');
  if (c.killing) throw labelError('AgentOffice.Error.KillInProgress');
  c.killing = true;
  try {
    const state = await claudeProcessState(pid, c.pidCreated);
    if (state === 'unknown') throw labelError('AgentOffice.Error.ProcessUnknown');
    if (state !== 'claude') throw labelError('AgentOffice.Error.ProcessNotClaude');
    // Windows: taskkill /T, then TerminateProcess. Unix: SIGTERM, then SIGKILL (to the process
    // group when claude leads it), each only while pid and start time still match.
    const result = await platformProcess.killTree(pid, c.pidCreated);
    if (result === 'mismatch') throw labelError('AgentOffice.Error.ProcessNotClaude');
    if (result !== 'gone') throw labelError('AgentOffice.Error.KillFailed');
    addLog(c, msg('AgentOffice.Log.SessionKilled', { pid }), 'idle', undefined, 'session');
    removeSession(c.sessionKey);
  } finally {
    c.killing = false;
  }
}

// Token usage keeps changing while agents think, so every transcript in use is queued again every
// few seconds, whether or not a page is open (the state is then current when one opens).
setInterval(() => {
  for (const a of list()) {
    try {
      if (a.kind === 'claude') { scanQueue.enqueue(a.transcript, { tail: true }); scanWorkflows(a); }
      else refreshSubagent(a);
    } catch (e) { console.error('transcript rescan failed:', e.message); }
  }
  broadcast(); // workflow progress; sent only if the snapshot changed
}, TRANSCRIPT_RECHECK_MS).unref();

// Background reader: one budget per tick, then what was read is copied onto the agents.
setInterval(() => {
  if (!scanQueue.size) return;
  try {
    const t0 = performance.now();
    const changed = scanQueue.drain();
    perf.scanMs.add(performance.now() - t0);
    if (!changed.size) return;
    for (const a of list()) {
      if (!a.transcript || !changed.has(a.transcript)) continue;
      const info = transcripts.get(a.transcript);
      if (a.kind === 'claude') a.name = sessionName(a, info, a.name);
      applyTranscript(a, info);
    }
    broadcast();
  } catch (e) { console.error('transcript scan failed:', e.message); }
}, SCAN_TICK_MS).unref();

// ---------- token cost (from ccusage) ----------
// ccusage reads the same transcripts and prices them; one run takes ~20 s, so it runs in the
// background every few minutes and only while someone watches. Session cost includes subagents.
const { createCcusage } = require('./lib/ccusage');
const COST_REFRESH_MS = 5 * 60000;
const costTimezone = () => process.env.CLAUDE_OFFICE_TZ || officeConfig().timezone || 'Asia/Bangkok';
const BLOCK_REFRESH_MS = 60000;
const costs = { sessions: new Map(), today: null, updatedAt: null, attemptAt: null, running: false, error: null,
  block: null, blockAt: null, blockRunning: false, warning: null };
// Background refreshes are not awaited: their failures are logged, never left unhandled.
const inBackground = (what, promise) => promise.catch(e => console.error(`${what} failed:`, e && e.message));

// The live lane of lib/ccusage.js (global install, else npx when a report needs a newer one).
const ccusage = createCcusage({
  explicitCli: () => process.env.CCUSAGE_CLI || officeConfig().ccusageCli || '',
  timezone: costTimezone, state: costs,
});
const runCcusage = (args, needsLatest = false) => ccusage.run(args, needsLatest);

const dateStamp = d => new Intl.DateTimeFormat('en-CA', { timeZone: costTimezone() }).format(d).replace(/-/g, '');

async function refreshCosts() {
  if (costs.running) return;
  costs.running = true;
  costs.attemptAt = Date.now();
  broadcast();
  try {
    const today = dateStamp(new Date());
    // Sessions active since yesterday cover everything that can still be in the office.
    const since = dateStamp(new Date(Date.now() - 24 * 3600000));
    const [daily, report] = await Promise.all([
      runCcusage(['daily', '--since', today]),
      runCcusage(['session', '--since', since], true),
      refreshBlock(),
    ]);
    const row = (daily.daily || []).find(r => r.period && r.period.replace(/-/g, '') === today);
    costs.today = row ? claudeCost(row) : 0;
    costs.sessions = new Map((report.session || []).map(s => [s.period, {
      usd: claudeCost(s), tokens: s.totalTokens || 0, output: s.outputTokens || 0,
    }]));
    costs.updatedAt = Date.now();
    costs.error = null;
  } catch (e) {
    costs.error = msg('AgentOffice.Cost.CcusageFailed');
    console.error('ccusage failed:', e.message);
  } finally {
    costs.running = false;
  }
  for (const a of list()) applyCost(a);
  broadcast();
}

// Current 5-hour usage block of the account (what the subscription limit counts against).
async function refreshBlock() {
  if (costs.blockRunning) return; // one ccusage blocks run at a time (npx can take minutes)
  costs.blockRunning = true;
  try {
    const out = await runCcusage(['blocks', '--active']);
    const b = (out.blocks || []).find(x => x.isActive);
    costs.block = b ? {
      start: Date.parse(b.startTime), end: Date.parse(b.endTime), usd: b.costUSD || 0,
      tokens: b.totalTokens || 0, output: (b.tokenCounts || {}).outputTokens || 0,
      costPerHour: (b.burnRate || {}).costPerHour || 0,
      projectedUsd: (b.projection || {}).totalCost || null,
    } : null;
    costs.blockAt = Date.now();
  } catch (e) {
    console.error('ccusage blocks failed:', e.message);
  } finally {
    costs.blockRunning = false;
  }
  broadcast();
}

// Only Claude models count (ccusage also reports other coding agents found on the machine).
function claudeCost(row) {
  const parts = row.modelBreakdowns || [];
  if (!parts.length) return row.totalCost || 0;
  return parts.filter(m => String(m.modelName).startsWith('claude-')).reduce((s, m) => s + (m.cost || 0), 0);
}

function applyCost(a) {
  if (a.kind === 'claude') a.cost = isLocalClaude(a) ? costs.sessions.get(a.sessionId) || null : null;
}

setInterval(() => { if (clients.size) inBackground('cost refresh', refreshCosts()); }, COST_REFRESH_MS).unref();
setInterval(() => { if (clients.size && !costs.running) inBackground('block refresh', refreshBlock()); }, BLOCK_REFRESH_MS).unref();

// ---------- subscription limits (the % Claude Code's /usage shows) ----------
// Asks Anthropic with the OAuth token Claude Code keeps in ~/.claude/.credentials.json. The file is
// read on every call because Claude Code refreshes the token; this server never refreshes it, never
// logs it and never sends it to the page.
const https = require('https');
const PLAN_REFRESH_MS = 60000;
const CREDENTIALS_FILE = path.join(os.homedir(), '.claude', '.credentials.json');
const plan = { limits: null, updatedAt: null, attemptAt: null, error: null, running: false };
const GET_JSON_MAX_BYTES = 1024 * 1024;
const GET_JSON_TOTAL_MS = 30000;

function limitLabel(l) {
  if (l.kind === 'session') return msg('AgentOffice.Usage.LimitSession');
  if (l.kind === 'weekly_all') return msg('AgentOffice.Usage.LimitWeek');
  const model = l.scope && l.scope.model && l.scope.model.display_name;
  return model ? msg('AgentOffice.Usage.LimitWeekModel', { model: String(model).slice(0, 60) }) : msg('AgentOffice.Usage.LimitWeekOther');
}

// Settles exactly once, whatever happens to the connection: error, early close, an oversized body,
// or a server that keeps the connection open without finishing (overall time limit).
function getJson(url, headers) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(overall); fn(v); };
    const fail = e => finish(reject, e);
    const req = https.get(url, { headers, timeout: 15000 }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > GET_JSON_MAX_BYTES) { fail(labelError('AgentOffice.Error.ResponseTooLarge')); req.destroy(); return; }
        chunks.push(c);
      });
      res.on('error', fail);
      res.on('aborted', () => fail(labelError('AgentOffice.Error.ConnectionDropped')));
      res.on('close', () => { if (!res.complete) fail(labelError('AgentOffice.Error.ConnectionDropped')); });
      res.on('end', () => {
        if (res.statusCode !== 200) return fail(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode }));
        try { finish(resolve, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(labelError('AgentOffice.Error.ResponseNotJson')); }
      });
    });
    const overall = setTimeout(() => { fail(labelError('AgentOffice.Error.Timeout')); req.destroy(); }, GET_JSON_TOTAL_MS);
    req.on('timeout', () => req.destroy(labelError('AgentOffice.Error.Timeout')));
    req.on('error', fail);
  });
}

async function refreshPlan() {
  if (plan.running) return;
  plan.running = true;
  plan.attemptAt = Date.now();
  try {
    let oauth;
    try { oauth = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8')).claudeAiOauth; } catch { oauth = null; }
    if (!oauth || !oauth.accessToken) throw labelError('AgentOffice.Usage.NoLogin');
    if (oauth.expiresAt && oauth.expiresAt < Date.now()) throw labelError('AgentOffice.Usage.TokenExpired');
    const out = await getJson('https://api.anthropic.com/api/oauth/usage', {
      Authorization: `Bearer ${oauth.accessToken}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'User-Agent': 'claude-office',
    });
    plan.limits = (out.limits || []).map(l => ({
      kind: l.kind, ...keyed('label', limitLabel(l)), percent: l.percent_precise ?? l.percent ?? 0,
      severity: l.severity, resetsAt: l.resets_at ? Date.parse(l.resets_at) : null,
    }));
    plan.updatedAt = Date.now();
    plan.error = null;
  } catch (e) {
    plan.error = e.status === 401 ? msg('AgentOffice.Usage.TokenRejected')
      : msg('AgentOffice.Usage.FetchFailed', { error: errorMsg(e) });
  } finally {
    plan.running = false;
  }
  broadcast();
}
setInterval(() => { if (clients.size) inBackground('plan refresh', refreshPlan()); }, PLAN_REFRESH_MS).unref();

// ---------- workflow progress ----------
// A Workflow run writes <session>/subagents/workflows/<run>/journal.jsonl: one "started" line per
// agent (with its phase) and one "result" line when it finishes. Progress = results / started,
// like Claude Code's own workflow status line. Name and phase list come from the Workflow call.
const WORKFLOW_DONE_QUIET_MS = 45000;   // all agents finished and nothing new for this long: run is over
const WORKFLOW_SHOW_DONE_MS = 120000;   // keep a finished run on screen this long
const WORKFLOW_MAX_AGE_MS = 10 * 60000; // ignore runs untouched this long (e.g. at server start)
const workflowRuns = new Map(); // run dir -> progress

function noteWorkflowLaunch(c, input) {
  const script = String(input.script || '');
  const meta = script.slice(0, 3000); // export const meta = {...} opens every workflow script
  const name = input.name
    || (input.scriptPath && path.basename(String(input.scriptPath)).replace(/\.[^.]+$/, ''))
    || (meta.match(/name\s*:\s*['"`]([^'"`]+)['"`]/) || [])[1] || null;
  const phasesBlock = (meta.match(/phases\s*:\s*\[([^\]]*)\]/) || [])[1] || '';
  const phases = [...phasesBlock.matchAll(/title\s*:\s*['"`]([^'"`]+)['"`]/g)].map(m => m[1]);
  (c.pendingWorkflows = c.pendingWorkflows || []).push({ name, phases, t: now() });
}

const WORKFLOW_PENDING_MS = 2 * 60000; // a Workflow call not matched to a run dir by then is dropped

function scanWorkflows(c) {
  if (!c.transcript) return;
  if (c.pendingWorkflows) c.pendingWorkflows = c.pendingWorkflows.filter(p => now() - p.t < WORKFLOW_PENDING_MS);
  const root = path.join(c.transcript.replace(/\.jsonl$/, ''), 'subagents', 'workflows');
  let dirs;
  try { dirs = fs.readdirSync(root); } catch { c.workflows = []; return; }
  const shown = [];
  for (const d of dirs) {
    try {
      const item = scanWorkflowRun(c, path.join(root, d), d);
      if (item) shown.push(item);
    } catch (e) { console.error('workflow scan failed:', e.message); }
  }
  c.workflows = shown.sort((x, y) => x.elapsedMs - y.elapsedMs);
}

// Complete lines appended to file since state.offset (state keeps offset and the unfinished line).
function readNewLines(file, state) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (!state.offset || size < state.offset) { state.offset = 0; state.rest = ''; }
    if (size === state.offset) return [];
    const buf = Buffer.allocUnsafe(size - state.offset);
    const n = fs.readSync(fd, buf, 0, buf.length, state.offset);
    state.offset += n;
    const lines = (state.rest + buf.subarray(0, n).toString('utf8')).split('\n');
    state.rest = lines.pop();
    return lines.filter(Boolean);
  } catch { return []; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ } }
}

// One run folder: its progress entry, or null when it is not shown.
function scanWorkflowRun(c, dir, d) {
  const journal = path.join(dir, 'journal.jsonl');
  let st;
  try { st = fs.statSync(journal); } catch { return null; }
  let run = workflowRuns.get(dir);
  if (!run) {
    if (now() - st.mtimeMs > WORKFLOW_MAX_AGE_MS) return null;
    const born = fs.statSync(dir).birthtimeMs || st.birthtimeMs || now();
    const pending = (c.pendingWorkflows || []).findIndex(p => Math.abs(p.t - born) < 60000);
    const meta = pending >= 0 ? c.pendingWorkflows.splice(pending, 1)[0] : {};
    run = { id: d, dir, name: meta.name || d, phases: meta.phases || [], startedAt: born, size: 0,
      started: new Set(), done: new Set(), phase: null, lastChange: now(), finishedAt: null,
      sessionTranscript: c.transcript };
    workflowRuns.set(dir, run);
  }
  if (st.size !== run.size) {
    run.size = st.size;
    run.lastChange = now();
    for (const line of readNewLines(journal, run)) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'started' && e.agentId) { run.started.add(e.agentId); if (e.phase) run.phase = e.phase; }
      if (e.type === 'result' && e.agentId) run.done.add(e.agentId);
    }
  }
  if (!run.finishedAt && run.started.size && run.done.size >= run.started.size && now() - run.lastChange > WORKFLOW_DONE_QUIET_MS) {
    run.finishedAt = run.lastChange;
  }
  if (run.finishedAt && now() - run.finishedAt > WORKFLOW_SHOW_DONE_MS) return null;
  // Output tokens of all the run's agents, as far as the background scan has read them. These are
  // always read from the start (no tail start), so their running totals are complete.
  let output = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!/^agent-.*\.jsonl$/.test(f)) continue;
    const info = scanQueue.enqueue(path.join(dir, f));
    output += info.outDone + info.lastMsg.out;
  }
  const phaseIndex = run.phase ? run.phases.indexOf(run.phase) : -1;
  return {
    id: run.id, name: run.name, phase: run.phase, phaseIndex, phaseCount: run.phases.length,
    started: run.started.size, done: run.done.size, output,
    elapsedMs: (run.finishedAt || now()) - run.startedAt, finished: !!run.finishedAt,
  };
}

// ---------- SSE ----------
// Fields of an agent that stay on the server (paths, process bookkeeping, the launch marker).
const PRIVATE_AGENT_FIELDS = ['transcript', 'marker', 'pidCreated', 'pidLookup', 'killing', 'isNew', 'lastEventTs',
  'eventTs', 'attentionCall', 'attentionMessage'];
function publicAgent(a) {
  const out = { ...a };
  for (const k of PRIVATE_AGENT_FIELDS) delete out[k];
  return out;
}

function snapshot() {
  const all = list();
  // waiting: how many of a coordinator's subagents are still working (it stays at its desk meanwhile).
  return {
    agents: all.map(a => a.kind === 'claude'
      ? { ...publicAgent(a), waiting: all.filter(s => s.parent === a.id && s.status === 'working').length,
        inboxCount: inbox.count(a.sessionKey), inboxSocket: messagingSockets.has(a.sessionKey) }
      : publicAgent(a)),
    log,
    tokensPerMinute: tokensPerMinute(),
    roots: allowedRoots(),
    recentSessions: recentSessions.filter(r => !agents.has(r.sessionKey)).slice(0, 10)
      .map(({ sessionKey, sessionId, provider, machine, name, cwd, leftAt }) => ({ sessionKey, sessionId, provider, machine, name, cwd, leftAt })),
    history: history.status(),
    cost: { today: costs.today, updatedAt: costs.updatedAt, running: costs.running, ...keyed('error', costs.error),
      block: costs.block, ...keyed('warning', costs.warning) },
    plan: { limits: plan.limits, updatedAt: plan.updatedAt, ...keyed('error', plan.error) },
    contextWindow: CONTEXT_WINDOW,
    inboxEnabled: INBOX_ON,
    capacity: { hall: HALL_SEATS, departments: DEPARTMENTS, deptSeats: DEPT_SEATS, hues: DEPT_HUES.map((_, d) => deptHue(d)) },
    ...Object.assign({}, ...modules.map(m => {
      try { return m.snapshot ? m.snapshot() : {}; } catch (e) { console.error('module snapshot failed:', e.message); return {}; }
    })),
  };
}

// A secret can sit in free text (a command line, a tool name sent by a broken client): KEY=value
// assignments and quoted strings are masked before diagnostics leave the server.
// Not meant for whole commands or prompts: diagnostics only hold short, validated fields.
function redactText(s) {
  return String(s)
    .replace(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|\S+)/g, '$1=[redacted]')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [redacted]')
    .replace(/(--?[A-Za-z-]*(?:token|key|secret|password|passwd|pat)[A-Za-z-]*)(\s+|=)\S+/gi, '$1$2[redacted]')
    .replace(/"[^"]*"?|'[^']*'?/g, '"[redacted]"');
}

function redactEvent(e) {
  const out = {};
  for (const [k, v] of Object.entries(e)) out[k] = typeof v === 'string' ? redactText(v) : v;
  return out;
}

const SSE_MAX_CLIENTS = 20;

// A dead or broken stream is dropped instead of throwing out of whoever called broadcast().
function writeClients(data) {
  for (const res of clients) {
    if (res.writableEnded || res.destroyed) { clients.delete(res); continue; }
    try { res.write(data); } catch { clients.delete(res); }
  }
}

// broadcast() only marks the state dirty: one timer builds the snapshot at most every
// BROADCAST_COALESCE_MS and sends it only when it differs from the last one sent. A new viewer
// gets its own snapshot when it connects.
const BROADCAST_COALESCE_MS = 150;
let broadcastTimer = null;
let lastSent = '';
function broadcast() {
  if (history.enabled) stateSaver.touch(); // every change goes through here; unchanged state is not rewritten
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(flushBroadcast, BROADCAST_COALESCE_MS);
}

function flushBroadcast() {
  broadcastTimer = null;
  if (!clients.size) { lastSent = ''; return; }
  let json;
  try { json = JSON.stringify(snapshot()); } catch (e) { console.error('snapshot failed:', e.message); return; }
  if (json === lastSent) return;
  lastSent = json;
  const t = Date.now();
  perf.broadcasts.push(t);
  while (perf.broadcasts[0] < t - 60000) perf.broadcasts.shift();
  perf.snapshotBytes = json.length;
  writeClients(`data: ${json}\n\n`);
}

setInterval(() => writeClients(': ping\n\n'), 25000).unref();

// ---------- HTTP ----------
// Every response: not framable (clickjacking), no MIME sniffing.
function securityHeaders(res) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

// No-op once a response has started, so a late error can never write a second response.
function sendJson(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// Pages that get the page token, compared on the resolved, lower-cased path.
const TOKEN_PAGES = new Set(['index.html', 'tasks.html', 'sources.html', 'appearance.html', 'settings.html', 'machines.html', 'usage.html']);

function serveStatic(res, pathname) {
  let urlPath;
  try { urlPath = decodeURIComponent(pathname); } catch { return sendJson(res, 400, { error: 'bad path' }); }
  if (urlPath.includes('\0')) return sendJson(res, 400, { error: 'bad path' });
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
  // Decide on the resolved path: "/assets/..%2findex.html" is index.html, and NTFS ignores case.
  const norm = path.relative(PUBLIC_DIR, file).replace(/\\/g, '/').toLowerCase();
  fs.readFile(file, (err, buf) => {
    if (err) return sendJson(res, 404, { error: 'not found' });
    if (TOKEN_PAGES.has(norm)) {
      buf = Buffer.from(buf.toString('utf8').replace('</head>', `<meta name="office-token" content="${PAGE_TOKEN}">\n</head>`));
    }
    // Sprites swap many times a second while agents animate: they must come from the browser cache.
    const cache = norm.startsWith('assets/') && !TOKEN_PAGES.has(norm) ? 'public, max-age=86400' : 'no-store';
    res.writeHead(200, { 'Content-Type': MIME[path.extname(norm)] || 'application/octet-stream', 'Cache-Control': cache });
    res.end(buf);
  });
}

const PAGE_BODY_MAX = 64 * 1024;
// A module may raise the body limit of its own actions (actionLimits), never above this.
const IMPORT_BODY_MAX = 32 * 1024 * 1024;

const DRAIN_MAX = 4 * 1024 * 1024;
const DRAIN_MS = 5000;

// Reads a JSON object body and hands it to onBody (which may be async; a throw becomes a 400).
// Over the limit: 413 at once, then the rest of the upload is read and dropped so the client can
// read that answer (closing while it still sends makes it see a reset instead). An upload that
// goes on past DRAIN_MAX more bytes or DRAIN_MS is cut off.
function readJson(req, res, limit, onBody) {
  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', c => {
    size += c.length;
    if (tooBig) { if (size > limit + DRAIN_MAX) req.destroy(); return; }
    if (size <= limit) { chunks.push(c); return; }
    tooBig = true;
    chunks.length = 0;
    res.setHeader('Connection', 'close');
    sendJson(res, 413, { error: 'payload too large' });
    const cutOff = setTimeout(() => req.destroy(), DRAIN_MS);
    req.once('end', () => clearTimeout(cutOff));
    req.once('close', () => clearTimeout(cutOff));
  });
  req.on('end', () => {
    if (tooBig) return;
    const raw = Buffer.concat(chunks);
    let body;
    try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return sendJson(res, 400, { error: 'invalid JSON' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, { error: 'body must be a JSON object' });
    Promise.resolve().then(() => onBody(body, raw))
      .catch(e => sendJson(res, 400, errorBody(e)));
  });
}

// Error reply: the text, plus its resource key when the error was raised with labelError.
function errorBody(e) {
  const m = e && isMsg(e.i18n) ? e.i18n : null;
  return m ? keyed('error', m) : { error: String((e && e.message) || e) };
}

// ---------- hook payload validation ----------
// Everything in a hook payload is checked here; handleEvent only sees the cleaned copy.
const FIELD_MAX = 256;
const PATH_MAX = 1024;
const AGENT_ID = /^[\w-]{1,128}$/;
const SESSION_ID = /^[\w.-]{1,128}$/;
const INPUT_TEXT_FIELDS = ['file_path', 'notebook_path', 'path', 'pattern', 'description', 'query', 'url',
  'subagent_type', 'name', 'model', 'scriptPath'];

// Absolute local path: no UNC share or device path (\\server\..., \\?\..., \\.\...), which would make
// Windows contact another machine (NTLM) or a device.
const isLocalAbsolute = v => path.isAbsolute(v) && !/^[\\/]{2}/.test(v) && !v.includes('\0');
const textField = (v, max = FIELD_MAX) => (typeof v === 'string' && v.length <= max ? v : undefined);

// Only transcripts under ~/.claude/projects are ever opened.
function transcriptPath(v) {
  if (typeof v !== 'string' || v.length > PATH_MAX || !isLocalAbsolute(v) || !/\.jsonl$/i.test(v)) return undefined;
  const full = path.resolve(v);
  return full.toLowerCase().startsWith(PROJECTS_DIR.toLowerCase() + path.sep) ? full : undefined;
}

function cleanToolInput(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const k of INPUT_TEXT_FIELDS) if (typeof raw[k] === 'string') out[k] = raw[k].slice(0, 4096);
  if (typeof raw.command === 'string') out.command = raw.command.slice(0, GEMINI_COMMAND_MAX);
  if (typeof raw.script === 'string') out.script = raw.script.slice(0, 3000); // only its meta header is read
  if (raw.run_in_background === true) out.run_in_background = true;
  return out;
}

// cwd of a session on another machine: display only (never opened, never a launch folder).
const REMOTE_CWD_MAX = 260;
const remoteCwd = v => (typeof v === 'string' && v ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, REMOTE_CWD_MAX) || undefined : undefined);

const HOOK_PROVIDERS = new Set(['claude', 'agy', 'gemini', 'codex']);
// machine: 'local' for this machine's hooks, else the id whose key verified the request. An event
// of another machine keeps no path the office could open: no transcript, cwd as text only.
function sanitizeEvent(raw, machine = 'local', provider = 'claude') {
  const remote = machine !== 'local';
  const prov = HOOK_PROVIDERS.has(provider) ? provider : 'claude';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('payload must be a JSON object');
  const sessionId = raw.session_id;
  if (sessionId !== undefined && !(typeof sessionId === 'string' && SESSION_ID.test(sessionId))) throw new Error('invalid session_id');
  const agentId = raw.agent_id ?? undefined;
  if (agentId !== undefined && !(typeof agentId === 'string' && AGENT_ID.test(agentId))) throw new Error('invalid agent_id');
  return {
    // Provider comes from the verified hook route/header (allowlisted); machine from the verified key.
    provider: prov, machine,
    hook_event_name: textField(raw.hook_event_name, 64) || textField(raw.event, 64),
    session_id: sessionId,
    cwd: remote ? remoteCwd(raw.cwd)
      : typeof raw.cwd === 'string' && raw.cwd.length <= PATH_MAX && isLocalAbsolute(raw.cwd) ? raw.cwd : undefined,
    transcript_path: remote || prov !== 'claude' ? undefined : transcriptPath(raw.transcript_path),
    model: prov !== 'claude' ? textField(raw.model, 60) : undefined,
    tool_name: textField(raw.tool_name, 128),
    tool_use_id: textField(raw.tool_use_id, 128),
    agent_id: agentId,
    agent_type: textField(raw.agent_type, 128),
    prompt: typeof raw.prompt === 'string' ? raw.prompt.slice(0, 1000) : undefined,
    tool_input: cleanToolInput(raw.tool_input),
    tool_response: raw.tool_response,
    is_interrupt: raw.is_interrupt === true,
    // Notification: its text is private (attentionMessage), cut to 200 characters.
    notification_type: textField(raw.notification_type, 64),
    message: typeof raw.message === 'string' ? raw.message.slice(0, 200) : undefined,
    keys: Object.keys(raw).slice(0, 40).join(',').slice(0, 400),
  };
}

// Requests from hooks/send-event.cjs (POST /event, /event/socket, /event/ack). A web page cannot
// produce an accepted request: it would need the hook token to sign it (lib/hook-auth.js), and any
// Origin or cross-site Sec-Fetch-Site header (which browsers add and the hook never sends) is
// refused, as is a non-JSON content type. The hook token itself never travels: requests are
// signed, and every answer is signed back so the hook only acts on what this server said.
// Another machine signs with its own key and names itself in X-Office-Machine; only the routes that
// pass { machines: true } take such requests, and { machinesOnly: true } (the tailnet listener)
// takes nothing else. onEvent(body, nonce, machine): machine is 'local' or the verified id.
const replayGuard = hookAuth.createReplayGuard({ startedAt: SERVER_STARTED_AT });
let oldHookLogged = false;
function handleHookRequest(req, res, onEvent, { machines: allowMachines = false, machinesOnly = false } = {}) {
  if (req.headers.origin !== undefined) return sendJson(res, 403, { error: 'origin not allowed' });
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'none') return sendJson(res, 403, { error: 'cross-site request' });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return sendJson(res, 415, { error: 'json only' });
  const auth = hookAuth.parseAuthHeaders(req.headers);
  if (auth === 'proto') {
    // A hook from before signed requests (it would send the raw token): refuse, say so once.
    if (!oldHookLogged) {
      oldHookLogged = true;
      console.error('Từ chối sự kiện hook không ký (hook bản cũ). Hook và server phải cùng phiên bản: cập nhật repo rồi khởi động lại server.');
    }
    return sendJson(res, 403, { error: 'hook protocol' });
  }
  if (typeof auth === 'string') return sendJson(res, 403, { error: auth });
  const claimed = req.headers['x-office-machine'];
  let machine = 'local';
  let key = HOOK_TOKEN;
  if (claimed !== undefined) {
    if (!allowMachines && !machinesOnly) return sendJson(res, 403, { error: 'local hooks only' });
    key = machineStore.keyFor(String(claimed));
    if (!key) return sendJson(res, 403, { error: 'unknown machine' });
    machine = String(claimed);
  } else if (machinesOnly) {
    return sendJson(res, 403, { error: 'machine key required' });
  }
  readJson(req, res, MAX_BODY, (body, raw) => {
    if (!hookAuth.sigEquals(auth.sig, hookAuth.signRequest(key, auth.ts, auth.nonce, raw))) {
      return sendJson(res, 403, { error: 'bad hook signature' });
    }
    const fresh = replayGuard.check(auth.ts, auth.nonce);
    if (fresh) return sendJson(res, 403, { error: fresh });
    if (machine !== 'local') machineStore.seen(machine);
    const reply = onEvent(body, auth.nonce, machine);
    sendSigned(res, auth.nonce, reply, key);
  });
}

// A 200 answer signed for the request with this nonce, with the key that verified the request.
function sendSigned(res, nonce, obj, key) {
  if (res.headersSent || res.writableEnded) return;
  const text = JSON.stringify(obj);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Office-Reply-Auth': hookAuth.signReply(key, nonce, text),
  });
  res.end(text);
}

// POST /event: one hook event.
function handleHookPost(req, res, { machinesOnly = false } = {}) {
  const hookT0 = hookStartTime(req.headers['x-office-hook-t0']);
  handleHookRequest(req, res, (body, nonce, machine) => {
    const remote = machine !== 'local';
    // The doctor's hook round trip: noted by probe id (lib/setup-routes.js), never an agent.
    if (!remote && body.hook_event_name === 'OfficeSetupProbe') return setupRoutes.recordProbe(body);
    const started = performance.now();
    const rawProv = String(req.headers['x-office-provider'] || 'claude').toLowerCase();
    const event = sanitizeEvent(body, machine, HOOK_PROVIDERS.has(rawProv) ? rawProv : 'claude');
    // Another machine's clock may differ: its events are ordered by when they arrive here.
    const t0 = remote ? Date.now() : hookT0;
    const { claude, hookOutput, inboxIds } = handleEvent(event, t0, nonce);
    perf.handleMs.add(performance.now() - started);
    const present = agents.has(claude.id); // false when the event was SessionEnd
    // Launch marker of a session opened by the office (see openSession): the first value stays.
    const marker = remote ? '' : String(req.headers['x-office-marker'] || '');
    if (present && !claude.marker && LAUNCH_MARKER.test(marker)) claude.marker = marker;
    if (present) emitModules(claude);
    // SessionStart hooks first look up the claude pid (async, ~1 s): not a round trip Claude waits on.
    if (hookT0 && !remote && event.hook_event_name !== 'SessionStart') perf.hookRoundTripMs.add(Date.now() - hookT0);
    // Pid headers of another machine (or non-Claude hook providers) are never read for Claude pid tracking.
    if (present && !remote && event.provider === 'claude') inBackground('claude pid lookup', trackClaudePid(claude, req.headers));
    const reply = { ok: true };
    if (hookOutput && event.provider === 'claude') reply.hook = hookOutput;
    if (inboxIds && inboxIds.length && event.provider === 'claude') reply.inboxIds = inboxIds;
    // Asks the SessionStart hook for the session's inbox address, now that this answer proves the
    // server knows the hook token (the hook checks the signature before sending anything).
    if (event.hook_event_name === 'SessionStart' && present && SOCKET_ON && isLocalClaude(claude)) reply.socket = true;
    return reply;
  }, { machines: true, machinesOnly });
}

// POST /event/socket {session_id, socket, token}: the inbox address of a Claude session. Kept in
// messagingSockets only (never on the agent, in the snapshot, on disk or in logs).
const messagingSockets = new Map(); // session key -> { socket, token }
function handleSocketPost(req, res) {
  handleHookRequest(req, res, body => {
    if (!SOCKET_ON) return { ok: true, ignored: true };
    const sid = body.session_id;
    if (typeof sid !== 'string' || !SESSION_ID.test(sid)) throw new Error('invalid session_id');
    if (!platformProcess.isInboxAddress(body.socket)) throw new Error('invalid socket');
    if (!hookAuth.isMessagingToken(body.token)) throw new Error('invalid token');
    const c = agents.get(claudeId(sid));
    if (!c || c.provider !== 'claude') return { ok: true, ignored: true };
    messagingSockets.set(c.sessionKey, { socket: body.socket, token: body.token });
    broadcast();
    return { ok: true };
  });
}

// POST /event/ack {session_id, ids, nonce}: the hook printed the messages it got in the answer to
// the request with that nonce. Only that session's messages, only that issue.
function handleAckPost(req, res, { machinesOnly = false } = {}) {
  handleHookRequest(req, res, (body, nonce, machine) => {
    const sid = body.session_id;
    if (typeof sid !== 'string' || !SESSION_ID.test(sid)) throw new Error('invalid session_id');
    if (!Array.isArray(body.ids) || body.ids.length > 20 || !body.ids.every(i => typeof i === 'string' && /^[a-f0-9]{8}$/.test(i))) {
      throw new Error('invalid ids');
    }
    if (typeof body.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(body.nonce)) throw new Error('invalid nonce');
    const key = sessionKey({ provider: 'claude', machine, sessionId: sid });
    const n = inbox.ack(key, body.ids, body.nonce);
    if (n) {
      const c = agents.get(key);
      if (c) addLog(c, msg('AgentOffice.Log.InboxDelivered', { n, ids: body.ids.map(i => `#${i}`).join(', ') }), c.status);
      broadcast();
    }
    return { ok: true, acked: n };
  }, { machines: true, machinesOnly });
}

// X-Office-Hook-T0: when the hook process started (epoch ms). Used to measure the hook round trip
// and to order events of one session (hooks run on this machine, so the clocks agree). A value
// that is not a plausible recent time is ignored.
const HOOK_T0_PAST_MS = 10 * 60000;
const HOOK_T0_FUTURE_MS = 5000;
function hookStartTime(header) {
  const t = Number(header);
  if (!Number.isFinite(t)) return null;
  const n = Date.now();
  return t > n - HOOK_T0_PAST_MS && t < n + HOOK_T0_FUTURE_MS ? t : null;
}

const LOCAL_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
const LOCAL_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const PAGE_ACTIONS = new Set(['/cost/refresh', '/move', '/session/stop', '/session/kill', '/session/new',
  '/session/rename', '/session/message']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MESSAGE_MAX = 4000;
const RESEND_GUARD_MS = 60000; // a session just reopened cannot be reopened again meanwhile
const lastResumeAt = new Map(); // session key -> time it was reopened (pruned by housekeeping)

// An agent's coordinator: the agent itself when it is one, otherwise its parent.
function ownerOf(a) {
  return a ? (a.kind === 'claude' ? a : agents.get(a.parent)) : null;
}

function coordinatorOf(id) {
  const c = ownerOf(agents.get(id));
  if (!c) throw labelError('AgentOffice.Error.CoordinatorNotFound');
  return c;
}

// A session that left: the recent list first, then the session-left records of the history.
function findLeft(key) {
  return recentSessions.find(x => x.sessionKey === key) || history.findLeft(key);
}

// The session a chat refers to: an agent id (a subagent means its coordinator; a coordinator's id
// is its session key), the raw session id of a local Claude session, or a session that left.
// Only local Claude sessions: chat, reopen and their transcripts are refused for any other.
function chatSession(id) {
  id = typeof id === 'string' ? id : '';
  if (!id) throw labelError('AgentOffice.Error.SessionIdMissing');
  const raw = /^[\w.-]{1,128}$/.test(id);
  const c = requireHookSession(ownerOf(agents.get(id) || (raw ? agents.get(claudeId(id)) : null)));
  if (externalSessions.hasSessionId(id)) throw labelError(CLAUDE_ONLY);
  const pick = (x, live) => ({ live, sessionKey: x.sessionKey, sessionId: x.sessionId, provider: x.provider, machine: x.machine || 'local',
    name: x.name, cwd: x.cwd, pid: x.pid, pidCreated: x.pidCreated, transcript: x.transcript });
  if (c) return pick(c, c);
  const key = raw ? claudeId(id) : isSessionKey(id) ? id : null;
  const r = key && findLeft(key);
  if (r) return pick(requireHookSession(r), null);
  const indexed = key && indexedSession(key);
  if (indexed) return indexed;
  throw labelError('AgentOffice.Error.SessionNotFound');
}

// Reopens a session with claude --resume (chat messages and "reopen" of a session). Allowed only
// when nothing of the session is working and its claude process is gone: two claude processes on
// one session would both append to the same transcript. A session whose pid is unknown may still
// be reopened (owner's decision). The folder must be inside an allowed root.
// processGone: the caller just found the session's claude process gone (or the session silent
// after an inbox message), so a "working" status left over from it does not block.
async function resumeSession(s, prompt, { processGone = false } = {}) {
  requireClaude(s.live);
  requireClaude(s);
  if (externalSessions.hasSessionId(s.sessionId)) throw labelError(CLAUDE_ONLY);
  if (!processGone && s.live && (s.live.status === 'working' || list().some(x => x.parent === s.live.id && x.status === 'working'))) {
    throw labelError('AgentOffice.Error.SessionBusy');
  }
  if (!UUID.test(s.sessionId)) throw labelError('AgentOffice.Error.BadSessionId');
  checkSessionRoot(s);
  if (s.indexOnly) await checkIndexedQuiet(s);
  if (now() - (lastResumeAt.get(s.sessionKey) || 0) < RESEND_GUARD_MS) {
    throw labelError('AgentOffice.Error.JustReopened');
  }
  // Claim the session before the (slow) process check, so a double send cannot open two terminals.
  lastResumeAt.set(s.sessionKey, now());
  try {
    if (s.pid) {
      const proc = await claudeProcessState(s.pid, s.pidCreated);
      if (proc === 'claude') throw labelError('AgentOffice.Error.StillOpenInTerminal');
      if (proc === 'unknown') throw labelError('AgentOffice.Error.ProcessCheckFailed');
    }
    openSession({ dir: s.cwd, prompt, resume: s.sessionId });
  } catch (e) {
    lastResumeAt.delete(s.sessionKey);
    throw e;
  }
}

// The session's folder must be inside an allowed root, for a reopen and for a message to an open
// session alike.
function checkSessionRoot(s) {
  if (!s.cwd || !underAllowedRoot(s.cwd)) {
    throw labelError('AgentOffice.Error.SessionDirNotAllowed');
  }
}

// At most MESSAGES_PER_MINUTE messages a minute go into one open session.
const MESSAGES_PER_MINUTE = 6;
const messageTimes = new Map(); // session key -> times of accepted messages (last minute)
function takeMessageSlot(key) {
  const recent = (messageTimes.get(key) || []).filter(t => now() - t < 60000);
  if (recent.length >= MESSAGES_PER_MINUTE) {
    messageTimes.set(key, recent);
    throw labelError('AgentOffice.Error.TooManyMessages', { n: MESSAGES_PER_MINUTE });
  }
  recent.push(now());
  messageTimes.set(key, recent);
}

// Writes one message into the session's own inbox socket (Claude Code cross-session messaging):
// the auth line with the session's messaging token, then the message line. Resolves true when the
// pipe took both lines, false otherwise (the message then waits for the hooks).
const SOCKET_WRITE_MS = 3000;
function writeToSocket(target, text) {
  return new Promise(resolve => {
    if (!target || !platformProcess.isInboxAddress(target.socket) || !hookAuth.isMessagingToken(target.token)) return resolve(false);
    let done = false;
    const finish = ok => { if (!done) { done = true; clearTimeout(timer); sock.destroy(); resolve(ok); } };
    const sock = net.connect({ path: target.socket });
    const timer = setTimeout(() => finish(false), SOCKET_WRITE_MS);
    sock.on('error', () => finish(false));
    sock.on('connect', () => {
      const lines = `${JSON.stringify({ type: 'auth', token: target.token })}\n`
        + `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`;
      sock.end(lines, () => finish(true));
    });
  });
}

// Puts a message into an open session: through its inbox socket when known (it reaches even an
// idle session), else into the inbox the hooks drain. Logged on the page either way.
async function queueMessage(c, text, { watchSilence }) {
  takeMessageSlot(c.sessionKey);
  const m = inbox.add(c.sessionKey, text, { watchSilence });
  let via = 'hook';
  // Claude Code's inbox socket is a pipe on this machine: only ever for a local session.
  const target = SOCKET_ON && isLocalClaude(c) ? messagingSockets.get(c.sessionKey) : null;
  if (target && await writeToSocket(target, inboxWrap(m))) {
    inbox.markSocket(c.sessionKey, m.id);
    via = 'socket';
  } else if (target) {
    messagingSockets.delete(c.sessionKey); // the pipe is gone or refused: stop trying it
  }
  addLog(c, msg(via === 'socket' ? 'AgentOffice.Log.PageMessageSocket' : 'AgentOffice.Log.PageMessageHook', { time: hhmmText(m.t), id: m.id }), c.status);
  return { queued: true, id: m.id, via, idle: c.status !== 'working', sessionId: c.sessionId };
}

// POST /session/message {id, text} or {id, reopen: <inbox id>}.
// - Session open in the office, claude process alive (or not known yet): the message goes into the
//   session (queueMessage). With no known pid, a session that sends no hook event for 2 minutes
//   gets its message marked "resume" and the page offers to reopen it.
// - Session gone, or its claude process ended: reopen with claude --resume <id> "<message>".
// - reopen: a message marked "resume" is sent by reopening the session.
async function sendSessionMessage(body) {
  const s = chatSession(body.id);
  if (body.reopen !== undefined) {
    if (!INBOX_ON || typeof body.reopen !== 'string' || !/^[a-f0-9]{8}$/.test(body.reopen)) throw labelError('AgentOffice.Error.BadInboxId');
    const m = inbox.get(s.sessionKey, body.reopen);
    if (!m || m.status !== 'resume') throw labelError('AgentOffice.Error.NotWaitingReopen');
    await resumeSession(s, m.text, { processGone: true });
    inbox.reopened(s.sessionKey, m.id);
    if (s.live) addLog(s.live, msg('AgentOffice.Log.ReopenWithMessage', { id: m.id }), s.live.status);
    return { body: { opened: true, sessionId: s.sessionId } };
  }
  if (body.text !== undefined && body.text !== null && typeof body.text !== 'string') throw labelError('AgentOffice.Error.BadMessage');
  const text = (body.text || '').trim();
  if (!text) throw labelError('AgentOffice.Error.EmptyMessage');
  if (text.length > MESSAGE_MAX) throw labelError('AgentOffice.Error.MessageTooLong', { n: MESSAGE_MAX });
  let processGone = false;
  // Another machine: only its hooks can take the message (no pid, no folder of this machine).
  if (INBOX_ON && s.live && !isLocalClaude(s)) return { body: await queueMessage(s.live, text, { watchSilence: false }) };
  if (INBOX_ON && s.live) {
    checkSessionRoot(s);
    const proc = s.pid ? await claudeProcessState(s.pid, s.pidCreated) : 'unknown';
    // The session may have left while the process was checked.
    const c = agents.get(s.live.id);
    if (c && (proc === 'claude' || proc === 'unknown')) {
      return { body: await queueMessage(c, text, { watchSilence: proc !== 'claude' }) };
    }
    processGone = proc === 'gone' || proc === 'other';
  }
  await resumeSession(s, text, { processGone });
  if (s.live) addLog(s.live, msg('AgentOffice.Log.ResumeMessage', { text: short(text, 50) }), s.live.status);
  return { body: { opened: true, sessionId: s.sessionId } };
}

// GET /session/inbox?id=... : the messages sent from the page to a session and where each one is.
// Message text: page token, like the chat history.
function sessionInbox(params) {
  const s = chatSession(params.get('id'));
  return { sessionId: s.sessionId, enabled: INBOX_ON, messages: inbox.list(s.sessionKey) };
}

// GET /session/messages?id=... : chat history of a session. Conversation text is more sensitive
// than the live snapshot, so it needs the page token like the actions.
function sessionMessages(params) {
  const s = chatSession(params.get('id'));
  if (!s.transcript) return { sessionId: s.sessionId, name: s.name, messages: [] };
  let messages;
  try { messages = readChatTurns(s.transcript); } catch (e) {
    if (e.code === 'ENOENT') return { sessionId: s.sessionId, name: s.name, messages: [] };
    throw labelError('AgentOffice.Error.TranscriptUnreadable');
  }
  return { sessionId: s.sessionId, name: s.name, messages };
}

async function pageAction(pathname, body) {
  switch (pathname) {
    case '/cost/refresh':
      inBackground('cost refresh', refreshCosts());
      inBackground('plan refresh', refreshPlan());
      return { status: 202, body: { running: true } };
    case '/move': {
      const c = coordinatorOf(body.id);
      moveCoordinator(c, body.room);
      return { body: { room: c.room } };
    }
    case '/session/stop': {
      const c = requireHookSession(coordinatorOf(body.id));
      if (c.status !== 'working' && !list().some(s => s.parent === c.id && s.status === 'working')) {
        throw labelError('AgentOffice.Error.NothingToStop');
      }
      c.stopRequested = true;
      c.stopping = true;
      addLog(c, msg('AgentOffice.Log.StopRequested'), c.status);
      return { body: { pending: true } };
    }
    case '/session/kill': {
      const c = coordinatorOf(body.id);
      await killSession(c);
      return { body: { killed: true } };
    }
    case '/session/new': {
      if (body.prompt !== undefined && body.prompt !== null && typeof body.prompt !== 'string') throw labelError('AgentOffice.Error.BadPrompt');
      const prompt = body.prompt || '';
      if (prompt.length > MESSAGE_MAX) throw labelError('AgentOffice.Error.PromptTooLong', { n: MESSAGE_MAX });
      if (body.resume) {
        const resume = String(body.resume);
        if (!UUID.test(resume) && !isSessionKey(resume)) throw labelError('AgentOffice.Error.BadSessionId');
        const s = chatSession(resume);
        await resumeSession(s, prompt);
        return { body: { opened: true, dir: s.cwd } };
      }
      const dir = typeof body.dir === 'string' ? body.dir : '';
      const root = allowedRoots().find(r => r.toLowerCase() === dir.toLowerCase());
      if (!root) throw labelError('AgentOffice.Error.DirNotAllowed');
      openSession({ dir: root, prompt });
      return { body: { opened: true, dir: root } };
    }
    case '/session/rename': {
      const a = agents.get(String(body.id || ''));
      if (!a || a.kind !== 'claude') throw labelError('AgentOffice.Error.RenameCoordinatorOnly');
      if (body.name !== undefined && body.name !== null && typeof body.name !== 'string') throw labelError('AgentOffice.Error.BadName');
      return { body: renameSession(a.sessionKey, body.name) };
    }
    case '/session/message':
      return sendSessionMessage(body);
    default:
      throw new Error('unknown action');
  }
}

function route(req, res) {
  // Only answer requests addressed to localhost (blocks DNS-rebinding pages).
  if (!LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase())) return sendJson(res, 403, { error: 'bad host' });
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return sendJson(res, 400, { error: 'bad url' }); }
  const { pathname, searchParams } = url;

  if (req.method === 'POST' && pathname === '/event') return handleHookPost(req, res);
  if (req.method === 'POST' && pathname === '/event/socket') return handleSocketPost(req, res);
  if (req.method === 'POST' && pathname === '/event/ack') return handleAckPost(req, res);

  // Actions from the page. They can open and kill processes, so each one must carry the token
  // that only our own page knows (served inside the pages) and come from our own origin.
  const moduleAction = req.method === 'POST' && moduleActions.get(pathname);
  if (req.method === 'POST' && (PAGE_ACTIONS.has(pathname) || moduleAction)) {
    if (!tokenEquals(req.headers['x-office-token'], PAGE_TOKEN)) return sendJson(res, 403, { error: 'bad token' });
    const origin = req.headers.origin;
    if (origin && !LOCAL_ORIGINS.has(origin)) return sendJson(res, 403, { error: 'bad origin' });
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
      return sendJson(res, 415, { error: 'json only' });
    }
    readJson(req, res, moduleLimits.get(pathname) ?? PAGE_BODY_MAX, async body => {
      const out = (moduleAction ? await moduleAction(body, req) : await pageAction(pathname, body)) || {};
      broadcast();
      sendJson(res, out.status || 200, { ok: true, ...out.body });
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/events') {
    const origin = req.headers.origin;
    if (origin !== undefined && !LOCAL_ORIGINS.has(origin)) return sendJson(res, 403, { error: 'bad origin' });
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return sendJson(res, 403, { error: 'cross-site request' });
    if (clients.size >= SSE_MAX_CLIENTS) return sendJson(res, 503, { error: 'too many viewers' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    const drop = () => clients.delete(res);
    req.on('close', drop);
    res.on('close', drop);
    res.on('error', drop);
    // First viewer after a while: fetch fresh numbers instead of waiting for the timer. A failed
    // attempt also counts, so reconnecting pages do not retry in a tight loop.
    if (!costs.attemptAt || Date.now() - costs.attemptAt > COST_REFRESH_MS) inBackground('cost refresh', refreshCosts());
    if (!plan.attemptAt || Date.now() - plan.attemptAt > PLAN_REFRESH_MS) inBackground('plan refresh', refreshPlan());
    return;
  }

  if (req.method === 'GET' && pathname === '/session/inbox') {
    if (!tokenEquals(req.headers['x-office-token'], PAGE_TOKEN)) return sendJson(res, 403, { error: 'bad token' });
    try { return sendJson(res, 200, sessionInbox(searchParams)); }
    catch (e) { return sendJson(res, 400, errorBody(e)); }
  }
  if (req.method === 'GET' && pathname === '/session/attention') {
    if (!tokenEquals(req.headers['x-office-token'], PAGE_TOKEN)) return sendJson(res, 403, { error: 'bad token' });
    try { return sendJson(res, 200, sessionAttention(searchParams)); }
    catch (e) { return sendJson(res, 400, errorBody(e)); }
  }
  if (req.method === 'GET' && pathname === '/session/messages') {
    if (!tokenEquals(req.headers['x-office-token'], PAGE_TOKEN)) return sendJson(res, 403, { error: 'bad token' });
    try { return sendJson(res, 200, sessionMessages(searchParams)); }
    catch (e) { return sendJson(res, 400, errorBody(e)); }
  }
  // Module reads (task prompts, source settings) and history reads are as sensitive as chat
  // history: page token too.
  const tokenGet = req.method === 'GET' && (moduleGets.get(pathname) || HISTORY_GETS.get(pathname));
  if (tokenGet) {
    if (!tokenEquals(req.headers['x-office-token'], PAGE_TOKEN)) return sendJson(res, 403, { error: 'bad token' });
    Promise.resolve().then(() => tokenGet(searchParams))
      .then(out => sendJson(res, 200, out), e => sendJson(res, 400, errorBody(e)));
    return;
  }
  for (const m of modules) if (m.handleRaw && m.handleRaw(req, res, pathname)) return;
  if (req.method === 'GET' && pathname === '/state') return sendJson(res, 200, snapshot());
  // Diagnostics: page token like the other sensitive reads; text fields are redacted.
  if (req.method === 'GET' && (pathname === '/debug' || pathname === '/debug/perf')) {
    if (!tokenEquals(req.headers['x-office-token'], PAGE_TOKEN)) return sendJson(res, 403, { error: 'bad token' });
    if (pathname === '/debug') return sendJson(res, 200, { events: rawEvents.map(redactEvent), nearMiss: [...nearMisses.values()] });
    if (searchParams.get('reset') === '1') resetPerf();
    return sendJson(res, 200, perfReport());
  }
  if (req.method === 'GET') return serveStatic(res, pathname);
  sendJson(res, 405, { error: 'method not allowed' });
}

const server = http.createServer((req, res) => {
  securityHeaders(res);
  req.on('error', () => {}); // an aborted upload: nothing left to answer
  res.on('error', () => {});
  try {
    route(req, res);
  } catch (e) {
    console.error('request failed:', (e && e.stack) || e);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    else res.destroy();
  }
});

// ---------- saved state, restore after a restart, history reads ----------
const TIMELINE_MAX = 200;   // records per timeline page
const LOG_PAGE_MAX = 100;   // older log lines per "load more"
const LEFT_PAGE_SIZE = 20;  // sessions per page of the "left" list
const HISTORY_PRUNE_MS = 6 * 3600000;

// What data/office-state.json holds (no time stamp of its own, so an unchanged office is not
// rewritten). Coordinators of other CLIs are left out: their own module brings them back.
function officeState() {
  const pick = (x, fields) => Object.fromEntries(fields.map(f => [f, x[f] ?? null]));
  return {
    version: 1, seq,
    recentSessions: recentSessions.map(r => pick(r, ['sessionKey', 'sessionId', 'provider', 'machine', 'name', 'cwd',
      'transcript', 'pid', 'pidCreated', 'leftAt', 'defaultName'])),
    coordinators: coordinators().filter(c => !externalSessions.isExternal(c)).map(c => ({
      ...pick(c, ['sessionKey', 'sessionId', 'provider', 'machine', 'name', 'cwd', 'transcript', 'pid', 'pidCreated',
        'dept', 'joinedAt', 'lastSeen']),
      pinHall: !!c.pinHall,
    })),
  };
}

// Runs once, before the server listens (a hook that arrives early must find the restored
// coordinator, not create a second one). Brings back the last MAX_LOG log lines, seq (so new ids
// never repeat old ones), the recent sessions, and the coordinators seen within STALE_SESSION_MS:
// idle, in the department they had, until their next real event. Subagents are not restored (no
// way to know whether they still run). A restored local session with a known pid is checked once
// against its process (claudeProcessState also compares the creation time); other machines and
// providers have no pid.
function restoreOffice() {
  if (!history.enabled) return;
  const saved = loadOfficeState(STATE_FILE);
  const { records, maxId } = history.recentSync(MAX_LOG, r => r.kind !== 'session-left');
  seq = Math.max(seq, saved.seq, maxId);
  for (const r of records) {
    log.push({ id: r.id, t: r.t, who: r.who, agentId: r.agentId, text: r.text, key: r.key, args: r.args,
      status: r.status, tool: r.tool, kind: r.kind });
  }
  for (const r of saved.recentSessions.slice(0, RECENT_MAX)) {
    recentSessions.push({ ...r, transcript: transcriptPath(r.transcript) || null, pid: isLocalClaude(r) ? r.pid : null });
  }
  const back = saved.coordinators.filter(s => s.provider === 'claude' && now() - s.lastSeen <= STALE_SESSION_MS && !agents.has(s.sessionKey))
    .sort((x, y) => x.joinedAt - y.joinedAt);
  const made = back.map(s => {
    const c = newCoordinator(s.sessionKey, s);
    Object.assign(c, { name: s.name || 'Claude', cwd: s.cwd || undefined, transcript: transcriptPath(s.transcript),
      pid: isLocalClaude(s) ? s.pid : null, pidCreated: isLocalClaude(s) ? s.pidCreated : null,
      joinedAt: s.joinedAt, lastSeen: s.lastSeen, pinHall: s.pinHall });
    setActivity(c, msg('AgentOffice.Activity.RestoredAfterRestart'));
    agents.set(c.id, c);
    const info = c.transcript ? scanQueue.enqueue(c.transcript, { tail: true }) : null;
    c.name = sessionName(c, info, c.name);
    applyTranscript(c, info);
    return [c, s];
  });
  // Saved departments first, then everyone else as on arrival.
  for (const [c, s] of made) if (s.dept !== null && !coordinators().some(o => o !== c && o.dept === s.dept)) giveDept(c, s.dept);
  for (const [c] of made) {
    if (c.room) continue;
    if (c.pinHall) sendToHall(c); else seatCoordinator(c);
  }
  rebalanceDepartments();
  if (made.length) console.log(`restored ${made.length} coordinator(s) and ${records.length} log line(s) from history`);
  for (const [c] of made) {
    if (!c.pid) continue;
    inBackground('restored session check', claudeProcessState(c.pid, c.pidCreated).then(state => {
      if ((state !== 'gone' && state !== 'other') || agents.get(c.id) !== c) return;
      endedSessions.set(c.id, now());
      addLog(c, msg('AgentOffice.Log.TerminalClosed'), 'idle', undefined, 'session');
      removeSession(c.id);
      broadcast();
    }));
  }
}

// What the page gets of a history record.
const logView = r => ({ id: r.id, t: r.t, who: r.who, agentId: r.agentId, text: r.text, key: r.key, args: r.args,
  status: r.status, tool: r.tool, kind: r.kind });
// An agent belongs to a session: the coordinator's id is the key, a subagent's starts with it.
const ofSession = (agentId, key) => agentId === key || String(agentId).startsWith(`sub:${key}:`);

// GET /session/timeline?id=<session key, agent id or local session id>&before=<cursor>&kinds=a,b:
// up to TIMELINE_MAX records of one session, newest first; next is the cursor of the older page.
async function sessionTimeline(params) {
  const id = String(params.get('id') || '');
  const a = agents.get(id);
  const key = a ? a.sessionKey : sessionRef(id).sessionKey;
  const kinds = new Set(String(params.get('kinds') || '').split(',').filter(k => LOG_KINDS.has(k)));
  const want = r => r.kind !== 'session-left' && (!kinds.size || kinds.has(r.kind));
  if (!history.enabled) {
    return { sessionKey: key, enabled: false, next: null,
      items: log.filter(e => ofSession(e.agentId, key) && want(e)).slice(0, TIMELINE_MAX).map(logView) };
  }
  const { items, next } = await history.page({ before: params.get('before'), limit: TIMELINE_MAX,
    match: `"sessionKey":${JSON.stringify(key)}`, filter: r => r.sessionKey === key && want(r) });
  return { sessionKey: key, enabled: true, next, items: items.map(logView) };
}

// GET /log/history?agent=<agent id>&before=<cursor>: older log lines of one agent (the Log tab's
// "load more"), newest first.
async function logHistory(params) {
  const agentId = String(params.get('agent') || '');
  if (!agentId || agentId.length > 400) throw labelError('AgentOffice.Error.AgentNotFound');
  const { items, next } = await history.page({ before: params.get('before'), limit: LOG_PAGE_MAX,
    match: `"agentId":${JSON.stringify(agentId)}`, filter: r => r.agentId === agentId && r.kind !== 'session-left' });
  return { agentId, next, items: items.map(logView) };
}

// GET /session/left?page=<0-based>: sessions that left and are not back, newest first, from the
// history (30 days) merged with the recent list. Only local Claude sessions can be reopened.
function leftSessionsPage(params) {
  const page = Math.max(0, Math.floor(Number(params.get('page')) || 0));
  const all = new Map();
  for (const r of recentSessions) all.set(r.sessionKey, { ...r, t: r.leftAt });
  for (const r of history.leftSessions()) if (!all.has(r.sessionKey) || all.get(r.sessionKey).t < r.t) all.set(r.sessionKey, r);
  const items = [...all.values()].filter(r => !agents.has(r.sessionKey)).sort((x, y) => y.t - x.t);
  const pages = Math.max(1, Math.ceil(items.length / LEFT_PAGE_SIZE));
  return {
    page, pages, total: items.length,
    items: items.slice(page * LEFT_PAGE_SIZE, (page + 1) * LEFT_PAGE_SIZE).map(r => ({
      sessionKey: r.sessionKey, sessionId: r.sessionId, provider: r.provider, machine: r.machine || 'local',
      name: names.get(nameKeyOf(r)) || r.name || r.defaultName || r.sessionId, cwd: r.cwd || null, leftAt: r.t,
      canReopen: isLocalClaude(r) && !!r.cwd && UUID.test(r.sessionId),
    })),
  };
}
// Session metadata for the task board's "link to an existing session" (lib/tasks.js): only
// identity, name, folder and times; never prompts, replies or log text. Present coordinators first,
// then sessions that left (recent list + history, 30 days).
function sessionMeta(r, present) {
  const h = present ? null : history.findLeft(r.sessionKey);
  return {
    sessionKey: r.sessionKey, provider: r.provider, machine: r.machine || 'local', present,
    name: (present ? r.name : names.get(nameKeyOf(r)) || r.name || r.defaultName) || r.sessionId,
    cwd: r.cwd || null,
    lastAt: present ? r.updatedAt : r.leftAt || r.t || null,
    startedAt: (h && Number.isFinite(h.startedAt) && h.startedAt) || (Number.isFinite(r.startedAt) && r.startedAt) || null,
    joinedAt: present ? r.joinedAt || null : null,
  };
}
function findSession(key) {
  if (!isSessionKey(key)) return null;
  const c = agents.get(key);
  if (c && c.kind === 'claude') return sessionMeta(c, true);
  const r = findLeft(key);
  return r ? sessionMeta(r, false) : null;
}
function searchSessions({ q = '', limit = 100 } = {}) {
  const want = String(q || '').trim().toLowerCase().slice(0, 200);
  const max = Math.max(1, Math.min(500, Math.floor(Number(limit)) || 100));
  const all = new Map();
  for (const c of coordinators()) all.set(c.sessionKey, sessionMeta(c, true));
  const left = new Map();
  for (const r of recentSessions) left.set(r.sessionKey, { ...r, t: r.leftAt });
  for (const r of history.leftSessions()) if (!left.has(r.sessionKey) || left.get(r.sessionKey).t < r.t) left.set(r.sessionKey, r);
  for (const [key, r] of left) if (!all.has(key)) all.set(key, sessionMeta(r, false));
  const hit = m => !want || [m.name, m.cwd, m.sessionKey].some(v => v && String(v).toLowerCase().includes(want));
  return [...all.values()].filter(hit)
    .sort((x, y) => (y.present - x.present) || ((y.lastAt || 0) - (x.lastAt || 0))).slice(0, max);
}

// ---------- session and transcript search (lib/session-index.js, lib/search-worker.js) ----------
// Every transcript under PROJECTS_DIR is indexed, also sessions the office never saw. The index
// scan and each text search run in worker threads (at most 2 at a time), never on the event loop.
// Results are as sensitive as the chat history: page token, and never in the snapshot.
const searchPool = createWorkerPool({ max: 2 });
const sessionIndex = createSessionIndex({ projectsDir: PROJECTS_DIR, file: path.join(DATA_DIR, 'session-index.json'), pool: searchPool });
const SEARCH_Q_MIN = 2;
const SEARCH_Q_MAX = 200;
const SEARCH_SESSIONS_MAX = 50;
const SEARCH_TEXT_MAX = 100;
const SEARCH_TEXT_MS = 10000;
const SEARCH_TEXT_DAYS = 30;          // default date range of the text search
const INDEX_FRESH_MS = 10000;         // older than this, a search rescans first (only what changed is read)
const INDEX_REOPEN_QUIET_MS = 10 * 60000; // an index-only session reopens only after this long unchanged
const officeDay = dayFormatter(OFFICE_TZ);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// A local Claude session known only from the index: chat and reopen need its transcript under
// PROJECTS_DIR and its folder inside an allowed root. Reopen also waits for a quiet transcript
// (checkIndexedQuiet): the office does not know its process.
function indexedSession(key) {
  const k = parseSessionKey(key);
  const e = k && isLocalClaude(k) ? sessionIndex.get(k.sessionId) : null;
  const transcript = e && transcriptPath(e.transcript);
  if (!transcript || !e.cwd || !underAllowedRoot(e.cwd)) return null;
  return { live: null, sessionKey: key, sessionId: e.sessionId, provider: 'claude', machine: 'local', name: indexedName(e),
    cwd: e.cwd, pid: null, pidCreated: null, transcript, indexOnly: true };
}

async function checkIndexedQuiet(s) {
  let st;
  try { st = await fs.promises.stat(s.transcript); } catch { throw labelError('AgentOffice.Error.TranscriptUnreadable'); }
  if (now() - st.mtimeMs < INDEX_REOPEN_QUIET_MS) throw labelError('AgentOffice.Error.SessionMaybeOpen');
}

const indexedName = e => names.get(e.sessionId) || e.title || (e.cwd ? path.win32.basename(e.cwd) : null) || e.sessionId;

// How a search result can be opened. live: in the office now; known: the office saw it (left list
// or history), so the usual reopen checks apply; else index-only: reopen after 10 quiet minutes.
function indexedView(e) {
  const sessionKey = claudeId(e.sessionId);
  const live = agents.get(sessionKey);
  const known = !live && !!findLeft(sessionKey);
  const allowed = !!e.cwd && underAllowedRoot(e.cwd) && !!transcriptPath(e.transcript);
  const maybeOpen = !live && !known && now() - e.mtime < INDEX_REOPEN_QUIET_MS;
  return {
    sessionKey, sessionId: e.sessionId, name: live ? live.name : indexedName(e), cwd: e.cwd || null,
    startedAt: e.startedAt, lastAt: e.lastAt, live: !!live,
    canChat: !!live || known || allowed,
    canReopen: !live && allowed && UUID.test(e.sessionId) && !maybeOpen,
    maybeOpen,
  };
}

// from/to: YYYY-MM-DD days in the office time zone (inclusive). cwd: part of the folder path.
function searchFilters(params, defaultDays) {
  const day = name => {
    const v = params.get(name);
    if (!v) return null;
    if (!DAY.test(v)) throw labelError('AgentOffice.Error.SearchBadDate');
    return v;
  };
  const from = day('from') || (defaultDays ? officeDay(now() - defaultDays * 86400000) : null);
  const to = day('to');
  const cwd = (params.get('cwd') || '').trim().toLowerCase().slice(0, 260);
  const match = e => (!from || officeDay(e.lastAt) >= from) && (!to || officeDay(e.startedAt) <= to)
    && (!cwd || (e.cwd || '').toLowerCase().includes(cwd));
  return { from, to, cwd, match };
}

function searchQuery(params, min) {
  const q = (params.get('q') || '').trim();
  if (q.length < min || q.length > SEARCH_Q_MAX) throw labelError('AgentOffice.Error.SearchQueryLength', { min: SEARCH_Q_MIN, max: SEARCH_Q_MAX });
  return q;
}

async function freshIndex() {
  await sessionIndex.ready();
  if (now() - sessionIndex.status().scannedAt > INDEX_FRESH_MS) await sessionIndex.refresh();
}

// GET /search/sessions?q=&from=&to=&cwd= : sessions by name, title, first prompt or folder, newest
// first, at most 50. q may be empty (filters only).
async function searchIndexedSessions(params) {
  const q = searchQuery(params, 0).toLowerCase();
  const { from, to, match } = searchFilters(params, 0);
  await freshIndex();
  const hits = sessionIndex.list().filter(e => match(e)
    && (!q || [names.get(e.sessionId), e.title, e.firstPrompt, e.cwd].some(v => v && v.toLowerCase().includes(q))));
  hits.sort((x, y) => (y.lastAt || 0) - (x.lastAt || 0));
  return {
    from, to, total: hits.length, ...pickIndexStatus(),
    results: hits.slice(0, SEARCH_SESSIONS_MAX).map(e => ({ ...indexedView(e), title: e.title || null, firstPrompt: e.firstPrompt || null })),
  };
}

// GET /search/text?q=&from=&to=&cwd=&tab=&requestId= : chat turns containing q (plain text, any
// case) in the sessions of the date range (default: the last 30 days). A newer request of the same
// tab cancels this one ({ cancelled: true }). partial: stopped by the 10 s limit.
async function searchTranscripts(params) {
  const q = searchQuery(params, SEARCH_Q_MIN);
  const { from, to, match } = searchFilters(params, SEARCH_TEXT_DAYS);
  const tab = /^[\w-]{1,64}$/.test(params.get('tab') || '') ? params.get('tab') : null;
  const requestId = /^[\w-]{1,64}$/.test(params.get('requestId') || '') ? params.get('requestId') : null;
  await freshIndex();
  const files = sessionIndex.list().filter(e => match(e) && transcriptPath(e.transcript))
    .sort((x, y) => (y.lastAt || 0) - (x.lastAt || 0))
    .map(e => ({ sessionId: e.sessionId, transcript: e.transcript }));
  let r;
  try {
    r = await searchPool.run({ type: 'text', files, q, from, to, timeZone: OFFICE_TZ, max: SEARCH_TEXT_MAX, timeoutMs: SEARCH_TEXT_MS }, { tab });
  } catch (e) {
    if (e.cancelled) return { requestId, cancelled: true, results: [] };
    if (e.busy) throw labelError('AgentOffice.Error.SearchBusy');
    console.error('text search failed:', e.message);
    throw labelError('AgentOffice.Error.SearchFailed');
  }
  const sessions = {};
  for (const hit of r.results) {
    if (!sessions[hit.sessionId]) {
      const e = sessionIndex.get(hit.sessionId);
      if (e) sessions[hit.sessionId] = indexedView(e);
    }
  }
  return { requestId, q, from, to, partial: r.partial, scanned: r.scanned, files: files.length, results: r.results, sessions };
}

const pickIndexStatus = () => { const s = sessionIndex.status(); return { indexing: s.indexing, indexed: s.sessions }; };

const HISTORY_GETS = new Map([['/session/timeline', sessionTimeline], ['/log/history', logHistory], ['/session/left', leftSessionsPage],
  ['/search/sessions', searchIndexedSessions], ['/search/text', searchTranscripts]]);

// Buffered history lines and the saved state reach the disk before the process ends.
function flushToDisk() {
  if (!history.enabled) return;
  history.flushSync();
  stateSaver.flushSync();
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flushToDisk(); process.exit(0); });
process.on('beforeExit', flushToDisk);

restoreOffice();
inBackground('session index', sessionIndex.start());
if (history.enabled) {
  inBackground('history index', history.loadLeftIndex());
  inBackground('history prune', history.prune());
  setInterval(() => inBackground('history prune', history.prune()), HISTORY_PRUNE_MS).unref();
}

// ---------- feature modules ----------
// Each module in lib/ exports init(ctx) and optionally:
//   actions: { '/path': async (body, req) => ({ status?, body? }) }  POST, page token + origin + JSON checked here
//   actionLimits: { '/path': bytes }                          body limit of an action (default 64 KB, at most 32 MB)
//   gets:    { '/path': async searchParams => json }         GET, read-only, page token checked here
//   handleRaw(req, res, pathname) -> true if it answered     (e.g. incoming webhooks)
//   snapshot() -> fields merged into the live snapshot
//   onSessionStart(coordinator)                               a new Claude session appeared
const modules = [require('./lib/tasks'), require('./lib/sources'), require('./lib/agy-watch'), require('./lib/appearance'), setupRoutes,
  machines.createMachinesModule(machineStore),
  // the 30-day cost report: its own ccusage lane, started only while the live lane is idle
  require('./lib/usage-analytics').createUsageModule({ ccusage, liveBusy: () => costs.running || costs.blockRunning,
    sessionEntries: () => sessionIndex.list(), viewers: () => clients.size })];
const moduleActions = new Map();
const moduleLimits = new Map();
const moduleGets = new Map();
const moduleCtx = {
  DATA_DIR,
  PORT, // the port actually served: the Google sign-in's loopback redirect URI is built from it
  agents, list, coordinators, broadcast, addLog, moveCoordinator, openSession, allowedRoots, renameSession,
  roomName, rehueDept,
  upsertExternalSession, upsertExternalSubagent, hasExternalHookSession, removeExternalSession,
  registerSubagentConversation,
  getLog: () => log,
  // tasks linked to an existing session (lib/tasks.js)
  findSession, searchSessions, history: history.enabled ? history : null,
  // setup (lib/setup-routes.js)
  timezone: costTimezone,
  repoDir: __dirname, PORT, LOCAL_ORIGINS, hookToken: HOOK_TOKEN, instanceId: INSTANCE_ID, handleHookRequest, configChanged,
  modules: {}, // filled below: moduleCtx.modules.tasks, moduleCtx.modules.sources
};
fs.mkdirSync(moduleCtx.DATA_DIR, { recursive: true });
for (const m of modules) {
  if (m.name) moduleCtx.modules[m.name] = m;
}
for (const m of modules) {
  if (m.init) m.init(moduleCtx);
  for (const [p, fn] of Object.entries(m.actions || {})) {
    moduleActions.set(p, fn);
    moduleLimits.set(p, Math.min(m.actionLimits?.[p] ?? PAGE_BODY_MAX, IMPORT_BODY_MAX));
  }
  for (const [p, fn] of Object.entries(m.gets || {})) moduleGets.set(p, fn);
}
// Called after each hook event: tells modules about sessions that just appeared.
function emitModules(claude) {
  if (!claude || !claude.isNew) return;
  delete claude.isNew;
  for (const m of modules) if (m.onSessionStart) { try { m.onSessionStart(claude); } catch (e) { console.error(e); } }
}

// A port already in use (another office, or another program) must stop this process: running on
// without a listener would look alive and do nothing. No other port is tried.
// Errors after that (e.g. a failed accept) are logged and the office keeps running.
// Used by the main server and by the tailnet listener alike.
function exitOnListenError(srv, host) {
  let listening = false;
  srv.once('listening', () => { listening = true; });
  srv.on('error', e => {
    if (listening) { console.error('server error (kept running):', (e && e.message) || e); return; }
    if (e && e.code === 'EADDRINUSE') {
      console.error(`Cổng ${PORT} đang bị chiếm (${host}). Kiểm tra tiến trình giữ cổng bằng: netstat -ano | findstr :${PORT}`);
    } else {
      console.error(`Không mở được cổng ${PORT} (${host}):`, (e && e.message) || e);
    }
    process.exit(1);
  });
}
exitOnListenError(server, HOST);

// Tailscale (docs/multi-machine.md): CLAUDE_OFFICE_TAILNET_ADDR=100.x.y.z opens a second listener on
// that address that takes signed hook requests of other machines (POST /event and its /event/ack)
// and nothing else: no page, no state, no action. The main server and LOCAL_HOSTS do not change.
// A 127.x address other than the main one is also accepted (never reachable from outside; lets the
// listener be tested on one machine).
const TAILNET_ADDR = process.env.CLAUDE_OFFICE_TAILNET_ADDR || '';
if (TAILNET_ADDR) {
  if (!machines.isTailnetIp(TAILNET_ADDR) && !(machines.isLoopbackIp(TAILNET_ADDR) && TAILNET_ADDR !== HOST)) {
    console.error(`CLAUDE_OFFICE_TAILNET_ADDR phải là địa chỉ Tailscale (100.64.0.0/10) của máy này, không phải "${TAILNET_ADDR}"`);
    process.exit(1);
  }
  const tailnet = http.createServer((req, res) => {
    securityHeaders(res);
    req.on('error', () => {});
    res.on('error', () => {});
    try {
      const pathname = String(req.url || '').split('?')[0];
      if (req.method === 'POST' && pathname === '/event') return handleHookPost(req, res, { machinesOnly: true });
      if (req.method === 'POST' && pathname === '/event/ack') return handleAckPost(req, res, { machinesOnly: true });
      sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      console.error('tailnet request failed:', (e && e.stack) || e);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' }); else res.destroy();
    }
  });
  exitOnListenError(tailnet, TAILNET_ADDR);
  tailnet.listen(PORT, TAILNET_ADDR, () => console.log(`Tailnet listener (hook events only) at http://${TAILNET_ADDR}:${PORT}/event`));
}

server.listen(PORT, HOST, () => {
  setupRoutes.onListening(); // data/server.pid
  console.log(`Claude Office running at http://${HOST}:${PORT}`);
});
