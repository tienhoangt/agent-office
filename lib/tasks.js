// Task board (Bảng công việc): task store in data/tasks.json, page actions, and the binding
// between a dispatched task and the Claude session it opened.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { msg, isMsg, keyFields, errorMsg } = require('./labels');
const { sessionKey } = require('./session-key');

const SOURCES = ['manual', 'jira', 'gitlab', 'gchat', 'webhook'];
const SOURCE_LABELS = { manual: 'Thủ công', jira: 'Jira', gitlab: 'GitLab', gchat: 'Google Chat', webhook: 'Webhook' };
const PRIORITIES = ['high', 'medium', 'low'];
const STATUSES = ['new', 'assigned', 'running', 'done', 'failed'];
const ROOM = /^dept[0-5]$/;
const TASK_ID = /^TASK-\d+$/;
const MARKER = /^[0-9a-f]{24}$/;
const MAX_EVENTS = 100;
const MAX_TASKS = 2000;
const BIND_WINDOW_MS = 3 * 60000;   // a dispatched session must show up within this time
const CHECK_MS = 5000;
// Same cap as /session/new. The prompt reaches claude through a temp file (see openSession), so the
// cmd.exe line length no longer limits it.
const MAX_DISPATCH_PROMPT = 4000;
const RENAME_RETRIES = 5;           // antivirus / indexers briefly lock files on Windows
// The office time zone: CLAUDE_OFFICE_TZ, else the timezone of data/office-config.json (ctx.timezone).
const timezone = () => (ctx && ctx.timezone ? ctx.timezone() : process.env.CLAUDE_OFFICE_TZ || 'Asia/Bangkok');

let ctx = null;
let file = null;
let store = { seq: 0, tasks: [] };
let rev = 0;                       // bumps after every successful save; the page re-fetches on change
let countsCache = null;            // { rev, day, counts }
const pending = [];                // dispatches waiting for their session: { taskId, marker, at }
const watch = new Map();           // taskId -> { present, busy, doneMark, subs: Set<agentId> } (memory only)

// ---------- helpers ----------
const now = () => Date.now();
const dayOf = t => new Intl.DateTimeFormat('en-CA', { timeZone: timezone() }).format(new Date(t));
// Room name as a msg argument: the hall is translated on the page, a department is "P<n>".
const roomLabel = r => (ROOM.test(r || '') ? `P${Number(r.slice(4)) + 1}` : msg('AgentOffice.Room.Hall'));
const firstLine = s => String(s || '').split('\n').find(l => l.trim()) || '';
const isTime = v => Number.isFinite(v) && v > 0;
const current = id => store.tasks.find(t => t.id === id) || null;

function str(v, max) {
  if (v === undefined || v === null) return '';
  return String(v).replace(/\r\n/g, '\n').trim().slice(0, max);
}

function cleanUrl(v) {
  const s = str(v, 500);
  return /^https?:\/\/\S+$/i.test(s) ? s : null;
}

// Small flat object of display strings (shown in the "Thông tin nguồn" card).
function cleanMeta(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  for (const [k, val] of Object.entries(v).slice(0, 20)) {
    if (val === undefined || val === null || typeof val === 'object') continue;
    out[str(k, 60)] = str(val, 200);
  }
  return out;
}

// text: plain text or msg(key, args); the saved event keeps the Vietnamese text and the key/args
// the page translates.
function addEvent(task, kind, tag, text) {
  const m = isMsg(text) ? text : null;
  task.events.push({ t: now(), kind, tag, text: str(m ? m.text : text, 500), ...(m ? keyFields(m) : {}) });
  if (task.events.length > MAX_EVENTS) task.events.splice(0, task.events.length - MAX_EVENTS);
  task.updatedAt = now();
}

function find(id) {
  const key = String(id || '');
  if (!TASK_ID.test(key)) throw new Error('Mã công việc không hợp lệ');
  const task = current(key);
  if (!task) throw new Error('Không tìm thấy công việc');
  return task;
}

