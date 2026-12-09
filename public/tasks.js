// Task board page (Bảng công việc): list, create, detail, dispatch. Live via the /events snapshot.
'use strict';

applyI18n(); // static page text first: everything below may overwrite parts of it
const $ = id => document.getElementById(id);
// Labels by resource key (public/locales/*.js); channel names are product names, the same in every language.
const SOURCE_LABEL = { manual: 'AgentOffice.Tasks.Source.Manual', jira: 'Jira', gitlab: 'GitLab', gchat: 'GChat', webhook: 'Webhook' };
const SOURCE_FILTER_LABEL = { all: 'AgentOffice.Common.All', jira: 'Jira', gitlab: 'GitLab', gchat: 'Google Chat', webhook: 'Webhook', manual: 'AgentOffice.Tasks.Source.Manual' };
const PRIORITY_LABEL = { high: 'AgentOffice.Tasks.Priority.High', medium: 'AgentOffice.Tasks.Priority.Medium', low: 'AgentOffice.Tasks.Priority.Low' };
const STATUS_LABEL = { new: 'AgentOffice.Tasks.Status.New', assigned: 'AgentOffice.Tasks.Status.Assigned', running: 'AgentOffice.Tasks.Status.Running',
  done: 'AgentOffice.Tasks.Status.Done', failed: 'AgentOffice.Tasks.Status.Failed' };
// A label of one of the tables above: a resource key, a product name, or (unknown value) the value itself.
const label = (table, value) => (table[value] ? t(table[value], null, table[value]) : value);
const DEPARTMENTS = 10;
const HOME_DIR = 'd:\\brainstorm';

let state = {};            // last /events snapshot
let tasks = [];            // last /tasks/list
let listAt = 0;            // when the list was fetched
let listRev = null;        // snapshot.tasks.rev the list matches
let looksRev;              // snapshot.appearance.rev the room names and theme were applied for
let filter = 'all';
let detail = null;         // last /tasks/get for the open task
let logFilter = 'all';
let editingId = null;      // modal in edit mode for this task id
let boardSig = '';
let logSig = '';
let roomSig = '';
let dirSig = '';

// ---------- small DOM helpers ----------
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

// Only touch the DOM when the text really changed (keeps selections and avoids layout work).
function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
const sigs = new Map();
function changed(key, sig) {
  if (sigs.get(key) === sig) return false;
  sigs.set(key, sig);
  return true;
}
function goBoard() {
  if (new URLSearchParams(location.search).has('id')) location.href = '/tasks.html';
  else location.hash = '';
}

