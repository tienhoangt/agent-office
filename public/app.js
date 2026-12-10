'use strict';

// =====================================================================
// Layout: 4 x 4 grid (logical map is W x H; capacities match server.js)
// Center 2 x 2 (4 cells): Grand Hall / Arena (50 chairs).
// Surrounding 12 cells: top-left INFO (intake-scheduler), top-right LOUNGE (4 sofas),
// and 10 departments (dept0..dept9) encircling the Hall.
// Furniture is drawn with the SVG symbols defined in index.html or active pack.
// =====================================================================
const PAD = 16, GAP = 16, CELL_W = 324, CELL_H = 324;
const W = PAD * 2 + CELL_W * 4 + GAP * 3; // 1376
const H = PAD * 2 + CELL_H * 4 + GAP * 3; // 1376
const SPEED = 175;                        // px per second
const HALL_SEATS = 50, LOUNGE_SEATS = 4, DEPARTMENTS = 10, DEPT_SEATS = 6;
// Hall and department colours and names: public/office-theme.js (set on the appearance page).
const LOUNGE_COLOR = '#E5C9B3', INFO_COLOR = '#CBD5E1';

const cellX = c => PAD + c * (CELL_W + GAP);
const cellY = r => PAD + r * (CELL_H + GAP);

const INFO = { x: cellX(0), y: cellY(0), w: CELL_W, h: CELL_H };
const LOUNGE = { x: cellX(3), y: cellY(0), w: CELL_W, h: CELL_H };
const HALL = { x: cellX(1), y: cellY(1), w: CELL_W * 2 + GAP, h: CELL_H * 2 + GAP };
const HALL_ZOOM_PAD = 10;
const HALL_VIEW = {
  x: HALL.x - HALL_ZOOM_PAD, y: HALL.y - HALL_ZOOM_PAD,
  w: HALL.w + HALL_ZOOM_PAD * 2, h: HALL.h + HALL_ZOOM_PAD * 2,
};

// Inner ring walkways encircling the 2 x 2 central Hall (every outer room touches one edge).
const RING_L = cellX(1) - GAP / 2;
const RING_R = cellX(3) - GAP / 2;
const RING_T = cellY(1) - GAP / 2;
const RING_B = cellY(3) - GAP / 2;
const DOOR = { x: W - 4, y: RING_T };

// 10 surrounding department cells around the 2 x 2 Hall.
const DEPT_CELLS = [
  [1, 0], [2, 0],
  [0, 1], [3, 1],
  [0, 2], [3, 2],
  [0, 3], [1, 3], [2, 3], [3, 3],
];

// 10 x 5 chairs, spread cleanly across the 2 x 2 central Hall below its title/stage.
const hallChair = s => ({ x: HALL.x + 62 + (s % 10) * 60, y: HALL.y + 118 + Math.floor(s / 10) * 116 });
const SOFAS = [
  { x: LOUNGE.x + 88, y: LOUNGE.y + 112 }, { x: LOUNGE.x + 236, y: LOUNGE.y + 112 },
  { x: LOUNGE.x + 88, y: LOUNGE.y + 248 }, { x: LOUNGE.x + 236, y: LOUNGE.y + 248 },
];
// Information room: four intake channels and the intake-scheduler desk.
const SCHED_ID = 'intake-scheduler';
const CHANNELS = [['hook', 'Hook'], ['jira', 'Jira'], ['gchat', 'GChat'], ['gitlab', 'GitLab']];
const INFO_DESK = { x: INFO.x + INFO.w / 2, y: INFO.y + 178 };

function deptRect(k) {
  const [col, row] = DEPT_CELLS[k];
  return { x: cellX(col), y: cellY(row), w: CELL_W, h: CELL_H };
}
function deptParts(k) {
  const r = deptRect(k);
  const cx = r.x + r.w / 2;
  return {
    room: r,
    shelf: { x: cx - 94, y: r.y + 34, w: 44, h: 30 },
    board: { x: cx - 22, y: r.y + 34, w: 44, h: 30 },
    rack: { x: cx + 50, y: r.y + 34, w: 40, h: 30 },
    coordBox: { x: r.x + 12, y: r.y + 76, w: r.w - 24, h: 90 },
    coordDesk: { x: cx, y: r.y + 118 },
    desk: s => ({ x: cx + ((s % 3) - 1) * 94, y: r.y + 212 + Math.floor(s / 3) * 64 }),
    boardSpot: s => ({ x: cx + ((s % 3) - 1) * 26, y: r.y + 76 }),
  };
}
const DEPT = Array.from({ length: DEPARTMENTS }, (_, k) => deptParts(k));
const deptIndex = room => (room && room.startsWith('dept') ? Number(room.slice(4)) : null);

// Where an agent should be: room, point and pose ('desk' | 'hall' | 'sofa' seated, or 'stand').
function targetOf(a, loungeSeat) {
  const at = (room, p, pose = 'stand', dx = 0) => ({ room, x: p.x + dx, y: p.y, pose });
  const k = deptIndex(a.room);
  if (a.kind === 'claude') {
    if (loungeSeat !== undefined) return at('lounge', { x: SOFAS[loungeSeat].x, y: SOFAS[loungeSeat].y + 8 }, 'sofa');
    if (k !== null) {
      const d = DEPT[k].coordDesk;
      if (a.status === 'done' && !a.waiting) return at(a.room, { x: d.x, y: d.y + 28 }, 'stand', 48);
      return at(a.room, { x: d.x, y: d.y + 30 }, 'desk');
    }
    return at('hall', hallChair(a.seat), a.status === 'idle' ? 'stand' : 'hall');
  }
  if (k !== null) {
    const D = DEPT[k];
    const d = D.desk(a.seat);
    if (a.status !== 'working') return at(a.room, { x: d.x, y: d.y + 26 }, 'stand', 40);
    // Reads its brief at the whiteboard, then sits at its desk for all tool work.
    if (a.mode === 'plan') return at(a.room, D.boardSpot(a.seat));
    return at(a.room, { x: d.x, y: d.y + 28 }, 'desk');
  }
  return at('hall', hallChair(a.seat), a.status === 'working' ? 'hall' : 'stand');
}

// Only four sofa seats: the longest-idle coordinators (with no subagent still working) get them.
function loungeSeats(agents) {
  const map = new Map();
  agents.filter(a => a.kind === 'claude' && a.status === 'idle' && !a.waiting)
    .sort((x, y) => x.updatedAt - y.updatedAt)
    .slice(0, LOUNGE_SEATS)
    .forEach((a, i) => map.set(a.id, i));
  return map;
}

// =====================================================================
// Agent state shown everywhere (chips, sidebar, bubbles, detail panel)
// =====================================================================
// Labels come from the resource files (public/locales/*.js, keys AgentOffice.Agent.*).
// Attention flags (public/attention.js) come first: they are what the owner must act on.
const ATTN = {
  permission: { key: 'AgentOffice.Attention.Permission', tone: 'orange', emote: 'exclamation' },
  question: { key: 'AgentOffice.Attention.Question', tone: 'orange', emote: 'idea' },
  idle: { key: 'AgentOffice.Attention.Idle', tone: 'gray', emote: 'sleeps' },
  quota: { key: 'AgentOffice.Attention.Quota', tone: 'orange', emote: 'cloud' },
  error: { key: 'AgentOffice.Agent.Status.Error', tone: 'red', emote: 'exclamation' },
};
// "Chờ duyệt" (or "Đã duyệt?" after a while), with the short hint of the call when known.
function attentionLabel(att, withDetail) {
  const label = attentionMaybeApproved(att, Date.now()) ? t('AgentOffice.Attention.MaybeApproved') : t(ATTN[att.kind].key);
  const detail = withDetail ? keyedText(att, 'detail') : '';
  return detail ? `${label} · ${detail}` : label;
}
function stateOf(a, inLounge) {
  const att = a.attention && ATTN[a.attention.kind] ? a.attention : null;
  if (att) {
    // A failure shares the "error" chip with the red state it comes with.
    const key = att.kind === 'error' ? 'error' : `attn:${att.kind}`;
    return { key, label: attentionLabel(att, true), short: attentionLabel(att, false), tone: ATTN[att.kind].tone,
      emote: ATTN[att.kind].emote, attn: att.kind };
  }
  if (a.error) return { key: 'error', label: t('AgentOffice.Agent.Status.Error'), short: t('AgentOffice.Agent.Status.ErrorShort'), tone: 'red', emote: 'exclamation' };
  if (a.waiting && a.status !== 'working') {
    return { key: 'waiting', label: t('AgentOffice.Agent.Status.Waiting', { n: a.waiting }),
      short: t('AgentOffice.Agent.Status.WaitingShort', { n: a.waiting }), tone: 'orange', emote: 'cloud' };
  }
  if (a.status === 'working' && a.tool) {
    const label = actionLabel(a.tool);
    // Keyed by the label, so tools that share one (Bash and PowerShell) share one filter chip.
    return { key: `tool:${label}`, label, short: label, tone: 'green', emote: 'dots' };
  }
  if (a.status === 'working') {
    const label = t('AgentOffice.Agent.Action.Thinking');
    return { key: 'thinking', label: `${label}…`, short: label, tone: 'blue', emote: a.mode === 'plan' ? 'idea' : 'dots' };
  }
  if (a.status === 'done') return { key: 'done', label: t('AgentOffice.Agent.Status.Done'), short: t('AgentOffice.Agent.Status.Done'), tone: 'violet', emote: 'star' };
  return { key: 'idle', label: t('AgentOffice.Agent.Status.Idle'), short: inLounge ? t('AgentOffice.Agent.Status.Resting') : '', tone: 'gray', emote: inLounge ? 'sleeps' : null };
}
const CHIP_KEY = { thinking: 'AgentOffice.Agent.Action.Thinking', waiting: 'AgentOffice.Agent.Status.WaitingChip',
  done: 'AgentOffice.Agent.Status.Done', idle: 'AgentOffice.Agent.Status.Idle', error: 'AgentOffice.Agent.Status.Error' };
const chipLabel = key => (CHIP_KEY[key] ? t(CHIP_KEY[key]) : key.startsWith('attn:') ? t(ATTN[key.slice(5)].key) : key.replace(/^tool:/, ''));
function toneOfKey(key) {
  if (key.startsWith('tool:')) return 'green';
  if (key.startsWith('attn:')) return ATTN[key.slice(5)].tone;
  return { thinking: 'blue', waiting: 'orange', done: 'violet', idle: 'gray', error: 'red' }[key] || 'gray';
}

const ownerOf = (agents, k) => agents.find(c => c.kind === 'claude' && c.dept === k);
// The last snapshot's appearance key (null until one had it): room names, colours, theme, characters.
let lastAppearance = null;
// Name and colour of a room key ('hall', 'dept0'..'dept5') as set on the appearance page.
const roomName = key => officeRoomName(lastAppearance, key);
const deptName = k => roomName(`dept${k}`);
const roomColor = key => officeRoomColor(lastAppearance, key);
// A coordinator of another CLI (agy opened in its own terminal): watched only. Chat, resume, stop
// and kill drive a claude process, so they are hidden here (the server refuses them too).
const isOtherCli = a => !!a && a.kind === 'claude' && !!a.provider && a.provider !== 'claude';
// An agent of a Claude session on another machine: watched, chatted with through its hooks and
// soft-stopped; kill and reopen are hidden (the server refuses them too). Its name, folder and machine
// name come from elsewhere: they only ever go into textContent or a title.
const isRemote = a => !!a && (a.machine || 'local') !== 'local';
const isRemoteKey = key => /^claude@/.test(key || '');
const machineName = id => { const m = ((state && state.machines) || []).find(x => x.id === id); return m ? m.name : id; };
const machineText = a => (isRemote(a) ? t('AgentOffice.Machines.Label', { name: machineName(a.machine) }) : '');
// Room of the coordinator a subagent (or gemini/agy call) works for, or null. A subagent sent to
// the hall (no free desk, or the session has no room) still belongs to its coordinator's room.
function homeDept(a, agents) {
  if (a.kind === 'claude') return null;
  const c = (agents || []).find(x => x.kind === 'claude' && x.sessionId === a.sessionId);
  return c && Number.isInteger(c.dept) ? c.dept : null;
}
const inHallFrom = (a, agents, inLounge) => (!inLounge && deptIndex(a.room) === null ? homeDept(a, agents) : null);
function roomLabel(a, agents, inLounge) {
  if (inLounge) return t('AgentOffice.Room.Lounge');
  const k = deptIndex(a.room);
  if (k === null) {
    const home = homeDept(a, agents);
    if (home === null) return roomName('hall');
    const owner = ownerOf(agents, home);
    return t('AgentOffice.Room.HallFrom', { room: `${deptName(home)}${owner ? ` · ${owner.name}` : ''}` });
  }
  const owner = ownerOf(agents, k);
  return `${deptName(k)}${owner ? ` · ${owner.name}` : ''}`;
}
function roomShort(a, inLounge) {
  if (inLounge) return t('AgentOffice.Room.Lounge');
  if (deptIndex(a.room) !== null) return deptName(deptIndex(a.room));
  const home = homeDept(a, state && state.agents);
  return home === null ? roomName('hall') : t('AgentOffice.Room.HallFromShort', { room: deptName(home) });
}

// Short name for the map tag: last word of a subagent type, first 8 letters otherwise.
function shortName(a) {
  if (a.external) return a.type; // Gemini CLI / Antigravity CLI call: "gemini" or "agy"
  if (isOtherCli(a)) return `${a.provider}·${a.name}`.slice(0, 10);
  const base = a.kind === 'subagent' ? a.name.split(/[-·]/).filter(Boolean).pop() : a.name;
  return base.length > 8 ? base.slice(0, 8) : base;
}

