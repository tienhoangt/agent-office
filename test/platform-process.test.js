'use strict';
// Process handling on every OS: ps and /proc parsers (sample output of macOS and Linux), finding
// claude, pid + start time identity, the kill guard, and the inbox socket check. The real-process
// tests run only where /bin/sh exists (macOS, Linux).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const pp = require('../lib/platform-process');

const UNIX = process.platform !== 'win32';
const local = (y, mo, d, h, mi, s) => new Date(y, mo, d, h, mi, s).getTime();

test('lstart text is read as local time, with one- and two-digit days', () => {
  assert.strictEqual(pp.parseLstart('Sun Dec  6 15:31:02 2026'), local(2026, 11, 6, 15, 31, 2));
  assert.strictEqual(pp.parseLstart('Mon Nov 30 09:12:01 2026'), local(2026, 10, 30, 9, 12, 1));
  for (const bad of ['', 'yesterday', 'Sun Foo  6 15:31:02 2026', 'Sun Dec  6 15:31 2026']) assert.strictEqual(pp.parseLstart(bad), null, bad);
});

test('ps output of macOS: full comm paths with spaces, args with spaces, claude found by name', () => {
  const main = [
    '    1     0     1 Mon Nov 30 09:12:01 2026 /sbin/launchd',
    '  501     1   501 Sun Dec  6 15:31:02 2026 /Applications/Visual Studio Code.app/Contents/MacOS/Electron --type=renderer',
    ' 4321   900  4321 Sun Dec  6 15:40:10 2026 claude --resume 0c9a',
    ' 4400  4321  4321 Sun Dec  6 15:40:12 2026 /bin/zsh -c node /Users/a/office/hooks/send-event.cjs',
    'garbage line',
  ].join('\n');
  const comm = [
    '    1 /sbin/launchd',
    '  501 /Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    ' 4321 claude',
    ' 4400 /bin/zsh',
  ].join('\n');
  const list = pp.parsePs(main, comm);
  assert.strictEqual(list.length, 4);
  assert.deepStrictEqual(list[1], {
    pid: 501, ppid: 1, pgid: 501, created: local(2026, 11, 6, 15, 31, 2), name: 'Electron',
    args: '/Applications/Visual Studio Code.app/Contents/MacOS/Electron --type=renderer',
  });
  assert.strictEqual(list[2].name, 'claude');
  assert.strictEqual(list[3].name, 'zsh');
  const byPid = new Map(list.map(p => [p.pid, p]));
  assert.deepStrictEqual(pp.walkToClaude(4400, id => byPid.get(id) || null), { pid: 4321, created: local(2026, 11, 6, 15, 40, 10) });
});

test('ps output of Linux: a cut comm is completed from args, npm claude found as node + package', () => {
  const main = [
    ' 2001  1990  2001 Sun Dec  6 08:00:00 2026 /usr/libexec/gnome-terminal-server',
    ' 2100  2001  2100 Sun Dec  6 08:01:00 2026 node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js',
    ' 2150  2100  2100 Sun Dec  6 08:01:05 2026 /bin/sh -c node /home/a/office/hooks/send-event.cjs',
    ' 2151  2150  2100 Sun Dec  6 08:01:05 2026 node /home/a/office/hooks/send-event.cjs',
  ].join('\n');
  const comm = ' 2001 gnome-terminal-\n 2100 node\n 2150 sh\n 2151 node\n';
  const list = pp.parsePs(main, comm);
  assert.strictEqual(list[0].name, 'gnome-terminal-server');
  assert.strictEqual(list[1].name, 'node');
  const byPid = new Map(list.map(p => [p.pid, p]));
  assert.strictEqual(pp.walkToClaude(2151, id => byPid.get(id) || null).pid, 2100);
  assert.strictEqual(pp.walkToClaude(2001, id => byPid.get(id) || null), null, 'no claude above the terminal');
});

test('/proc stat: a name with spaces and ")" does not shift the fields', () => {
  const fields = Array.from({ length: 50 }, (_, i) => String(i + 3)); // field n holds n
  fields[0] = 'S';
  const s = pp.parseProcStat(`77 (we ird) name) ${fields.join(' ')}`);
  assert.deepStrictEqual(s, { pid: 77, name: 'we ird) name', ppid: 4, pgid: 5, starttime: 22 });
  assert.strictEqual(pp.parseProcStat('garbage'), null);
  assert.strictEqual(pp.cmdlineText(Buffer.from('agy\0--model\0two words\0')), 'agy --model "two words"');
});