function body(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('Dữ liệu gửi lên không hợp lệ');
  return b;
}

// The folder must be one of the allowed roots (case-insensitive) and exist; returns the root's own spelling.
function checkDir(dir) {
  const want = str(dir, 400).toLowerCase();
  const root = ctx.allowedRoots().find(r => r.toLowerCase() === want);
  if (!root) throw new Error('Thư mục không nằm trong danh sách cho phép');
  if (!fs.existsSync(root)) throw new Error('Thư mục không tồn tại');
  return root;
}

function checkRoom(room) {
  const r = String(room || '');
  if (!ROOM.test(r)) throw new Error('Phòng không hợp lệ (P1–P6)');
  return r;
}

// Tasks open local Claude sessions: their coordinator's id is the session key "claude:<id>".
const sessionKeyOf = task => sessionKey({ sessionId: task.sessionId });

function coordinatorOf(task) {
  return task.sessionId ? ctx.agents.get(sessionKeyOf(task)) || null : null;
}

const hasPending = id => pending.some(p => p.taskId === id);
function dropPending(id) {
  for (let i = pending.length - 1; i >= 0; i--) if (pending[i].taskId === id) pending.splice(i, 1);
}

// ---------- persistence ----------
// tasks.json may be edited by hand: every field is re-validated on load.
function normalizeTask(t) {
  const source = SOURCES.includes(t.source) ? t.source : 'manual';
  const prompt = str(t.prompt, 8000);
  const out = {
    id: t.id, source,
    externalId: str(t.externalId, 200) || null,
    url: cleanUrl(t.url),
    title: str(t.title, 200) || '(không tên)',
    description: str(t.description, 4000),
    prompt,
    priority: PRIORITIES.includes(t.priority) ? t.priority : 'medium',
    sessionName: str(t.sessionName, 80),
    status: STATUSES.includes(t.status) ? t.status : 'new',
    room: ROOM.test(t.room || '') ? t.room : null,
    dir: t.dir ? str(t.dir, 400) : null,
    sessionId: /^[\w-]{1,128}$/.test(t.sessionId || '') ? t.sessionId : null,
    receivedAt: isTime(t.receivedAt) ? t.receivedAt : now(),
    updatedAt: isTime(t.updatedAt) ? t.updatedAt : now(),
    doneAt: isTime(t.doneAt) ? t.doneAt : null,
    events: (Array.isArray(t.events) ? t.events : []).filter(e => e && isTime(e.t)).slice(-MAX_EVENTS)
      .map(e => ({ t: e.t, kind: ['system', 'shell', 'thinking'].includes(e.kind) ? e.kind : 'system', tag: str(e.tag, 20), text: str(e.text, 500), ...keyFields(e) })),
    meta: cleanMeta(t.meta),
  };
  // The prompt last received from the source: a re-ingest replaces the prompt only while it is unedited.
  if (source !== 'manual') out.sourcePrompt = typeof t.sourcePrompt === 'string' ? t.sourcePrompt : prompt;
  return out;
}

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || !Array.isArray(data.tasks)) throw new Error('bad shape');
    const tasks = data.tasks.filter(t => t && TASK_ID.test(t.id)).map(normalizeTask);
    const maxId = Math.max(0, ...tasks.map(t => Number(t.id.slice(5))));
    store = { seq: Math.max(Number(data.seq) || 0, maxId), tasks };
  } catch (e) {
    if (e.code === 'ENOENT') return;
    // Keep the unreadable file for inspection instead of overwriting it on the next save.
    const backup = `${file}.corrupt-${now()}`;
    try { fs.renameSync(file, backup); } catch { /* ignore */ }
    console.error(`tasks: ${file} unreadable (${e.message}); moved to ${backup}`);
  }
}

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return fs.renameSync(from, to); }
    catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || attempt >= RENAME_RETRIES) throw e;
      sleepSync(40 * (attempt + 1));
    }
  }
}