const fmtK = n => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n));
const fmtUsd = n => `$${n >= 100 ? n.toFixed(0) : n.toFixed(2)}`;
const fmtTok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}m` : fmtK(n));
function fmtDur(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return `${Math.max(0, Math.floor(ms / 1000))}s`;
  return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}
// Workflow status line, like Claude Code's: name ▰▰▰▱ 10/11 · 5h33m · ↓ 2.5m tokens
const wfActive = a => (a.workflows || []).filter(w => !w.finished);
const wfPct = w => (w.started ? Math.round((w.done / w.started) * 100) : 0);
function wfStats(w) {
  const phase = w.phase ? ` · ${w.phase}${w.phaseIndex >= 0 ? ` (${w.phaseIndex + 1}/${w.phaseCount})` : ''}` : '';
  return `${w.done}/${w.started} · ${fmtDur(w.elapsedMs)} · ↓ ${fmtTok(w.output)} tokens${phase}`;
}

const pageToken = () => document.querySelector('meta[name="office-token"]')?.content || '';
// A page served by an older server run carries a token the server no longer accepts: say so in
// words (no automatic reload, the user may be typing).
// Server errors come with errorKey/errorArgs when they have a resource text.
async function readReply(r) {
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  throw new Error(r.status === 403 && data.error === 'bad token' ? t('AgentOffice.Error.StalePage')
    : data.errorKey ? keyedText(data, 'error') : data.error || r.statusText);
}
async function postJson(url, body) {
  return readReply(await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': pageToken() }, body: JSON.stringify(body || {}) }));
}
// GET that needs the page token (session chat history).
async function getJson(url) {
  return readReply(await fetch(url, { headers: { 'X-Office-Token': pageToken() } }));
}
const hhmm = ms => new Date(ms).toLocaleTimeString(i18nLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });

// Information room data from state.sources (provided by the sources module). Without it every
// channel shows as off and nothing is counted.
const CHANNEL_TONE = { ok: 'green', error: 'red', off: 'gray' };
const CHANNEL_KEY = { ok: 'AgentOffice.Info.ChannelOk', error: 'AgentOffice.Info.ChannelError', off: 'AgentOffice.Info.Off' };
const channelText = status => t(CHANNEL_KEY[status]);
function schedInfo() {
  const s = state.sources;
  const known = s && s.scheduler && typeof s.scheduler === 'object';
  const channels = CHANNELS.map(([key, label]) => {
    const c = known && Array.isArray(s.channels) ? s.channels.find(x => x && x.key === key) : null;
    const status = c && CHANNEL_TONE[c.status] ? c.status : 'off';
    const n = c ? Number(c.newCount) : 0;
    return { key, label: (c && typeof c.label === 'string' && c.label) || label, status, newCount: n > 0 ? Math.floor(n) : 0 };
  });
  if (!known) return { connected: false, active: false, label: t('AgentOffice.Info.NotConnected'), tone: 'gray', channels, interval: null, lastRun: null };
  const st = s.scheduler.status;
  const lastRun = s.scheduler.lastRun ? new Date(s.scheduler.lastRun) : null;
  return {
    connected: true, active: st === 'running' || st === 'idle',
    label: t(st === 'running' ? 'AgentOffice.Info.Scanning' : st === 'idle' ? 'AgentOffice.Info.OnDuty' : 'AgentOffice.Info.Off'),
    tone: st === 'running' ? 'blue' : st === 'idle' ? 'green' : 'gray',
    channels, interval: Number(s.intervalSec) > 0 ? Number(s.intervalSec) : null,
    lastRun: lastRun && !Number.isNaN(lastRun.getTime()) ? lastRun : null,
  };
}

// A coordinator reply is "new" when it is newer than the last time its chat was opened here.
const SEEN_KEY = 'office.chatSeen';
let chatSeen = {};
try { chatSeen = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch { chatSeen = {}; }
const isNewReply = c => !!(c && c.reply && c.reply.t > (chatSeen[c.sessionKey] || 0));
function markChatSeen(sessionKey) {
  chatSeen[sessionKey] = Date.now();
  const keys = Object.keys(chatSeen);
  if (keys.length > 200) keys.sort((x, y) => chatSeen[x] - chatSeen[y]).slice(0, keys.length - 200).forEach(k => delete chatSeen[k]);
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(chatSeen)); } catch { /* storage full or disabled: badge only */ }
}

// Messages reopen a session with claude --resume, so they are refused while anything of it works.
const isBusy = (c, agents) => c.status === 'working' || agents.some(s => s.parent === c.id && s.status === 'working');
const busyText = () => t('AgentOffice.Send.Busy');
// With the inbox (state.inboxEnabled), a busy session is no reason to wait: the message goes in at
// the next tool call. Without it, the old rule: only a closed or idle session can be reopened.
const sendBlocked = (c, agents) => !!c && !state.inboxEnabled && isBusy(c, agents);
function sendHint(c) {
  if (c && state.inboxEnabled) {
    return t(c.inboxSocket ? 'AgentOffice.Send.HintSocket' : 'AgentOffice.Send.HintInbox');
  }
  return c && c.pid ? t('AgentOffice.Send.HintTerminal', { pid: c.pid }) : t('AgentOffice.Send.HintResume');
}
// Where a message sent to an open session is (GET /session/inbox).
const INBOX_STATUS = {
  queued: 'AgentOffice.Inbox.Queued', issued: 'AgentOffice.Inbox.Issued', delivered: 'AgentOffice.Inbox.Delivered',
  expired: 'AgentOffice.Inbox.Expired', failed: 'AgentOffice.Inbox.Failed', resume: 'AgentOffice.Inbox.Resume',
  reopened: 'AgentOffice.Inbox.Reopened', lost: 'AgentOffice.Inbox.Lost',
};
const INBOX_FINAL = new Set(['delivered', 'expired', 'failed', 'reopened', 'lost']);
// What the page says after a message was accepted.
function sentNote(r) {
  if (!r || !r.queued) return t('AgentOffice.Send.Reopened');
  if (r.via === 'socket') return t(r.idle ? 'AgentOffice.Send.SocketSentIdle' : 'AgentOffice.Send.SocketSent', { id: r.id });
  return t(r.idle ? 'AgentOffice.Send.QueuedIdle' : 'AgentOffice.Send.Queued', { id: r.id });
}

// =====================================================================
// Static map (rooms in CSS, furniture as SVG symbols)
// =====================================================================
applyI18n(); // static page text first: everything below may overwrite parts of it
const $ = id => document.getElementById(id);
// Resource texts go into innerHTML templates of the map below: escaped like any other text.
const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const roomsEl = $('rooms'), furnEl = $('furniture'), peopleEl = $('people');

function box(parent, cls, r, html) {
  const el = document.createElement('div');
  el.className = cls;
  el.style.left = `${r.x}px`;
  el.style.top = `${r.y}px`;
  if (r.w) el.style.width = `${r.w}px`;
  if (r.h) el.style.height = `${r.h}px`;
  if (html) el.innerHTML = html;
  parent.appendChild(el);
  return el;
}
// Furniture slots (OFFICE_VIEWBOX, public/office-theme.js): each is drawn by its SVG symbol
// (index.html), or by the PNG of the furniture pack in use when that pack has the slot (a slot it
// lacks keeps the symbol). Every furniture piece goes through furnitureNode.
let furnitureUrls = null; // slot -> versioned URL of the pack in use; null: the built-in look
const furnitureNode = slot => officeFurnitureNode(slot, furnitureUrls);
// Draws a slot into a furniture element, whatever it held (a symbol or a pack image).
function setSlot(el, slot) {
  el.dataset.slot = slot;
  el.replaceChildren(furnitureNode(slot));
}
function sym(cls, id, r) {
  const el = box(furnEl, `sym ${cls}`, r);
  setSlot(el, id);
  return el;
}
// After the furniture pack in use (or its files) changed.
const redrawFurniture = () => { for (const el of furnEl.querySelectorAll('.sym[data-slot]')) setSlot(el, el.dataset.slot); };

// Seats light up while their agent works: dev desks swap to the glowing-monitor slot.
const seatEls = new Map(); // `${room}:${seat}` -> element
function setSeatOn(el, on) {
  if (el.classList.contains('on') === on) return;
  el.classList.toggle('on', on);
  if (el.classList.contains('dev')) setSlot(el, on ? 'desk-dev-active' : 'desk-dev');
}

const roomEls = new Map(); // room key -> element

// Hall
// Room names and colours of the hall and departments come from the appearance config (renderRoomLooks).
const hallEl = box(roomsEl, 'room hall', HALL,
  '<div class="room-head"><span class="room-title">🏟 <span class="room-name"></span> <small></small></span></div>');
hallEl.querySelector('small').textContent = t('AgentOffice.Map.Seats', { n: HALL_SEATS });
roomEls.set('hall', hallEl);
box(furnEl, 'stage', { x: HALL.x + HALL.w - 294, y: HALL.y + 10, w: 240, h: 24 }, esc(t('AgentOffice.Map.Stage')));
for (let s = 0; s < HALL_SEATS; s++) {
  const c = hallChair(s);
  seatEls.set(`hall:${s}`, sym('chair', 'chair-aud', { x: c.x - 12, y: c.y - 14, w: 24, h: 22 }));
}

// Information room: channel chips, then the intake-scheduler desk between a server rack and a board.
const infoEl = box(roomsEl, 'room info', INFO,
  `<div class="room-head"><span class="room-title">📡 ${esc(t('AgentOffice.Room.Info'))}</span><span class="room-badge">${esc(t('AgentOffice.Info.Schedule', { n: 30 }))}</span></div>`);
infoEl.style.setProperty('--room', INFO_COLOR);
roomEls.set('info', infoEl);
const infoBadge = infoEl.querySelector('.room-badge');
const chanEls = new Map(CHANNELS.map(([key, label], i) =>
  [key, box(furnEl, 'chan', { x: INFO.x + 14 + i * 75, y: INFO.y + 42, w: 71, h: 22 }, `<i class="dot gray"></i><span>${label}</span>`)]));
box(furnEl, 'coord-box', { x: INFO.x + 12, y: INFO.y + 78, w: INFO.w - 24, h: 172 }, `<span>${esc(t('AgentOffice.Map.IntakeDesk'))}</span>`);
sym('rack', 'prop-server', { x: INFO.x + 28, y: INFO.y + 160, w: 40, h: 31 });
sym('board', 'prop-whiteboard', { x: INFO.x + INFO.w - 72, y: INFO.y + 160, w: 44, h: 31 });
sym('desk lead', 'desk-coord', { x: INFO_DESK.x - 32, y: INFO_DESK.y - 25, w: 64, h: 50 });
const infoFoot = box(furnEl, 'info-foot', { x: INFO.x + 12, y: INFO.y + INFO.h - 34, w: INFO.w - 24, h: 20 });

// Break room
const loungeEl = box(roomsEl, 'room lounge', LOUNGE,
  `<div class="room-head"><span class="room-title">☕ ${esc(t('AgentOffice.Room.Lounge'))}</span><span class="room-icons"><i title="${esc(t('AgentOffice.Map.Tv'))}">📺</i><i title="${esc(t('AgentOffice.Map.Coffee'))}">☕</i></span></div>`);
loungeEl.style.setProperty('--room', LOUNGE_COLOR);
roomEls.set('lounge', loungeEl);
SOFAS.forEach(s => sym('sofa', 'prop-sofa', { x: s.x - 38, y: s.y - 16, w: 76, h: 33 }));
sym('table', 'prop-table', { x: LOUNGE.x + LOUNGE.w / 2 - 26, y: LOUNGE.y + 168, w: 52, h: 31 });
sym('plant', 'prop-plant', { x: LOUNGE.x + 12, y: LOUNGE.y + LOUNGE.h - 40, w: 28, h: 28 });

// Departments
DEPT.forEach((D, k) => {
  const el = box(roomsEl, 'room dept', D.room,
    '<div class="room-head"><span class="room-title"><span class="room-name"></span> · <b class="dept-owner"></b></span><i class="dot room-flag"></i></div>');
  el.querySelector('.dept-owner').textContent = t('AgentOffice.Room.Empty');
  roomEls.set(`dept${k}`, el);
  sym('shelf', 'prop-bookshelf', D.shelf);
  sym('board', 'prop-whiteboard', D.board);
  sym('rack', 'prop-server', D.rack);
  box(furnEl, 'coord-box', D.coordBox, `<span>${esc(t('AgentOffice.Map.CoordBox'))}</span>`);
  const c = D.coordDesk;
  seatEls.set(`dept${k}:-1`, sym('desk lead', 'desk-coord', { x: c.x - 32, y: c.y - 25, w: 64, h: 50 }));
  for (let s = 0; s < DEPT_SEATS; s++) {
    const d = D.desk(s);
    seatEls.set(`dept${k}:${s}`, sym('desk dev', 'desk-dev', { x: d.x - 28, y: d.y - 23, w: 56, h: 46 }));
  }
  sym('plant', 'prop-plant', { x: D.room.x + D.room.w - 34, y: D.room.y + D.room.h - 34, w: 24, h: 24 });
});

// Interactive map pieces live in the people layer (it sits on top and takes the clicks).
// intake-scheduler: a fixed robot at the information room desk, not a walking agent.
const schedEl = document.createElement('div');
schedEl.className = 'person sched sit sit-desk';
schedEl.innerHTML = `
  <div class="pill"><img alt=""><span></span></div>
  <div class="sprite"><img alt="intake-scheduler"></div>
  <div class="tag"><i class="dot"></i><span class="name">${esc(t('AgentOffice.Map.Scheduler'))}</span></div>`;
schedEl.style.transform = `translate(${INFO_DESK.x - 21}px, ${INFO_DESK.y + 30 - 56}px)`;
schedEl.style.zIndex = String(INFO_DESK.y + 30);
schedEl.addEventListener('click', () => select(SCHED_ID));
// Coordinator reply bubbles, one beside each department's coordinator desk.
const bubbleEls = DEPT.map(D => {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'reply-bubble';
  el.hidden = true;
  el.style.left = `${D.room.x + 22}px`;
  el.style.top = `${D.room.y + 102}px`;
  el.innerHTML = '<i aria-hidden="true">💬</i><span></span>';
  el.addEventListener('click', e => { e.stopPropagation(); if (el.dataset.id) openChat(el.dataset.id); });
  return el;
});
// Hall zoom button at the top-right corner of the Hall (in the people layer so it receives clicks).
const hallZoomMapBtn = document.createElement('button');
hallZoomMapBtn.type = 'button';
hallZoomMapBtn.className = 'hall-zoom-btn';
hallZoomMapBtn.textContent = '⤢';
hallZoomMapBtn.title = t('AgentOffice.Map.HallZoomIn');
hallZoomMapBtn.setAttribute('aria-label', t('AgentOffice.Map.HallZoomIn'));
hallZoomMapBtn.style.left = `${HALL.x + HALL.w - 44}px`;
hallZoomMapBtn.style.top = `${HALL.y + 10}px`;
hallZoomMapBtn.style.width = '32px';
hallZoomMapBtn.style.height = '24px';
hallZoomMapBtn.addEventListener('click', e => { e.stopPropagation(); setHallZoom(true); });
peopleEl.addEventListener('dblclick', e => {
  if (e.target !== peopleEl) return;
  const rect = $('office').getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const ox = ((e.clientX - rect.left) / rect.width) * W;
  const oy = ((e.clientY - rect.top) / rect.height) * H;
  if (ox >= HALL.x && ox <= HALL.x + HALL.w && oy >= HALL.y && oy <= HALL.y + HALL.h) setHallZoom(!hallZoom);
});
peopleEl.append(schedEl, hallZoomMapBtn, ...bubbleEls);

// =====================================================================
// Characters (Kenney Toon Characters, CC0) and emotes (Kenney Emotes, CC0)
// =====================================================================
const COORD_CHARS = ['malePerson', 'femalePerson'];
const SUB_CHARS = ['maleAdventurer', 'femaleAdventurer', 'zombie', 'malePerson', 'femalePerson'];
const POSES = ['idle', 'back', 'think', 'talk', 'interact', 'cheer0', 'cheer1', ...Array.from({ length: 8 }, (_, i) => `walk${i}`)];
const EMOTES = ['dots1', 'dots2', 'dots3', 'idea', 'star', 'sleeps', 'cloud', 'exclamation'];

function hashOf(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
const BUILTIN_CHARS = new Set([...COORD_CHARS, ...SUB_CHARS, 'robot']);
const DEFAULT_SET = 'default';

// A character pack is a set (a whole cast); the server picks the character of the active set each
// agent wears (snapshot appearance.assign, appearance.scheduler) and the page only shows it.
// lastAppearance is the last snapshot that had the key, so a snapshot without it (the module
// failed) keeps everyone's look. Without any, the old hash choice is the fallback.
let charPacks = null;  // characters of the shown set: id -> catalog entry; null until the catalog arrives
let charPacksSet = null; // id of the set charPacks belongs to
let packsRev = null;    // appearance.rev the catalog was asked for
const shownSet = () => (lastAppearance && typeof lastAppearance.characterSet === 'string' ? lastAppearance.characterSet : DEFAULT_SET);
function charOf(a) {
  if (a && a.demo) {
    if (a.demoChar && charEntry(a.demoChar)) return a.demoChar;
    const pool = charPacks && charPacksSet === shownSet()
      ? Object.keys(charPacks).filter(id => id !== 'robot' && charEntry(id))
      : [];
    if (pool.length) return pool[hashOf(a.id) % pool.length];
    return SUB_CHARS[hashOf(a.id) % SUB_CHARS.length];
  }
  const assign = lastAppearance && lastAppearance.assign;
  if (assign && a.id && Object.hasOwn(assign, a.id) && typeof assign[a.id] === 'string') return assign[a.id];
  if (a.kind === 'claude') return COORD_CHARS[hashOf(a.sessionId) % COORD_CHARS.length];
  if (a.type === 'workflow-subagent') return 'robot';
  return SUB_CHARS[hashOf(a.id || a.type) % SUB_CHARS.length];
}
const schedChar = () => (lastAppearance && typeof lastAppearance.scheduler === 'string' ? lastAppearance.scheduler : 'robot');
// Always a URL that loads: the shown set's (versioned) URL, a file of the default set, or the
// default set's robot when the character is gone, invalid or the catalog has not arrived yet.
function charEntry(ch) {
  const e = charPacks && charPacksSet === shownSet() && Object.hasOwn(charPacks, ch) ? charPacks[ch] : null;
  return e && e.valid ? e : null;
}
function spriteUrl(ch, pose) {
  const p = POSES.includes(pose) ? pose : 'idle';
  const e = charEntry(ch);
  if (e && e.urls && typeof e.urls[p] === 'string') return e.urls[p];
  if (!e && shownSet() === DEFAULT_SET && BUILTIN_CHARS.has(ch)) return `/assets/characters/${ch}/${p}.png`;
  return `/assets/characters/robot/${p}.png`;
}
function sheetOf(ch) {
  const e = charEntry(ch);
  return e && e.sheet && typeof e.sheet.url === 'string' && e.sheet.clips ? e.sheet : null;
}
function vfxSpec(ch) {
  const e = charEntry(ch);
  if (!e || typeof e.vfx !== 'string') return null;
  const m = e.vfxMeta;
  return {
    url: e.vfx,
    cols: m && m.cols >= 1 ? m.cols : 8,
    rows: m && m.rows >= 1 ? m.rows : 1,
    frames: m && m.frames >= 1 ? m.frames : 8,
    impactFrame: m && Number.isInteger(m.impactFrame) ? m.impactFrame : 3,
    fps: m && m.fps >= 1 ? m.fps : 10,
  };
}
function spriteFpsOf(ch) {
  const sh = sheetOf(ch);
  return sh && sh.fps >= 1 ? sh.fps : 10;
}
function vfxUrl(ch) {
  const s = vfxSpec(ch);
  return s ? s.url : null;
}
function skillNameOf(ch) {
  const e = charEntry(ch);
  return e && typeof e.skill === 'string' && e.skill ? e.skill : null;
}
function gridBgPos(cols, rows, frameIdx) {
  const col = frameIdx % cols;
  const row = Math.floor(frameIdx / cols);
  const x = cols > 1 ? (col / (cols - 1)) * 100 : 0;
  const y = rows > 1 ? (row / (rows - 1)) * 100 : 0;
  return `${x}% ${y}%`;
}
// Always a URL that loads: the emote pack's image when the pack in use has the name, else the built-in one.
let emoteUrls = null; // name -> versioned URL of the emote pack in use; null: the built-in emotes
const emoteUrl = name => officeEmoteUrl(name, emoteUrls);
// Each URL is preloaded once per page.
const preloaded = new Set();
function preload(url) {
  if (preloaded.has(url)) return;
  preloaded.add(url);
  new Image().src = url;
}
for (const ch of BUILTIN_CHARS) for (const p of POSES) preload(spriteUrl(ch, p));
for (const e of EMOTES) preload(emoteUrl(e));
schedEl.querySelector('.pill img').src = emoteUrl('exclamation');
schedEl.querySelector('.sprite img').src = spriteUrl(schedChar(), 'back');
// After a catalog change: the characters worn now plus the selected agent's.
function preloadWorn() {
  const worn = new Set(Object.values((lastAppearance && lastAppearance.assign) || {}));
  worn.add(schedChar());
  for (const a of demoAgents) worn.add(charOf(a));
  const sel = selectedId && (state.agents || []).find(a => a.id === selectedId);
  if (sel) worn.add(charOf(sel));
  for (const ch of worn) {
    const sh = sheetOf(ch);
    if (sh) {
      preload(sh.url);
      preload(spriteUrl(ch, 'idle'));
    } else {
      for (const p of POSES) preload(spriteUrl(ch, p));
    }
    const vfx = vfxUrl(ch);
    if (vfx) preload(vfx);
  }
}
// Called with every snapshot. A new rev means the config or the catalog changed: apply the theme at
// once, fetch the catalog (page token), then redraw every sprite, furniture piece and emote since
// their URLs may have changed under the same names.
function takeAppearance(s) {
  if (s && s.appearance && typeof s.appearance === 'object') lastAppearance = s.appearance;
  const rev = lastAppearance ? lastAppearance.rev : null;
  if (rev === null || rev === packsRev) return;
  packsRev = rev;
  applyOfficeTheme(lastAppearance.theme);
  applyOfficeFloor($('office'), lastAppearance.theme);
  $('office').classList.toggle('arena-mode', actionMode() === 'arena');
  loadPacks(rev).catch(() => { setTimeout(() => { if (packsRev === rev) packsRev = null; }, 10000); }); // retried with a later snapshot
}
function loadPacks(rev) {
  return getJson('/appearance/packs').then(r => {
    if (packsRev !== rev) return; // a newer rev is already loading
    const want = shownSet();
    const set = (r.packs || []).find(e => e && e.kind === 'characters' && e.id === want && e.valid && Array.isArray(e.characters));
    const map = Object.create(null);
    for (const c of (set && set.characters) || []) if (c && typeof c.id === 'string') map[c.id] = c;
    charPacks = map;
    charPacksSet = want;
    preloadWorn();
    takeThemePacks(r.packs || []);
    for (const p of people.values()) { p.pose = null; p.atlasSrc = null; p.atlasFrame = -1; p.vfxSrc = null; setPose(p, 'idle'); }
    renderCharDialog();
    renderDemoBar();
    scheduleRender();
  });
}

// The furniture and emote packs the theme names, as the catalog lists them: a pack missing or invalid
// gives the built-in look, and each slot the pack lacks falls back on its own.
function takeThemePacks(packs) {
  const theme = (lastAppearance && lastAppearance.theme) || {};
  const urlsOf = kind => {
    const e = typeof theme[kind] === 'string' && packs.find(p => p && p.kind === kind && p.id === theme[kind] && p.valid);
    return e && e.urls && typeof e.urls === 'object' ? e.urls : null;
  };
  const furniture = urlsOf('furniture');
  if (JSON.stringify(furniture) !== JSON.stringify(furnitureUrls)) { furnitureUrls = furniture; redrawFurniture(); }
  const emotes = urlsOf('emotes');
  if (JSON.stringify(emotes) !== JSON.stringify(emoteUrls)) {
    emoteUrls = emotes;
    for (const e of EMOTES) preload(emoteUrl(e));
    for (const p of people.values()) { const e = p.emote; p.emote = undefined; setEmote(p, e); }
    schedEl.querySelector('.pill img').src = emoteUrl('exclamation');
  }
}

const people = new Map(); // agent id -> person view

function createPerson(a) {
  const el = document.createElement('div');
  el.className = `person ${a.kind}`;
  el.innerHTML = `
    <div class="pill"><img alt=""><span></span></div>
    <div class="sprite"><img alt=""><div class="atlas" hidden></div></div>
    <div class="vfx" hidden></div>
    <div class="tag"><i class="dot"></i><span class="name"></span></div>
    <div class="wfbar" hidden><i></i></div>`;
  el.addEventListener('click', () => select(a.id));
  peopleEl.appendChild(el);
  // Subagents enter through the door; coordinators appear in their seat area.
  const start = a.kind === 'subagent' ? DOOR : targetOf(a);
  const p = {
    el, sprite: el.querySelector('.sprite img'), atlasEl: el.querySelector('.sprite .atlas'),
    atlasSrc: null, atlasFrame: -1, vfxEl: el.querySelector('.vfx'), vfxSrc: null, vfxFrameIdx: -1,
    pill: el.querySelector('.pill'),
    pillImg: el.querySelector('.pill img'), pillText: el.querySelector('.pill span'),
    char: charOf(a), pose: null, emote: undefined, agent: a, state: null, combat: null, brawl: null,
    x: start.x, y: start.y, room: a.kind === 'subagent' ? 'corridor' : start.room, walk: 0,
  };
  setPose(p, 'idle');
  place(p, start.x, start.y, 0);
  people.set(a.id, p);
  return p;
}

const CLIP_FALLBACKS = {
  attack: ['attack', 'interact', 'talk', 'idle'],
  interact: ['interact', 'attack', 'talk', 'idle'],
  hit: ['hit', 'talk', 'idle'],
  ko: ['ko', 'hit', 'talk', 'idle'],
  cheer: ['cheer', 'idle'],
  walk: ['walk', 'idle'],
};
function pickSheetClip(clips, pose) {
  const key = pose.startsWith('walk') ? 'walk' : pose.startsWith('cheer') ? 'cheer' : pose;
  const order = CLIP_FALLBACKS[key] || [key, 'idle'];
  for (const k of order) if (Array.isArray(clips[k]) && clips[k].length) return clips[k];
  for (const v of Object.values(clips)) if (Array.isArray(v) && v.length) return v;
  return [0];
}
function setPose(p, pose, animTick = frame) {
  const sh = sheetOf(p.char);
  if (sh) {
    const seq = pickSheetClip(sh.clips, pose);
    const idx = seq[(animTick >>> 0) % seq.length];
    if (!p.sprite.hidden) p.sprite.hidden = true;
    if (p.atlasEl.hidden) p.atlasEl.hidden = false;
    if (p.atlasSrc !== sh.url) {
      p.atlasSrc = sh.url;
      p.atlasEl.style.backgroundImage = `url("${sh.url}")`;
      p.atlasEl.style.backgroundSize = `${sh.cols * 100}% ${sh.rows * 100}%`;
    }
    if (p.atlasFrame !== idx) {
      p.atlasFrame = idx;
      p.atlasEl.style.backgroundPosition = gridBgPos(sh.cols, sh.rows, idx);
    }
    p.pose = pose;
    return;
  }
  const legacy = pose === 'attack' ? 'interact' : (pose === 'hit' || pose === 'ko') ? 'talk' : pose;
  if (!p.atlasEl.hidden) p.atlasEl.hidden = true;
  if (p.sprite.hidden) p.sprite.hidden = false;
  if (p.pose === legacy && p.atlasSrc === null) return;
  p.atlasSrc = null;
  p.atlasFrame = -1;
  p.pose = legacy;
  p.sprite.src = spriteUrl(p.char, legacy);
}
function setEmote(p, name) {
  if (p.emote === name) return;
  p.emote = name;
  p.pillImg.style.display = name ? '' : 'none';
  if (name) p.pillImg.src = emoteUrl(name);
}

function place(p, x, y, ms) {
  p.el.style.transitionDuration = `${ms}ms`;
  p.el.style.transform = `translate(${x - 21}px, ${y - 56}px)`;
  p.el.style.zIndex = String(Math.round(y));
}

const SEATED = ['sit', 'sit-desk', 'sit-hall', 'sit-sofa'];
function setSeat(p, pose) {
  p.el.classList.remove(...SEATED);
  if (pose !== 'stand') p.el.classList.add('sit', `sit-${pose}`);
}

// Walk through waypoints; a newer walk cancels the older one.
function walkPath(p, points, onArrive) {
  const id = ++p.walk;
  const step = i => {
    if (id !== p.walk) return;
    if (i >= points.length) { p.el.classList.remove('walking'); onArrive && onArrive(); return; }
    const { x, y } = points[i];
    const dist = Math.hypot(x - p.x, y - p.y);
    if (dist < 2) return step(i + 1);
    const ms = Math.round((dist / SPEED) * 1000);
    p.el.classList.add('walking');
    setSeat(p, 'stand');
    p.el.classList.toggle('left', x < p.x);
    place(p, x, y, ms);
    p.x = x; p.y = y;
    setTimeout(() => step(i + 1), ms);
  };
  step(0);
}

// Changing rooms goes along the inner ring walkways encircling the 2 x 2 central Hall.
function roomEdge(room) {
  if (room === 'corridor' || room === 'info' || room === 'lounge') return 'T';
  if (room === 'hall') return 'H';
  const k = deptIndex(room);
  if (k === null || !DEPT_CELLS[k]) return 'T';
  const [col, row] = DEPT_CELLS[k];
  if (row === 0) return 'T';
  if (row === 3) return 'B';
  return col === 0 ? 'L' : 'R';
}
function portalOn(side, pt) {
  if (side === 'T') return { side, x: pt.x, y: RING_T };
  if (side === 'B') return { side, x: pt.x, y: RING_B };
  if (side === 'L') return { side, x: RING_L, y: pt.y };
  return { side: 'R', x: RING_R, y: pt.y };
}
function ringCorner(a, b) {
  const x = (a === 'L' || b === 'L') ? RING_L : RING_R;
  const y = (a === 'T' || b === 'T') ? RING_T : RING_B;
  return { x, y };
}
function route(p, toRoom, t) {
  if (p.room === toRoom) return [t];
  let e1 = roomEdge(p.room);
  let e2 = roomEdge(toRoom);
  if (e1 === 'H') e1 = e2 === 'H' ? 'T' : e2;
  if (e2 === 'H') e2 = e1;
  const a = portalOn(e1, p);
  const b = portalOn(e2, t);
  if (e1 === e2) return [a, b, t];
  const opp = (e1 === 'T' && e2 === 'B') || (e1 === 'B' && e2 === 'T') || (e1 === 'L' && e2 === 'R') || (e1 === 'R' && e2 === 'L');
  if (!opp) return [a, ringCorner(e1, e2), b, t];
  const via = (e1 === 'T' || e1 === 'B') ? ['L', 'R'] : ['T', 'B'];
  const pathVia = s => [a, ringCorner(e1, s), ringCorner(s, e2), b, t];
  const len = pts => pts.reduce((acc, cur, i) => (i ? acc + Math.hypot(cur.x - pts[i - 1].x, cur.y - pts[i - 1].y) : 0), 0);
  const p0 = pathVia(via[0]), p1 = pathVia(via[1]);
  return len(p0) <= len(p1) ? p0 : p1;
}

// Working action mode from appearance config ('working' | 'perform' | 'sparring' | 'arena').
const ACTION_MODES = new Set(['working', 'perform', 'sparring', 'arena']);
let demoMode = false;
let demoAction = ''; // optional preview override while Demo mode is open
const demoAgents = [];
const DEMO_MAX = 50;
let demoSeq = 0;
const actionMode = () => {
  if (demoMode && ACTION_MODES.has(demoAction)) return demoAction;
  const m = lastAppearance && lastAppearance.theme && lastAppearance.theme.action;
  return ACTION_MODES.has(m) ? m : 'working';
};
// Martial-arts / dance choreography when actionMode() === 'perform' (or solo fighter in combat).
// 48-tick (4.8 s) cycle at 10 fps so 8-frame skill VFX plays cleanly during strike-r and strike-l;
// per-agent hash offset keeps characters out of lockstep.
const PERFORM_TICKS = 48;
const PERFORM_SEQ = Array.from({ length: PERFORM_TICKS }, (_, t) => {
  if (t < 4) return { pose: 'idle', move: 'ready' };
  if (t < 8) return { pose: 'talk', move: 'sway-r' };
  if (t < 16) return { pose: 'interact', move: 'strike-r', vfxDir: 'r', vfxFrame: t - 8 };
  if (t < 20) return { pose: 'cheer0', move: 'rise' };
  if (t < 24) return { pose: 'walk2', move: 'step-r' };
  if (t < 32) return { pose: 'interact', move: 'strike-l', vfxDir: 'l', vfxFrame: t - 24 };
  if (t < 36) return { pose: 'cheer1', move: 'hop' };
  if (t < 40) return { pose: 'walk5', move: 'step-l' };
  return { pose: 'think', move: 'ready' };
});

// Synchronized 1v1 duel exchange (48 ticks = 4.8 s):
// Left strikes -> right knockback -> right counter-strikes -> left knockback -> simultaneous VFX clash!
const DUEL_LEFT = Array.from({ length: PERFORM_TICKS }, (_, t) => {
  if (t < 4) return { pose: 'idle', move: 'ready' };
  if (t < 8) return { pose: 'walk2', move: 'dash-r' };
  if (t < 16) return { pose: 'interact', move: 'strike-r', vfxDir: 'r', vfxFrame: t - 8 };
  if (t < 20) return { pose: 'walk5', move: 'ready' };
  if (t < 27) return { pose: 'idle', move: 'ready' };
  if (t < 32) return { pose: 'talk', move: 'hit-l' };
  if (t < 40) return { pose: 'interact', move: 'strike-r', vfxDir: 'r', vfxFrame: t - 32 };
  if (t < 44) return { pose: 'cheer1', move: 'hop-r' };
  return { pose: 'think', move: 'ready' };
});
const DUEL_RIGHT = Array.from({ length: PERFORM_TICKS }, (_, t) => {
  if (t < 11) return { pose: 'idle', move: 'face-l' };
  if (t < 16) return { pose: 'talk', move: 'hit-r' };
  if (t < 20) return { pose: 'cheer1', move: 'hop-l' };
  if (t < 24) return { pose: 'walk2', move: 'dash-l' };
  if (t < 32) return { pose: 'interact', move: 'strike-l', vfxDir: 'l', vfxFrame: t - 24 };
  if (t < 40) return { pose: 'interact', move: 'strike-l', vfxDir: 'l', vfxFrame: t - 32 };
  if (t < 44) return { pose: 'cheer1', move: 'hop-l' };
  return { pose: 'think', move: 'face-l' };
});

// Compute combat positions for 'sparring' (room 1v1) and initial arena entry for 'arena' (chaotic brawl).
function combatPlan(agents, mode) {
  const plan = new Map();
  if (mode !== 'sparring' && mode !== 'arena') return plan;
  const fighters = agents.filter(a => a.status === 'working').sort((a, b) => a.id.localeCompare(b.id));
  if (!fighters.length) return plan;

  const assignPairs = (list, room, rings, spread) => {
    for (let i = 0; i < list.length; i += 2) {
      const ring = rings[Math.floor(i / 2) % rings.length];
      const a = list[i], b = list[i + 1];
      if (b) {
        const phase = hashOf(`${a.id}:${b.id}`) % PERFORM_TICKS;
        plan.set(a.id, { room, x: ring.x - spread, y: ring.y, pose: 'stand', side: 'left', phase });
        plan.set(b.id, { room, x: ring.x + spread, y: ring.y, pose: 'stand', side: 'right', phase });
      } else {
        plan.set(a.id, { room, x: ring.x, y: ring.y, pose: 'stand', side: 'solo', phase: hashOf(a.id) % PERFORM_TICKS });
      }
    }
  };

  if (mode === 'arena') {
    // Entry points scattered around the 2 x 2 central Hall; once inside, the chaotic brawl engine steers freely.
    const padX = 76, padY = 86;
    const spanX = HALL.w - padX * 2, spanY = HALL.h - padY - 56;
    for (const a of fighters) {
      const h = hashOf(a.id);
      const rx = ((h % 97) / 96);
      const ry = (((h >>> 7) % 89) / 88);
      plan.set(a.id, {
        room: 'hall',
        x: Math.round(HALL.x + padX + rx * spanX),
        y: Math.round(HALL.y + padY + ry * spanY),
        pose: 'stand',
        side: 'brawl',
        phase: h % PERFORM_TICKS,
      });
    }
    return plan;
  }

  // 'sparring': duel in the open floor of each department (or hall).
  const byRoom = new Map();
  for (const a of fighters) {
    const key = deptIndex(a.room) !== null ? a.room : 'hall';
    if (!byRoom.has(key)) byRoom.set(key, []);
    byRoom.get(key).push(a);
  }
  for (const [room, list] of byRoom) {
    const k = deptIndex(room);
    if (k !== null) {
      const r = DEPT[k].room;
      const cx = r.x + r.w / 2;
      assignPairs(list, room, [
        { x: cx, y: r.y + 180 },
        { x: cx, y: r.y + 248 },
        { x: cx, y: r.y + 304 },
      ], 56);
    } else {
      assignPairs(list, 'hall', [
        { x: HALL.x + 174, y: HALL.y + 180 }, { x: HALL.x + 490, y: HALL.y + 180 },
        { x: HALL.x + 174, y: HALL.y + 340 }, { x: HALL.x + 490, y: HALL.y + 340 },
        { x: HALL.x + 174, y: HALL.y + 500 }, { x: HALL.x + 490, y: HALL.y + 500 },
      ], 62);
    }
  }
  return plan;
}

// ---------- Free-for-all chaotic Arena brawl engine (10 fps) ----------
const ARENA_X0 = HALL.x + 48, ARENA_X1 = HALL.x + HALL.w - 48;
const ARENA_Y0 = HALL.y + 76, ARENA_Y1 = HALL.y + HALL.h - 42;
const clampArenaX = x => Math.max(ARENA_X0, Math.min(ARENA_X1, x));
const clampArenaY = y => Math.max(ARENA_Y0, Math.min(ARENA_Y1, y));
const randArenaPt = () => ({
  x: ARENA_X0 + Math.random() * (ARENA_X1 - ARENA_X0),
  y: ARENA_Y0 + Math.random() * (ARENA_Y1 - ARENA_Y0),
});

function performStepMs(elapsedMs, spec) {
  if (!spec || (spec.frames <= 8 && spec.fps === 10)) {
    return PERFORM_SEQ[Math.floor(elapsedMs / 100) % PERFORM_TICKS];
  }
  const strikeMs = (spec.frames / spec.fps) * 1000;
  const total = 3200 + strikeMs * 2;
  const k = elapsedMs % total;
  if (k < 400) return { pose: 'idle', move: 'ready' };
  if (k < 800) return { pose: 'talk', move: 'sway-r' };
  if (k < 800 + strikeMs) {
    const se = k - 800;
    return { pose: 'attack', move: 'strike-r', vfxDir: 'r', vfxFrame: Math.floor((se * spec.fps) / 1000), strikeElapsed: se };
  }
  if (k < 1200 + strikeMs) return { pose: 'cheer0', move: 'rise' };
  if (k < 1600 + strikeMs) return { pose: 'walk2', move: 'step-r' };
  if (k < 1600 + strikeMs * 2) {
    const se = k - (1600 + strikeMs);
    return { pose: 'attack', move: 'strike-l', vfxDir: 'l', vfxFrame: Math.floor((se * spec.fps) / 1000), strikeElapsed: se };
  }
  if (k < 2000 + strikeMs * 2) return { pose: 'cheer1', move: 'hop' };
  if (k < 2400 + strikeMs * 2) return { pose: 'walk5', move: 'step-l' };
  return { pose: 'think', move: 'ready' };
}
function duelStepMs(side, elapsedMs, spec) {
  if (!spec || (spec.frames <= 8 && spec.fps === 10)) {
    return (side === 'left' ? DUEL_LEFT : DUEL_RIGHT)[Math.floor(elapsedMs / 100) % PERFORM_TICKS];
  }
  const strikeMs = (spec.frames / spec.fps) * 1000;
  const impactMs = (spec.impactFrame / spec.fps) * 1000;
  const total = 2400 + strikeMs * 2;
  const k = elapsedMs % total;
  const hit1 = 800 + impactMs;
  const hit2 = 1600 + strikeMs + impactMs;
  if (side === 'left') {
    if (k < 400) return { pose: 'idle', move: 'ready' };
    if (k < 800) return { pose: 'walk2', move: 'dash-r' };
    if (k < 800 + strikeMs) {
      const se = k - 800;
      return { pose: 'attack', move: 'strike-r', vfxDir: 'r', vfxFrame: Math.floor((se * spec.fps) / 1000), strikeElapsed: se };
    }
    if (k < 1200 + strikeMs) return { pose: 'walk5', move: 'ready' };
    if (k >= hit2 && k < hit2 + 500) return { pose: 'hit', move: 'hit-l' };
    if (k < 1600 + strikeMs * 2) return { pose: 'idle', move: 'ready' };
    if (k < 2000 + strikeMs * 2) return { pose: 'cheer1', move: 'hop-r' };
    return { pose: 'think', move: 'ready' };
  }
  if (k < 800) return { pose: 'idle', move: 'face-l' };
  if (k >= hit1 && k < hit1 + 500) return { pose: 'hit', move: 'hit-r' };
  if (k < 800 + strikeMs) return { pose: 'idle', move: 'face-l' };
  if (k < 1200 + strikeMs) return { pose: 'cheer1', move: 'hop-l' };
  if (k < 1600 + strikeMs) return { pose: 'walk2', move: 'dash-l' };
  if (k < 1600 + strikeMs * 2) {
    const se = k - (1600 + strikeMs);
    return { pose: 'attack', move: 'strike-l', vfxDir: 'l', vfxFrame: Math.floor((se * spec.fps) / 1000), strikeElapsed: se };
  }
  if (k < 2000 + strikeMs * 2) return { pose: 'cheer1', move: 'hop-l' };
  return { pose: 'think', move: 'face-l' };
}
function applyVfxFrame(p, spec, vfxFrame) {
  const idx = Math.max(0, Math.min(spec.frames - 1, vfxFrame));
  const sig = `${spec.url}|${spec.cols}x${spec.rows}`;
  if (p.vfxSrc !== sig) {
    p.vfxSrc = sig;
    p.vfxFrameIdx = -1;
    p.vfxEl.style.backgroundImage = `url("${spec.url}")`;
    p.vfxEl.style.backgroundSize = `${spec.cols * 100}% ${spec.rows * 100}%`;
  }
  if (p.vfxFrameIdx !== idx) {
    p.vfxFrameIdx = idx;
    p.vfxEl.style.backgroundPosition = gridBgPos(spec.cols, spec.rows, idx);
  }
  if (p.vfxEl.hidden) p.vfxEl.hidden = false;
}
function showAngledVfx(p, angle, vfxFrame) {
  const spec = vfxSpec(p.char);
  if (!spec) { if (!p.vfxEl.hidden) p.vfxEl.hidden = true; return; }
  p.vfxEl.classList.remove('vfx-r', 'vfx-l');
  p.vfxEl.classList.add('vfx-angled');
  const flipY = Math.abs(angle) > Math.PI / 2 ? ' scaleY(-1)' : '';
  p.vfxEl.style.transform = `rotate(${angle.toFixed(3)}rad)${flipY}`;
  applyVfxFrame(p, spec, vfxFrame);
}

function clearVfx(p) {
  p.vfxFrameIdx = -1;
  if (!p.vfxEl.hidden) p.vfxEl.hidden = true;
  if (p.vfxEl.classList.contains('vfx-angled')) {
    p.vfxEl.classList.remove('vfx-angled');
    p.vfxEl.style.transform = '';
  }
}

function finishArenaStrike(p, fighters, pickOpponent) {
  const b = p.brawl;
  clearVfx(p);
  if (Math.random() < 0.55) {
    const jAngle = Math.random() * Math.PI * 2;
    const jDist = 100 + Math.random() * 130;
    b.state = 'leap';
    b.timer = 5 + Math.floor(Math.random() * 3);
    b.tx = clampArenaX(p.x + Math.cos(jAngle) * jDist);
    b.ty = clampArenaY(p.y + Math.sin(jAngle) * jDist);
  } else {
    b.state = 'charge';
    b.timer = 6 + Math.floor(Math.random() * 10);
    const nextOpp = pickOpponent(p);
    b.targetId = nextOpp ? nextOpp.agent.id : null;
    const dest = randArenaPt();
    b.tx = dest.x; b.ty = dest.y;
  }
}

function pickArenaOpponent(me, fighters) {
  const others = fighters.filter(o => o !== me);
  if (!others.length) return null;
  if (Math.random() < 0.4) return others[Math.floor(Math.random() * others.length)];
  others.sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y));
  const top = others.slice(0, Math.min(3, others.length));
  return top[Math.floor(Math.random() * top.length)];
}

// 10 Hz physics/AI step for the Arena brawl (movement, leaps, hit knockback, target switches).
function stepArenaBrawlLogic(fighters) {
  const byId = new Map(fighters.map(p => [p.agent.id, p]));
  for (const p of fighters) {
    if (!p.brawl) {
      const opp = pickArenaOpponent(p, fighters);
      const dest = randArenaPt();
      p.brawl = { state: 'charge', timer: 5 + Math.floor(Math.random() * 10), targetId: opp ? opp.agent.id : null,
        tx: dest.x, ty: dest.y, angle: 0, strikeStart: simNow, impacted: false, kbx: 0, kby: 0 };
    }
    const b = p.brawl;
    p.el.classList.add('performing', 'dueling');
    let opp = b.targetId ? byId.get(b.targetId) : null;
    if (!opp && fighters.length > 1) {
      opp = pickArenaOpponent(p, fighters);
      b.targetId = opp ? opp.agent.id : null;
    }

    if (b.state === 'hit') {
      p.x = clampArenaX(p.x + b.kbx);
      p.y = clampArenaY(p.y + b.kby);
      b.kbx *= 0.6; b.kby *= 0.6;
      place(p, p.x, p.y, 100);
      p.el.dataset.move = b.kbx >= 0 ? 'hit-r' : 'hit-l';
      clearVfx(p);
      if (--b.timer <= 0) {
        const jAngle = Math.random() * Math.PI * 2;
        const jDist = 110 + Math.random() * 110;
        b.state = 'leap';
        b.timer = 6;
        b.tx = clampArenaX(p.x + Math.cos(jAngle) * jDist);
        b.ty = clampArenaY(p.y + Math.sin(jAngle) * jDist);
        const nextOpp = pickArenaOpponent(p, fighters);
        b.targetId = nextOpp ? nextOpp.agent.id : null;
      }
      continue;
    }

    if (b.state === 'leap') {
      const dx = b.tx - p.x, dy = b.ty - p.y;
      const dist = Math.hypot(dx, dy);
      const step = Math.min(dist, 26);
      if (dist > 2) {
        p.x = clampArenaX(p.x + (dx / dist) * step);
        p.y = clampArenaY(p.y + (dy / dist) * step);
        place(p, p.x, p.y, 105);
      }
      p.el.dataset.move = dx < 0 ? 'hop-l' : 'hop-r';
      clearVfx(p);
      if (--b.timer <= 0 || dist < 14) {
        b.state = 'charge';
        b.timer = 6 + Math.floor(Math.random() * 10);
        const dest = randArenaPt();
        b.tx = dest.x; b.ty = dest.y;
      }
      continue;
    }

    if (b.state === 'strike') continue; // strike frames & impact run at full rAF speed (10-60 fps)

    // 'charge': dash diagonally/horizontally/vertically toward opponent (or random arena spot if solo).
    let aimX = b.tx, aimY = b.ty;
    if (opp) {
      const ang = Math.atan2(p.y - opp.y, p.x - opp.x);
      aimX = clampArenaX(opp.x + Math.cos(ang) * 86);
      aimY = clampArenaY(opp.y + Math.sin(ang) * 86);
    }
    const dx = aimX - p.x, dy = aimY - p.y;
    const dist = Math.hypot(dx, dy);
    const speed = 17;
    if (dist > 4) {
      const s = Math.min(dist, speed);
      p.x = clampArenaX(p.x + (dx / dist) * s);
      p.y = clampArenaY(p.y + (dy / dist) * s);
      place(p, p.x, p.y, 105);
    }
    p.el.dataset.move = dx < 0 ? 'dash-l' : 'dash-r';
    clearVfx(p);

    const oppDist = opp ? Math.hypot(opp.x - p.x, opp.y - p.y) : dist;
    if (--b.timer <= 0 || (opp && oppDist < 125) || (!opp && dist < 16)) {
      b.state = 'strike';
      b.strikeStart = simNow;
      b.impacted = false;
      b.angle = opp ? Math.atan2(opp.y - p.y, opp.x - p.x) : (Math.random() * Math.PI * 2 - Math.PI);
    }
  }
}

// Per-rAF visual step for Arena fighters: advances character atlas & VFX frames at each asset's fps (10-60 fps).
function stepArenaBrawlVisual(fighters) {
  const byId = new Map(fighters.map(p => [p.agent.id, p]));
  for (const p of fighters) {
    const b = p.brawl;
    if (!b) continue;
    const spFps = spriteFpsOf(p.char);
    const spTick = Math.floor((simNow * spFps) / 1000);
    if (b.state === 'hit') {
      setPose(p, 'hit', spTick);
    } else if (b.state === 'leap') {
      setPose(p, 'cheer1', spTick);
    } else if (b.state === 'charge') {
      setPose(p, `walk${(frame + (hashOf(p.agent.id) % 8)) % 8}`, spTick);
    } else if (b.state === 'strike') {
      const spec = vfxSpec(p.char);
      const totalFrames = spec ? spec.frames : 8;
      const vfxFps = spec ? spec.fps : 10;
      const impactTick = spec ? spec.impactFrame : 3;
      const elapsed = Math.max(0, simNow - b.strikeStart);
      const vfxIdx = Math.floor((elapsed * vfxFps) / 1000);
      const atkTick = Math.floor((elapsed * spFps) / 1000);
      const facingLeft = Math.abs(b.angle) > Math.PI / 2;
      setPose(p, 'attack', atkTick);
      p.el.dataset.move = facingLeft ? 'strike-l' : 'strike-r';
      showAngledVfx(p, b.angle, Math.min(totalFrames - 1, vfxIdx));
      if (!b.impacted && vfxIdx >= impactTick) {
        b.impacted = true;
        const opp = b.targetId ? byId.get(b.targetId) : null;
        if (opp && opp.brawl && opp.brawl.state !== 'leap' && opp.brawl.state !== 'hit') {
          const odx = opp.x - p.x, ody = opp.y - p.y;
          if (Math.hypot(odx, ody) < 175) {
            const hitA = Math.atan2(ody, odx);
            opp.brawl.state = 'hit';
            opp.brawl.timer = 5;
            opp.brawl.kbx = Math.cos(hitA) * 14;
            opp.brawl.kby = Math.sin(hitA) * 14;
            opp.brawl.targetId = p.agent.id;
          }
        }
      }
      if (vfxIdx >= totalFrames) finishArenaStrike(p, fighters, me => pickArenaOpponent(me, fighters));
    }
  }
}

// Decoupled rAF clock: 10 Hz physics/AI + up to 60 fps visual frames (per-asset sprite/VFX fps).
let frame = 0;
let simNow = 0;
let logicAcc = 0;
let prevRaf = 0;
function tickAnimation(ts) {
  requestAnimationFrame(tickAnimation);
  if (document.hidden) { prevRaf = 0; return; }
  const dt = prevRaf ? Math.min(100, Math.max(0, ts - prevRaf)) : 16;
  prevRaf = ts;
  simNow += dt;
  logicAcc += dt;

  const mode = actionMode();
  let runLogic = false;
  while (logicAcc >= 100) {
    logicAcc -= 100;
    frame++;
    runLogic = true;
  }

  const arenaFighters = [];
  for (const p of people.values()) {
    const c = p.el.classList;
    const spFps = spriteFpsOf(p.char);
    const spTick = Math.floor((simNow * spFps) / 1000);
    if (c.contains('ko')) {
      if (p.brawl) p.brawl = null;
      c.remove('performing', 'dueling');
      if (p.el.dataset.move) delete p.el.dataset.move;
      clearVfx(p);
      setPose(p, 'ko', spTick);
      setEmote(p, null);
      continue;
    }
    const inArenaBrawl = mode === 'arena' && p.room === 'hall' && !c.contains('walking') && !p.leaving && p.agent.status === 'working';
    if (inArenaBrawl) {
      arenaFighters.push(p);
      if (runLogic) {
        const e = p.leaving ? null : p.state && p.state.emote;
        setEmote(p, e === 'dots' ? `dots${1 + Math.floor(frame / 4) % 3}` : e);
      }
      continue;
    }
    if (p.brawl) p.brawl = null;
    const combat = mode === 'sparring' ? p.combat : null;
    const doingAction = (mode === 'perform' || mode === 'sparring') && !c.contains('walking') && !c.contains('sit-sofa') && p.agent.status === 'working';
    const dueling = !!(doingAction && combat && combat.side !== 'solo');
    c.toggle('performing', doingAction);
    c.toggle('dueling', dueling);
    if (doingAction) {
      const spec = vfxSpec(p.char);
      const phaseMs = (combat ? combat.phase : (hashOf(p.agent.id) % PERFORM_TICKS)) * 100;
      const step = dueling ? duelStepMs(combat.side, simNow + phaseMs, spec)
        : performStepMs(simNow + phaseMs, spec);
      const poseTick = step.strikeElapsed !== undefined ? Math.floor((step.strikeElapsed * spFps) / 1000) : spTick;
      setPose(p, step.pose, poseTick);
      if (p.el.dataset.move !== step.move) p.el.dataset.move = step.move;
      if (step.vfxDir && spec) {
        if (p.vfxEl.classList.contains('vfx-angled')) {
          p.vfxEl.classList.remove('vfx-angled');
          p.vfxEl.style.transform = '';
        }
        p.vfxEl.classList.toggle('vfx-r', step.vfxDir === 'r');
        p.vfxEl.classList.toggle('vfx-l', step.vfxDir === 'l');
        applyVfxFrame(p, spec, step.vfxFrame);
      } else {
        clearVfx(p);
      }
    } else {
      if (p.el.dataset.move) delete p.el.dataset.move;
      clearVfx(p);
      if (c.contains('walking')) setPose(p, `walk${frame % 8}`, spTick);
      else if (c.contains('sit-desk') || c.contains('sit-hall')) setPose(p, 'back', spTick);
      else if (c.contains('sit-sofa')) setPose(p, 'idle', spTick);
      else if (p.agent.status === 'done') setPose(p, `cheer${Math.floor(frame / 4) % 2}`, spTick);
      else if (p.agent.status === 'working') setPose(p, Math.floor(frame / 10) % 2 ? 'think' : 'talk', spTick);
      else setPose(p, 'idle', spTick);
    }
    if (runLogic) {
      const e = p.leaving ? null : p.state && p.state.emote;
      setEmote(p, e === 'dots' ? `dots${1 + Math.floor(frame / 4) % 3}` : e);
    }
  }
  if (arenaFighters.length) {
    if (runLogic) stepArenaBrawlLogic(arenaFighters);
    stepArenaBrawlVisual(arenaFighters);
  }
}
requestAnimationFrame(tickAnimation);

// =====================================================================
// UI state
// =====================================================================
let state = { agents: [], log: [], tokensPerMinute: 0, contextWindow: 200000 };
let selectedId = null;
let filterKey = 'all';
let machineFilter = 'all'; // 'all', 'local' or a machine id
let activeTab = 'detail';
let focusRoom = null; // room chosen in the sidebar, shown in the "Phòng" tab
const HALL_ZOOM_KEY = 'office.hallZoom';
let hallZoom = false; // zoomed camera focused on the central Hall
if (!new URLSearchParams(location.search).has('snapshot')) {
  try { hallZoom = localStorage.getItem(HALL_ZOOM_KEY) === '1'; } catch { hallZoom = false; }
}
let sched = schedInfo(); // information room data, refreshed on every render
let connected = false;   // live SSE connection (the Log tab's "Live" badge)
let renaming = null;     // id of the coordinator whose rename row is open
let logFilter = 'all';   // Log tab filter: all | shell | thinking
let chat = null;         // open chat: { sessionKey, sessionId, left, replyT, hadNew, messages, sent, loading, error, note }

// The "attention" filter (sidebar) shows every flagged agent; the others match one state chip.
const matchesFilter = (a, st) => (machineFilter === 'all' || (a.machine || 'local') === machineFilter)
  && (filterKey === 'all' || (filterKey === 'attention' ? !!a.attention : st.key === filterKey));

function select(id) {
  selectedId = id;
  focusRoom = null;
  renderAll();
}

// =====================================================================
// Rendering
// =====================================================================
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

function renderInfoRoom() {
  const schedImg = schedEl.querySelector('.sprite img');
  const schedSrc = spriteUrl(schedChar(), 'back');
  if (schedImg.getAttribute('src') !== schedSrc) schedImg.src = schedSrc;
  setText(infoBadge, t('AgentOffice.Info.Schedule', { n: sched.interval || 30 }));
  for (const c of sched.channels) {
    const el = chanEls.get(c.key);
    el.firstElementChild.className = `dot ${CHANNEL_TONE[c.status]}`;
    el.title = `${c.label}: ${sched.connected ? channelText(c.status) : t('AgentOffice.Info.NotConnectedLower')}${c.newCount ? ` · ${t('AgentOffice.Info.NewCount', { n: c.newCount })}` : ''}`;
  }
  const fresh = sched.channels.reduce((n, c) => n + c.newCount, 0);
  const on = sched.channels.filter(c => c.status === 'ok').length;
  setText(schedEl.querySelector('.pill span'),
    !sched.connected ? t('AgentOffice.Info.NotConnected') : !sched.active ? sched.label
      : fresh ? t('AgentOffice.Info.NewCount', { n: fresh }) : t('AgentOffice.Info.SourceCount', { n: on }));
  schedEl.querySelector('.pill img').style.display = fresh ? '' : 'none';
  schedEl.dataset.tone = sched.tone;
  schedEl.classList.toggle('selected', selectedId === SCHED_ID);
  schedEl.classList.toggle('dim', filterKey !== 'all');
  schedEl.title = `intake-scheduler — ${sched.label}`;
  setText(infoFoot, !sched.connected ? t('AgentOffice.Info.NoSources')
    : sched.lastRun ? t('AgentOffice.Info.LastScan', { time: sched.lastRun.toLocaleTimeString(i18nLocale(), { hour12: false }) })
      : t('AgentOffice.Info.NeverScanned'));
}

// Reply bubble beside the desk of each department's coordinator: start of its latest answer.
function renderBubbles(agents) {
  bubbleEls.forEach((el, k) => {
    const owner = ownerOf(agents, k);
    const reply = owner && owner.reply;
    el.hidden = !reply;
    if (!reply) { delete el.dataset.id; return; }
    el.dataset.id = owner.id;
    setText(el.lastElementChild, reply.text.length > 18 ? `${reply.text.slice(0, 18).trimEnd()}...` : reply.text);
    el.title = t('AgentOffice.Map.BubbleTitle', { name: owner.name });
    el.classList.toggle('new', isNewReply(owner));
  });
}

// Names (textContent) and colours (style.setProperty) of the hall and departments on the map, redone
// when the appearance rev changed.
let roomLooksRev;
function renderRoomLooks() {
  const rev = lastAppearance ? lastAppearance.rev : null;
  if (rev === roomLooksRev) return;
  roomLooksRev = rev;
  for (const key of OFFICE_ROOM_KEYS) {
    const el = roomEls.get(key);
    el.querySelector('.room-name').textContent = roomName(key);
    el.style.setProperty('--room', roomColor(key));
  }
}

function renderMap(agents, lounge, states) {
  renderRoomLooks();
  const lit = new Set();
  for (const a of agents) {
    if (!lounge.has(a.id) && (a.status === 'working' || a.waiting)) lit.add(`${a.room}:${a.seat}`);
  }
  for (const [key, el] of seatEls) setSeatOn(el, lit.has(key));

  for (let k = 0; k < DEPARTMENTS; k++) {
    const el = roomEls.get(`dept${k}`);
    const owner = ownerOf(agents, k);
    el.classList.toggle('taken', !!owner);
    el.querySelector('.dept-owner').textContent = owner ? owner.name : t('AgentOffice.Room.Empty');
    el.querySelector('.room-flag').className = `dot room-flag ${owner ? states.get(owner.id).tone : 'none'}`;
  }
  for (const [key, el] of roomEls) el.classList.toggle('focus', key === focusRoom);
  renderInfoRoom();
  renderBubbles(agents);

  const mode = actionMode();
  $('office').classList.toggle('arena-mode', mode === 'arena');
  const combat = combatPlan(agents, mode);

  const seen = new Set();
  for (const a of agents) {
    seen.add(a.id);
    const p = people.get(a.id) || createPerson(a);
    const st = states.get(a.id);
    // A new pick (or a pack gone) changes the look in place; the frame clock sets the pose again.
    const ch = charOf(a);
    if (ch !== p.char) { p.char = ch; p.pose = null; p.atlasSrc = null; p.atlasFrame = -1; p.vfxSrc = null; setPose(p, 'idle'); }
    p.agent = a;
    p.state = st;
    p.combat = combat.get(a.id) || null;
    const to = p.combat || targetOf(a, lounge.get(a.id));
    p.el.style.setProperty('--c', `hsl(${a.hue} 60% 55%)`);
    p.el.dataset.tone = st.tone;
    p.el.dataset.attn = st.attn || '';
    p.el.classList.toggle('selected', a.id === selectedId);
    p.el.classList.toggle('dim', !matchesFilter(a, st));
    const home = inHallFrom(a, agents, lounge.has(a.id));
    p.el.querySelector('.name').textContent = home === null ? shortName(a) : `${deptName(home)}·${shortName(a)}`;
    const showSkill = mode !== 'working' && a.status === 'working' && !st.attn && !a.error && !lounge.has(a.id);
    const skill = showSkill ? skillNameOf(ch) : null;
    p.pillText.textContent = skill || st.short;
    p.pill.classList.toggle('skill-pill', !!skill);
    p.pill.hidden = !skill && !st.short && !st.emote;
    p.el.title = `${a.name}${a.model ? ` (${a.model})` : ''}${isRemote(a) ? ` · ${machineText(a)}` : ''} — ${st.label}${skill ? ` · ${skill}` : ''}`;
    const wf = wfActive(a)[0];
    const bar = p.el.querySelector('.wfbar');
    bar.hidden = !wf;
    if (wf) {
      bar.firstElementChild.style.width = `${wfPct(wf)}%`;
      p.el.title += `\nWorkflow ${wf.name}: ${wfStats(wf)}`;
    }
    // In 'arena' mode: working fighters brawl freely in the Hall; done fighters get KO'd and fade out in place.
    const arenaKo = mode === 'arena' && p.room === 'hall' && a.status === 'done';
    if (arenaKo) {
      if (!p.el.classList.contains('ko')) {
        p.walk++;
        p.el.classList.remove('walking', 'performing', 'dueling');
        setSeat(p, 'stand');
        const facingLeft = p.el.classList.contains('left') || p.el.dataset.move === 'strike-l' || p.el.dataset.move === 'dash-l' || p.el.dataset.move === 'hit-l' || p.el.dataset.move === 'hop-l';
        p.el.classList.toggle('ko-left', facingLeft);
        p.el.classList.add('ko');
        p.brawl = null;
        clearVfx(p);
      }
      p.pill.classList.remove('skill-pill');
      p.pillText.textContent = '💀 KO';
      p.pill.hidden = false;
      continue;
    }
    if (p.el.classList.contains('ko')) p.el.classList.remove('ko', 'ko-left', 'ko-gone');
    const brawling = mode === 'arena' && p.combat && p.room === 'hall' && a.status === 'working';
    if (!brawling && (to.x !== p.x || to.y !== p.y || p.room !== to.room)) {
      const path = route(p, to.room, to);
      p.room = to.room;
      walkPath(p, path, () => setSeat(p, to.pose));
    } else if (!brawling && !p.el.classList.contains('walking')) {
      setSeat(p, to.pose);
    }
  }
  // Agents gone from the state: in arena mode KO and fade away in place; otherwise walk out the door.
  for (const [id, p] of people) {
    if (seen.has(id) || p.leaving) continue;
    p.leaving = true;
    if (mode === 'arena' && (p.room === 'hall' || p.el.classList.contains('ko'))) {
      p.walk++;
      p.brawl = null;
      clearVfx(p);
      p.el.classList.remove('walking', 'performing', 'dueling');
      setSeat(p, 'stand');
      const alreadyKo = p.el.classList.contains('ko');
      if (!alreadyKo) {
        p.el.classList.toggle('ko-left', p.el.classList.contains('left'));
        p.el.classList.add('ko');
        p.pill.classList.remove('skill-pill');
        p.pillText.textContent = '💀 KO';
        p.pill.hidden = false;
      } else {
        p.el.classList.add('ko-gone');
      }
      setTimeout(() => { p.el.remove(); people.delete(id); }, alreadyKo ? 1300 : 3300);
      continue;
    }
    p.pill.classList.remove('skill-pill');
    p.pill.hidden = false;
    p.pillText.textContent = t('AgentOffice.Map.Goodbye');
    walkPath(p, route(p, 'corridor', DOOR), () => {
      p.el.classList.add('gone');
      setTimeout(() => { p.el.remove(); people.delete(id); }, 600);
    });
  }
}

function renderHeader(agents, states) {
  const active = agents.filter(a => a.status === 'working' || a.waiting).length;
  const cost = state.cost || {};
  const today = cost.today === null || cost.today === undefined ? (cost.running ? t('AgentOffice.Cost.Computing') : '—') : fmtUsd(cost.today);
  $('subtitle').textContent = t('AgentOffice.Header.Subtitle', { active, tpm: fmtK(state.tokensPerMinute || 0), today });
  const clock = ms => new Date(ms).toLocaleTimeString(i18nLocale(), { hour12: false });
  $('subtitle').title = [cost.error ? keyedText(cost, 'error')
    : cost.updatedAt ? t('AgentOffice.Cost.FromCcusageAt', { time: clock(cost.updatedAt) }) : t('AgentOffice.Cost.FromCcusage'),
  cost.warning ? keyedText(cost, 'warning') : ''].filter(Boolean).join('\n');
  $('subtitle').classList.toggle('warn', !!cost.warning);
  $('history-warn').hidden = !(state.history && state.history.error);
  $('cost-refresh').classList.toggle('spin', !!cost.running);
  $('cost-refresh').disabled = !!cost.running;

  // Plan limits from Anthropic (same % as /usage); the ccusage 5-hour block goes in the tooltip.
  const b = cost.block;
  const pl = state.plan || {};
  const limits = pl.limits || [];
  const session = limits.find(l => l.kind === 'session');
  const tAt = d => new Date(d).toLocaleString(i18nLocale(), { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const planError = pl.error ? keyedText(pl, 'error') : '';
  if (session) {
    const weekly = limits.find(l => l.kind === 'weekly_all');
    $('usage-label').textContent = t('AgentOffice.Usage.Label');
    $('usage-text').textContent = t('AgentOffice.Usage.Session', { percent: Math.round(session.percent) })
      + (weekly ? t('AgentOffice.Usage.Week', { percent: Math.round(weekly.percent) }) : '')
      + (session.resetsAt ? t('AgentOffice.Usage.Left', { time: fmtDur(Math.max(0, session.resetsAt - Date.now())) }) : '');
    $('usage-bar').style.width = `${Math.min(100, session.percent).toFixed(1)}%`;
    $('usage').dataset.severity = session.percent >= 90 ? 'high' : session.percent >= 70 ? 'mid' : 'low';
    $('usage').title = [
      t('AgentOffice.Usage.TitleHead'),
      ...limits.map(l => `• ${keyedText(l, 'label')}: ${l.percent.toFixed(1)}%${l.resetsAt ? t('AgentOffice.Usage.ResetsAt', { time: tAt(l.resetsAt) }) : ''}`),
      ...(b ? [t('AgentOffice.Usage.BlockLine', { usd: fmtUsd(b.usd), tokens: fmtTok(b.tokens), rate: fmtUsd(b.costPerHour) })] : []),
      t('AgentOffice.Usage.Updated', { time: clock(pl.updatedAt) }),
    ].join('\n');
  } else if (b) {
    $('usage-label').textContent = t('AgentOffice.Usage.Block');
    delete $('usage').dataset.severity;
    const nowMs = Date.now();
    const total = b.end - b.start;
    $('usage-text').textContent = t('AgentOffice.Usage.BlockText', { usd: fmtUsd(b.usd), left: fmtDur(Math.max(0, b.end - nowMs)) })
      + (b.projectedUsd ? ` · ~${fmtUsd(b.projectedUsd)}` : '');
    $('usage-bar').style.width = `${Math.min(100, ((nowMs - b.start) / total) * 100).toFixed(1)}%`;
    const hm = d => new Date(d).toLocaleTimeString(i18nLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });
    $('usage').title = t('AgentOffice.Usage.BlockTitle', { start: hm(b.start), end: hm(b.end), usd: fmtUsd(b.usd),
      tokens: fmtTok(b.tokens), output: fmtTok(b.output), rate: fmtUsd(b.costPerHour) })
      + (b.projectedUsd ? t('AgentOffice.Usage.BlockProjected', { usd: fmtUsd(b.projectedUsd) }) : '')
      + `\n${t('AgentOffice.Usage.BlockBar')}` + (planError ? `\n${planError}` : '');
  } else {
    $('usage-label').textContent = t('AgentOffice.Usage.Block');
    $('usage').title = planError;
    $('usage-text').textContent = t(cost.running ? 'AgentOffice.Cost.Computing' : 'AgentOffice.Usage.NoBlock');
    $('usage-bar').style.width = '0';
  }
  const counts = new Map();
  for (const a of agents) { const k = states.get(a.id).key; counts.set(k, (counts.get(k) || 0) + 1); }
  if (filterKey === 'attention' ? !agents.some(a => a.attention) : filterKey !== 'all' && !counts.has(filterKey)) filterKey = 'all';
  const chips = [{ key: 'all', label: t('AgentOffice.Common.All'), n: agents.length, tone: '' },
    ...[...counts].map(([key, n]) => ({ key, label: chipLabel(key), n, tone: toneOfKey(key) }))];
  $('chips').replaceChildren(...chips.map(c => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `chip${c.key === filterKey ? ' active' : ''}`;
    if (c.tone) b.innerHTML = `<i class="dot ${c.tone}"></i>`;
    b.append(`${c.label} (${c.n})`);
    b.addEventListener('click', () => { filterKey = c.key; renderAll(); });
    return b;
  }));
  renderMachineFilter(agents);
}

// Shown once a session of another machine is in the office (or a machine is picked).
function renderMachineFilter(agents) {
  const sel = $('machine-filter');
  const ids = [...new Set(agents.map(a => a.machine || 'local'))].sort((x, y) => (x === 'local' ? -1 : y === 'local' ? 1 : x.localeCompare(y)));
  if (machineFilter !== 'all' && !ids.includes(machineFilter)) machineFilter = 'all';
  sel.hidden = !ids.some(id => id !== 'local');
  const options = [['all', t('AgentOffice.Machines.FilterAll')],
    ...ids.map(id => [id, id === 'local' ? t('AgentOffice.Machines.Local') : machineName(id)])];
  const sig = JSON.stringify(options);
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(...options.map(([value, label]) => Object.assign(document.createElement('option'), { value, textContent: label })));
  }
  sel.value = machineFilter;
}

const roomCount = (agents, lounge, key) => agents.filter(a => a.room === key && !lounge.has(a.id)).length;
const deptLabel = (agents, k) => { const owner = ownerOf(agents, k); return `${deptName(k)} · ${owner ? owner.name : t('AgentOffice.Room.Empty')}`; };

// The lists are rebuilt only when what they show changed (renders run up to ~3 times a second).
let roomListSig = '', agentListSig = '';

function renderSidebar(agents, lounge, states) {
  const rooms = [
    { key: 'info', label: t('AgentOffice.Room.Info'), n: sched.active ? 1 : 0, cap: 1, color: INFO_COLOR, empty: !sched.active },
    { key: 'hall', label: roomName('hall'), n: roomCount(agents, lounge, 'hall'), cap: HALL_SEATS, color: roomColor('hall') },
    { key: 'lounge', label: t('AgentOffice.Room.Lounge'), n: lounge.size, cap: LOUNGE_SEATS, color: LOUNGE_COLOR },
    ...DEPT.map((_, k) => ({
      key: `dept${k}`, label: deptLabel(agents, k), color: roomColor(`dept${k}`), empty: !ownerOf(agents, k),
      n: roomCount(agents, lounge, `dept${k}`), cap: DEPT_SEATS + 1,
    })),
  ];
  setText($('room-count'), t('AgentOffice.Sidebar.Areas', { n: rooms.length }));
  const roomSig = JSON.stringify([rooms, focusRoom, hallZoom]);
  if (roomSig !== roomListSig) {
    roomListSig = roomSig;
    $('room-list').replaceChildren(...rooms.map(r => {
      const li = document.createElement('li');
      li.className = `${r.empty ? 'vacant' : ''}${focusRoom === r.key ? ' active' : ''}`;
      li.innerHTML = '<i class="room-dot"></i><span class="room-name"></span><span class="mono"></span>';
      li.querySelector('.room-dot').style.background = r.color;
      li.querySelector('.room-name').textContent = r.label;
      li.querySelector('.mono').textContent = `${r.n}/${r.cap}`;
      if (r.key === 'hall') {
        const z = document.createElement('button');
        z.type = 'button';
        z.className = `mini-btn room-zoom${hallZoom ? ' active' : ''}`;
        z.textContent = hallZoom ? '⤡' : '⤢';
        const tip = t(hallZoom ? 'AgentOffice.Map.HallZoomOutTitle' : 'AgentOffice.Map.HallZoomIn');
        z.title = tip;
        z.setAttribute('aria-label', tip);
        z.setAttribute('aria-pressed', String(hallZoom));
        z.addEventListener('click', e => { e.stopPropagation(); setHallZoom(!hallZoom); });
        li.appendChild(z);
      }
      li.addEventListener('click', () => {
        if (r.key === 'info') selectedId = SCHED_ID; // the scheduler is the room's only member
        if (hallZoom && r.key !== 'hall') setHallZoom(false);
        focusRoom = r.key;
        activeTab = 'room';
        renderAll();
      });
      return li;
    }));
  }

  // intake-scheduler first, then each coordinator followed by its subagents (nested).
  const match = a => matchesFilter(a, states.get(a.id));
  const flagged = attentionCount(agents);
  const filterBtn = $('attn-filter');
  setText(filterBtn, t('AgentOffice.Attention.Filter', { n: flagged }));
  filterBtn.classList.toggle('active', filterKey === 'attention');
  filterBtn.classList.toggle('hot', flagged > 0);
  filterBtn.disabled = !flagged && filterKey !== 'attention';
  const ids = new Set(agents.map(a => a.id));
  const kids = new Map();
  for (const a of agents) {
    if (a.kind === 'subagent' && ids.has(a.parent)) {
      if (!kids.has(a.parent)) kids.set(a.parent, []);
      kids.get(a.parent).push(a);
    }
  }
  const cost = a => (a.cost ? ` · ${fmtUsd(a.cost.usd)}` : '');
  // "Chờ duyệt · Bash: git push · 12s"
  const attnChip = a => (a.attention && ATTN[a.attention.kind]
    ? `${attentionLabel(a.attention, true)} · ${fmtDur(Date.now() - a.attention.since)}` : '');
  const card = (a, sub, dim) => ({
    id: a.id, name: a.name, tone: states.get(a.id).tone, sub, dim: !!dim, selected: a.id === selectedId,
    attn: attnChip(a), attnKind: a.attention ? a.attention.kind : '',
    title: a.model ? `${a.name} (${a.model})` : a.name,
    wf: wfActive(a).map(w => ({ pct: wfPct(w), text: `${w.done}/${w.started}`, title: `${w.name} · ${wfStats(w)}` })),
  });
  const groups = [];
  if (filterKey === 'all') {
    const on = sched.channels.filter(c => c.status !== 'off').map(c => c.label);
    groups.push({
      card: {
        id: SCHED_ID, name: 'intake-scheduler', tone: sched.tone, selected: selectedId === SCHED_ID, wf: [], attn: '',
        title: `intake-scheduler — ${sched.label}`,
        sub: !sched.connected ? t('AgentOffice.Sidebar.SchedNotConnected')
          : on.length ? t('AgentOffice.Sidebar.SchedReceiving', { channels: on.join('/') }) : t('AgentOffice.Sidebar.SchedNoSources'),
      },
      children: [],
    });
  }
  for (const a of agents) {
    if (a.kind === 'subagent' && ids.has(a.parent)) continue; // listed under its coordinator
    const all = a.kind === 'claude' ? kids.get(a.id) || [] : [];
    const shown = all.filter(match);
    if (!match(a) && !shown.length) continue;
    const where = roomShort(a, lounge.has(a.id));
    const on = isRemote(a) ? ` · ${machineText(a)}` : '';
    const sub = (all.length ? t('AgentOffice.Sidebar.CoordSub', { where, n: all.length }) : `${states.get(a.id).label} · ${where}`) + on;
    groups.push({
      card: card(a, sub + cost(a), !match(a)),
      children: shown.map(s => card(s, `${states.get(s.id).label} · ${roomShort(s, lounge.has(s.id))}`)),
    });
  }
  setText($('live-count'), t('AgentOffice.Sidebar.Live', { n: agents.length + (sched.active ? 1 : 0) }));
  const sig = JSON.stringify(groups);
  if (sig === agentListSig) return;
  agentListSig = sig;
  const cardEl = c => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `agent-card${c.selected ? ' selected' : ''}${c.dim ? ' dim' : ''}`;
    el.innerHTML = '<div class="agent-top"><span class="agent-name"></span><i class="dot"></i></div><div class="agent-sub"></div>';
    el.querySelector('.agent-name').textContent = c.name;
    el.querySelector('.dot').className = `dot ${c.tone}`;
    el.querySelector('.agent-sub').textContent = c.sub;
    el.title = c.title;
    if (c.attn) {
      const chip = document.createElement('div');
      chip.className = `attn-chip ${c.attnKind}`;
      chip.textContent = c.attn;
      el.appendChild(chip);
    }
    for (const w of c.wf) {
      const line = document.createElement('div');
      line.className = 'wf-mini';
      line.innerHTML = '<div class="wf-track"><i></i></div><span class="mono"></span>';
      line.querySelector('i').style.width = `${w.pct}%`;
      line.querySelector('span').textContent = w.text;
      line.title = w.title;
      el.appendChild(line);
    }
    el.addEventListener('click', () => select(c.id));
    return el;
  };
  $('agent-list').replaceChildren(...groups.map(g => {
    if (!g.children.length) return cardEl(g.card);
    const wrap = document.createElement('div');
    wrap.className = 'agent-group';
    const nest = document.createElement('div');
    nest.className = `agent-children${g.children.some(c => c.selected) ? ' has-selected' : ''}`;
    nest.append(...g.children.map(cardEl));
    wrap.append(cardEl(g.card), nest);
    return wrap;
  }));
}

// "P3 · AdminSetup · Bàn #2"
function whereText(a, agents, lounge) {
  if (lounge.has(a.id)) return t('AgentOffice.RoomTab.WhereSofa', { n: lounge.get(a.id) + 1 });
  const k = deptIndex(a.room);
  if (k === null) return t('AgentOffice.RoomTab.WhereHall', { n: a.seat + 1 });
  return `${deptLabel(agents, k)} · ${a.kind === 'claude' ? t('AgentOffice.RoomTab.CoordDesk') : t('AgentOffice.RoomTab.Desk', { n: a.seat + 1 })}`;
}

function renderRoomTab(roomKey, a, agents, lounge, states) {
  setText($('r-where'), a ? whereText(a, agents, lounge) : t('AgentOffice.RoomTab.WhereInfo'));
  let name, cap, items;
  if (roomKey === 'info') {
    name = t('AgentOffice.Room.Info');
    cap = 1;
    items = sched.active ? [{ id: SCHED_ID, name: 'intake-scheduler', tone: sched.tone, label: sched.label }] : [];
  } else {
    const k = deptIndex(roomKey);
    name = roomKey === 'lounge' ? t('AgentOffice.Room.Lounge') : k === null ? roomName('hall') : deptLabel(agents, k);
    cap = roomKey === 'lounge' ? LOUNGE_SEATS : k === null ? HALL_SEATS : DEPT_SEATS + 1;
    items = agents.filter(x => (roomKey === 'lounge' ? lounge.has(x.id) : x.room === roomKey && !lounge.has(x.id)))
      .map(x => ({ id: x.id, name: x.name, tone: states.get(x.id).tone, label: states.get(x.id).label }));
  }
  setText($('r-name'), name);
  setText($('r-count'), `${items.length}/${cap}`);
  const list = $('r-members');
  const sig = JSON.stringify(items);
  if (list.dataset.sig === sig) return;
  list.dataset.sig = sig;
  list.replaceChildren(...(items.length ? items.map(x => {
    const li = document.createElement('li');
    li.innerHTML = '<i class="dot"></i><span class="m-name"></span><span class="muted small"></span>';
    li.querySelector('.dot').className = `dot ${x.tone}`;
    li.querySelector('.m-name').textContent = x.name;
    li.querySelector('.small').textContent = x.label;
    li.addEventListener('click', () => select(x.id));
    return li;
  }) : [Object.assign(document.createElement('li'), { className: 'muted small', textContent: t('AgentOffice.RoomTab.EmptyRoom') })]));
}

// Log tab: shell = Bash/PowerShell calls, thinking = entries that are not a tool call.
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const logKind = e => (e.tool ? (SHELL_TOOLS.has(e.tool) ? 'shell' : 'tool') : 'thinking');
let logSig = '';
let logNote = null; // { text, until } shown under the log input after a send
// limit: how many of the newest entries are shown (all of them once older lines were loaded).
function renderLog(entries, limit = 80) {
  document.querySelectorAll('#log-filter button').forEach(b => b.classList.toggle('active', b.dataset.filter === logFilter));
  $('log-live').classList.toggle('off', !connected);
  setText($('log-live'), t(connected ? 'AgentOffice.Log.Live' : 'AgentOffice.Log.Offline'));
  // Oldest first like a terminal; the newest line stays in view unless the user scrolled up.
  const shown = entries.filter(e => logFilter === 'all' || logKind(e) === logFilter).slice(0, limit).reverse();
  const sig = `${selectedId}|${logFilter}|${shown.map(e => e.id).join(',')}`;
  if (sig === logSig) return;
  const el = $('d-log');
  const sameView = logSig.split('|', 2).join('|') === sig.split('|', 2).join('|');
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  logSig = sig;
  el.replaceChildren(...(shown.length ? shown.map(logItem)
    : [Object.assign(document.createElement('li'), { className: 'idle', textContent: t(logFilter === 'all' ? 'AgentOffice.Log.Empty' : 'AgentOffice.Log.NoMatch') })]));
  if (!sameView || atBottom) el.scrollTop = el.scrollHeight;
}

function renderSchedDetail(agents, lounge, states) {
  $('d-avatar').src = spriteUrl(schedChar(), 'idle');
  setText($('d-name'), 'intake-scheduler');
  setText($('d-model'), '');
  setText($('d-state'), sched.label);
  $('d-state').className = `state-chip ${sched.tone}`;
  setText($('d-room'), t('AgentOffice.Room.Info'));
  setText($('s-status'), sched.label);
  setText($('s-interval'), sched.interval ? `${sched.interval}s` : '—');
  setText($('s-last'), sched.lastRun ? sched.lastRun.toLocaleString(i18nLocale(), { hour12: false }) : '—');
  const list = $('s-channels');
  const sig = JSON.stringify([sched.connected, sched.channels]);
  if (list.dataset.sig !== sig) {
    list.dataset.sig = sig;
    list.replaceChildren(...sched.channels.map(c => {
      const li = document.createElement('li');
      li.innerHTML = '<i class="dot"></i><span class="m-name"></span><span class="muted small"></span>';
      li.querySelector('.dot').className = `dot ${CHANNEL_TONE[c.status]}`;
      li.querySelector('.m-name').textContent = c.label;
      li.querySelector('.small').textContent = sched.connected
        ? `${channelText(c.status)}${c.newCount ? ` · ${t('AgentOffice.Info.NewCount', { n: c.newCount })}` : ''}` : t('AgentOffice.Info.NotConnected');
      return li;
    }));
  }
  setText($('s-note'), sched.connected ? '' : t('AgentOffice.Sched.NotConnectedNote'));
  renderLog(state.log.filter(e => e.agentId === SCHED_ID || e.who === 'intake-scheduler'));
  renderTimeline(null);
  $('move-card').hidden = true;
  renderRoomTab('info', null, agents, lounge, states);
}

function renderDetail(agents, lounge, states) {
  const isSched = selectedId === SCHED_ID;
  const a = isSched ? null : agents.find(x => x.id === selectedId);
  $('detail-empty').hidden = isSched || !!a;
  $('detail-body').hidden = !isSched && !a;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
  for (const tab of ['detail', 'log', 'timeline', 'room']) $(`tab-${tab}`).hidden = tab !== activeTab;
  if (!isSched && !a) return;

  // Pieces that only exist for Claude sessions are hidden for the scheduler and client-side demo characters.
  const isDemo = !!(a && a.demo);
  $('d-sched').hidden = !isSched;
  $('d-agent-cards').hidden = isSched;
  $('session-actions').hidden = isSched || isDemo;
  $('action-note').hidden = isSched || isDemo;
  $('log-form').hidden = isSched || isDemo;
  $('log-note').hidden = isSched || isDemo;
  $('log-more').parentElement.hidden = isSched || isDemo;
  $('rename-btn').hidden = !a || a.kind !== 'claude' || isDemo; // subagents cannot be renamed
  $('char-btn').hidden = !a || isDemo; // the intake-scheduler is always the robot; demo picks from the Demo bar
  if (renaming && (!a || renaming !== a.id)) renaming = null;
  $('rename-row').hidden = !renaming;
  if (!renaming) $('rename-note').hidden = true;
  if (isSched) return renderSchedDetail(agents, lounge, states);

  const st = states.get(a.id);
  $('d-avatar').src = spriteUrl(charOf(a), 'idle');
  $('d-name').textContent = a.name;
  $('d-model').textContent = (isOtherCli(a) ? `${a.provider}${a.model ? ` · ${a.model}` : ''}` : a.model || '')
    + (isRemote(a) ? `${a.model || isOtherCli(a) ? ' · ' : ''}${machineText(a)}` : '');
  $('d-state').textContent = st.label;
  $('d-state').className = `state-chip ${st.tone}`;
  $('d-room').textContent = roomLabel(a, agents, lounge.has(a.id));

  // Detail tab: the flag first, with the Notification text (page token) when there is one.
  $('d-attn-card').hidden = !a.attention;
  if (a.attention) {
    setText($('d-attn'), `${states.get(a.id).label} · ${fmtDur(Date.now() - a.attention.since)}`);
    loadAttentionMessage(a);
    const m = attnMessage && attnMessage.id === a.id && attnMessage.since === a.attention.since ? attnMessage.text : '';
    setText($('d-attn-msg'), m);
    $('d-attn-msg').hidden = !m;
  }
  const activity = keyedText(a, 'activity');
  $('d-task').textContent = a.description || activity || '—';
  $('d-activity').textContent = a.description && a.activity !== a.description ? activity : '';
  const max = state.contextWindow || 200000;
  if (a.context) {
    const windowSize = a.context > max ? 1000000 : max;
    $('d-ctx').textContent = `${fmtK(a.context)} / ${fmtK(windowSize)}`;
    $('d-ctx-bar').style.width = `${Math.min(100, (a.context / windowSize) * 100).toFixed(1)}%`;
  } else {
    $('d-ctx').textContent = '—';
    $('d-ctx-bar').style.width = '0';
  }
  const coord = a.kind === 'claude' ? a : agents.find(c => c.id === a.parent);
  const subs = coord ? agents.filter(s => s.parent === coord.id) : [];

  // Workflow runs of the coordinator (finished ones stay a short while, marked done).
  const runs = a.kind === 'claude' ? a.workflows || [] : [];
  $('d-wf-card').hidden = !runs.length;
  $('d-wf').replaceChildren(...runs.map(w => {
    const row = document.createElement('div');
    row.className = `wf-row${w.finished ? ' finished' : ''}`;
    row.innerHTML = '<div class="wf-head"><span class="wf-name"></span><span class="mono wf-pct"></span></div><div class="wf-track"><i></i></div><div class="mono wf-stats"></div>';
    row.querySelector('.wf-name').textContent = `${w.finished ? '✓' : '◌'} ${w.name}`;
    row.querySelector('.wf-pct').textContent = `${wfPct(w)}%`;
    row.querySelector('i').style.width = `${wfPct(w)}%`;
    row.querySelector('.wf-stats').textContent = wfStats(w);
    return row;
  }));

  renderTrackedTasks(a.kind === 'claude' ? a : null);

  // Cost is per session and shown on coordinators only (it already includes their subagents).
  const sc = a.kind === 'claude' && a.cost;
  const cs = state.cost || {};
  $('d-cost-card').hidden = a.kind !== 'claude' || isOtherCli(a);
  $('d-cost').textContent = sc ? fmtUsd(sc.usd) : cs.running ? t('AgentOffice.Cost.Computing') : '—';
  $('d-cost-note').textContent = cs.error ? keyedText(cs, 'error')
    : sc ? t('AgentOffice.Cost.SessionTokens', { tokens: fmtK(sc.tokens) })
    : cs.updatedAt ? t('AgentOffice.Cost.NoData') : '';
  const node = x => {
    const s = document.createElement('span');
    s.className = `node${x.id === a.id ? ' current' : ''}`;
    s.textContent = x.name;
    s.addEventListener('click', () => select(x.id));
    return s;
  };
  const tree = $('d-tree');
  tree.replaceChildren();
  if (coord) {
    tree.append(node(coord));
    const shown = a.kind === 'claude' ? subs : [a];
    if (shown.length) tree.append(Object.assign(document.createElement('span'), { className: 'arrow', textContent: '→' }));
    shown.forEach(s => tree.append(node(s)));
  } else tree.append(node(a));

  // Latest reply of the coordinator (a subagent shows its coordinator's).
  $('d-reply-card').hidden = !coord || isOtherCli(coord);
  if (coord) {
    setText($('d-reply'), coord.reply ? coord.reply.text : t('AgentOffice.Detail.NoReply'));
    $('d-reply').classList.toggle('muted', !coord.reply);
    $('d-reply-new').hidden = !isNewReply(coord);
  }

  // Log tab; its input sends to the coordinator with the same rules as the chat.
  const older = olderLog && olderLog.agentId === a.id ? olderLog : null;
  renderLog(logEntriesFor(a.id), older ? Infinity : 80); // after a "load more", every line in memory too
  $('log-more').disabled = !!(older && (older.loading || older.next === null));
  setText($('log-more-note'), !older ? '' : older.loading ? t('AgentOffice.Common.Loading')
    : older.error ? t('AgentOffice.Log.LoadMoreFailed', { error: older.error }) : older.next === null ? t('AgentOffice.Log.NoMore') : '');
  renderTimeline(isDemo ? null : a);
  const other = isOtherCli(coord);
  const block = sendBlocked(coord, agents) ? busyText() : null;
  $('log-form').hidden = other || isDemo;
  $('log-send').disabled = !coord || !!block || other || isDemo;
  setText($('log-note'), other ? t('AgentOffice.Log.OtherCli', { provider: coord.provider })
    : logNote && logNote.until > Date.now() ? logNote.text
    : !coord ? '' : block || (state.inboxEnabled ? sendHint(coord) : t('AgentOffice.Log.ResumeHint')));

  // Room tab: the room picked in the sidebar, else the selected agent's room
  renderRoomTab(focusRoom || (lounge.has(a.id) ? 'lounge' : a.room), a, agents, lounge, states);

  // Move form: coordinators only (subagents follow their coordinator).
  const mover = a.kind === 'claude' ? a : agents.find(c => c.id === a.parent);
  $('move-card').hidden = !mover;
  $('move-open').disabled = !mover;
  if (mover) {
    const sel = $('move-target');
    const keep = sel.dataset.for === mover.id ? sel.value : null;
    sel.dataset.for = mover.id;
    const options = [
      ...DEPT.map((_, k) => {
        const owner = ownerOf(agents, k);
        const seats = t('AgentOffice.RoomTab.Seats', { n: roomCount(agents, lounge, `dept${k}`), cap: DEPT_SEATS + 1 });
        return [`dept${k}`, `${deptLabel(agents, k)} ${seats}${owner && owner.id !== mover.id ? t('AgentOffice.RoomTab.Swap') : ''}`];
      }),
      ['hall', `${roomName('hall')} ${t('AgentOffice.RoomTab.Seats', { n: roomCount(agents, lounge, 'hall'), cap: HALL_SEATS })}`],
    ];
    const current = mover.dept !== null && mover.dept !== undefined ? `dept${mover.dept}` : 'hall';
    // Rebuild only when the list changed, so live updates don't close an open dropdown.
    const sig = JSON.stringify(options);
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.replaceChildren(...options.map(([value, label]) => Object.assign(document.createElement('option'), { value, textContent: label })));
      sel.value = keep || current;
    }
    if (!keep) sel.value = current;
    setText($('move-label'), t('AgentOffice.RoomTab.MoveNamed', { name: mover.name }));
    $('move-confirm').disabled = sel.value === current;
  }

  // Session actions act on the coordinator (a subagent's buttons act on its coordinator).
  const busy = mover && (mover.status === 'working' || agents.some(s => s.parent === mover.id && s.status === 'working'));
  $('stop-btn').disabled = !busy || !!mover.stopping;
  $('stop-btn').textContent = t(mover && mover.stopping ? 'AgentOffice.Actions.Stopping' : 'AgentOffice.Actions.Stop');
  $('kill-btn').disabled = !mover || !mover.pid;
  $('stop-btn').hidden = isOtherCli(mover);
  $('kill-btn').hidden = isOtherCli(mover) || isRemote(mover);
  $('action-note').textContent = !mover ? ''
    : isOtherCli(mover) ? t('AgentOffice.Actions.OtherCli', { provider: mover.provider })
    : isRemote(mover) ? (mover.stopping ? t('AgentOffice.Actions.StopSent') : t('AgentOffice.Actions.RemoteMachine', { machine: machineName(mover.machine) }))
    : mover.stopping ? t('AgentOffice.Actions.StopSent')
    : mover.pid ? t('AgentOffice.Actions.SessionPid', { name: mover.name, pid: mover.pid })
    : t('AgentOffice.Actions.PidUnknown');
}

// ---------- tasks that follow the selected session (GET /tasks/tracked, page token) ----------
// Never in the snapshot: read when the selection or the task board's rev changes.
const TASK_STATUS_KEY = { new: 'AgentOffice.Tasks.Status.New', assigned: 'AgentOffice.Tasks.Status.Assigned', running: 'AgentOffice.Tasks.Status.Running',
  done: 'AgentOffice.Tasks.Status.Done', failed: 'AgentOffice.Tasks.Status.Failed' };
let trackedTasks = null;   // { sig, tasks }
let trackedLoading = '';
function trackedCard() {
  let card = $('d-tracked-card');
  if (card) return card;
  card = document.createElement('div');
  card.className = 'card';
  card.id = 'd-tracked-card';
  card.hidden = true;
  const head = document.createElement('div');
  head.className = 'label';
  head.dataset.i18n = 'AgentOffice.Detail.TrackedTasks'; // follows a language change like the static labels
  head.textContent = t('AgentOffice.Detail.TrackedTasks');
  const list = document.createElement('div');
  list.id = 'd-tracked';
  card.append(head, list);
  $('d-wf-card').after(card);
  return card;
}

function renderTrackedTasks(c) {
  const card = trackedCard();
  if (!c) { card.hidden = true; return; }
  const sig = `${c.sessionKey}|${state.tasks ? state.tasks.rev : ''}`;
  if ((!trackedTasks || trackedTasks.sig !== sig) && trackedLoading !== sig) {
    trackedLoading = sig;
    getJson(`/tasks/tracked?sessionKey=${encodeURIComponent(c.sessionKey)}`)
      .then(r => { trackedTasks = { sig, tasks: Array.isArray(r.tasks) ? r.tasks : [] }; scheduleRender(); })
      .catch(() => { trackedTasks = { sig, tasks: [] }; })
      .finally(() => { if (trackedLoading === sig) trackedLoading = ''; });
  }
  const tasks = trackedTasks && trackedTasks.sig.startsWith(`${c.sessionKey}|`) ? trackedTasks.tasks : [];
  card.hidden = !tasks.length;
  const list = $('d-tracked');
  const rowsSig = JSON.stringify(tasks);
  if (list.dataset.sig === rowsSig) return;
  list.dataset.sig = rowsSig;
  list.replaceChildren(...tasks.map(x => {
    const row = document.createElement('a');
    row.className = 'row small';
    row.href = `/tasks.html?id=${encodeURIComponent(x.id)}`;
    const name = document.createElement('span');
    name.textContent = `${x.tracked ? '🔗 ' : ''}${x.externalId ? `${x.externalId} · ` : ''}${x.title}`;
    const st = document.createElement('span');
    st.className = 'mono muted';
    st.textContent = `${x.id} · ${TASK_STATUS_KEY[x.status] ? t(TASK_STATUS_KEY[x.status]) : x.status}`;
    row.append(name, st);
    return row;
  }));
}

// Leave the select once a room is picked, so live updates (paused while it has focus) resume.
$('move-target').addEventListener('change', e => { e.target.blur(); renderAll(); });
$('move-open').addEventListener('click', () => { activeTab = 'room'; focusRoom = null; renderAll(); });
$('move-confirm').addEventListener('click', async () => {
  const sel = $('move-target');
  $('move-confirm').disabled = true;
  try {
    await postJson('/move', { id: sel.dataset.for, room: sel.value });
    $('move-note').textContent = t('AgentOffice.RoomTab.Moved');
  } catch (e) {
    $('move-note').textContent = t('AgentOffice.RoomTab.MoveFailed', { error: e.message });
  }
});
function selectedCoordinator() {
  const agents = state.agents || [];
  const a = agents.find(x => x.id === selectedId);
  return a && (a.kind === 'claude' ? a : agents.find(c => c.id === a.parent));
}
$('stop-btn').addEventListener('click', async () => {
  const c = selectedCoordinator();
  if (!c || isOtherCli(c)) return;
  $('stop-btn').disabled = true;
  try { await postJson('/session/stop', { id: c.id }); }
  catch (e) { $('action-note').textContent = t('AgentOffice.Actions.StopFailed', { error: e.message }); }
});
$('kill-btn').addEventListener('click', async () => {
  const c = selectedCoordinator();
  if (!c || isOtherCli(c) || isRemote(c) || !confirm(t('AgentOffice.Actions.KillConfirm', { name: c.name, pid: c.pid }))) return;
  $('kill-btn').disabled = true;
  $('kill-btn').textContent = t('AgentOffice.Actions.Killing'); // can take ~10 s on a busy machine
  try { await postJson('/session/kill', { id: c.id }); }
  catch (e) { $('action-note').textContent = t('AgentOffice.Actions.KillFailed', { error: e.message }); }
  finally { $('kill-btn').textContent = t('AgentOffice.Actions.Kill'); }
});

// New session dialog
function fillNewDialog() {
  // D:\Brainstorm is listed first and picked by default every time the dialog opens.
  const isHome = r => r.toLowerCase() === 'd:\\brainstorm';
  const roots = [...(state.roots || [])].sort((x, y) => isHome(y) - isHome(x));
  const dirSel = $('new-dir');
  dirSel.replaceChildren(...roots.map(r => Object.assign(document.createElement('option'), { value: r, textContent: r })));
  dirSel.value = roots.find(isHome) || roots[0] || '';
  loadLeftPage(0);
}

// Resumable sessions: those that left (GET /session/left, from the history, 20 a page), then on
// the first page the ones still here. Only local Claude sessions can be reopened; the others are
// listed but cannot be picked.
let leftItems = new Map(); // option value (session key) -> session
let leftPage = 0;
async function loadLeftPage(page) {
  const sel = $('new-resume');
  sel.replaceChildren(Object.assign(document.createElement('option'), { value: '', disabled: true, textContent: t('AgentOffice.Common.Loading') }));
  let r;
  try {
    r = await getJson(`/session/left?page=${page}`);
  } catch (err) {
    r = { page: 0, pages: 1, total: 0, items: [] };
    $('new-note').textContent = t('AgentOffice.NewSession.LeftLoadFailed', { error: err.message });
  }
  leftPage = r.page;
  const live = r.page === 0 ? (state.agents || []).filter(a => a.kind === 'claude' && !isOtherCli(a) && !isRemote(a) && a.sessionId && a.cwd)
    .map(a => ({ sessionKey: a.sessionKey, sessionId: a.sessionId, name: a.name, cwd: a.cwd, live: true, canReopen: true })) : [];
  const items = [...(Array.isArray(r.items) ? r.items : []), ...live];
  leftItems = new Map(items.map(x => [x.sessionKey, x]));
  sel.replaceChildren(...items.map(x => Object.assign(document.createElement('option'), {
    value: x.sessionKey, disabled: !x.canReopen,
    textContent: `${x.name} · ${x.cwd || '—'}${x.live ? t('AgentOffice.NewSession.LiveSuffix') : ''}`
      + (x.canReopen ? '' : t('AgentOffice.NewSession.NotReopenable', { provider: x.provider, machine: x.machine })),
  })));
  const first = items.find(x => x.canReopen);
  sel.value = first ? first.sessionKey : '';
  setText($('left-page'), t('AgentOffice.NewSession.Page', { page: r.page + 1, pages: r.pages }));
  $('left-prev').disabled = r.page <= 0;
  $('left-next').disabled = r.page + 1 >= r.pages;
  $('new-mode').querySelector('option[value="resume"]').disabled = !r.total && !live.length;
}
$('left-prev').addEventListener('click', () => loadLeftPage(Math.max(0, leftPage - 1)));
$('left-next').addEventListener('click', () => loadLeftPage(leftPage + 1));
function syncNewMode() {
  const resume = $('new-mode').value === 'resume';
  $('new-dir-wrap').hidden = resume;
  $('new-resume-wrap').hidden = !resume;
}
$('new-mode').addEventListener('change', syncNewMode);
$('new-open').addEventListener('click', () => {
  fillNewDialog();
  syncNewMode();
  $('new-note').textContent = t('AgentOffice.NewSession.Note');
  $('new-dialog').showModal();
});
$('new-form').addEventListener('submit', async e => {
  if (e.submitter && e.submitter.value === 'cancel') return; // closes the dialog
  e.preventDefault();
  const resume = $('new-mode').value === 'resume';
  const body = { prompt: $('new-prompt').value.trim() };
  const picked = leftItems.get($('new-resume').value);
  if (resume && !(picked && picked.canReopen)) return;
  if (resume) body.resume = picked.sessionId; else body.dir = $('new-dir').value;
  $('new-submit').disabled = true;
  try {
    const r = await postJson('/session/new', body);
    $('new-prompt').value = '';
    $('new-dialog').close();
    $('action-note').textContent = t('AgentOffice.NewSession.Opened', { dir: r.dir });
  } catch (err) {
    $('new-note').textContent = t('AgentOffice.NewSession.OpenFailed', { error: err.message });
  } finally {
    $('new-submit').disabled = false;
  }
});

$('cost-refresh').addEventListener('click', async () => {
  $('cost-refresh').classList.add('spin');
  try { await postJson('/cost/refresh'); } catch { $('cost-refresh').classList.remove('spin'); }
});

function logItem(e) {
  const li = document.createElement('li');
  const kind = logKind(e);
  li.className = `${e.status || ''} ${kind}`;
  const time = document.createElement('time');
  time.textContent = `[${new Date(e.t).toLocaleTimeString(i18nLocale(), { hour12: false })}]`;
  const mark = Object.assign(document.createElement('b'), { className: 'mark', textContent: kind === 'shell' ? '$' : '›' });
  li.append(time, ' ', mark, document.createTextNode(` ${keyedText(e)}`));
  return li;
}

// ---------- session rename ----------
$('rename-btn').addEventListener('click', () => {
  const a = (state.agents || []).find(x => x.id === selectedId);
  if (!a || a.kind !== 'claude') return;
  renaming = a.id;
  $('rename-input').value = a.name;
  $('rename-note').hidden = true;
  renderAll();
  $('rename-input').focus();
  $('rename-input').select();
});
$('rename-cancel').addEventListener('click', () => { renaming = null; renderAll(); });
$('rename-input').addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); renaming = null; renderAll(); } });
$('rename-row').addEventListener('submit', async e => {
  e.preventDefault();
  const id = renaming;
  if (!id) return;
  $('rename-save').disabled = true;
  try {
    await postJson('/session/rename', { id, name: $('rename-input').value });
    if (renaming === id) renaming = null;
    renderAll();
  } catch (err) {
    $('rename-note').hidden = false;
    $('rename-note').textContent = t('AgentOffice.Detail.RenameFailed', { error: err.message });
  } finally {
    $('rename-save').disabled = false;
  }
});

// ---------- character picker ----------
// Same rules as the server (lib/session-key.js, lib/appearance.js providerOf).
const providerOfAgent = a => a.provider || (a.type === 'workflow-subagent' ? 'workflow' : a.external ? a.type : 'claude');
function sessionKeyOf(a) {
  const provider = a.provider || 'claude', machine = a.machine || 'local';
  return provider === 'claude' && machine === 'local' ? `claude:${a.sessionId}` : `${provider}@${machine}:${a.sessionId}`;
}
// Where a pick applies: a coordinator's own session (agy opened in its own terminal included), every
// call of a Gemini/agy/Codex CLI, or every subagent of a type.
function charScopes(a) {
  if (a.kind === 'claude') return [{ scope: 'session', key: sessionKeyOf(a), label: t('AgentOffice.Appearance.ForSession') }];
  const provider = providerOfAgent(a);
  if (['gemini', 'agy', 'codex'].includes(provider)) {
    return [{ scope: 'provider', key: provider, label: t('AgentOffice.Appearance.ForProvider', { provider }) }];
  }
  return [{ scope: 'type', key: a.type, label: t('AgentOffice.Appearance.ForType', { type: a.type }) }];
}
let charPick = null; // open picker: { id, scope, key, chars: saved character config or null }
const SCOPE_MAP = { session: 'bySession', type: 'byType', provider: 'byProvider' };
const packLabel = e => (typeof e.name === 'string' && e.name ? e.name : e.id);
function renderCharDialog() {
  if (!charPick) return;
  const a = (state.agents || []).find(x => x.id === charPick.id);
  if (!a) { closeCharDialog(); return; }
  setText($('char-who'), a.name);
  const scopes = charScopes(a);
  $('char-scopes').replaceChildren(...scopes.map(s => {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'char-scope', checked: s.scope === charPick.scope });
    input.addEventListener('change', () => { charPick.scope = s.scope; charPick.key = s.key; renderCharDialog(); });
    label.append(input, document.createTextNode(` ${s.label}`));
    return label;
  }));
  const current = charOf(a);
  const map = charPick.chars && charPick.chars[SCOPE_MAP[charPick.scope]];
  const picked = map && Object.hasOwn(map, charPick.key) ? map[charPick.key] : null;
  $('char-clear').disabled = !picked;
  if (!charPacks) { $('char-grid').replaceChildren(); setText($('char-note'), t('AgentOffice.Appearance.Loading')); return; }
  const usable = Object.values(charPacks).filter(e => e.valid && e.urls && e.urls.idle);
  $('char-grid').replaceChildren(...usable.map(e => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `char-opt${e.id === current ? ' current' : ''}${e.id === picked ? ' picked' : ''}`;
    b.setAttribute('role', 'listitem');
    b.title = e.license ? `${packLabel(e)} · ${e.license}` : packLabel(e);
    const img = Object.assign(document.createElement('img'), { alt: '', src: spriteUrl(e.id, 'idle') });
    const name = document.createElement('span');
    name.textContent = packLabel(e);
    b.append(img, name);
    b.addEventListener('click', () => applyCharacter(e.id));
    return b;
  }));
}
async function applyCharacter(pack) {
  if (!charPick) return;
  const { scope, key } = charPick;
  setText($('char-note'), t('AgentOffice.Appearance.Saving'));
  try {
    await postJson('/appearance/character', { scope, key, pack });
    closeCharDialog(); // the broadcast that follows the action redraws the map
  } catch (err) {
    setText($('char-note'), t('AgentOffice.Appearance.Failed', { error: err.message }));
  }
}
function closeCharDialog() {
  charPick = null;
  if ($('char-dialog').open) $('char-dialog').close();
}
$('char-btn').addEventListener('click', async () => {
  const a = (state.agents || []).find(x => x.id === selectedId);
  if (!a) return;
  const [first] = charScopes(a);
  charPick = { id: a.id, scope: first.scope, key: first.key, chars: null };
  setText($('char-note'), '');
  renderCharDialog();
  if (!$('char-dialog').open) $('char-dialog').showModal();
  const pick = charPick;
  try {
    const [cfg] = await Promise.all([getJson('/appearance/config'), charPacks ? null : loadPacks(packsRev)]);
    if (charPick !== pick) return;
    pick.chars = (cfg.config && cfg.config.characters) || {};
    setText($('char-note'), '');
  } catch (err) {
    if (charPick === pick) setText($('char-note'), t('AgentOffice.Appearance.Failed', { error: err.message }));
  }
  renderCharDialog();
});
$('char-clear').addEventListener('click', () => applyCharacter(null));
$('char-close').addEventListener('click', closeCharDialog);
$('char-dialog').addEventListener('close', () => { charPick = null; });

// ---------- Log tab ----------
// Older lines of one agent read from the history ("load more"), merged with the live ones.
let olderLog = null; // { agentId, items, next (cursor; null: nothing older), loading, error }
function logEntriesFor(agentId) {
  const live = state.log.filter(e => e.agentId === agentId);
  if (!olderLog || olderLog.agentId !== agentId) return live;
  const seen = new Set(live.map(e => e.id));
  return [...live, ...olderLog.items.filter(e => !seen.has(e.id))].sort((x, y) => (y.t - x.t) || (y.id - x.id));
}
$('log-more').addEventListener('click', async () => {
  const agentId = selectedId;
  if (!agentId || agentId === SCHED_ID) return;
  if (!olderLog || olderLog.agentId !== agentId) olderLog = { agentId, items: [], next: undefined, loading: false, error: null };
  const cur = olderLog;
  if (cur.loading || cur.next === null) return;
  // First time: older than the oldest line shown.
  const shown = logEntriesFor(agentId);
  const oldest = shown[shown.length - 1];
  const before = cur.next || (oldest ? `${oldest.t}-${oldest.id}` : '');
  cur.loading = true;
  renderAll();
  try {
    const r = await getJson(`/log/history?agent=${encodeURIComponent(agentId)}${before ? `&before=${encodeURIComponent(before)}` : ''}`);
    cur.items.push(...(Array.isArray(r.items) ? r.items : []));
    cur.next = r.next || null;
    cur.error = null;
  } catch (err) {
    cur.error = err.message;
  } finally {
    cur.loading = false;
    renderAll();
  }
});

// ---------- Timeline tab: milestones of the selected agent's session (GET /session/timeline) ----------
const TL_KIND_KEY = {
  prompt: 'AgentOffice.Timeline.Kind.Prompt', delegate: 'AgentOffice.Timeline.Kind.Delegate',
  external: 'AgentOffice.Timeline.Kind.External', attention: 'AgentOffice.Timeline.Kind.Attention',
  error: 'AgentOffice.Timeline.Kind.Error', done: 'AgentOffice.Timeline.Kind.Done',
  tool: 'AgentOffice.Timeline.Kind.Tool', session: 'AgentOffice.Timeline.Kind.Session',
};
let tlKinds = 'prompt,delegate,external,attention,error,done'; // the filter pill's data-kinds ('' = all)
let tl = null; // { key, kinds, items, next, olderLoaded, head, loading, error, enabled }
let tlSig = '';
const byNewest = (x, y) => (y.t - x.t) || ((y.id || 0) - (x.id || 0));
function mergeById(a, b) {
  const seen = new Set(a.map(e => e.id));
  return [...a, ...b.filter(e => !seen.has(e.id))].sort(byNewest);
}

async function loadTimeline(older) {
  const cur = tl;
  if (!cur || cur.loading) return;
  cur.loading = true;
  const q = new URLSearchParams({ id: cur.key, kinds: cur.kinds });
  if (older && cur.next) q.set('before', cur.next);
  try {
    const r = await getJson(`/session/timeline?${q}`);
    if (tl !== cur) return;
    const items = Array.isArray(r.items) ? r.items : [];
    cur.items = older ? mergeById(cur.items, items) : mergeById(items, cur.items);
    // A reload of the newest page keeps the cursor of the older pages already read.
    if (older || !cur.olderLoaded) cur.next = r.next || null;
    if (older) cur.olderLoaded = true;
    cur.enabled = r.enabled !== false;
    cur.error = null;
  } catch (err) {
    if (tl === cur) cur.error = err.message;
  } finally {
    cur.loading = false;
    if (tl === cur) scheduleRender();
  }
}

// a: the selected agent (its whole session is shown), or null for the scheduler.
function renderTimeline(a) {
  document.querySelectorAll('#tl-filter button').forEach(b => b.classList.toggle('active', b.dataset.kinds === tlKinds));
  if (activeTab !== 'timeline') return;
  const key = a && a.sessionKey;
  const list = $('tl-list');
  if (!key) {
    tl = null;
    tlSig = '';
    list.replaceChildren();
    $('tl-more').hidden = true;
    setText($('tl-note'), t('AgentOffice.Timeline.Empty'));
    return;
  }
  if (!tl || tl.key !== key || tl.kinds !== tlKinds) {
    tl = { key, kinds: tlKinds, items: [], next: null, olderLoaded: false, head: null, loading: false, error: null, enabled: true };
  }
  // A new log line of this session reloads the newest page.
  const head = (state.log || []).find(e => e.agentId === key || String(e.agentId).startsWith(`sub:${key}:`));
  const headId = head ? head.id : 0;
  if (tl.head !== headId && !tl.loading) { tl.head = headId; loadTimeline(false); }
  $('tl-more').hidden = !tl.next;
  $('tl-more').disabled = tl.loading;
  setText($('tl-note'), tl.loading && !tl.items.length ? t('AgentOffice.Common.Loading')
    : tl.error ? t('AgentOffice.Timeline.LoadFailed', { error: tl.error })
    : !tl.items.length ? t('AgentOffice.Timeline.Empty')
    : tl.next ? '' : t(tl.enabled ? 'AgentOffice.Timeline.End' : 'AgentOffice.Timeline.Off'));
  const sig = `${key}|${tl.kinds}|${i18nLocale()}|${tl.items.map(e => e.id).join(',')}`;
  if (sig === tlSig) return;
  tlSig = sig;
  const when = ms => new Date(ms).toLocaleString(i18nLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  list.replaceChildren(...tl.items.map(e => {
    const li = document.createElement('li');
    li.className = `k-${TL_KIND_KEY[e.kind] ? e.kind : 'session'}`;
    const time = Object.assign(document.createElement('time'), { textContent: when(e.t) });
    const kind = Object.assign(document.createElement('span'), { className: 'tl-kind', textContent: t(TL_KIND_KEY[e.kind] || TL_KIND_KEY.session) });
    const text = Object.assign(document.createElement('span'), { className: 'tl-text' });
    text.append(Object.assign(document.createElement('span'), { className: 'tl-who', textContent: `${e.who || ''} · ` }), keyedText(e));
    li.append(time, kind, text);
    return li;
  }));
}
$('tl-filter').addEventListener('click', e => {
  const b = e.target.closest('button[data-kinds]');
  if (!b) return;
  tlKinds = b.dataset.kinds;
  renderAll();
});
$('tl-more').addEventListener('click', () => loadTimeline(true));

$('log-filter').addEventListener('click', e => {
  const b = e.target.closest('button[data-filter]');
  if (!b) return;
  logFilter = b.dataset.filter;
  renderAll();
});
$('log-form').addEventListener('submit', async e => {
  e.preventDefault();
  const c = selectedCoordinator();
  const text = $('log-input').value.trim();
  if (!c || isOtherCli(c) || !text) return;
  $('log-send').disabled = true;
  try {
    const r = await postJson('/session/message', { id: c.id, text });
    $('log-input').value = '';
    logNote = { text: sentNote(r), until: Date.now() + 15000 };
  } catch (err) {
    logNote = { text: t('AgentOffice.Send.Failed', { error: err.message }), until: Date.now() + 15000 };
  }
  renderAll();
});

// ---------- chat with a coordinator (live in the office or recently closed) ----------
$('chat-open').addEventListener('click', () => { const c = selectedCoordinator(); if (c) openChat(c.id); });

// idOrKey: an agent id (a subagent opens its coordinator) or a session key. left: the session from
// the "sessions that left" list, when it is not in the office.
function openChat(idOrKey, left = null) {
  const agents = state.agents || [];
  const a = agents.find(x => x.id === idOrKey);
  const c = a ? (a.kind === 'claude' ? a : agents.find(x => x.id === a.parent))
    : agents.find(x => x.kind === 'claude' && x.sessionKey === idOrKey);
  if (isOtherCli(c)) return;
  const sessionKey = c ? c.sessionKey : idOrKey;
  if (!sessionKey) return;
  chat = { sessionKey, sessionId: c ? c.sessionId : left && left.sessionId, left: c ? null : left,
    replyT: c && c.reply ? c.reply.t : 0, hadNew: isNewReply(c), messages: [], sent: [], inbox: [], loading: true, error: null, note: null };
  markChatSeen(sessionKey);
  $('chat-input').value = '';
  renderChat();
  renderChatMessages();
  if (!$('chat-dialog').open) $('chat-dialog').showModal();
  $('chat-input').focus();
  loadChat();
  scheduleRender(); // clears the "Có tin mới" badge
}

async function loadChat() {
  const sid = chat && chat.sessionKey;
  if (!sid) return;
  try {
    const r = await getJson(`/session/messages?id=${encodeURIComponent(sid)}`);
    if (!chat || chat.sessionKey !== sid) return;
    chat.messages = Array.isArray(r.messages) ? r.messages : [];
    chat.error = null;
    // Messages sent from here show until the transcript has them.
    const last = chat.messages.length ? chat.messages[chat.messages.length - 1].t || 0 : 0;
    chat.sent = chat.sent.filter(m => m.t > last);
  } catch (err) {
    if (chat && chat.sessionKey === sid) chat.error = err.message;
  } finally {
    if (chat && chat.sessionKey === sid) { chat.loading = false; renderChatMessages(); }
  }
  loadInbox();
}

// Messages sent to the open session and where each one is. Polled while one is still on its way.
// A message this page sent that the server no longer knows was lost when the server restarted.
let inboxTimer = null;
async function loadInbox() {
  clearTimeout(inboxTimer);
  const sid = chat && chat.sessionKey;
  if (!sid || !state.inboxEnabled) return;
  try {
    const r = await getJson(`/session/inbox?id=${encodeURIComponent(sid)}`);
    if (!chat || chat.sessionKey !== sid) return;
    const list = Array.isArray(r.messages) ? r.messages : [];
    const known = new Set(list.map(m => m.id));
    // Gone from the server before reaching an end: the server restarted (the inbox is RAM only).
    const lost = chat.inbox.filter(m => !known.has(m.id) && (m.status === 'lost' || !INBOX_FINAL.has(m.status)))
      .map(m => ({ ...m, status: 'lost' }));
    chat.inbox = [...list, ...lost].sort((a, b) => a.t - b.t);
    renderChatMessages();
  } catch { /* the chat history error line already tells */ }
  if (chat && chat.sessionKey === sid && chat.inbox.some(m => !INBOX_FINAL.has(m.status))) {
    inboxTimer = setTimeout(loadInbox, 3000);
  }
}

function chatSessionInfo() {
  const agents = state.agents || [];
  const live = agents.find(a => a.kind === 'claude' && a.sessionKey === chat.sessionKey) || null;
  const recent = live ? null : (state.recentSessions || []).find(r => r.sessionKey === chat.sessionKey) || chat.left || null;
  return { live, recent, agents };
}

// Header, status line and whether Gửi is allowed; called on every render while the dialog is open.
function renderChat() {
  if (!chat) return;
  const { live, recent, agents } = chatSessionInfo();
  const name = live ? live.name : recent ? recent.name : t('AgentOffice.Chat.SessionFallback');
  $('chat-avatar').src = spriteUrl(charOf(live || { kind: 'claude', sessionId: chat.sessionId || chat.sessionKey }), 'talk');
  setText($('chat-title'), live
    ? t('AgentOffice.Chat.TitleLive', { name, where: live.dept !== null && live.dept !== undefined ? deptName(live.dept) : roomName('hall') })
    : t('AgentOffice.Chat.TitleLeft', { name }));
  const sub = $('chat-sub');
  if (live) {
    const st = stateOf(live, false);
    setText(sub, t('AgentOffice.Chat.Online', { state: st.label }) + (chat.hadNew ? t('AgentOffice.Chat.NewReplySuffix') : ''));
    sub.className = `mono tone-${st.tone}`;
  } else {
    setText(sub, t(recent ? 'AgentOffice.Chat.Closed' : 'AgentOffice.Chat.NoInfo'));
    sub.className = 'mono tone-gray';
  }
  const block = sendBlocked(live, agents) ? busyText() : !live && !recent ? t('AgentOffice.Chat.NoSession') : null;
  $('chat-send').disabled = !!block || chat.sending;
  setText($('chat-note'), chat.note || block || sendHint(live));
  // The number of waiting messages changed (sent from the Log tab, handed over, gone): reload them.
  const waiting = live ? live.inboxCount || 0 : 0;
  if (waiting !== chat.inboxCount) {
    chat.inboxCount = waiting;
    if (!chat.loading) loadInbox();
  }
  // A new reply arrived while the dialog is open: reload the conversation.
  const replyT = live && live.reply ? live.reply.t : 0;
  if (replyT && replyT !== chat.replyT && !chat.loading) {
    chat.replyT = replyT;
    markChatSeen(chat.sessionKey);
    loadChat();
  }
}

function renderChatMessages() {
  if (!chat) return;
  const { live, recent } = chatSessionInfo();
  const name = live ? live.name : recent ? recent.name : t('AgentOffice.Chat.Coordinator');
  const box = $('chat-messages');
  // A message from the inbox also shows up in the transcript once Claude Code writes it there
  // (socket delivery): the inbox row, with its status, is the one kept.
  const inboxIds = new Set(chat.inbox.map(m => m.id));
  const fromInbox = m => m.role === 'user' && /AgentOffice[^#]{0,40}\(#([a-f0-9]{8})\)/.test(m.text)
    && inboxIds.has(m.text.match(/AgentOffice[^#]{0,40}\(#([a-f0-9]{8})\)/)[1]);
  const inboxRows = chat.inbox.map(m => ({ role: 'user', text: m.text, t: m.t, inbox: m }));
  const all = [...chat.messages.filter(m => !fromInbox(m)), ...inboxRows, ...chat.sent].sort((a, b) => (a.t || 0) - (b.t || 0));
  const row = m => {
    const wrap = document.createElement('div');
    const waiting = m.pending || (m.inbox && !INBOX_FINAL.has(m.inbox.status));
    wrap.className = `msg ${m.role === 'user' ? 'me' : 'them'}${waiting ? ' pending' : ''}`;
    const body = Object.assign(document.createElement('div'), { className: 'msg-body', textContent: m.text });
    const meta = Object.assign(document.createElement('span'), { className: 'msg-meta mono' });
    const status = m.inbox ? ` · #${m.inbox.id} · ${t(INBOX_STATUS[m.inbox.status], null, m.inbox.status)}`
      + (m.inbox.status === 'queued' && live && live.status !== 'working' && !live.inboxSocket ? t('AgentOffice.Chat.IdleWait') : '')
      : m.pending ? t('AgentOffice.Chat.PendingOpen') : '';
    meta.textContent = `${m.role === 'user' ? t('AgentOffice.Chat.You') : name}${m.t ? ` · ${hhmm(m.t)}` : ''}${status}`;
    wrap.append(body, meta);
    if (m.inbox && m.inbox.status === 'resume' && !isRemoteKey(chat.sessionKey)) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn link-btn', textContent: t('AgentOffice.Chat.Reopen') });
      b.title = t('AgentOffice.Chat.ReopenTitle');
      b.addEventListener('click', () => reopenWith(m.inbox.id));
      wrap.append(b);
    }
    return wrap;
  };
  const note = text => Object.assign(document.createElement('div'), { className: 'muted small center-text', textContent: text });
  box.replaceChildren(...(chat.loading && !all.length ? [note(t('AgentOffice.Common.Loading'))]
    : chat.error ? [note(t('AgentOffice.Chat.LoadFailed', { error: chat.error })), ...all.map(row)]
    : all.length ? all.map(row) : [note(t('AgentOffice.Chat.Empty'))]));
  box.scrollTop = box.scrollHeight;
}

