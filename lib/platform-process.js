// Processes on every OS: find the claude process a hook belongs to, read one process before it is
// killed or reopened, list processes (agy), end a session's process tree, and check the inbox
// address Claude Code gives its hooks.
//
// Windows keeps its CIM queries through PowerShell. Linux reads /proc (no child process); macOS,
// and a Linux without /proc, run `ps`. A process is identified by its pid AND its start time
// (`created`): pids are reused, and a reused pid must never be taken for the old process.
// - Windows: created = FILETIME of the creation date, as a string.
// - Unix: created = start time in epoch ms (seconds precision with ps, clock ticks with /proc).
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const hookAuth = require('./hook-auth');

const WALK_STEPS = 6;          // claude -> shell -> node (hook): a few levels are enough
const PS_TIMEOUT_MS = 10000;
const PS_MAX_BUFFER = 16 * 1024 * 1024;
const USER_HZ = 100;           // clock ticks per second of /proc/<pid>/stat on Linux
// `ps` in two calls: comm can hold spaces on both OSes (macOS prints the full program path), so a
// single line with both comm and args cannot be split safely. comm alone at the end of a line can.
const PS_MAIN = ['-A', '-o', 'pid=,ppid=,pgid=,lstart=,args='];
const PS_COMM = ['-A', '-o', 'pid=,comm='];
const PS_ENV = { ...process.env, LC_ALL: 'C', LANG: 'C' }; // English month and day names in lstart

// ---------- pure parsers ----------
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const LSTART = /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/;

// "Sun Dec  6 15:31:02 2026" (local time, as ps prints it) -> epoch ms, or null.
function parseLstart(text) {
  const m = LSTART.exec(String(text || '').trim());
  if (!m || !(m[1] in MONTHS)) return null;
  const t = new Date(+m[6], MONTHS[m[1]], +m[2], +m[3], +m[4], +m[5]).getTime();
  return Number.isFinite(t) ? t : null;
}

const MAIN_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})(?:\s(.*))?$/;
const COMM_LINE = /^\s*(\d+)\s(.*)$/;

// Output of `ps -A -o pid=,ppid=,pgid=,lstart=,args=` and of `ps -A -o pid=,comm=` -> process list
// [{ pid, ppid, pgid, created, name, args }]. name: the program name (basename of comm; macOS cuts
// comm at 16 characters for some processes, so the first word of args stands in when it is longer
// and starts with it). Lines that do not parse are skipped.
function parsePs(mainText, commText) {
  const names = new Map();
  for (const line of String(commText || '').split('\n')) {
    const m = COMM_LINE.exec(line.replace(/\r$/, ''));
    if (m) names.set(Number(m[1]), m[2].trim());
  }
  const out = [];
  for (const line of String(mainText || '').split('\n')) {
    const m = MAIN_LINE.exec(line.replace(/\r$/, ''));
    if (!m) continue;
    const pid = Number(m[1]);
    const created = parseLstart(m[4]);
    if (!pid || created === null) continue;
    const args = (m[5] || '').trim();
    out.push({ pid, ppid: Number(m[2]), pgid: Number(m[3]), created, name: programName(names.get(pid), args), args });
  }
  return out;
}

function programName(comm, args) {
  const base = path.posix.basename(String(comm || '').trim());
  const first = path.posix.basename(String(args || '').split(/\s+/)[0] || '');
  if (!base) return first;
  // A cut name (ucomm is at most 15-16 characters) is completed from args.
  return base.length >= 15 && first.startsWith(base) ? first : base;
}

// /proc/<pid>/stat -> { pid, name, ppid, pgid, starttime } or null. The name sits in parentheses
// and may itself hold spaces and ")", so the fields after it start at the LAST ")".
function parseProcStat(text) {
  const s = String(text || '');
  const open = s.indexOf('(');
  const close = s.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const pid = Number(s.slice(0, open).trim());
  const f = s.slice(close + 1).trim().split(/\s+/);
  // f[0] is field 3 (state): ppid is field 4, pgrp 5, starttime 22.
  const ppid = Number(f[1]);
  const pgid = Number(f[2]);
  const starttime = Number(f[19]);
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ppid) || !Number.isFinite(starttime)) return null;
  return { pid, name: s.slice(open + 1, close), ppid, pgid, starttime };
}

