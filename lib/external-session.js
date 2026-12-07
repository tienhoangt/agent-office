// Coordinators that are not Claude Code sessions (an agy CLI open in its own terminal, later a
// Gemini CLI adapter): created, updated and removed through one validated entry point, seated like
// a Claude coordinator, but marked with their provider so Claude-only actions can refuse them.
'use strict';

const path = require('path');
const { msg, isMsg } = require('./labels');
const { sessionKey, PROVIDERS } = require('./session-key');

const SESSION_ID = /^[\w.-]{1,128}$/;
const STATUSES = new Set(['working', 'idle', 'done']);
const SUBAGENT_STATUSES = new Set(['working', 'done']);
const MODES = new Set(['research', 'code', 'shell', 'plan']);
const ACTIVITY_MAX = 80;
const MODEL_MAX = 60;
const NAME_MAX = 60;
const TYPE_MAX = 64;
const TOOL_MAX = 64;
const PATH_MAX = 1024;
const DEFAULT_ACTIVITY = {
  working: msg('AgentOffice.Activity.Processing'), idle: msg('AgentOffice.Activity.Idle'), done: msg('AgentOffice.Activity.Done'),
};
// Our own default wordings (what agy-watch sends) are shown through their resource keys; any other
// activity text from an adapter is shown as it is.
const KNOWN_ACTIVITY = new Map(Object.values(DEFAULT_ACTIVITY).map(m => [m.text, m]));
const activityText = a => (isMsg(a) ? a.text : a);

const cleanText = (v, max) => (typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null
  : null);
// Absolute local path only: no UNC share or device path.
const localPath = v => (typeof v === 'string' && v.length <= PATH_MAX && path.isAbsolute(v)
  && !/^[\\/]{2}/.test(v) && !v.includes('\0') ? v : null);

// Checks a payload and returns its clean fields; throws on anything invalid.
function normalize(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('payload must be an object');
  if (p.provider === 'claude') throw new Error('Claude sessions come from hooks, not from here');
  if (!PROVIDERS.includes(p.provider)) throw new Error('invalid provider');
  if (typeof p.sessionId !== 'string' || !SESSION_ID.test(p.sessionId)) throw new Error('invalid sessionId');
  const status = p.status === undefined ? 'idle' : p.status;
  if (!STATUSES.has(status)) throw new Error('invalid status');
  if (p.cwd !== undefined && p.cwd !== null && !localPath(p.cwd)) throw new Error('invalid cwd');
  return {
    provider: p.provider,
    sessionId: p.sessionId,
    cwd: localPath(p.cwd),
    status,
    activity: (t => (t ? KNOWN_ACTIVITY.get(t) || t : DEFAULT_ACTIVITY[status]))(cleanText(p.activity, ACTIVITY_MAX)),
    model: cleanText(p.model, MODEL_MAX),
    name: cleanText(p.name, NAME_MAX),
  };
}

// Checks a subagent payload owned by an external coordinator; throws on anything invalid.
function normalizeSubagent(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('payload must be an object');
  if (p.provider === 'claude') throw new Error('Claude subagents come from hooks, not from here');
  if (!PROVIDERS.includes(p.provider)) throw new Error('invalid provider');
  if (typeof p.sessionId !== 'string' || !SESSION_ID.test(p.sessionId)) throw new Error('invalid sessionId');
  if (typeof p.subagentId !== 'string' || !SESSION_ID.test(p.subagentId)) throw new Error('invalid subagentId');
  const status = p.status === undefined ? 'working' : p.status;
  if (!SUBAGENT_STATUSES.has(status)) throw new Error('invalid status');
  const mode = p.mode === undefined || p.mode === null ? null : MODES.has(p.mode) ? p.mode : null;
  const rawActivity = isMsg(p.activity) ? p.activity : cleanText(p.activity, ACTIVITY_MAX);
  return {
    provider: p.provider,
    sessionId: p.sessionId,
    subagentId: p.subagentId,
    type: cleanText(p.type, TYPE_MAX) || 'subagent',
    name: cleanText(p.name, NAME_MAX),
    description: cleanText(p.description, ACTIVITY_MAX) || '',
    status,
    activity: rawActivity || (status === 'done' ? msg('AgentOffice.Activity.Completed') : msg('AgentOffice.Activity.TakingTask')),
    mode,
    tool: cleanText(p.tool, TOOL_MAX),
    model: cleanText(p.model, MODEL_MAX),
  };
}

// The agent id is the session key (lib/session-key.js): "<provider>@local:<id>". These sessions run
// on this machine.
const MACHINE = 'local';
const externalId = (provider, sessionId) => sessionKey({ provider, machine: MACHINE, sessionId });
// The older form "<provider>:<id>" (still used by callers that build the id themselves) names the
// same session.
const LEGACY_ID = /^([a-z][a-z0-9-]{0,31}):([\w.-]{1,128})$/;
function toId(id) {
  const m = LEGACY_ID.exec(id);
  return m && m[1] !== 'claude' && PROVIDERS.includes(m[1]) ? externalId(m[1], m[2]) : id;
}