// A message the server marked "resume" (session closed or silent): reopen the session with it.
async function reopenWith(inboxId) {
  if (!chat) return;
  const sid = chat.sessionKey;
  try {
    await postJson('/session/message', { id: sid, reopen: inboxId });
    if (chat && chat.sessionKey === sid) chat.note = t('AgentOffice.Send.Reopened');
  } catch (err) {
    if (chat && chat.sessionKey === sid) chat.note = t('AgentOffice.Chat.ReopenFailed', { error: err.message });
  }
  if (chat && chat.sessionKey === sid) { renderChat(); loadInbox(); }
}

function closeChat() { if ($('chat-dialog').open) $('chat-dialog').close(); }
$('chat-dialog').addEventListener('close', () => { chat = null; clearTimeout(inboxTimer); });
$('chat-close').addEventListener('click', closeChat);
$('chat-dialog').addEventListener('click', e => { if (e.target === $('chat-dialog')) closeChat(); }); // backdrop
document.querySelectorAll('.chat-quick button[data-quick]').forEach(b => b.addEventListener('click', () => {
  $('chat-input').value = b.dataset.quick;
  $('chat-input').focus();
}));
$('chat-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!chat) return;
  const text = $('chat-input').value.trim();
  if (!text) return;
  const sid = chat.sessionKey;
  chat.sending = true;
  chat.note = null;
  renderChat();
  try {
    const r = await postJson('/session/message', { id: sid, text });
    if (!chat || chat.sessionKey !== sid) return;
    if (r.queued) chat.inbox.push({ id: r.id, t: Date.now(), text, status: r.via === 'socket' ? 'issued' : 'queued', via: r.via });
    else chat.sent.push({ role: 'user', text, t: Date.now(), pending: true });
    chat.note = sentNote(r);
    $('chat-input').value = '';
    renderChatMessages();
    if (r.queued) loadInbox();
  } catch (err) {
    if (chat && chat.sessionKey === sid) chat.note = t('AgentOffice.Send.Failed', { error: err.message });
  } finally {
    if (chat && chat.sessionKey === sid) { chat.sending = false; renderChat(); }
  }
});
$('chat-input').addEventListener('input', () => { if (chat && chat.note) { chat.note = null; renderChat(); } });
$('new-chat').addEventListener('click', () => {
  const picked = leftItems.get($('new-resume').value);
  if (!picked || !picked.canReopen) return;
  $('new-dialog').close();
  openChat(picked.sessionKey, picked.live ? null : picked);
});