const pad = n => String(n).padStart(2, '0');
function timeOf(t, withSeconds) {
  const d = new Date(t);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}${withSeconds ? `:${pad(d.getSeconds())}` : ''}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hm}`;
}
const fullTime = ms => (ms ? new Date(ms).toLocaleString(i18nLocale()) : '—');
// A department's name as set on the appearance page (public/office-theme.js), or null for no room.
const roomName = r => (/^dept\d$/.test(r || '') ? officeRoomName(state.appearance, r) : null);
// Links are rendered only for http(s) URLs (the server filters too; this guards hand-edited data).
const safeUrl = u => (typeof u === 'string' && /^https?:\/\/\S+$/i.test(u) ? u : null);

let toastTimer = null;
function toast(text, isError) {
  const el = $('tb-toast');
  el.textContent = text;
  el.classList.toggle('error', !!isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

// ---------- server calls ----------
const errText = d => (d.error === 'bad token' ? t('AgentOffice.Error.StalePage') : d.errorKey ? keyedText(d, 'error') : d.error);
async function postJson(url, body) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': pageToken() }, body: JSON.stringify(body || {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(errText(data) || r.statusText), { status: r.status });
  return data;
}

const pageToken = () => document.querySelector('meta[name="office-token"]')?.content || '';

async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store', headers: { 'X-Office-Token': pageToken() } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(errText(data) || r.statusText), { status: r.status });
  return data;
}

// Coalesced fetch: at most one request in flight, one more queued.
function coalesced(fn, delay) {
  let timer = null, running = false, again = false;
  const run = async () => {
    timer = null;
    if (running) { again = true; return; }
    running = true;
    try { await fn(); } catch (e) { console.error(e); }
    running = false;
    if (again) { again = false; schedule(); }
  };
  const schedule = () => { if (!timer) timer = setTimeout(run, delay); };
  return schedule;
}

const scheduleList = coalesced(async () => {
  const out = await getJson('/tasks/list');
  tasks = Array.isArray(out.tasks) ? out.tasks : [];
  listRev = out.rev;
  listAt = Date.now();
  renderBoard(true);
}, 250);

const scheduleDetail = coalesced(async () => {
  const id = currentId();
  if (!id) return;
  try {
    detail = await getJson(`/tasks/get?id=${encodeURIComponent(id)}`);
    renderDetail();
  } catch (e) {
    detail = null;
    showMissing(e.status === 400 ? t('AgentOffice.Tasks.Missing') : t('AgentOffice.Tasks.LoadFailed', { error: e.message }));
  }
}, 300);

// ---------- live session info from the snapshot ----------
const coordinators = () => (state.agents || []).filter(a => a.kind === 'claude');
// Tasks open local Claude sessions; such a session's key (its coordinator's sessionKey) is
// "claude:<session id>".
const taskKey = task => (task.sessionId ? `claude:${task.sessionId}` : null);
// The session a task follows: the one its dispatch opened, else the existing one it is linked to
// (follow-up only; the server never renames, moves or prompts a linked session).
const followedKey = task => taskKey(task) || (task.link ? task.link.sessionKey : null);
const sessionOf = task => {
  const key = followedKey(task);
  return key ? coordinators().find(c => c.sessionKey === key) || null : null;
};
const ownerOf = k => coordinators().find(c => c.dept === k) || null;

function liveStatus(task) {
  if (task.status !== 'running') return { cls: task.status, text: label(STATUS_LABEL, task.status) };
  if (task.pending) return { cls: 'running', text: t('AgentOffice.Tasks.Live.Opening') };
  const c = sessionOf(task);
  if (!c && task.link && !task.sessionId) return { cls: 'running', text: t(task.link.missing ? 'AgentOffice.Tasks.Link.Missing' : 'AgentOffice.Tasks.Live.Left') };
  if (!c) return { cls: 'running', text: t(task.sessionId ? 'AgentOffice.Tasks.Live.Left' : 'AgentOffice.Tasks.Status.Running') };
  if (c.status === 'working') return { cls: 'working', text: c.tool ? actionLabel(c.tool) : t('AgentOffice.Tasks.Live.Working') };
  if (c.waiting) return { cls: 'working', text: t('AgentOffice.Agent.Status.Waiting', { n: c.waiting }) };
  return { cls: 'running', text: t('AgentOffice.Tasks.Live.Idle') };
}

function roomCell(task) {
  const c = sessionOf(task);
  if (c) return `${officeRoomName(state.appearance, c.dept === null ? 'hall' : `dept${c.dept}`)} · ${c.name}`;
  const r = roomName(task.room);
  if (!r) return null;
  if (task.status === 'running') return t(task.pending ? 'AgentOffice.Tasks.Room.Opening' : 'AgentOffice.Tasks.Room.Left', { room: r });
  if (task.status === 'done') return r;
  return t('AgentOffice.Tasks.Room.NotRun', { room: r });
}

// ---------- board ----------
// state.sources (from the sources module): { intervalSec, scheduler: { status }, channels: [{ key, label, status: 'off'|'ok'|'error', newCount, error? }] }
const channelOn = c => !!(c.enabled || c.connected || (c.status && c.status !== 'off'));
function renderIntake() {
  const s = state.sources;
  const channels = s && Array.isArray(s.channels) ? s.channels : [];
  const on = channels.filter(channelOn);
  if (!changed('intake', JSON.stringify([s && s.intervalSec, on, tasks.length]))) return;
  const chips = $('tb-intake-chips');
  const sched = $('tb-intake-sched');
  if (!on.length) {
    $('tb-intake-text').textContent = t('AgentOffice.Tasks.Intake.None');
    sched.hidden = true;
    chips.replaceChildren(h('a', { class: 'tb-mini', href: '/sources.html', text: t('AgentOffice.Nav.Sources') }));
    $('tb-subtitle').textContent = t('AgentOffice.Tasks.Subtitle.Count', { n: tasks.length });
    return;
  }
  const nameOf = c => c.label || c.name || c.key || c.id || '';
  $('tb-intake-text').textContent = t('AgentOffice.Tasks.Intake.Auto', { channels: on.map(nameOf).join(', ') });
  const every = Number(s.intervalSec);
  sched.hidden = !every;
  sched.textContent = every ? t('AgentOffice.Info.Schedule', { n: every }) : '';
  chips.replaceChildren(...on.map(c => {
    const failed = c.status === 'error' || !!c.error;
    const n = Number(c.newCount ?? 0);
    return h('span', { class: 'tb-src-chip', title: failed ? String(c.error || t('AgentOffice.Tasks.Intake.ConnError')) : null },
      h('span', { class: `dot ${failed ? 'red' : 'green'}` }),
      `${nameOf(c)} · ${failed ? t('AgentOffice.Tasks.Intake.ErrorShort') : t('AgentOffice.Info.NewCount', { n })}`);
  }));
  $('tb-subtitle').textContent = t('AgentOffice.Tasks.Subtitle.Listening', { n: on.length });
}

function renderKpis() {
  const counts = (state.tasks && state.tasks.counts) || {};
  $('k-queued').textContent = counts.queued ?? 0;
  $('k-running').textContent = counts.running ?? 0;
  $('k-sources').textContent = counts.fromSources ?? 0;
  $('k-done').textContent = counts.doneToday ?? 0;
  const noRoom = tasks.filter(t => t.status === 'new').length;
  $('k-queued-sub').textContent = noRoom ? t('AgentOffice.Tasks.Kpi.NeedRoom', { n: noRoom }) : t('AgentOffice.Tasks.Kpi.NoQueue');
  const rooms = [...new Set(tasks.filter(t => t.status === 'running').map(t => {
    const c = sessionOf(t);
    return c && c.dept !== null ? roomName(`dept${c.dept}`) : roomName(t.room);
  }).filter(Boolean))].sort();
  $('k-running-sub').textContent = rooms.length ? rooms.join(' · ') : '—';
  const s = state.sources;
  const connected = s && Array.isArray(s.channels) && s.channels.some(c => channelOn(c) && /jira|gitlab/i.test(c.key || c.id || ''));
  $('k-sources-sub').textContent = t(connected ? 'AgentOffice.Tasks.Kpi.AutoSync' : 'AgentOffice.Info.NotConnected');
  const hourAgo = Date.now() - 3600000;
  const lastHour = tasks.filter(t => t.status === 'done' && t.doneAt >= hourAgo).length;
  $('k-done-sub').textContent = lastHour ? t('AgentOffice.Tasks.Kpi.LastHour', { n: lastHour }) : '—';
}

function renderFilters() {
  const count = k => (k === 'all' ? tasks.length : tasks.filter(t => t.source === k).length);
  const keys = ['all', 'jira', 'gitlab', 'gchat', 'webhook', 'manual'];
  $('tb-filters').replaceChildren(...keys.map(k => h('button', {
    type: 'button', class: `tb-pill${filter === k ? ' active' : ''}`, 'aria-pressed': String(filter === k),
    onclick: () => { filter = k; renderBoard(true); },
  }, `${label(SOURCE_FILTER_LABEL, k)} (${count(k)})`)));
}

function actionButton(task) {
  if (task.status === 'new' || task.status === 'assigned' || task.status === 'failed') {
    return h('a', { class: 'tb-mini primary', href: `#${task.id}`, 'data-focus': 'dispatch', text: t('AgentOffice.Tasks.Action.Dispatch') });
  }
  if (task.status === 'running') return h('a', { class: 'tb-mini', href: `#${task.id}`, 'data-focus': 'log', text: t('AgentOffice.Tasks.Action.ViewLog') });
  return h('a', { class: 'tb-mini', href: `#${task.id}`, text: t('AgentOffice.Tasks.Action.Detail') });
}

