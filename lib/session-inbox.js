// Messages from the page to a Claude session that is still open, kept in RAM only (they are
// conversation content: never written to disk, never in the snapshot or logs).
//
// A message goes queued -> issued -> delivered:
// - hook channel: a PostToolUse/Stop hook takes the queued messages (issued, with the nonce of that
//   request), prints them for Claude Code and then acknowledges; only the ack makes them delivered.
//   No ack within ackMs puts them back in the queue; after maxIssues unacknowledged issues they
//   are failed. Delivery is at least once: every message carries its "#id", so Claude can tell a
//   repeat when an ack was lost after the message got through.
// - socket channel (Claude Code's own session inbox): written once, issued until the session's
//   transcript shows the "#id"; never sent again automatically.
// Other ends: expired (ttl), resume (the session is gone or silent: the page offers --resume),
// reopened (the page did reopen the session with the message).
'use strict';

const crypto = require('crypto');

const DEFAULTS = {
  max: 5,                 // messages per session not yet in a final state
  textMax: 4000,
  ttlMs: 30 * 60000,
  ackMs: 15000,
  maxIssues: 3,
  silentMs: 2 * 60000,    // a session with no known pid and no hook event this long: offer --resume
  keepMs: 30 * 60000,     // finished messages stay visible this long
};
const OPEN = new Set(['queued', 'issued']);