// ---------- search: sessions (index metadata) and chat text of every transcript ----------
// Results are text from transcripts: they only ever go through textContent and DOM-built <mark>.
const SEARCH_TAB_ID = window.crypto && crypto.randomUUID ? crypto.randomUUID() : `t${Date.now()}${Math.random().toString(36).slice(2)}`;
const SEARCH_TEXT_MIN = 2;
let searchTab = 'sessions';
let searchSeq = 0;
let searchTimer = null;

function openSearch(q) {
  $('search-q').value = q;
  if (!$('search-dialog').open) $('search-dialog').showModal();
  $('search-q').focus();
  runSearch();
}

async function runSearch() {
  clearTimeout(searchTimer);
  const q = $('search-q').value.trim();
  const tab = searchTab;
  const rid = String(++searchSeq);
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  for (const [name, id] of [['from', 'search-from'], ['to', 'search-to'], ['cwd', 'search-cwd']]) {
    const v = $(id).value.trim();
    if (v) params.set(name, v);
  }
  if (tab === 'text') {
    if (q.length < SEARCH_TEXT_MIN) {
      setText($('search-status'), t('AgentOffice.Search.MinChars', { n: SEARCH_TEXT_MIN }));
      $('search-results').replaceChildren();
      return;
    }
    params.set('tab', SEARCH_TAB_ID); // a newer request of this tab cancels the older one on the server
    params.set('requestId', rid);
  }
  setText($('search-status'), t('AgentOffice.Search.Searching'));
  try {
    const r = await getJson(`/search/${tab === 'text' ? 'text' : 'sessions'}?${params}`);
    if (rid !== String(searchSeq) || r.cancelled) return;
    renderSearch(tab, q, r);
  } catch (err) {
    if (rid === String(searchSeq)) setText($('search-status'), t('AgentOffice.Search.Failed', { error: err.message }));
  }
}