// "🔗 <session> · <state>" for a task linked to an existing session.
function linkChip(task) {
  if (!task.link) return null;
  const c = coordinators().find(x => x.sessionKey === task.link.sessionKey);
  const where = task.link.machine && task.link.machine !== 'local' ? t('AgentOffice.Tasks.Link.Machine', { machine: task.link.machine }) : '';
  const stateText = c ? (c.status === 'working' ? t('AgentOffice.Tasks.Live.Working') : t('AgentOffice.Tasks.Live.Idle'))
    : t(task.link.missing ? 'AgentOffice.Tasks.Link.Missing' : 'AgentOffice.Tasks.Live.Left');
  const text = t('AgentOffice.Tasks.Link.Chip', { name: `${c ? c.name : task.link.name}${where ? ` · ${where}` : ''}`, state: stateText });
  return h('span', { class: `tb-link-chip${c ? '' : ' gone'}`, title: text, text });
}

function taskRow(task) {
  const live = liveStatus(task);
  const room = roomCell(task);
  const title = task.externalId && !task.title.startsWith(task.externalId) ? `${task.externalId} · ${task.title}` : task.title;
  const sub = [task.id, task.sessionName && t('AgentOffice.Tasks.Row.Session', { name: task.sessionName }), task.descriptionLine].filter(Boolean).join(' · ');
  return h('tr', null,
    h('td', { class: 'nowrap' }, h('span', { class: `tb-src ${task.source}`, text: label(SOURCE_LABEL, task.source) })),
    h('td', null,
      h('div', { class: 'tb-task-title' }, h('a', { href: `#${task.id}`, text: title })),
      h('div', { class: 'tb-task-sub', title: sub }, linkChip(task), sub)),
    h('td', { class: 'nowrap' }, room ? h('span', { class: 'mono', text: room }) : h('span', { class: 'muted small', text: t('AgentOffice.Tasks.Row.Unassigned') })),
    h('td', { class: 'nowrap' }, h('span', { class: `tb-prio ${task.priority}`, text: label(PRIORITY_LABEL, task.priority) })),
    h('td', { class: 'nowrap' }, h('span', { class: `tb-status ${live.cls}`, text: live.text })),
    h('td', { class: 'nowrap mono muted', title: fullTime(task.receivedAt), text: timeOf(task.receivedAt) }),
    h('td', { class: 'right nowrap' }, actionButton(task)));
}

// force: list or filter changed; otherwise only re-render when the live session info shown in rows changed.
function renderBoard(force) {
  if (!$('tb-board').hidden) {
    renderKpis();
    renderIntake();
  }
  const shown = filter === 'all' ? tasks : tasks.filter(t => t.source === filter);
  const sig = shown.map(x => `${x.id}|${x.updatedAt}|${liveStatus(x).text}|${roomCell(x)}|${x.link ? linkChip(x).textContent : ''}`).join('\n');
  if (!force && sig === boardSig) return;
  boardSig = sig;
  renderFilters();
  $('tb-rows').replaceChildren(...shown.map(taskRow));
  const empty = $('tb-empty');
  empty.hidden = shown.length > 0;
  if (!shown.length) {
    empty.replaceChildren(
      h('div', { text: t(tasks.length ? 'AgentOffice.Tasks.Empty.Filtered' : 'AgentOffice.Tasks.Empty.None') }),
      tasks.length ? '' : h('button', { class: 'btn primary', type: 'button', onclick: () => openModal(null), text: t('AgentOffice.Tasks.New') }));
  }
}