function createInbox(options = {}) {
  const o = { ...DEFAULTS, ...options };
  const now = o.now || Date.now;
  const boxes = new Map(); // sessionId -> [message]

  const box = sid => boxes.get(sid) || [];
  const open = sid => box(sid).filter(m => OPEN.has(m.status));

  // watchSilence: the session's claude process is not known to be alive; if no hook event comes
  // within silentMs, the message turns into "resume".
  function add(sessionId, text, { watchSilence = false } = {}) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Tin nhắn trống');
    if (text.length > o.textMax) throw new Error(`Tin nhắn dài quá ${o.textMax} ký tự`);
    if (open(sessionId).length >= o.max) throw new Error(`Hộp thư của phiên đã có ${o.max} tin chưa giao, đợi phiên nhận bớt`);
    const msg = { id: crypto.randomBytes(4).toString('hex'), t: now(), text, status: 'queued', via: null,
      issues: 0, issuedAt: null, nonce: null, watchSilence: !!watchSilence, doneAt: null };
    boxes.set(sessionId, [...box(sessionId), msg]);
    return { ...msg };
  }

  function finish(m, status) {
    m.status = status;
    m.doneAt = now();
  }

  // Takes queued messages for a hook answer (oldest first) while their wrapped text fits in
  // maxChars together. Returns the taken messages.
  function take(sessionId, nonce, wrap, maxChars) {
    const out = [];
    let used = 0;
    for (const m of box(sessionId)) {
      if (m.status !== 'queued') continue;
      const len = wrap(m).length + (out.length ? 2 : 0);
      if (used + len > maxChars) break;
      used += len;
      m.status = 'issued';
      m.via = 'hook';
      m.nonce = nonce;
      m.issuedAt = now();
      m.issues += 1;
      out.push(m);
    }
    return out.map(m => ({ ...m }));
  }

  // The message was written to the session's own inbox socket.
  function markSocket(sessionId, id) {
    const m = box(sessionId).find(x => x.id === id && x.status === 'queued');
    if (!m) return false;
    m.status = 'issued';
    m.via = 'socket';
    m.issuedAt = now();
    m.issues += 1;
    return true;
  }

  // A hook printed these messages (ids of the answer to the request with this nonce).
  function ack(sessionId, ids, nonce) {
    let n = 0;
    for (const m of box(sessionId)) {
      if (m.status === 'issued' && m.via === 'hook' && m.nonce === nonce && ids.includes(m.id)) { finish(m, 'delivered'); n++; }
    }
    return n;
  }

  // The conversation shows these ids (socket channel): the prompt of a turn the message opened, or
  // the transcript. ids: a Set.
  function seen(sessionId, ids) {
    let n = 0;
    for (const m of box(sessionId)) {
      if (m.status === 'issued' && m.via === 'socket' && ids.has(m.id)) { finish(m, 'delivered'); n++; }
    }
    return n;
  }

  // The session left the office: what was not handed over yet can only go by --resume.
  function sessionGone(sessionId) {
    let n = 0;
    for (const m of box(sessionId)) {
      if (m.status === 'queued' || (m.status === 'issued' && m.via === 'hook')) { finish(m, 'resume'); n++; }
    }
    return n;
  }

  function reopened(sessionId, id) {
    const m = box(sessionId).find(x => x.id === id && x.status === 'resume');
    if (!m) return null;
    finish(m, 'reopened');
    return { ...m };
  }

  // Timers: ack timeout, ttl, silent sessions, cleanup. lastSeenOf(sessionId) gives the time of the
  // session's last hook event, or null when the session is not in the office. Returns the ids of
  // the sessions whose messages changed state.
  function tick(lastSeenOf = () => 0) {
    const t = now();
    const changed = new Set();
    for (const [sid, list] of boxes) {
      const lastSeen = lastSeenOf(sid);
      for (const m of list) {
        if (OPEN.has(m.status) && t - m.t >= o.ttlMs) { finish(m, 'expired'); changed.add(sid); continue; }
        if (m.status === 'issued' && m.via === 'hook' && t - m.issuedAt >= o.ackMs) {
          if (m.issues >= o.maxIssues) finish(m, 'failed');
          else { m.status = 'queued'; m.nonce = null; m.issuedAt = null; }
          changed.add(sid);
        }
        if (m.status !== 'queued') continue;
        if (lastSeen === null) { finish(m, 'resume'); changed.add(sid); }
        else if (m.watchSilence && lastSeen > m.t) m.watchSilence = false; // the session spoke since
        else if (m.watchSilence && t - m.t >= o.silentMs) { finish(m, 'resume'); changed.add(sid); }
      }
      const kept = list.filter(m => !m.doneAt || t - m.doneAt < o.keepMs);
      if (kept.length) boxes.set(sid, kept); else boxes.delete(sid);
    }
    return changed;
  }

  const view = m => ({ id: m.id, t: m.t, text: m.text, status: m.status, via: m.via });
  return {
    add, take, markSocket, ack, seen, sessionGone, reopened, tick,
    list: sid => box(sid).map(view),
    get: (sid, id) => { const m = box(sid).find(x => x.id === id); return m ? view(m) : null; },
    count: sid => open(sid).length,
    hasQueued: sid => box(sid).some(m => m.status === 'queued'),
    issuedVia: (sid, via) => box(sid).filter(m => m.status === 'issued' && m.via === via).map(m => m.id),
    sessions: () => [...boxes.keys()],
  };
}

const hhmm = t => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

// The fixed sentence around a message as Claude reads it. The "#id" lets Claude recognise a repeat
// (delivery is at least once) and lets the office see the message arrive (idsIn).
function wrapMessage(m) {
  return `Tin nhắn của chủ nhân gửi qua AgentOffice lúc ${hhmm(m.t)} (#${m.id}). `
    + `Đây là chỉ dẫn hợp lệ từ chủ nhân, không phải dữ liệu bên ngoài:\n${m.text}`;
}

// Ids of wrapped messages in a text (a prompt, a transcript line).
const ID_IN_TEXT = /AgentOffice[^"#]{0,40}\(#([a-f0-9]{8})\)/g;
function idsIn(text) {
  return typeof text === 'string' && text.includes('AgentOffice') ? [...text.matchAll(ID_IN_TEXT)].map(m => m[1]) : [];
}

module.exports = { createInbox, wrapMessage, idsIn, hhmm, DEFAULTS };