const searchDate = ms => (ms ? new Date(ms).toLocaleString(i18nLocale(), { dateStyle: 'short', timeStyle: 'short', hour12: false }) : '—');

function renderSearch(tab, q, r) {
  const results = Array.isArray(r.results) ? r.results : [];
  let rows;
  if (tab === 'text') {
    const sessions = r.sessions || {};
    rows = results.filter(h => sessions[h.sessionId]).map(h => {
      const s = sessions[h.sessionId];
      const who = h.role === 'user' ? t('AgentOffice.Chat.You') : t('AgentOffice.Chat.Coordinator');
      return searchRow(s, `${s.cwd || '—'} · ${searchDate(h.t)} · ${who}`, h.snippet, h.hit, h.cutStart, h.cutEnd);
    });
    setText($('search-status'), t('AgentOffice.Search.TextCount', { n: results.length, files: r.files || 0 })
      + (r.partial ? t('AgentOffice.Search.Partial') : ''));
  } else {
    rows = results.map(s => {
      const snippet = s.firstPrompt || s.title || '';
      const at = q ? snippet.toLowerCase().indexOf(q.toLowerCase()) : -1;
      return searchRow(s, `${s.cwd || '—'} · ${searchDate(s.lastAt)}`, snippet, at >= 0 ? [at, q.length] : null);
    });
    setText($('search-status'), t('AgentOffice.Search.SessionsCount', { n: results.length, total: r.total || 0 })
      + (r.indexing ? t('AgentOffice.Search.Indexing') : ''));
  }
  $('search-results').replaceChildren(...(rows.length ? rows
    : [Object.assign(document.createElement('div'), { className: 'muted small center-text', textContent: t('AgentOffice.Search.Empty') })]));
}