function renderUpdated() {
  if (!listAt) return;
  const s = Math.max(0, Math.round((Date.now() - listAt) / 1000));
  $('tb-updated').textContent = t('AgentOffice.Tasks.Updated', { when: s < 2 ? t('AgentOffice.Tasks.JustNow') : t('AgentOffice.Tasks.SecondsAgo', { n: s }) });
}

// ---------- detail ----------
function currentId() {
  let fromHash = '';
  try { fromHash = decodeURIComponent(location.hash.slice(1)); } catch { /* malformed hash: show the board */ }
  if (/^TASK-\d+$/.test(fromHash)) return fromHash;
  const q = new URLSearchParams(location.search).get('id');
  return q && /^TASK-\d+$/.test(q) ? q : null;
}

function showMissing(text) {
  $('d-body').hidden = true;
  const el = $('d-missing');
  el.hidden = false;
  el.replaceChildren(h('div', { text }), h('a', { class: 'btn', href: '/tasks.html', text: t('AgentOffice.Tasks.BackToBoard') }));
}

function promptOf(task) {
  return task.prompt || [task.title, task.description].filter(Boolean).join('\n\n');
}

function renderRoomOptions(task) {
  const sel = $('d-room');
  const sig = coordinators().map(c => `${c.dept}:${c.name}:${c.sessionKey}`).join('|') + `#${task.id}`;
  if (sig !== roomSig) {
    roomSig = sig;
    const keep = sel.dataset.task === task.id ? sel.value : null;
    sel.replaceChildren(...Array.from({ length: DEPARTMENTS }, (_, k) => {
      const owner = ownerOf(k);
      const mine = owner && !!task.sessionId && owner.sessionKey === taskKey(task);
      return h('option', { value: `dept${k}`, text: `${roomName(`dept${k}`)} · ${owner ? owner.name + (mine ? t('AgentOffice.Tasks.Dispatch.OwnSession') : '') : t('AgentOffice.Tasks.Dispatch.EmptyRoom')}` });
    }));
    const firstFree = Array.from({ length: DEPARTMENTS }, (_, k) => k).find(k => !ownerOf(k));
    sel.value = keep || task.room || `dept${firstFree ?? 0}`;
    sel.dataset.task = task.id;
  }
  renderRoomPreview(task);
}

function renderRoomPreview(task) {
  const k = Number($('d-room').value.slice(4));
  const owner = ownerOf(k);
  const mine = owner && task.sessionId && owner.sessionKey === taskKey(task);
  const room = roomName(`dept${k}`);
  const text = !owner ? t('AgentOffice.Tasks.Preview.Free', { room })
    : t(mine ? 'AgentOffice.Tasks.Preview.Mine' : 'AgentOffice.Tasks.Preview.Swap', { room, name: owner.name });
  const sq = h('span', { class: 'room-sq' });
  sq.style.background = officeRoomColor(state.appearance, `dept${k}`);
  $('d-room-preview').replaceChildren(sq, h('span', { text }));
}

