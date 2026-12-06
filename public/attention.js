// Attention flags on the page (agent.attention from the server, see lib/attention.js): how many
// sessions need their owner (tab title) and which browser notifications to show. No DOM here, so
// test/attention.test.js runs it as is.
'use strict';

// Kinds that raise a browser notification; a coordinator that finishes ("done") does too.
const ATTN_NOTIFY_KINDS = new Set(['permission', 'question', 'error']);
const ATTN_RATE_MS = 30000;            // at most one notification per session in this time
const ATTN_MAYBE_APPROVED_MS = 10000;  // no event says "approved": after this the label asks

// Sessions with at least one flagged agent.
function attentionCount(agents) {
  return new Set(agents.filter(a => a.attention).map(a => a.sessionId || a.id)).size;
}

const attentionTitle = (n, base) => (n > 0 ? `(${n}) ${base}` : base);

// What an agent is notified for, as a signature that changes only on a new state.
function attentionSig(a) {
  if (a.attention) return `${a.attention.kind}:${a.attention.since}`;
  return a.kind === 'claude' && a.status === 'done' ? `done:${a.updatedAt}` : '';
}

// Notifications for agents that just moved *into* a notified state.
// prev: Map agent id -> signature from the previous snapshot, or null on the first snapshot (only
// remembered then: opening the page notifies nothing). lastBySession: Map session -> time of its
// last notification (updated here). The tag only depends on server values, so tabs open on the
// same office give the same tag and the browser shows one notification.
function attentionNotices(agents, prev, lastBySession, nowMs) {
  const next = new Map();
  const notices = [];
  for (const a of agents) {
    const sig = attentionSig(a);
    next.set(a.id, sig);
    if (!prev || !sig || prev.get(a.id) === sig) continue;
    const kind = a.attention ? a.attention.kind : 'done';
    if (kind !== 'done' && !ATTN_NOTIFY_KINDS.has(kind)) continue;
    const session = a.sessionId || a.id;
    if (lastBySession.has(session) && nowMs - lastBySession.get(session) < ATTN_RATE_MS) continue;
    lastBySession.set(session, nowMs);
    notices.push({ id: a.id, kind, tag: `${a.id}:${sig}` });
  }
  return { notices, next };
}

// A permission flag older than ATTN_MAYBE_APPROVED_MS may already be approved (a long tool runs).
const attentionMaybeApproved = (att, nowMs) => !!att && att.kind === 'permission' && nowMs - att.since > ATTN_MAYBE_APPROVED_MS;