// Writes next to disk (temp file + rename) and only then makes it the live store.
function persist(next) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next));
    renameWithRetry(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    console.error('tasks: save failed:', e.message);
    throw new Error('Không lưu được dữ liệu công việc');
  }
  store = next;
  rev++;
}

// Applies fn to a copy of the task; the copy replaces the original only after the save succeeded.
// fn may throw (validation): nothing changes then.
function updateTask(task, fn) {
  const draft = structuredClone(task);
  fn(draft);
  persist({ seq: store.seq, tasks: store.tasks.map(t => (t === task ? draft : t)) });
  return draft;
}

// ---------- public API (also used by the sources module) ----------
function summary(task) {
  const { events, sourcePrompt, ...rest } = task;
  return { ...rest, pending: hasPending(task.id) };
}

// Light row for the board: no prompt, only the first line of the description.
function listItem(task) {
  const { events, sourcePrompt, prompt, description, ...rest } = task;
  return { ...rest, descriptionLine: firstLine(description).slice(0, 200), hasPrompt: !!prompt, pending: hasPending(task.id) };
}

function listTasks() {
  return store.tasks.map(summary);
}

// fields: { source, externalId, url, title, description, prompt, priority, sessionName, route, meta }
// The same source + externalId returns the existing task. While it waits (new/assigned) its
// title, description, url, meta and (unless edited by hand) prompt follow the source; a running
// or done task is returned unchanged.
function createTask(fields) {
  const f = body(fields);
  const source = SOURCES.includes(f.source) ? f.source : 'manual';
  const title = str(f.title, 200);
  if (!title) throw new Error('Thiếu tên công việc');
  const externalId = str(f.externalId, 200) || null;
  const description = str(f.description, 4000);
  const prompt = f.prompt === undefined ? null : str(f.prompt, 8000);

  if (externalId) {
    const existing = store.tasks.find(t => t.source === source && t.externalId === externalId);
    if (existing) {
      if (existing.status === 'running' || existing.status === 'done') return existing;
      const promptChanged = prompt !== null && source !== 'manual' && prompt !== existing.sourcePrompt;
      if (existing.title === title && existing.description === description && !promptChanged) return existing;
      const updated = updateTask(existing, d => {
        d.title = title;
        d.description = description;
        if (f.url !== undefined) d.url = cleanUrl(f.url);
        if (f.meta !== undefined) d.meta = cleanMeta(f.meta);
        let kept = false;
        if (promptChanged) {
          if (d.prompt === d.sourcePrompt) d.prompt = prompt;
          else kept = true;
          d.sourcePrompt = prompt;
        }
        addEvent(d, 'system', 'SYNC', msg(kept ? 'AgentOffice.Task.Event.SyncedKeptPrompt' : 'AgentOffice.Task.Event.Synced', { source: SOURCE_LABELS[source] }));
      });
      ctx.broadcast();
      return updated;
    }
  }

  if (store.tasks.length >= MAX_TASKS) throw new Error('Đã đạt giới hạn số công việc, hãy xoá bớt');
  const route = ROOM.test(String(f.route || '')) ? f.route : 'queue';
  const t = now();
  const seq = store.seq + 1;
  const task = {
    id: `TASK-${seq}`,
    source, externalId, url: cleanUrl(f.url), title, description,
    prompt: prompt || '',
    priority: PRIORITIES.includes(f.priority) ? f.priority : 'medium',
    sessionName: str(f.sessionName, 80),
    status: route === 'queue' ? 'new' : 'assigned',
    room: route === 'queue' ? null : route,
    dir: null, sessionId: null, receivedAt: t, updatedAt: t, doneAt: null,
    events: [], meta: cleanMeta(f.meta),
  };
  if (source !== 'manual') task.sourcePrompt = task.prompt;
  addEvent(task, 'system', 'INTAKE', source === 'manual' ? msg('AgentOffice.Task.Event.CreatedManually')
    : externalId ? msg('AgentOffice.Task.Event.ReceivedFromWithId', { source: SOURCE_LABELS[source], id: externalId })
      : msg('AgentOffice.Task.Event.ReceivedFrom', { source: SOURCE_LABELS[source] }));
  if (task.room) addEvent(task, 'system', 'ROUTE', msg('AgentOffice.Task.Event.AutoRouted', { room: roomLabel(task.room) }));
  else addEvent(task, 'system', 'QUEUE', msg('AgentOffice.Task.Event.Queued'));
  persist({ seq, tasks: [task, ...store.tasks] });
  ctx.broadcast();
  return task;
}