function renderDirOptions(task) {
  const roots = [...(state.roots || [])];
  const isHome = r => r.toLowerCase() === HOME_DIR;
  roots.sort((x, y) => isHome(y) - isHome(x));
  const sel = $('d-dir');
  const sig = roots.join('|') + `#${task.id}`;
  if (sig === dirSig) return;
  dirSig = sig;
  const keep = sel.dataset.task === task.id ? sel.value : null;
  if (!roots.length) {
    sel.replaceChildren(h('option', { value: '', text: t('AgentOffice.Tasks.Dispatch.NoDirs') }));
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  sel.replaceChildren(...roots.map(r => h('option', { value: r, text: r })));
  const want = [keep, task.dir].find(d => d && roots.some(r => r.toLowerCase() === d.toLowerCase()));
  sel.value = want ? roots.find(r => r.toLowerCase() === want.toLowerCase()) : (roots.find(isHome) || roots[0]);
  sel.dataset.task = task.id;
}

function renderLog() {
  const log = (detail && detail.log) || [];
  const shown = logFilter === 'all' ? log : log.filter(e => e.kind === logFilter);
  const sig = `${detail && detail.task.id}|${logFilter}|${shown.length}|${shown.length ? shown[shown.length - 1].t : 0}`;
  if (sig === logSig) return;
  logSig = sig;
  const el = $('d-log');
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  // Lines of a linked session from before the link are marked: the work often predates the task.
  el.replaceChildren(...(shown.length ? shown.map(e => h('li', { class: `${e.kind}${e.beforeLink ? ' before' : ''}` },
    h('time', { datetime: new Date(e.t).toISOString(), text: timeOf(e.t, true) }),
    h('span', { class: 'ltag', text: e.tag || '' }),
    h('span', { class: 'msg' }, e.beforeLink ? h('span', { class: 'before-tag', text: `${t('AgentOffice.Tasks.Log.BeforeLink')} · ` }) : '',
      e.who ? h('span', { class: 'who', text: `${e.who}: ` }) : '', keyedText(e)))) : [h('li', { class: 'none', text: t('AgentOffice.Tasks.Log.Empty') })]));
  if (atBottom) el.scrollTop = el.scrollHeight;
}

function renderDetail() {
  if (!detail) return;
  const task = detail.task;
  $('d-missing').hidden = true;
  $('d-body').hidden = false;
  $('tb-subtitle').textContent = t('AgentOffice.Tasks.Subtitle.Detail', { id: task.id });
  document.title = t('AgentOffice.Tasks.DocTitle.Detail', { id: task.id });

  const live = liveStatus(task);
  setText($('d-id'), task.id);
  const st = $('d-status');
  st.className = `tb-status ${live.cls}`;
  setText(st, live.text);
  setText($('d-source'), `${label(SOURCE_LABEL, task.source)}${task.externalId ? ` · ${task.externalId}` : ''}`);
  setText($('d-priority'), t('AgentOffice.Tasks.Detail.Priority', { priority: label(PRIORITY_LABEL, task.priority) }));
  setText($('d-title'), task.title);
  const from = task.source === 'manual' ? t('AgentOffice.Tasks.Detail.Manual') : t('AgentOffice.Tasks.Detail.From', { source: label(SOURCE_LABEL, task.source) });
  setText($('d-sub'), t('AgentOffice.Tasks.Detail.Sub', { from, time: fullTime(task.receivedAt), updated: timeOf(task.updatedAt, true) }));
  $('d-desc').hidden = !task.description;
  setText($('d-desc'), task.description || '');
  if ($('d-sname-form').hidden) setText($('d-sname'), task.sessionName || t('AgentOffice.Tasks.Detail.NoName'));
  $('d-done').disabled = task.status === 'done';

  const prompt = promptOf(task);
  setText($('d-prompt'), prompt);
  setText($('d-tokens'), t('AgentOffice.Tasks.Detail.Tokens', { n: Math.ceil(prompt.length / 4) }));
  const url = safeUrl(task.url);
  if (changed('attach', `${task.id}|${!!task.prompt}|${url}|${task.externalId}`)) {
    $('d-attach').replaceChildren(task.prompt ? '' : t('AgentOffice.Tasks.Detail.NoPrompt'),
      url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: t('AgentOffice.Tasks.Detail.Context', { ref: task.externalId || url }) }) : '');
  }

  // run state next to the log title
  const session = detail.session;
  const rs = $('d-run-state');
  if (task.pending) { rs.className = 'tb-status small running'; rs.textContent = t('AgentOffice.Tasks.Run.Waiting'); }
  else if (session && session.present) {
    rs.className = `tb-status small ${session.status === 'working' || session.waiting ? 'working' : 'running'}`;
    rs.textContent = session.status === 'working' ? t('AgentOffice.Tasks.Run.Working', { activity: keyedText(session, 'activity') })
      : session.waiting ? t('AgentOffice.Agent.Status.Waiting', { n: session.waiting }) : t('AgentOffice.Tasks.Live.Idle');
  } else if (task.sessionId) { rs.className = 'tb-status small'; rs.textContent = t('AgentOffice.Tasks.Run.Left'); }
  else if (task.link) { rs.className = 'tb-status small'; rs.textContent = t(task.link.missing ? 'AgentOffice.Tasks.Link.Missing' : 'AgentOffice.Tasks.Run.Left'); }
  else if (task.status === 'done') { rs.className = 'tb-status small done'; rs.textContent = t('AgentOffice.Tasks.Run.Done'); }
  else { rs.className = 'tb-status small new'; rs.textContent = t('AgentOffice.Tasks.Run.New'); }
  renderLog();

  // dispatch panel
  const as = $('d-assign-state');
  const r = roomName(task.room);
  as.className = `tb-status small ${task.room ? 'assigned' : 'new'}`;
  as.textContent = r ? t('AgentOffice.Tasks.Assign.Done', { room: r }) : t('AgentOffice.Tasks.Assign.None');
  renderRoomOptions(task);
  renderDirOptions(task);
  const busy = !!task.pending || !!(session && session.present) || !!task.link;
  $('d-dispatch').disabled = busy || $('d-dir').disabled;
  $('d-dispatch').title = task.link ? t('AgentOffice.Error.TaskLinked') : task.pending ? t('AgentOffice.Tasks.Run.Waiting')
    : session && session.present ? t('AgentOffice.Tasks.Dispatch.Busy') : '';
  // Link: hidden while linked (the box shows the link and "Bỏ gắn"); refused for a task that owns a session.
  const owns = !!task.pending || !!task.sessionId;
  $('d-link').hidden = !!task.link;
  $('d-link').disabled = owns;
  $('d-link').title = owns ? t('AgentOffice.Error.TaskOwnsSession') : t('AgentOffice.Tasks.Link.Sub');
  $('d-link-box').hidden = !task.link;
  if (task.link) {
    const chip = linkChip(task);
    $('d-link-chip').className = chip.className;
    setText($('d-link-chip'), chip.textContent);
    setText($('d-link-note'), t('AgentOffice.Tasks.Link.Note', { time: fullTime(task.link.linkedAt) }));
  }

  // source metadata
  const rows = [
    [t('AgentOffice.Tasks.Meta.Channel'), `${label(SOURCE_LABEL, task.source)}${task.externalId ? ` · ${task.externalId}` : ''}`],
    url ? [t('AgentOffice.Tasks.Meta.Link'), h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: t('AgentOffice.Tasks.Meta.OpenSource') })] : null,
    ...Object.entries(task.meta || {}).map(([k, v]) => [k, v]),
    [t('AgentOffice.Tasks.Meta.ReceivedAt'), fullTime(task.receivedAt)],
    [t('AgentOffice.Tasks.Meta.Dir'), task.dir || '—'],
    [t('AgentOffice.Tasks.Meta.SessionId'), task.sessionId ? `${task.sessionId.slice(0, 8)}…` : '—'],
    task.link ? [t('AgentOffice.Tasks.Meta.Linked'), task.link.sessionKey] : null,
    task.doneAt ? [t('AgentOffice.Tasks.Meta.DoneAt'), fullTime(task.doneAt)] : null,
  ].filter(Boolean);
  if (changed('meta', JSON.stringify([task.id, url, rows.map(([k, v]) => [k, typeof v === 'string' ? v : 'link'])]))) {
    $('d-meta').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', null, v)]));
  }
}

