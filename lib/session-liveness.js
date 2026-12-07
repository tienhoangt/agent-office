// Whether a Claude Code coordinator should leave the office although no SessionEnd came: its
// terminal was closed (window closed, process killed, crash) or, when its process is unknown, it
// has been silent too long. Checked every few seconds, so it must stay cheap: one
// process.kill(pid, 0) per coordinator, no process listing.
'use strict';

// 'alive' | 'gone' | 'unknown' for a pid. Signal 0 only tests the process: ESRCH means no such
// process, EPERM means it exists but belongs to someone else. A reused pid reads as alive, which
// can only keep an agent longer, never remove it wrongly.
function pidState(pid, kill = process.kill.bind(process)) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return 'unknown';
  try {
    kill(n, 0);
    return 'alive';
  } catch (e) {
    if (e && e.code === 'ESRCH') return 'gone';
    if (e && e.code === 'EPERM') return 'alive';
    return 'unknown';
  }
}

// Coordinators that should leave now: [{ sessionId, reason: 'gone' | 'stale' }].
// - known pid, process gone: leaves at once ('gone');
// - known pid, process alive: stays however long it is silent;
// - no pid, or a pid that cannot be checked: the silence rule (lastSeen older than staleMs).
// Coordinators of other CLIs (provider not 'claude') are owned by their own module unless hook-driven.
function sessionsToRemove(coordinators, { now, staleMs, check = pidState }) {
  const out = [];
  for (const c of coordinators) {
    if (!c || (c.provider !== 'claude' && !c.hookDriven)) continue;
    const state = c.pid ? check(c.pid) : 'unknown';
    if (state === 'gone') out.push({ sessionId: c.sessionId, reason: 'gone' });
    else if (state === 'unknown' && (c.lastSeen || 0) < now - staleMs) out.push({ sessionId: c.sessionId, reason: 'stale' });
  }
  return out;
}

module.exports = { pidState, sessionsToRemove };