// ---------- session binding ----------
// The dispatched window carries a random marker that the server copies onto its coordinator
// (c.marker); only that exact session binds to the task. Returns true when bound and saved.
function bind(p, c) {
  const task = current(p.taskId);
  if (!task || task.sessionId) { dropPending(p.taskId); return false; }
  const room = task.room || 'dept0'; // the task's current room: /tasks/assign may change it while pending
  const warnings = [];
  try { ctx.moveCoordinator(c, room); }
  catch (e) { warnings.push(msg('AgentOffice.Task.Event.MoveFailed', { room: roomLabel(room), error: errorMsg(e) })); }
  if (task.sessionName) {
    try { ctx.renameSession(c.sessionKey, task.sessionName); }
    catch (e) { warnings.push(msg('AgentOffice.Task.Event.RenameFailed', { error: errorMsg(e) })); }
  }
  try {
    updateTask(task, d => {
      d.sessionId = c.sessionId;
      addEvent(d, 'system', 'BIND', msg('AgentOffice.Task.Event.Bound', { session: c.sessionId.slice(0, 8) }));
      for (const w of warnings) addEvent(d, 'system', 'WARN', w);
    });
  } catch {
    return false; // pending stays: the periodic check retries with the same marker
  }
  dropPending(p.taskId);
  watch.set(task.id, { present: true, busy: c.status === 'working', doneMark: c.updatedAt, subs: new Set() });
  return true;
}

function onSessionStart(c) {
  if (!c || !c.sessionId || !MARKER.test(String(c.marker || ''))) return;
  const cutoff = now() - BIND_WINDOW_MS;
  const p = pending.find(x => x.marker === c.marker && x.at >= cutoff);
  if (p && bind(p, c)) ctx.broadcast();
}