function feedback(text, isError) {
  const el = $('d-feedback');
  el.textContent = text;
  el.classList.toggle('error', !!isError);
  el.hidden = !text;
}

// ---------- routing ----------
let pendingFocus = null;
function route() {
  const id = currentId();
  $('tb-board').hidden = !!id;
  $('tb-detail').hidden = !id;
  $('tb-back').hidden = !id;
  if (!id) {
    detail = null;
    document.title = t('AgentOffice.Tasks.DocTitle.Board');
    renderBoard(true);
    return;
  }
  if (!detail || detail.task.id !== id) {
    detail = null;
    logSig = roomSig = dirSig = '';
    feedback('');
    $('d-body').hidden = true;
    $('d-sname-form').hidden = true;
    $('d-sname-view').hidden = false;
  }
  scheduleDetail();
}

document.addEventListener('click', e => {
  const a = e.target.closest('a[data-focus]');
  if (a) pendingFocus = a.dataset.focus;
});
window.addEventListener('hashchange', route);

// After the detail of a row's "Giao phòng" / "Xem log" loads, bring that card into view.
const focusObserver = new MutationObserver(() => {
  if (!pendingFocus || $('d-body').hidden) return;
  const target = pendingFocus === 'log' ? $('d-log-card') : $('d-room');
  pendingFocus = null;
  target.scrollIntoView({ block: 'center' });
  if (target.focus) target.focus({ preventScroll: true });
});
focusObserver.observe($('d-body'), { attributes: true, attributeFilter: ['hidden'] });

// ---------- detail actions ----------
async function act(url, body, okText) {
  const out = await postJson(url, body);
  if (okText) feedback(okText);
  scheduleDetail();
  scheduleList();
  return out;
}

$('d-room').addEventListener('change', () => detail && renderRoomPreview(detail.task));

$('d-dispatch').addEventListener('click', async () => {
  if (!detail) return;
  const btn = $('d-dispatch');
  btn.disabled = true;
  feedback('');
  try {
    const room = $('d-room').value;
    await act('/tasks/dispatch', { id: detail.task.id, room, dir: $('d-dir').value },
      t('AgentOffice.Tasks.Dispatch.Ok', { dir: $('d-dir').value, room: roomName(room) }));
  } catch (e) {
    feedback(t('AgentOffice.Tasks.Dispatch.Failed', { error: e.message }), true);
    btn.disabled = false;
  }
});

$('d-assign').addEventListener('click', async () => {
  if (!detail) return;
  feedback('');
  try {
    const room = $('d-room').value;
    await act('/tasks/assign', { id: detail.task.id, room, dir: $('d-dir').value || undefined }, t('AgentOffice.Tasks.Assign.Ok', { room: roomName(room) }));
  } catch (e) { feedback(t('AgentOffice.Tasks.Assign.Failed', { error: e.message }), true); }
});

// ---------- link to an existing session (follow-up only) ----------
let linkQueryTimer = null;
let linkSeq = 0;
const agoText = ms => {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 60 ? t('AgentOffice.Tasks.Link.MinutesAgo', { n: m }) : m < 1440 ? t('AgentOffice.Tasks.Link.HoursAgo', { n: Math.round(m / 60) })
    : t('AgentOffice.Tasks.Link.DaysAgo', { n: Math.round(m / 1440) });
};

function linkItem(s) {
  const tags = [
    s.suggested ? h('span', { class: 'tag hint', text: t('AgentOffice.Tasks.Link.Suggested') }) : null,
    s.machine && s.machine !== 'local' ? h('span', { class: 'tag', text: t('AgentOffice.Tasks.Link.Machine', { machine: s.machine }) }) : null,
  ].filter(Boolean);
  const sub = [s.cwd, s.provider !== 'claude' ? s.provider : null,
    s.lastAt ? t('AgentOffice.Tasks.Link.LastActive', { when: agoText(s.lastAt) }) : null].filter(Boolean).join(' · ');
  return h('button', { type: 'button', class: 'tb-link-item', role: 'option', onclick: () => linkTo(s) },
    h('span', { class: 'name', title: s.name, text: s.name }), h('span', null, ...tags), h('span', { class: 'sub', title: sub, text: sub }));
}