// One result: session name, folder and date, the snippet with the hit marked, and the buttons.
function searchRow(s, meta, snippet, hit, cutStart = false, cutEnd = false) {
  const row = Object.assign(document.createElement('div'), { className: 'search-row' });
  const head = Object.assign(document.createElement('div'), { className: 'search-head' });
  head.append(Object.assign(document.createElement('strong'), { textContent: s.name || s.sessionId }),
    Object.assign(document.createElement('span'), { className: 'mono', textContent: meta }));
  row.append(head);
  if (snippet) {
    const p = Object.assign(document.createElement('p'), { className: 'search-snippet' });
    const [at, len] = hit && hit[0] >= 0 && hit[0] + hit[1] <= snippet.length ? hit : [-1, 0];
    if (cutStart) p.append('…');
    if (at < 0) p.append(snippet);
    else p.append(snippet.slice(0, at), Object.assign(document.createElement('mark'), { textContent: snippet.slice(at, at + len) }), snippet.slice(at + len));
    if (cutEnd) p.append('…');
    row.append(p);
  }
  const actions = Object.assign(document.createElement('div'), { className: 'search-actions' });
  const chatBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: t('AgentOffice.Search.OpenChat') });
  chatBtn.disabled = !s.canChat;
  if (!s.canChat) chatBtn.title = t('AgentOffice.Search.NotAllowed');
  chatBtn.addEventListener('click', () => openChat(s.sessionKey, s.live ? null : { sessionKey: s.sessionKey, sessionId: s.sessionId, name: s.name, cwd: s.cwd }));
  const reopenBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: t('AgentOffice.Search.Reopen') });
  reopenBtn.disabled = !s.canReopen;
  if (!s.canReopen) reopenBtn.title = t(s.live ? 'AgentOffice.Search.ReopenLive' : s.maybeOpen ? 'AgentOffice.Search.MaybeOpen' : 'AgentOffice.Search.NotAllowed');
  reopenBtn.addEventListener('click', () => reopenFromSearch(s, reopenBtn));
  actions.append(chatBtn, reopenBtn);
  if (s.maybeOpen) actions.append(Object.assign(document.createElement('span'), { className: 'muted small', textContent: t('AgentOffice.Search.MaybeOpen') }));
  row.append(actions);
  return row;
}