// Light periodic check: bind late markers, expire unbound dispatches, and note session state
// changes as task events. Changes are saved together; watch flags move on only after the save.
function check() {
  const cutoff = now() - BIND_WINDOW_MS;
  let bound = false;
  for (const p of [...pending]) {
    if (p.at < cutoff) continue;
    const c = ctx.coordinators().find(x => x.marker === p.marker);
    if (c && bind(p, c)) bound = true;
  }

  const drafts = new Map();          // taskId -> draft
  const draftOf = task => {
    if (!drafts.has(task.id)) drafts.set(task.id, structuredClone(task));
    return drafts.get(task.id);
  };
  const expired = pending.filter(p => p.at < cutoff);
  for (const p of expired) {
    const task = current(p.taskId);
    if (!task || task.sessionId) continue;
    const d = draftOf(task);
    d.status = 'assigned';
    addEvent(d, 'system', 'WARN', msg('AgentOffice.Task.Event.BindTimeout'));
  }

  const watchNext = new Map();       // taskId -> { state, withEvent }
  for (const task of store.tasks) {
    if (task.status !== 'running' || drafts.has(task.id)) continue;
    if (!task.sessionId) {
      // Dispatch lost (e.g. the server restarted before the session showed up).
      if (!hasPending(task.id)) {
        const d = draftOf(task);
        d.status = 'assigned';
        addEvent(d, 'system', 'WARN', msg('AgentOffice.Task.Event.DispatchLost'));
      }
      continue;
    }
    const w = watch.get(task.id) || { present: false, busy: false, doneMark: undefined, subs: new Set() };
    const next = { ...w, subs: new Set(w.subs) };
    const c = coordinatorOf(task);
    let event = null;
    if (!c) {
      if (w.present) { next.present = false; event = ['SESSION', msg('AgentOffice.Task.Event.SessionLeft')]; }
    } else {
      if (!w.present) {
        next.present = true;
        next.doneMark = c.updatedAt; // a turn that ended before we saw the session is not reported
        event = ['SESSION', msg('AgentOffice.Task.Event.SessionPresent')];
      }
      const subs = ctx.list().filter(a => a.parent === c.id);
      for (const s of subs) next.subs.add(s.id);
      const busy = c.status === 'working' || subs.some(s => s.status === 'working');
      // A turn ended: either the poll saw it busy and now idle, or the coordinator shows a new "done"
      // (Stop keeps it "done" for 15 s, longer than the poll, so short turns are not missed).
      const newDone = c.status === 'done' && c.updatedAt !== w.doneMark;
      if (newDone) next.doneMark = c.updatedAt;
      next.busy = busy;
      // If subagents still work when the turn ends, busy stays true and the note comes once they finish.
      if (!event && !busy && (w.busy || newDone)) {
        event = ['IDLE', msg('AgentOffice.Task.Event.TurnDone')];
      }
    }
    if (event) addEvent(draftOf(task), 'system', event[0], event[1]);
    watchNext.set(task.id, { state: next, withEvent: !!event });
  }

  let saved = true;
  if (drafts.size) {
    try { persist({ seq: store.seq, tasks: store.tasks.map(t => drafts.get(t.id) || t) }); }
    catch { saved = false; }
  }
  for (const [id, { state, withEvent }] of watchNext) if (saved || !withEvent) watch.set(id, state);
  if (saved) for (const p of expired) dropPending(p.taskId);
  if ((drafts.size && saved) || bound) ctx.broadcast();
}

// ---------- run log: task events + entries of the bound session ----------
const SYSTEM_LOG = /^(Bắt đầu phiên|Kết thúc task|Rời văn phòng|Chuyển sang|Hoàn thành|Kết thúc với lỗi|Đã dừng|Yêu cầu dừng|Đóng phiên|Đổi tên)/;