// deps: agents (Map), now(), seatCoordinator(c), removeAgent(a), rebalanceDepartments(),
// setStatus(a, status, activity, mode), addLog(a, text, status), broadcast(), nameFor(sessionKey),
// onLeft(a) (optional: the coordinator is about to leave).
function createExternalSessions(deps) {
  const isExternal = a => !!a && a.kind === 'claude' && a.provider !== undefined && a.provider !== 'claude';

  function upsert(payload) {
    const p = normalize(payload);
    const id = externalId(p.provider, p.sessionId);
    const t = deps.now();
    let a = deps.agents.get(id);
    const name = deps.nameFor(id) || p.name || (p.cwd ? path.basename(p.cwd) : null) || p.provider;
    if (!a) {
      a = {
        id, kind: 'claude', provider: p.provider, machine: MACHINE, sessionKey: id, type: 'coordinator', name, model: p.model,
        sessionId: p.sessionId, status: p.status, activity: activityText(p.activity),
        activityKey: isMsg(p.activity) ? p.activity.key : null, activityArgs: null, mode: null, tool: null, context: null,
        cwd: p.cwd, dept: null, room: null, seat: 0, hue: 0, joinedAt: t, updatedAt: t, lastSeen: t,
      };
      deps.agents.set(id, a);
      deps.seatCoordinator(a);
      deps.addLog(a, msg('AgentOffice.Log.JoinedOffice', { provider: p.provider }), p.status);
      deps.broadcast();
      return a;
    }
    if (!isExternal(a)) throw new Error('id belongs to a Claude session');
    a.lastSeen = t;
    a.name = name;
    if (p.model) a.model = p.model;
    if (p.cwd) a.cwd = p.cwd;
    if (a.status !== p.status || a.activity !== activityText(p.activity)) {
      if (p.status === 'working' && a.status !== 'working') deps.addLog(a, msg('AgentOffice.Log.NewRequest'), 'working', undefined, 'prompt');
      deps.setStatus(a, p.status, p.activity, null);
    }
    deps.broadcast();
    return a;
  }

  // id: the agent id (session key, or the older "<provider>:<sessionId>"). Returns true when
  // something was removed.
  function remove(id) {
    const a = deps.agents.get(toId(String(id || '')));
    if (!isExternal(a)) return false;
    deps.addLog(a, msg('AgentOffice.Log.LeftOffice'), 'idle', undefined, 'session');
    if (deps.onLeft) deps.onLeft(a);
    for (const x of [...deps.agents.values()]) if (x.parent === a.id) deps.removeAgent(x);
    deps.removeAgent(a);
    deps.rebalanceDepartments();
    deps.broadcast();
    return true;
  }

  // Upserts a subagent belonging to an existing external coordinator (watcher- or hook-driven).
  // Returns the subagent, or null if the parent is absent or a never-seen subagent is already done.
  function upsertSubagent(payload) {
    const p = normalizeSubagent(payload);
    const parent = deps.agents.get(externalId(p.provider, p.sessionId));
    if (!isExternal(parent)) return null;
    const key = `sub:${parent.sessionKey}:${p.subagentId}`;
    let sub = deps.agents.get(key);
    if (!sub) {
      if (p.status === 'done') return null;
      if (typeof deps.createSubagent !== 'function') return null;
      sub = deps.createSubagent(parent, {
        ref: p.subagentId,
        type: p.type,
        description: p.description || p.name || '',
        agentId: p.subagentId,
        background: true,
        model: p.model,
        provider: p.provider,
      });
      if (p.name) sub.name = p.name;
      if (p.tool) sub.tool = p.tool;
      if (p.mode) sub.mode = p.mode;
      if (p.activity) deps.setStatus(sub, 'working', p.activity, p.mode || 'plan');
      deps.addLog(parent, msg('AgentOffice.Log.Delegated', { name: sub.name, description: p.description || p.type }), 'working', undefined, 'delegate');
      deps.broadcast();
      return sub;
    }
    if (sub.kind !== 'subagent' || sub.parent !== parent.id) return null;
    if (p.type && p.type !== 'subagent') sub.type = p.type;
    if (p.name) sub.name = p.name;
    if (p.model) sub.model = p.model;
    if (p.status === 'working') sub.tool = p.tool;
    const nextAct = activityText(p.activity);
    if (sub.status !== p.status || sub.activity !== nextAct || sub.mode !== (p.status === 'done' ? null : p.mode)) {
      const finishedNow = p.status === 'done' && sub.status !== 'done';
      deps.setStatus(sub, p.status, p.activity, p.status === 'done' ? null : p.mode);
      if (finishedNow) deps.addLog(sub, msg('AgentOffice.Activity.Completed'), 'done', undefined, 'done');
    }
    deps.broadcast();
    return sub;
  }

  // A hook-driven coordinator for this provider/sessionId is already active in the office.
  function hasHookSession(provider, sessionId) {
    if (!PROVIDERS.includes(provider) || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return false;
    const a = deps.agents.get(externalId(provider, sessionId));
    return !!(isExternal(a) && a.hookDriven === true);
  }

  // A session id that belongs to a non-Claude coordinator currently in the office.
  function hasSessionId(sessionId) {
    for (const a of deps.agents.values()) if (isExternal(a) && a.sessionId === sessionId) return true;
    return false;
  }

  return { upsert, upsertSubagent, remove, hasSessionId, hasHookSession, isExternal };
}

module.exports = { createExternalSessions, normalize, normalizeSubagent, externalId };