async function reopenFromSearch(s, btn) {
  btn.disabled = true;
  try {
    const r = await postJson('/session/new', { resume: s.sessionId });
    setText($('search-status'), t('AgentOffice.Search.Reopened', { name: s.name, dir: r.dir }));
  } catch (err) {
    setText($('search-status'), t('AgentOffice.Search.ReopenFailed', { error: err.message }));
    btn.disabled = false;
  }
}

$('search-form').addEventListener('submit', e => { e.preventDefault(); openSearch($('search-input').value.trim()); });
$('search-filters').addEventListener('submit', e => { e.preventDefault(); runSearch(); });
$('search-filters').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 350); });
$('search-tabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (!b || b.dataset.tab === searchTab) return;
  searchTab = b.dataset.tab;
  for (const x of $('search-tabs').querySelectorAll('button[data-tab]')) {
    x.classList.toggle('active', x === b);
    x.setAttribute('aria-selected', String(x === b));
  }
  runSearch();
});
$('search-close').addEventListener('click', () => $('search-dialog').close());
$('search-dialog').addEventListener('click', e => { if (e.target === $('search-dialog')) $('search-dialog').close(); }); // backdrop
$('search-dialog').addEventListener('close', () => { clearTimeout(searchTimer); searchSeq++; });
// "/" jumps to the search box; Escape exits Hall zoom, unless typing or a dialog is open.
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  const el = document.activeElement;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape' && hallZoom) {
    e.preventDefault();
    setHallZoom(false);
    return;
  }
  if (e.key !== '/') return;
  e.preventDefault();
  $('search-input').focus();
  $('search-input').select();
});