function classify(text) {
  if (/^(Bash|PowerShell)\b/.test(text)) return { kind: 'shell', tag: 'SHELL' };
  if (SYSTEM_LOG.test(text)) return { kind: 'system', tag: 'SESSION' };
  if (text.startsWith('Nhận prompt')) return { kind: 'thinking', tag: 'PROMPT' };
  if (text.startsWith('Giao việc')) return { kind: 'thinking', tag: 'DELEGATE' };
  const m = /^([A-Z][A-Za-z]+)(?=[ :"]|$)/.exec(text); // tool name, e.g. "Read file.js"
  return { kind: 'thinking', tag: m ? m[1].toUpperCase() : 'AGENT' };
}

function runLog(task) {
  const out = task.events.map(e => ({ ...e, who: null }));
  if (task.sessionId) {
    const coordId = sessionKeyOf(task);
    const ids = new Set([coordId, ...((watch.get(task.id) || {}).subs || [])]);
    for (const a of ctx.list()) if (a.parent === coordId) ids.add(a.id);
    for (const e of ctx.getLog()) {
      if (!ids.has(e.agentId) || e.t < (task.receivedAt || 0)) continue;
      out.push({ t: e.t, ...classify(String(e.text || '')), text: String(e.text || ''), who: e.who, ...keyFields(e) });
    }
  }
  return out.sort((x, y) => x.t - y.t).slice(-250);
}

function sessionInfo(task) {
  const c = coordinatorOf(task);
  if (!c) return task.sessionId ? { present: false } : null;
  const working = ctx.list().filter(a => a.parent === c.id && a.status === 'working').length;
  return { present: true, name: c.name, status: c.status, activity: c.activity, activityKey: c.activityKey || null,
    activityArgs: c.activityArgs || null, room: c.room, dept: c.dept, waiting: working };
}

// ---------- actions ----------
function dispatchPrompt(task) {
  const prompt = task.prompt || [task.title, task.description].filter(Boolean).join('\n\n');
  if (prompt.length > MAX_DISPATCH_PROMPT) {
    throw new Error(`Prompt dài ${prompt.length} ký tự, vượt giới hạn ${MAX_DISPATCH_PROMPT} ký tự khi mở phiên. Hãy rút gọn prompt.`);
  }
  return prompt;
}

const actions = {
  '/tasks/create': async b => {
    const f = body(b);
    const task = createTask({
      source: 'manual', title: f.title, description: f.description, prompt: f.prompt,
      priority: f.priority, sessionName: f.sessionName,
    });
    return { body: { task: summary(task) } };
  },

  '/tasks/update': async b => {
    const f = body(b);
    const task = find(f.id);
    // Validate everything first, then apply the whole patch in one save.
    const patch = {};
    const labels = [];
    const field = (key, value, label) => {
      if (value !== task[key]) { patch[key] = value; labels.push(label); }
    };
    if (f.title !== undefined) {
      const title = str(f.title, 200);
      if (!title) throw new Error('Thiếu tên công việc');
      field('title', title, msg('AgentOffice.Task.Field.Title'));
    }
    if (f.priority !== undefined) {
      if (!PRIORITIES.includes(f.priority)) throw new Error('Mức ưu tiên không hợp lệ');
      field('priority', f.priority, msg('AgentOffice.Task.Field.Priority'));
    }
    if (f.description !== undefined) field('description', str(f.description, 4000), msg('AgentOffice.Task.Field.Description'));
    if (f.prompt !== undefined) field('prompt', str(f.prompt, 8000), msg('AgentOffice.Task.Field.Prompt'));
    if (f.sessionName !== undefined) field('sessionName', str(f.sessionName, 80), msg('AgentOffice.Task.Field.SessionName'));
    if (!labels.length) return { body: { task: summary(task) } };
    const updated = updateTask(task, d => {
      Object.assign(d, patch);
      addEvent(d, 'system', 'EDIT', msg('AgentOffice.Task.Event.Edited', { fields: labels }));
    });
    const renameTo = patch.sessionName;
    const c = coordinatorOf(updated);
    if (c && renameTo) {
      try { ctx.renameSession(c.sessionKey, renameTo); }
      catch (e) {
        try { updateTask(updated, d => addEvent(d, 'system', 'WARN', msg('AgentOffice.Task.Event.RenameRunningFailed', { error: errorMsg(e) }))); }
        catch { /* already logged */ }
      }
    }
    return { body: { task: summary(current(updated.id) || updated) } };
  },

  '/tasks/assign': async b => {
    const f = body(b);
    const task = find(f.id);
    const room = checkRoom(f.room);
    const dir = f.dir ? checkDir(f.dir) : null;
    const c = coordinatorOf(task);
    if (c) {
      try { ctx.moveCoordinator(c, room); }
      catch (e) { throw new Error(`Không chuyển được phiên: ${e.message}`); }
    }
    // A dispatch on its way binds into task.room, so it follows this change too.
    const waiting = hasPending(task.id);
    const updated = updateTask(task, d => {
      d.room = room;
      if (dir) d.dir = dir;
      // Without a live session or a dispatch on its way, the task waits in its room (a done task reopens).
      if (!c && !waiting) d.status = 'assigned';
      addEvent(d, 'system', 'ASSIGN', msg(c ? 'AgentOffice.Task.Event.AssignedMoved' : waiting ? 'AgentOffice.Task.Event.AssignedWaiting' : 'AgentOffice.Task.Event.AssignedNotRun',
        { room: roomLabel(room), dir: d.dir ? ` · ${d.dir}` : '' }));
    });
    return { body: { task: summary(updated) } };
  },

  '/tasks/dispatch': async b => {
    const f = body(b);
    const task = find(f.id);
    const room = checkRoom(f.room);
    const dir = checkDir(f.dir);
    if (hasPending(task.id)) throw new Error('Đang chờ phiên của công việc này khởi động');
    if (coordinatorOf(task)) throw new Error('Công việc đang gắn với một phiên còn trong văn phòng');
    const prompt = dispatchPrompt(task);
    const marker = crypto.randomBytes(12).toString('hex');
    const updated = updateTask(task, d => {
      Object.assign(d, { room, dir, sessionId: null, status: 'running', doneAt: null });
      addEvent(d, 'system', 'DISPATCH', msg('AgentOffice.Task.Event.Dispatched', { dir, room: roomLabel(room) }));
    });
    // Registered before the (possibly async) launch so a double click is refused.
    pending.push({ taskId: task.id, marker, at: now() });
    watch.delete(task.id);
    try {
      await ctx.openSession({ dir, prompt, marker });
    } catch (e) {
      dropPending(task.id);
      const latest = current(task.id);
      if (latest) {
        try {
          updateTask(latest, d => {
            d.status = 'assigned';
            addEvent(d, 'system', 'WARN', msg('AgentOffice.Task.Event.OpenFailed', { error: errorMsg(e) }));
          });
        } catch { /* already logged */ }
      }
      throw new Error(`Không mở được phiên: ${e.message}`);
    }
    return { body: { task: summary(current(task.id) || updated) } };
  },

  '/tasks/done': async b => {
    const task = find(body(b).id);
    if (task.status === 'done') throw new Error('Công việc đã hoàn thành');
    const updated = updateTask(task, d => {
      d.status = 'done';
      d.doneAt = now();
      addEvent(d, 'system', 'DONE', msg('AgentOffice.Task.Event.MarkedDone'));
    });
    dropPending(task.id);
    return { body: { task: summary(updated) } };
  },

  '/tasks/delete': async b => {
    const task = find(body(b).id);
    persist({ seq: store.seq, tasks: store.tasks.filter(t => t !== task) });
    dropPending(task.id);
    watch.delete(task.id);
    return { body: { deleted: task.id } };
  },
};

const gets = {
  '/tasks/list': async () => ({ tasks: store.tasks.map(listItem), rev, now: now() }),
  '/tasks/get': async params => {
    const task = find(params.get('id'));
    return { task: summary(task), log: runLog(task), session: sessionInfo(task), rev, now: now() };
  },
};

function counts() {
  const day = dayOf(now());
  if (countsCache && countsCache.rev === rev && countsCache.day === day) return countsCache.counts;
  const c = { queued: 0, running: 0, fromSources: 0, doneToday: 0 };
  for (const t of store.tasks) {
    if (t.status === 'new' || t.status === 'assigned') c.queued++;
    else if (t.status === 'running') c.running++;
    else if (t.status === 'done' && isTime(t.doneAt) && dayOf(t.doneAt) === day) c.doneToday++;
    if (t.source === 'jira' || t.source === 'gitlab') c.fromSources++;
  }
  countsCache = { rev, day, counts: c };
  return c;
}

module.exports = {
  name: 'tasks',
  init(c) {
    ctx = c;
    file = path.join(ctx.DATA_DIR, 'tasks.json');
    load();
    setInterval(() => {
      try { check(); } catch (e) { console.error('tasks: check failed:', e); }
    }, CHECK_MS).unref();
  },
  actions,
  gets,
  snapshot() { return { tasks: { counts: counts(), total: store.tasks.length, rev } }; },
  onSessionStart,
  createTask,
  listTasks,
};