async function loadLinkable() {
  if (!detail) return;
  const seq = ++linkSeq;
  const q = $('l-q').value.trim();
  const list = $('l-list');
  try {
    const out = await getJson(`/tasks/linkable-sessions?taskId=${encodeURIComponent(detail.task.id)}&q=${encodeURIComponent(q)}`);
    if (seq !== linkSeq) return; // an older answer arrived after a newer query
    const items = Array.isArray(out.items) ? out.items : [];
    const here = items.filter(s => s.present);
    const left = items.filter(s => !s.present);
    const group = (key, rows) => (rows.length ? [h('div', { class: 'tb-link-group', text: t(key, { n: rows.length }) }), ...rows.map(linkItem)] : []);
    list.replaceChildren(...group('AgentOffice.Tasks.Link.GroupPresent', here), ...group('AgentOffice.Tasks.Link.GroupLeft', left));
    if (!items.length) list.replaceChildren(h('div', { class: 'muted small', text: t('AgentOffice.Tasks.Link.Empty') }));
  } catch (e) {
    if (seq !== linkSeq) return;
    list.replaceChildren(h('div', { class: 'muted small', text: t('AgentOffice.Tasks.Link.LoadFailed', { error: e.message }) }));
  }
}

async function linkTo(s) {
  if (!detail) return;
  const err = $('l-error');
  err.hidden = true;
  try {
    await act('/tasks/link', { id: detail.task.id, sessionKey: s.sessionKey }, t('AgentOffice.Tasks.Link.Ok', { name: s.name }));
    $('tb-link-dialog').close();
  } catch (e) {
    err.textContent = t('AgentOffice.Tasks.Link.Failed', { error: e.message });
    err.hidden = false;
  }
}

$('d-link').addEventListener('click', () => {
  if (!detail) return;
  $('l-q').value = '';
  $('l-error').hidden = true;
  $('l-list').replaceChildren(h('div', { class: 'muted small', text: t('AgentOffice.Common.Loading') }));
  $('tb-link-dialog').showModal();
  $('l-q').focus();
  loadLinkable();
});
$('l-q').addEventListener('input', () => {
  clearTimeout(linkQueryTimer);
  linkQueryTimer = setTimeout(loadLinkable, 250);
});
$('l-close').addEventListener('click', () => $('tb-link-dialog').close());
$('l-cancel').addEventListener('click', () => $('tb-link-dialog').close());
$('l-form').addEventListener('submit', e => e.preventDefault());

$('d-unlink').addEventListener('click', async () => {
  if (!detail || !detail.task.link) return;
  feedback('');
  try { await act('/tasks/unlink', { id: detail.task.id }, t('AgentOffice.Tasks.Link.Unlinked')); }
  catch (e) { feedback(t('AgentOffice.Tasks.Link.Failed', { error: e.message }), true); }
});

$('d-done').addEventListener('click', async () => {
  if (!detail) return;
  try { await act('/tasks/done', { id: detail.task.id }, t('AgentOffice.Tasks.Done.Ok')); }
  catch (e) { toast(t('AgentOffice.Tasks.Done.Failed', { error: e.message }), true); }
});

$('d-delete').addEventListener('click', async () => {
  if (!detail || !confirm(t('AgentOffice.Tasks.Delete.Confirm', { id: detail.task.id, title: detail.task.title }))) return;
  try {
    await postJson('/tasks/delete', { id: detail.task.id });
    toast(t('AgentOffice.Tasks.Delete.Ok', { id: detail.task.id }));
    goBoard();
    scheduleList();
  } catch (e) { toast(t('AgentOffice.Tasks.Delete.Failed', { error: e.message }), true); }
});

$('d-copy').addEventListener('click', async () => {
  const text = $('d-prompt').textContent;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('AgentOffice.Tasks.Copy.Ok'));
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('d-prompt'));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    toast(t('AgentOffice.Tasks.Copy.Failed'), true);
  }
});

$('d-log-filters').addEventListener('click', e => {
  const b = e.target.closest('button[data-kind]');
  if (!b) return;
  logFilter = b.dataset.kind;
  for (const x of $('d-log-filters').children) {
    x.classList.toggle('active', x === b);
    x.setAttribute('aria-pressed', String(x === b));
  }
  renderLog();
});

$('d-sname-edit').addEventListener('click', () => {
  if (!detail) return;
  $('d-sname-input').value = detail.task.sessionName || '';
  $('d-sname-view').hidden = true;
  $('d-sname-form').hidden = false;
  $('d-sname-input').focus();
});
$('d-sname-input').addEventListener('keydown', e => {
  if (e.key === 'Escape') { $('d-sname-form').hidden = true; $('d-sname-view').hidden = false; }
});
$('d-sname-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!detail) return;
  try {
    await act('/tasks/update', { id: detail.task.id, sessionName: $('d-sname-input').value });
    $('d-sname-form').hidden = true;
    $('d-sname-view').hidden = false;
    $('d-sname').textContent = $('d-sname-input').value.trim() || t('AgentOffice.Tasks.Detail.NoName');
    toast(t('AgentOffice.Tasks.SessionName.Saved'));
  } catch (err) { toast(t('AgentOffice.Common.SaveFailed', { error: err.message }), true); }
});