// /proc/<pid>/cmdline (arguments separated by NUL) -> one line, arguments holding spaces quoted
// (enough for lib/agy-watch.js to find flags).
function cmdlineText(buf) {
  return String(buf || '').split('\0').filter(Boolean).map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
}

// Claude Code: a program named claude (claude.exe on Windows), the native install's versioned
// binary (~/.local/share/claude/versions/<v>), or node/bun running the npm package.
function isClaudeProcess(info) {
  if (!info || typeof info !== 'object') return false;
  const name = String(info.name || '');
  if (/^claude(\.exe)?$/i.test(path.posix.basename(name.replace(/\\/g, '/')))) return true;
  const args = typeof info.args === 'string' ? info.args : '';
  if (!args) return false;
  const first = args.split(/\s+/)[0];
  if (/^claude$/.test(path.posix.basename(first))) return true;
  if (/\/claude\/versions\/[^/\s]+$/.test(first)) return true;
  return /^(node|bun)$/.test(path.posix.basename(first) || name) && args.includes('@anthropic-ai/claude-code');
}

// What a pid is now, before it is killed or a session is reopened:
// 'gone' | 'claude' | 'other' | 'unknown'. info: { name, created } of the pid, {} when there is no
// such process, null when the query failed (never read as "gone"). A claude that reuses the pid of
// the original process (start time differs) is 'other'.
function classifyProcess(info, created) {
  if (!info || typeof info !== 'object') return 'unknown';
  if (!info.name) return 'gone';
  if (!isClaudeProcess(info)) return 'other';
  if (created && info.created && String(info.created) !== String(created)) return 'other';
  return 'claude';
}

// Walks up from startPid to the first claude process, at most WALK_STEPS levels.
// get(pid) -> { pid, ppid, name, args, created } or null. Returns { pid, created } or null.
function walkToClaude(startPid, get) {
  let id = Number(startPid);
  const seen = new Set();
  for (let i = 0; i < WALK_STEPS && Number.isInteger(id) && id > 0 && !seen.has(id); i++) {
    seen.add(id);
    const p = get(id);
    if (!p) return null;
    if (isClaudeProcess(p)) return { pid: p.pid, created: p.created || null };
    id = p.ppid;
  }
  return null;
}

// ---------- Linux /proc ----------
let bootMs = null;
function procBootMs(read = fs.readFileSync) {
  if (bootMs !== null) return bootMs;
  const m = /^btime\s+(\d+)$/m.exec(read('/proc/stat', 'utf8'));
  if (!m) throw new Error('no btime in /proc/stat');
  bootMs = Number(m[1]) * 1000;
  return bootMs;
}

const hasProc = () => process.platform === 'linux' && fs.existsSync('/proc/self/stat');

// One process from /proc, or null when it does not exist. Other read errors throw.
function procEntry(pid) {
  let stat;
  try { stat = parseProcStat(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ESRCH') return null;
    throw e;
  }
  if (!stat) return null;
  let args = '';
  try { args = cmdlineText(fs.readFileSync(`/proc/${pid}/cmdline`)); } catch { /* exited meanwhile */ }
  const created = Math.round(procBootMs() + (stat.starttime * 1000) / USER_HZ);
  return { pid: stat.pid, ppid: stat.ppid, pgid: stat.pgid, created, name: stat.name, args };
}

function procTable() {
  const out = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try { const p = procEntry(Number(d)); if (p) out.push(p); } catch { /* not readable: skip */ }
  }
  return out;
}

