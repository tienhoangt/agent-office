// When an agent needs its owner: waiting for a permission, asking a question, idle for a long time,
// out of quota, or a failed tool. server.js keeps agent.attention = null | { kind, since, detail }
// and applies these rules; they hold no state of their own.
//
// The office only watches: PermissionRequest never gets an allow/deny answer (its hook is async).
// Claude Code sends no "approved" event, so a flag ends with the next event of the same agent.
// PreToolUse runs *before* PermissionRequest, so the PreToolUse of the call that waits for the
// permission must not end it; only a different call does.
'use strict';

const KINDS = ['permission', 'question', 'idle', 'quota', 'error'];

// Events whose hooks only report (async): they set flags and never end one.
const ATTENTION_EVENTS = new Set(['PermissionRequest', 'Notification']);

// Notification.notification_type -> kind. Types not listed are only logged; the end of an
// elicitation (complete/response) ends a "question" like any other event of the agent.
const NOTIFICATION_KINDS = {
  permission_prompt: 'permission',
  elicitation_dialog: 'question',
  elicitation_url_dialog: 'question',
  agent_needs_input: 'question',
  idle_prompt: 'idle',
};
const QUESTION_ANSWERED = new Set(['elicitation_complete', 'elicitation_response']);

function notificationKind(type) {
  if (typeof type !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(NOTIFICATION_KINDS, type)) return NOTIFICATION_KINDS[type];
  return /^quota_/.test(type) ? 'quota' : null;
}

// Identity of a tool call as far as the payloads allow: PermissionRequest has no tool_use_id, so
// the tool name and the short hint of its input stand in for it.
function toolKey(tool, hint) {
  return `${tool || ''}\u0000${hint || ''}`;
}

// Does event `ev` of the agent that holds `att` end it? Only called for events of that same agent,
// except idle/quota, which any event of the session ends (the session moved on).
// sameCall: the event is a PreToolUse of the call recorded in att (see toolKey).
function endsAttention(att, ev, { notificationType, sameCall = false } = {}) {
  if (!att) return false;
  if (ev === 'Notification') return att.kind === 'question' && QUESTION_ANSWERED.has(notificationType);
  if (ev === 'PermissionRequest') return att.kind !== 'permission';
  if ((att.kind === 'permission' || att.kind === 'question') && ev === 'PreToolUse' && sameCall) return false;
  return true;
}

module.exports = { KINDS, ATTENTION_EVENTS, notificationKind, toolKey, endsAttention };