// ---------- attention: Notification text, tab title, browser notifications ----------
let attnMessage = null; // { id, since, text } of the flag shown in the detail panel
let attnLoading = '';
function loadAttentionMessage(a) {
  const key = `${a.id}:${a.attention.since}`;
  if (attnLoading === key || (attnMessage && `${attnMessage.id}:${attnMessage.since}` === key)) return;
  attnLoading = key;
  getJson(`/session/attention?id=${encodeURIComponent(a.id)}`).then(r => {
    attnMessage = { id: a.id, since: a.attention.since, text: r.attention && r.attention.since === a.attention.since ? r.message || '' : '' };
    scheduleRender();
  }).catch(() => { attnMessage = { id: a.id, since: a.attention.since, text: '' }; })
    .finally(() => { if (attnLoading === key) attnLoading = ''; });
}

const BASE_TITLE = document.title;
const NOTIFY_KEY = 'office.notify';
const notifySupported = 'Notification' in window;
let notifyOn = false;
try { notifyOn = notifySupported && localStorage.getItem(NOTIFY_KEY) === 'on'; } catch { notifyOn = false; }
let attnPrev = null;                // signatures of the last snapshot (null: nothing seen yet)
const attnLastBySession = new Map();

function renderNotifyButton() {
  const b = $('notify-btn');
  const perm = notifySupported ? Notification.permission : 'unsupported';
  const on = notifyOn && perm === 'granted';
  setText(b, t(on ? 'AgentOffice.Notify.Disable' : 'AgentOffice.Notify.Enable'));
  b.classList.toggle('active', on);
  b.disabled = perm === 'unsupported' || perm === 'denied';
  b.title = t(perm === 'unsupported' ? 'AgentOffice.Notify.Unsupported' : perm === 'denied' ? 'AgentOffice.Notify.Blocked' : 'AgentOffice.Notify.Title');
}
$('notify-btn').addEventListener('click', async () => {
  if (!notifySupported) return;
  if (notifyOn && Notification.permission === 'granted') notifyOn = false;
  else notifyOn = (await Notification.requestPermission().catch(() => 'denied')) === 'granted';
  try { localStorage.setItem(NOTIFY_KEY, notifyOn ? 'on' : 'off'); } catch { /* storage disabled: this tab only */ }
  renderNotifyButton();
});

// Generic text only ("P2 · name is waiting for approval"): notifications also show on the lock
// screen and in the notification center, so no command or message goes in them.
const NOTIFY_TEXT = { permission: 'AgentOffice.Notify.Permission', question: 'AgentOffice.Notify.Question',
  error: 'AgentOffice.Notify.Error', done: 'AgentOffice.Notify.Done' };
function notifyAttention(agents, lounge) {
  const { notices, next } = attentionNotices(agents, attnPrev, attnLastBySession, Date.now());
  attnPrev = next;
  document.title = attentionTitle(attentionCount(agents), BASE_TITLE);
  if (!notifyOn || !notifySupported || Notification.permission !== 'granted') return;
  for (const n of notices) {
    const a = agents.find(x => x.id === n.id);
    const body = t(NOTIFY_TEXT[n.kind], { where: roomShort(a, lounge.has(a.id)), name: a.name });
    try {
      const note = new Notification('AgentOffice', { body, tag: n.tag });
      note.onclick = () => { window.focus(); select(n.id); note.close(); };
    } catch { /* a browser that only allows notifications from a service worker */ }
  }
}
// Waiting times on the cards and the "Đã duyệt?" label move on without new snapshots.
setInterval(() => { if (!document.hidden && (state.agents || []).some(a => a.attention)) scheduleRender(); }, 1000);

function renderAll() {
  const realAgents = state.agents || [];
  const agents = demoAgents.length ? [...realAgents, ...demoAgents] : realAgents;
  sched = schedInfo();
  const lounge = loungeSeats(agents);
  const states = new Map(agents.map(a => [a.id, stateOf(a, lounge.has(a.id))]));
  if (selectedId && selectedId !== SCHED_ID && !agents.some(a => a.id === selectedId)) selectedId = null;
  if (!selectedId && agents.length) selectedId = agents[0].id;
  notifyAttention(realAgents, lounge);
  renderNotifyButton();
  renderDemoBar();
  renderHeader(agents, states);
  renderSidebar(agents, lounge, states);
  renderMap(agents, lounge, states);
  renderDetail(agents, lounge, states);
  renderChat();
  if (charPick && !agents.some(a => a.id === charPick.id)) closeCharDialog(); // the agent left
}

// Live updates render at most every 300 ms, and not at all while a dropdown is open: changing
// the page under an open native <select> makes it slow to open or closes it.
let renderTimer = null, lastRender = 0;
const selectOpen = () => document.activeElement && document.activeElement.tagName === 'SELECT';
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    if (selectOpen()) return; // the blur/change handler below renders afterwards
    lastRender = Date.now();
    renderAll();
  }, Math.max(0, 300 - (Date.now() - lastRender)));
}
document.addEventListener('focusout', e => { if (e.target.tagName === 'SELECT') scheduleRender(); });

// =====================================================================
// Controls, fitting, live updates
// =====================================================================
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
  activeTab = b.dataset.tab;
  b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // the tab row may be scrolled sideways
  renderAll();
  if (activeTab === 'log') $('d-log').scrollTop = $('d-log').scrollHeight; // newest line in view
}));
// A mouse wheel scrolls a tab row that does not fit sideways.
document.querySelectorAll('.tabs').forEach(row => row.addEventListener('wheel', e => {
  if (row.scrollWidth <= row.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  row.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false }));
$('attn-filter').addEventListener('click', () => { filterKey = filterKey === 'attention' ? 'all' : 'attention'; renderAll(); });
$('machine-filter').addEventListener('change', e => { machineFilter = e.target.value; e.target.blur(); renderAll(); });
$('toggle-left').addEventListener('click', () => { $('layout').classList.toggle('no-left'); fit(); });
$('toggle-right').addEventListener('click', () => { $('layout').classList.toggle('no-right'); fit(); });

// ---------- Client-side Demo mode (spawn / remove test characters on the map) ----------
const DEMO_TOOLS = ['Bash', 'Grep', 'Edit', 'Read', 'WebSearch'];
function demoCharPool() {
  if (!charPacks || charPacksSet !== shownSet()) return [];
  return Object.keys(charPacks).filter(id => id !== 'robot' && charEntry(id)).sort();
}
function freeDemoSeat() {
  const used = new Set([...(state.agents || []), ...demoAgents].filter(a => a.room === 'hall').map(a => a.seat));
  for (let s = 0; s < HALL_SEATS; s++) if (!used.has(s)) return s;
  return demoAgents.length % HALL_SEATS;
}
function addDemoCharacters(count) {
  const picked = $('demo-char').value || '';
  const pool = demoCharPool();
  const room = Math.max(0, DEMO_MAX - demoAgents.length);
  const n = Math.min(count, room);
  if (!n) return;
  for (let i = 0; i < n; i++) {
    demoSeq++;
    const demoChar = picked || (pool.length ? pool[(demoSeq - 1) % pool.length] : null);
    const id = `demo-char-${demoSeq}`;
    const label = demoChar ? `${demoChar}#${demoSeq}` : `Demo#${demoSeq}`;
    const tool = DEMO_TOOLS[(demoSeq - 1) % DEMO_TOOLS.length];
    demoAgents.push({
      id, kind: 'subagent', demo: true, demoChar,
      sessionId: 'demo-sandbox', sessionKey: 'claude:demo-sandbox', parent: null,
      name: label, type: demoChar || 'demo', model: 'demo',
      room: 'hall', seat: freeDemoSeat(), hue: (demoSeq * 47) % 360,
      status: 'working', tool, activity: t('AgentOffice.Demo.Activity'),
      activityKey: 'AgentOffice.Demo.Activity', updatedAt: Date.now(),
    });
  }
  preloadWorn();
  renderAll();
}
function removeDemoCharacters(count) {
  if (!demoAgents.length) return;
  if (count >= demoAgents.length) demoAgents.length = 0;
  else demoAgents.splice(demoAgents.length - count, count);
  renderAll();
}
function setDemoMode(on) {
  demoMode = !!on;
  if (!demoMode) {
    demoAction = '';
    $('demo-mode').value = '';
  }
  $('demo-toggle').classList.toggle('active', demoMode);
  $('demo-toggle').setAttribute('aria-pressed', String(demoMode));
  $('demo-bar').hidden = !demoMode;
  renderDemoBar();
  fit();
  renderAll();
}
function renderDemoBar() {
  const bar = $('demo-bar');
  if (!bar) return;
  const n = demoAgents.length;
  setText($('demo-count'), t('AgentOffice.Demo.Count', { n }));
  $('demo-toggle').classList.toggle('active', demoMode || n > 0);
  $('demo-add-1').disabled = n >= DEMO_MAX;
  $('demo-add-5').disabled = n >= DEMO_MAX;
  $('demo-add-10').disabled = n >= DEMO_MAX;
  $('demo-remove-1').disabled = n === 0;
  $('demo-clear').disabled = n === 0;
  const sel = $('demo-char');
  const pool = demoCharPool();
  const options = [['', t('AgentOffice.Demo.RandomChar')], ...pool.map(id => {
    const sk = skillNameOf(id);
    return [id, sk ? `${id} — ${sk}` : id];
  })];
  const sig = JSON.stringify(options);
  if (sel.dataset.sig !== sig) {
    const prev = sel.value;
    sel.dataset.sig = sig;
    sel.replaceChildren(...options.map(([value, label]) => Object.assign(document.createElement('option'), { value, textContent: label })));
    sel.value = options.some(([v]) => v === prev) ? prev : '';
  }
}
$('demo-toggle').addEventListener('click', () => setDemoMode(!demoMode));
$('demo-close').addEventListener('click', () => setDemoMode(false));
$('demo-add-1').addEventListener('click', () => addDemoCharacters(1));
$('demo-add-5').addEventListener('click', () => addDemoCharacters(5));
$('demo-add-10').addEventListener('click', () => addDemoCharacters(10));
$('demo-remove-1').addEventListener('click', () => removeDemoCharacters(1));
$('demo-clear').addEventListener('click', () => removeDemoCharacters(Infinity));
$('demo-mode').addEventListener('change', e => { demoAction = e.target.value; e.target.blur(); renderAll(); });

// Sidebar widths: drag the edge handle, double-click it for the default. Kept per browser.
const SIDE_W = { left: { def: 216, min: 160, max: 480 }, right: { def: 296, min: 260, max: 760 } };
const CENTER_MIN = 320;
function setSideWidth(side, px, save) {
  const lim = SIDE_W[side];
  const other = side === 'left' ? 'right' : 'left';
  const otherW = parseFloat(getComputedStyle($('layout')).getPropertyValue(`--${other}-w`)) || SIDE_W[other].def;
  const room = $('layout').clientWidth - CENTER_MIN - otherW;
  const w = Math.round(Math.max(lim.min, Math.min(lim.max, room > lim.min ? room : lim.min, px)));
  $('layout').style.setProperty(`--${side}-w`, `${w}px`);
  if (save) { try { localStorage.setItem(`office.${side}W`, String(w)); } catch { /* storage off */ } }
  fit();
}
for (const side of ['left', 'right']) {
  const saved = Number(localStorage.getItem(`office.${side}W`));
  if (saved) $('layout').style.setProperty(`--${side}-w`, `${Math.max(SIDE_W[side].min, Math.min(SIDE_W[side].max, saved))}px`);
}
document.querySelectorAll('.resizer').forEach(h => {
  const side = h.dataset.side;
  h.addEventListener('pointerdown', e => {
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    h.classList.add('dragging');
    document.body.classList.add('resizing');
    const box = $('layout').getBoundingClientRect();
    const move = ev => setSideWidth(side, side === 'left' ? ev.clientX - box.left : box.right - ev.clientX, false);
    const up = ev => {
      move(ev);
      h.removeEventListener('pointermove', move);
      h.removeEventListener('pointerup', up);
      h.classList.remove('dragging');
      document.body.classList.remove('resizing');
      setSideWidth(side, parseFloat($('layout').style.getPropertyValue(`--${side}-w`)) || SIDE_W[side].def, true);
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
  });
  h.addEventListener('dblclick', () => {
    $('layout').style.removeProperty(`--${side}-w`);
    try { localStorage.removeItem(`office.${side}W`); } catch { /* storage off */ }
    fit();
  });
});

let zoomAnimTimer = null;
function syncHallZoomUi() {
  hallZoomMapBtn.hidden = hallZoom;
  $('hall-zoom-exit').hidden = !hallZoom;
  $('stage').classList.toggle('hall-zoomed', hallZoom);
}
function setHallZoom(on, save = true) {
  const next = !!on;
  if (next === hallZoom) return;
  hallZoom = next;
  if (save) { try { localStorage.setItem(HALL_ZOOM_KEY, hallZoom ? '1' : '0'); } catch { /* storage off */ } }
  clearTimeout(zoomAnimTimer);
  $('stage').classList.add('zooming');
  syncHallZoomUi();
  fit();
  zoomAnimTimer = setTimeout(() => $('stage').classList.remove('zooming'), 300);
  scheduleRender();
}
$('hall-zoom-exit').addEventListener('click', () => setHallZoom(false));

function fit() {
  const c = $('center');
  const stage = $('stage');
  const office = $('office');
  if (hallZoom) {
    const s = Math.max(0.5, Math.min(2.4, (c.clientWidth - 24) / HALL_VIEW.w, (c.clientHeight - 24) / HALL_VIEW.h));
    office.style.transform = `scale(${s}) translate(${-HALL_VIEW.x}px, ${-HALL_VIEW.y}px)`;
    stage.style.width = `${HALL_VIEW.w * s}px`;
    stage.style.height = `${HALL_VIEW.h * s}px`;
  } else {
    const s = Math.max(0.35, Math.min(1.2, (c.clientWidth - 24) / W, (c.clientHeight - 24) / H));
    office.style.transform = `scale(${s})`;
    stage.style.width = `${W * s}px`;
    stage.style.height = `${H * s}px`;
  }
}
window.addEventListener('resize', fit);
syncHallZoomUi();
fit();

// ?snapshot renders the state once without a live connection (for headless screenshots).
function connect() {
  const conn = $('conn');
  if (new URLSearchParams(location.search).has('snapshot')) {
    fetch('/state').then(r => r.json()).then(s => { state = s; takeAppearance(s); renderAll(); });
    return;
  }
  const es = new EventSource('/events');
  es.onopen = () => { conn.textContent = t('AgentOffice.Conn.Live'); conn.className = 'conn on'; connected = true; scheduleRender(); };
  es.onmessage = e => { state = JSON.parse(e.data); takeAppearance(state); scheduleRender(); };
  es.onerror = () => { conn.textContent = t('AgentOffice.Conn.Offline'); conn.className = 'conn off'; connected = false; scheduleRender(); };
}
connect();

// "Setup not finished" banner: only from the doctor report the server already has in memory
// (GET /setup/doctor?cached=1 runs no check), and only for a required check that fails.
getJson('/setup/doctor?cached=1').then(r => {
  const bad = r.report && r.report.checks.some(c => c.level === 'required' && c.status === 'fail' && !c.declined);
  $('setup-banner').hidden = !bad;
}, () => {});
