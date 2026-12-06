// One id for a session across providers and machines. A local Claude session keeps the old form
// "claude:<id>"; every other session is "<provider>@<machine>:<id>". Machine names only use
// [a-z0-9-], so the two forms never collide. Other modules check keys with isSessionKey instead of
// copying the pattern.
'use strict';

const PROVIDERS = ['claude', 'gemini', 'agy', 'codex', 'workflow'];
const LOCAL = 'local';
const SESSION_ID = /^[\w.-]{1,128}$/;
const MACHINE = /^[a-z0-9-]{1,32}$/;
const SHORT = /^claude:([\w.-]{1,128})$/;
const LONG = /^([a-z]+)@([a-z0-9-]{1,32}):([\w.-]{1,128})$/;

function sessionKey({ provider = 'claude', machine = LOCAL, sessionId } = {}) {
  if (!PROVIDERS.includes(provider)) throw new Error('invalid provider');
  if (typeof machine !== 'string' || !MACHINE.test(machine)) throw new Error('invalid machine');
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new Error('invalid session_id');
  return provider === 'claude' && machine === LOCAL ? `claude:${sessionId}` : `${provider}@${machine}:${sessionId}`;
}

// { provider, machine, sessionId } or null. "claude@local:<id>" is not a key: that session is
// always written "claude:<id>", so one session never has two keys.
function parseSessionKey(key) {
  if (typeof key !== 'string') return null;
  const s = SHORT.exec(key);
  if (s) return { provider: 'claude', machine: LOCAL, sessionId: s[1] };
  const l = LONG.exec(key);
  if (!l || !PROVIDERS.includes(l[1])) return null;
  if (l[1] === 'claude' && l[2] === LOCAL) return null;
  return { provider: l[1], machine: l[2], sessionId: l[3] };
}

const isSessionKey = key => parseSessionKey(key) !== null;

module.exports = { sessionKey, parseSessionKey, isSessionKey, PROVIDERS };