// ---------- ps (macOS, Linux without /proc) ----------
function psTableSync(timeout = PS_TIMEOUT_MS) {
  const run = args => execFileSync('ps', args, { env: PS_ENV, timeout, maxBuffer: PS_MAX_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  return parsePs(run(PS_MAIN), run(PS_COMM));
}

function psTable(timeout = PS_TIMEOUT_MS) {
  const run = args => new Promise((resolve, reject) => {
    execFile('ps', args, { env: PS_ENV, timeout, maxBuffer: PS_MAX_BUFFER }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
  return Promise.all([run(PS_MAIN), run(PS_COMM)]).then(([main, comm]) => parsePs(main, comm));
}

// ---------- Windows (CIM through PowerShell, unchanged) ----------
function powershellJson(script, timeout = 8000) {
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        if (err) return resolve(null);
        try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
      });
  });
}

// Creation time of a process (FILETIME as a string), so a reused pid can be told apart.
const CREATED_COLUMN = "@{n='Created';e={if ($_.CreationDate) { [string]$_.CreationDate.ToFileTimeUtc() }}}";

// ---------- adapters ----------
// One process: { name, created, args?, pgid? }, {} when there is no such process, null when the
// query failed. The Windows query can take over 10 s on a busy machine, hence the long timeout.
async function processInfo(pid) {
  pid = Number(pid);
  if (!Number.isInteger(pid) || pid <= 0) return {};
  if (process.platform === 'win32') {
    const row = await powershellJson(
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; `
      + `if ($p) { $p | Select-Object Name,${CREATED_COLUMN} | ConvertTo-Json -Compress } else { '{}' }`, 30000);
    if (!row || typeof row !== 'object') return null;
    return row.Name ? { name: row.Name, created: row.Created || null } : {};
  }
  try {
    const p = hasProc() ? procEntry(pid) : (await psTable()).find(x => x.pid === pid);
    return p ? { name: p.name, created: p.created, args: p.args, pgid: p.pgid } : {};
  } catch { return null; }
}

// 'gone' | 'claude' | 'other' | 'unknown' for a session's pid (see classifyProcess). A pid that
// signal 0 reports as missing is gone without a query.
async function processState(pid, created) {
  pid = Number(pid);
  if (!Number.isInteger(pid) || pid <= 0) return 'gone';
  try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return 'gone'; }
  return classifyProcess(await processInfo(pid), created);
}

// The claude process above a hook (startPid: the hook's parent). Returns { pid, created } or null.
// Windows walks with one CIM query per process (at most 6), instead of listing every process.
async function findClaudePid(startPid) {
  startPid = Number(startPid);
  if (!Number.isInteger(startPid) || startPid <= 0) return null;
  if (process.platform === 'win32') {
    const row = await powershellJson(
      `$id = ${startPid}; for ($i = 0; $i -lt ${WALK_STEPS} -and $id; $i++) { `
      + `$p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if (-not $p) { break }; `
      + `if ($p.Name -match '^claude(\\.exe)?$') { $p | Select-Object ProcessId,${CREATED_COLUMN} | ConvertTo-Json -Compress; exit }; `
      + `$id = $p.ParentProcessId }; '{}'`, 30000);
    return row && row.ProcessId ? { pid: row.ProcessId, created: row.Created || null } : null;
  }
  try {
    if (hasProc()) return walkToClaude(startPid, procEntry);
    const byPid = new Map((await psTable()).map(p => [p.pid, p]));
    return walkToClaude(startPid, id => byPid.get(id) || null);
  } catch { return null; }
}

// The same walk for the hook process, synchronous and bounded by timeoutMs: the hook must find
// the claude pid while its own process chain is still alive. Returns the pid as a string or null.
function findClaudePidSync(startPid, timeoutMs) {
  startPid = Number(startPid);
  if (!Number.isInteger(startPid) || startPid <= 0) return null;
  try {
    let found = null;
    if (process.platform === 'win32') {
      const script = `$id = ${startPid}; for ($i = 0; $i -lt ${WALK_STEPS} -and $id; $i++) { `
        + '$p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if (-not $p) { break }; '
        + "if ($p.Name -match '^claude(\\.exe)?$') { $p.ProcessId; break }; $id = $p.ParentProcessId }";
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      return /^\d{1,10}$/.test(out) ? out : null;
    }
    if (hasProc()) found = walkToClaude(startPid, procEntry);
    else {
      const byPid = new Map(psTableSync(timeoutMs).map(p => [p.pid, p]));
      found = walkToClaude(startPid, id => byPid.get(id) || null);
    }
    return found ? String(found.pid) : null;
  } catch { return null; }
}

// Every process (Unix only): [{ pid, ppid, pgid, created, name, args }], or null when the listing
// failed or the OS is Windows (lib/agy-watch.js has its own CIM query there).
async function listProcesses() {
  if (process.platform === 'win32') return null;
  try { return hasProc() ? procTable() : await psTable(); } catch { return null; }
}

// Ends a session's claude process and what it started. Only while the pid still is the same
// claude process (name and start time): a reused pid is never signalled.
// Returns 'gone' (ended), 'alive' (still running) or 'mismatch' (not that claude process any more).
// deps (tests): { platform, info, kill, sleep, taskkill, termWaitMs }.
async function killTree(pid, created, deps = {}) {
  const platform = deps.platform || process.platform;
  const info = deps.info || processInfo;
  const kill = deps.kill || process.kill.bind(process);
  const sleep = deps.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const termWaitMs = deps.termWaitMs ?? 3000;
  // EPERM: the process exists but belongs to someone else, so it is still alive.
  const alive = () => { try { kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const same = async () => {
    const i = await info(pid);
    return { ok: classifyProcess(i, created) === 'claude', info: i };
  };

  if (platform === 'win32') {
    // taskkill /T also ends what the session started (shells, MCP servers). Its exit code is not
    // reliable (non-zero when a child is already gone), so check the process itself afterwards and
    // end it directly (TerminateProcess) if it is still there.
    const taskkill = deps.taskkill || (() => new Promise(resolve => {
      execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 20000 }, () => resolve());
    }));
    await taskkill(pid);
    if (alive()) {
      try { kill(pid); } catch { /* exited meanwhile, or not ours */ }
      await sleep(500);
    }
    return alive() ? 'alive' : 'gone';
  }

  // Unix: SIGTERM first (claude ends its own children), then SIGKILL. The whole process group is
  // signalled only when claude leads it (a terminal starts it that way, or `exec` in our launcher);
  // otherwise the group would be the user's shell job.
  let check = await same();
  if (!check.ok) return 'mismatch';
  const target = () => (check.info.pgid === pid ? -pid : pid);
  try { kill(target(), 'SIGTERM'); } catch (e) { if (e.code === 'ESRCH') return 'gone'; }
  for (let waited = 0; waited < termWaitMs && alive(); waited += 100) await sleep(100);
  if (!alive()) return 'gone';
  check = await same();
  if (!check.ok) return alive() ? 'mismatch' : 'gone';
  try { kill(target(), 'SIGKILL'); } catch { /* exited meanwhile */ }
  await sleep(500);
  return alive() ? 'alive' : 'gone';
}

// ---------- inbox address (CLAUDE_CODE_MESSAGING_SOCKET) ----------
const SOCKET_PATH_MAX = 1024;

// A Unix domain socket the current user owns, given by its absolute path. lstat: a symlink to a
// socket is refused, so the address cannot point the office at someone else's socket.
// deps (tests): { lstat, uid }.
function isOwnUnixSocket(p, deps = {}) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.length > SOCKET_PATH_MAX || /[\u0000-\u001f\u007f]/.test(p)) return false;
  if (p.split('/').some(seg => seg === '..')) return false;
  const lstat = deps.lstat || fs.lstatSync;
  const uid = deps.uid !== undefined ? deps.uid : (typeof process.getuid === 'function' ? process.getuid() : null);
  if (uid === null) return false;
  try {
    const st = lstat(p);
    return st.isSocket() && st.uid === uid;
  } catch { return false; }
}

// The inbox address the office may connect to: a local named pipe on Windows (lib/hook-auth.js),
// a socket of the current user elsewhere.
function isInboxAddress(p, deps = {}) {
  return (deps.platform || process.platform) === 'win32' ? hookAuth.isLocalPipe(p) : isOwnUnixSocket(p, deps);
}

module.exports = {
  parseLstart, parsePs, parseProcStat, cmdlineText, isClaudeProcess, classifyProcess, walkToClaude,
  processInfo, processState, findClaudePid, findClaudePidSync, listProcesses, killTree,
  isOwnUnixSocket, isInboxAddress,
};