test('claude is recognized by name, native version path or node/bun + package, nothing else', () => {
  const yes = [
    { name: 'claude' }, { name: 'claude.exe' }, { name: 'CLAUDE.EXE' },
    { name: '2.1.30', args: '/home/a/.local/share/claude/versions/2.1.30' },
    { name: 'node', args: 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js' },
    { name: 'bun', args: '/home/a/.bun/bin/bun /home/a/.bun/install/global/node_modules/@anthropic-ai/claude-code/cli.js' },
    { name: 'MainThread', args: 'claude --resume x' },
  ];
  const no = [
    null, {}, { name: 'claude-helper' }, { name: 'vim', args: 'vim claude.txt' }, { name: 'node', args: 'node server.js' },
    { name: 'python3', args: 'python3 @anthropic-ai/claude-code' },
  ];
  for (const p of yes) assert.ok(pp.isClaudeProcess(p), JSON.stringify(p));
  for (const p of no) assert.ok(!pp.isClaudeProcess(p), JSON.stringify(p));
});

test('process state: failed query is unknown, a reused pid (other start time) is other', () => {
  assert.strictEqual(pp.classifyProcess(null, 1), 'unknown');
  assert.strictEqual(pp.classifyProcess({}, 1), 'gone');
  assert.strictEqual(pp.classifyProcess({ name: 'bash' }, 1), 'other');
  assert.strictEqual(pp.classifyProcess({ name: 'claude', created: 1000 }, 1000), 'claude');
  assert.strictEqual(pp.classifyProcess({ name: 'claude', created: 1000 }, '1000'), 'claude');
  assert.strictEqual(pp.classifyProcess({ name: 'claude', created: 2000 }, 1000), 'other');
  assert.strictEqual(pp.classifyProcess({ name: 'claude', created: 2000 }, null), 'claude', 'no known start time');
});

// A fake kill and process table for killTree.
function fakeProcess({ info, diesOn = null }) {
  const calls = [];
  let alive = true;
  const kill = (pid, sig) => {
    calls.push([pid, sig]);
    if (sig === 0) {
      if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      return true;
    }
    if (sig === diesOn || (sig === undefined && diesOn === 'default')) alive = false;
    return true;
  };
  return { calls, deps: { platform: 'linux', info: async () => info(), kill, sleep: async () => {}, termWaitMs: 300 } };
}

test('kill: nothing is signalled when the start time no longer matches', async () => {
  const f = fakeProcess({ info: () => ({ name: 'claude', created: 2000, pgid: 50 }) });
  assert.strictEqual(await pp.killTree(50, 1000, f.deps), 'mismatch');
  assert.deepStrictEqual(f.calls.filter(c => c[1] !== 0), []);
  const other = fakeProcess({ info: () => ({ name: 'bash', created: 1000, pgid: 50 }) });
  assert.strictEqual(await pp.killTree(50, 1000, other.deps), 'mismatch');
  assert.deepStrictEqual(other.calls.filter(c => c[1] !== 0), []);
});

test('kill: SIGTERM to the group claude leads, SIGKILL only if still the same process', async () => {
  const soft = fakeProcess({ info: () => ({ name: 'claude', created: 1000, pgid: 50 }), diesOn: 'SIGTERM' });
  assert.strictEqual(await pp.killTree(50, 1000, soft.deps), 'gone');
  assert.deepStrictEqual(soft.calls.filter(c => c[1] !== 0), [[-50, 'SIGTERM']]);

  const hard = fakeProcess({ info: () => ({ name: 'claude', created: 1000, pgid: 7 }), diesOn: 'SIGKILL' });
  assert.strictEqual(await pp.killTree(50, 1000, hard.deps), 'gone');
  assert.deepStrictEqual(hard.calls.filter(c => c[1] !== 0), [[50, 'SIGTERM'], [50, 'SIGKILL']], 'not the leader: only the pid');

  let n = 0;
  const swapped = fakeProcess({ info: () => ({ name: 'claude', created: n++ ? 9999 : 1000, pgid: 50 }) });
  assert.strictEqual(await pp.killTree(50, 1000, swapped.deps), 'mismatch');
  assert.deepStrictEqual(swapped.calls.filter(c => c[1] !== 0), [[-50, 'SIGTERM']], 'no SIGKILL to a reused pid');
});

test('kill on Windows: taskkill, then the process itself if it is still there', async () => {
  const f = fakeProcess({ info: () => { throw new Error('not used'); }, diesOn: 'default' });
  let tk = 0;
  const r = await pp.killTree(50, 'ft', { ...f.deps, platform: 'win32', taskkill: async () => { tk++; } });
  assert.strictEqual(tk, 1);
  assert.strictEqual(r, 'gone', 'process.kill(pid) with no signal ends it');
});

test('inbox socket: only an absolute path to a socket of the current user', () => {
  const st = (socket, uid) => () => ({ isSocket: () => socket, uid });
  const ok = { lstat: st(true, 501), uid: 501, platform: 'linux' };
  assert.ok(pp.isInboxAddress('/tmp/claude-msg/s.sock', ok));
  assert.ok(!pp.isInboxAddress('/tmp/x.sock', { ...ok, lstat: st(false, 501) }), 'not a socket (file, or a symlink: lstat)');
  assert.ok(!pp.isInboxAddress('/tmp/x.sock', { ...ok, lstat: st(true, 0) }), 'another user');
  assert.ok(!pp.isInboxAddress('/tmp/x.sock', { ...ok, lstat: () => { throw new Error('ENOENT'); } }), 'missing');
  for (const bad of ['x.sock', '\\\\.\\pipe\\x', '/tmp/../etc/x', '/tmp/a\nb', '', null, 42]) {
    assert.ok(!pp.isInboxAddress(bad, ok), String(bad));
  }
  assert.ok(pp.isInboxAddress('\\\\.\\pipe\\claude-x', { platform: 'win32' }), 'Windows: local named pipe');
  assert.ok(!pp.isInboxAddress('/tmp/x.sock', { platform: 'win32' }));
});

test('inbox socket: a real socket passes, a regular file and a symlink to the socket do not', { skip: !UNIX }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-sock-'));
  const sock = path.join(dir, 's.sock');
  const server = net.createServer().listen(sock);
  await new Promise(r => server.on('listening', r));
  try {
    assert.ok(pp.isInboxAddress(sock));
    fs.writeFileSync(path.join(dir, 'f'), 'x');
    assert.ok(!pp.isInboxAddress(path.join(dir, 'f')));
    fs.symlinkSync(sock, path.join(dir, 'link'));
    assert.ok(!pp.isInboxAddress(path.join(dir, 'link')));
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A process named claude (a copy of /bin/sh) with a child: the walk from the child finds it, its
// start time identifies it, and killTree ends it.
test('real processes: find a fake claude from its child, check it, and kill it', { skip: !UNIX }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-proc-'));
  const fake = path.join(dir, 'claude');
  fs.copyFileSync('/bin/sh', fake);
  fs.chmodSync(fake, 0o755);
  const child = spawn(fake, ['-c', 'sleep 60 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const sleepPid = Number(await new Promise(r => child.stdout.once('data', d => r(String(d).trim()))));
    const found = await pp.findClaudePid(sleepPid);
    assert.ok(found, 'found from the child');
    assert.strictEqual(found.pid, child.pid);
    assert.strictEqual(pp.findClaudePidSync(sleepPid, 5000), String(child.pid), 'the hook walk finds it too');
    assert.strictEqual(await pp.processState(child.pid, found.created), 'claude');
    assert.strictEqual(await pp.processState(child.pid, found.created + 5000), 'other', 'other start time');
    assert.strictEqual(await pp.processState(sleepPid, null), 'other', 'sleep is not claude');
    const list = await pp.listProcesses();
    assert.ok(list.some(p => p.pid === child.pid && p.name === 'claude'));
    assert.strictEqual(await pp.killTree(child.pid, found.created + 5000), 'mismatch', 'never killed with a wrong start time');
    assert.strictEqual(await pp.processState(child.pid, found.created), 'claude', 'still running');
    assert.strictEqual(await pp.killTree(child.pid, found.created), 'gone');
    await new Promise(r => setTimeout(r, 200));
    assert.throws(() => process.kill(sleepPid, 0), /ESRCH/, 'its group (the child) ended too');
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