$('d-edit').addEventListener('click', () => detail && openModal(detail.task));

// ---------- create / edit modal ----------
function openModal(task) {
  editingId = task ? task.id : null;
  $('f-title-h').textContent = task ? t('AgentOffice.Tasks.Form.EditTitle', { id: task.id }) : t('AgentOffice.Tasks.Form.NewTitle');
  $('f-sub').textContent = t(task ? 'AgentOffice.Tasks.Form.EditSub' : 'AgentOffice.Tasks.Form.NewSub');
  $('f-submit').textContent = t(task ? 'AgentOffice.Tasks.Form.SaveChanges' : 'AgentOffice.Tasks.Form.Create');
  $('f-title').value = task ? task.title : '';
  $('f-desc').value = task ? task.description || '' : '';
  $('f-prompt').value = task ? task.prompt || '' : '';
  $('f-priority').value = task ? task.priority : 'medium';
  $('f-session').value = task ? task.sessionName || '' : '';
  const src = $('f-source');
  src.value = task ? task.source : 'manual';
  src.disabled = !!task;
  if (task && ![...src.options].some(o => o.value === task.source)) {
    src.append(h('option', { value: task.source, text: label(SOURCE_LABEL, task.source) }));
    src.value = task.source;
  }
  $('f-error').hidden = true;
  $('tb-dialog').showModal();
  $('f-title').focus();
}

function closeModal() { $('tb-dialog').close(); }
$('tb-new').addEventListener('click', () => openModal(null));
$('f-close').addEventListener('click', closeModal);
$('f-cancel').addEventListener('click', closeModal);

$('tb-form').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('f-title').value.trim();
  const err = $('f-error');
  if (!title) {
    err.textContent = t('AgentOffice.Tasks.Form.TitleRequired');
    err.hidden = false;
    $('f-title').focus();
    return;
  }
  const fields = {
    title, description: $('f-desc').value, prompt: $('f-prompt').value,
    priority: $('f-priority').value, sessionName: $('f-session').value,
  };
  $('f-submit').disabled = true;
  try {
    if (editingId) {
      await postJson('/tasks/update', { id: editingId, ...fields });
      toast(t('AgentOffice.Tasks.Form.Saved', { id: editingId }));
      scheduleDetail();
    } else {
      const out = await postJson('/tasks/create', fields);
      toast(t('AgentOffice.Tasks.Form.Created', { id: out.task.id }));
    }
    closeModal();
    scheduleList();
  } catch (ex) {
    err.textContent = t('AgentOffice.Common.SaveFailed', { error: ex.message });
    err.hidden = false;
  } finally {
    $('f-submit').disabled = false;
  }
});

// ---------- sync now ----------
$('tb-sync').addEventListener('click', async () => {
  const btn = $('tb-sync');
  btn.disabled = true;
  try {
    // { ok, results: [{ channel, created, error? }] }; results is empty when no channel is enabled.
    const out = await postJson('/sources/sync', {});
    const results = Array.isArray(out.results) ? out.results : [];
    const created = results.reduce((n, r) => n + (Number(r.created) || 0), 0);
    const failed = results.filter(r => r.error).map(r => r.channel);
    toast(!results.length ? t('AgentOffice.Tasks.Sync.NoSources')
      : `${t('AgentOffice.Tasks.Sync.Done', { n: created })}${failed.length ? t('AgentOffice.Tasks.Sync.Errors', { channels: failed.join(', ') }) : ''}.`, failed.length > 0);
    scheduleList();
  } catch (e) {
    toast(e.status === 404 || e.status === 405
      ? t('AgentOffice.Tasks.Sync.Unavailable')
      : t('AgentOffice.Tasks.Sync.Failed', { error: e.message }), true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- live updates ----------
let lastLogHead = null;
function connect() {
  const es = new EventSource('/events');
  const setConn = on => {
    setText($('conn'), t(on ? 'AgentOffice.Conn.Online' : 'AgentOffice.Conn.Offline'));
    $('conn').className = `conn ${on ? 'on' : 'off'}`;
  };
  es.onopen = () => setConn(true);
  es.onerror = () => setConn(false);
  es.onmessage = ev => {
    try { state = JSON.parse(ev.data); } catch { return; }
    setConn(true);
    const rev = state.tasks ? state.tasks.rev : null;
    // Room names and the theme are set on the appearance page: a new rev redraws the list with them.
    const looks = state.appearance ? state.appearance.rev : null;
    if (looks !== looksRev) { looksRev = looks; applyOfficeTheme(state.appearance && state.appearance.theme); roomSig = null; scheduleList(); }
    else if (rev !== listRev) scheduleList();
    if (!$('tb-board').hidden) renderBoard(false);
    if (detail && !$('tb-detail').hidden) {
      const head = state.log && state.log[0] ? state.log[0].id : null;
      // New log lines matter only for a task bound or linked to a session (its run log includes them).
      if (rev !== detail.rev || ((detail.task.sessionId || detail.task.link) && head !== lastLogHead)) scheduleDetail();
      else renderDetail(); // live session info (room owners, session state) from the snapshot
      lastLogHead = head;
    }
  };
}

setInterval(renderUpdated, 1000);
connect();
scheduleList();
route();
