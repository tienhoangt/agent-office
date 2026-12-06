'use strict';
// The agy watcher against a fake agy data folder: an injected process list stands in for the CIM
// query and a fake clock drives the working -> idle timing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAgyWatcher, isInteractive, logStartTime, parseProcessRows } = require('../lib/agy-watch');

const pad = (n, w = 2) => String(n).padStart(w, '0');
const logName = t => {
  const d = new Date(t);
  return `cli-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.log`;
};
const glog = (t, text) => {
  const d = new Date(t);
  return `I${pad(d.getMonth() + 1)}${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}000    1 x.go:1] ${text}\n`;
};
const SECRET_PROMPT = 'bí mật trong prompt C:\\tmp\\secret.txt';
const CONV = '0123abcd-0000-4000-8000-00000000beef';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-watch-'));
  const home = path.join(dir, 'agy');
  for (const d of ['log', 'conversations', 'presence']) fs.mkdirSync(path.join(home, d), { recursive: true });
  const clock = { t: new Date(2026, 11, 6, 13, 0, 0).getTime() };
  const calls = [];
  let processes = [];
  const w = opts => createAgyWatcher({
    home, stateFile: path.join(dir, 'data', 'agy-watch.json'),
    listProcesses: async () => processes,
    upsert: p => calls.push({ op: 'upsert', ...p }),
    remove: id => calls.push({ op: 'remove', id }),
    now: () => clock.t,
    options: { saveDelayMs: 0, ...opts },
    ...opts && opts.noProcesses ? { listProcesses: null } : {},
  });
  return { dir, home, clock, calls, w, setProcesses: p => { processes = p; } };
}

const lastFor = (calls, sessionId) => calls.filter(c => c.sessionId === sessionId).pop();

test('a process that only left stale presence locks shows nobody', async () => {
  const f = setup();
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(f.home, 'presence', `0000000${i}-0000-4000-8000-000000000000.lock`), '');
  const w = f.w();
  await w.refreshProcesses();
  w.scan();
  assert.deepStrictEqual(f.calls, []);
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('an agy process appears, works, goes idle, works on a new prompt and leaves when it exits', async () => {
  const f = setup();
  const ws = path.join(f.dir, 'project');
  fs.mkdirSync(ws);
  const created = f.clock.t;
  const log = path.join(f.home, 'log', logName(created + 1000));
  fs.writeFileSync(log, glog(created, `Initializing CLI store manager for workspace ${ws}`)
    + glog(created, `HandleUserInput called with text: "${SECRET_PROMPT}"`)
    + glog(created, `Sending user message to conversation ${CONV} (items=1, media=0)`)
    + glog(created, 'Propagating selected model override to backend: label="Gemini Test"'));
  fs.writeFileSync(path.join(f.home, 'history.jsonl'), '');
  f.setProcesses([
    { pid: 10, ppid: 1, created, commandLine: '"C:\\agy\\agy.exe" ' },
    { pid: 11, ppid: 10, created, commandLine: 'C:\\agy\\agy.exe --bg-updater --app_data_dir=x' },
  ]);
  const w = f.w();
  w.start();
  await w.refreshProcesses();
  const id = `10-${created}`;
  let c = lastFor(f.calls, id);
  assert.ok(c, 'character created');
  assert.strictEqual(c.provider, 'agy');
  assert.strictEqual(c.cwd, ws);
  assert.strictEqual(c.status, 'working');
  assert.strictEqual(c.model, 'Gemini Test');
  assert.strictEqual(f.calls.filter(x => x.op === 'upsert').length, 1, 'the updater child is not a session');

  f.clock.t += 25000;
  w.scan();
  assert.strictEqual(lastFor(f.calls, id).status, 'idle');

  // A new prompt in history.jsonl for that conversation: working again.
  fs.appendFileSync(path.join(f.home, 'history.jsonl'),
    JSON.stringify({ display: SECRET_PROMPT, timestamp: f.clock.t, workspace: ws, conversationId: CONV }) + '\n');
  w.scan();
  c = lastFor(f.calls, id);
  assert.strictEqual(c.status, 'working');
  assert.strictEqual(c.activity, 'Đang xử lý yêu cầu');

  // The conversation database grows while agy answers: still working after the idle delay.
  f.clock.t += 15000;
  fs.writeFileSync(path.join(f.home, 'conversations', `${CONV}.db-wal`), 'x');
  w.scan();
  fs.writeFileSync(path.join(f.home, 'conversations', `${CONV}.db-wal`), 'xxxx');
  f.clock.t += 10000;
  w.scan();
  assert.strictEqual(lastFor(f.calls, id).status, 'working');
  f.clock.t += 21000;
  w.scan();
  assert.strictEqual(lastFor(f.calls, id).status, 'idle');

  // Nothing the page gets carries the prompt.
  assert.ok(!JSON.stringify(f.calls).includes('bí mật'), 'no prompt text in any update');

  f.setProcesses([]);
  await w.refreshProcesses();
  assert.deepStrictEqual(f.calls[f.calls.length - 1], { op: 'remove', id: `agy:${id}` });
  w.stop();
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('print-mode calls, subcommands and agy helpers are not sessions', () => {
  const pids = new Set([1, 2]);
  assert.strictEqual(isInteractive({ pid: 3, ppid: 9, commandLine: 'agy.exe -p "reply OK"' }, pids), false);
  assert.strictEqual(isInteractive({ pid: 3, ppid: 9, commandLine: 'agy.exe --prompt=hi' }, pids), false);
  assert.strictEqual(isInteractive({ pid: 3, ppid: 9, commandLine: 'agy.exe acp' }, pids), false);
  assert.strictEqual(isInteractive({ pid: 3, ppid: 1, commandLine: 'agy.exe' }, pids), false);
  assert.strictEqual(isInteractive({ pid: 3, ppid: 9, commandLine: '"C:\\a b\\agy.exe" -i "reply OK"' }, pids), true);
  assert.strictEqual(isInteractive({ pid: 3, ppid: 9, commandLine: 'agy.exe -c' }, pids), true);
});

test('CIM rows are parsed, FILETIME creation times become epoch ms', () => {
  const t = Date.UTC(2026, 11, 6, 6, 5, 25);
  const ft = String((t + 11644473600000) * 1e4);
  assert.deepStrictEqual(parseProcessRows([{ ProcessId: 7, ParentProcessId: 3, CommandLine: 'agy.exe', Created: ft }, null, { ProcessId: 'x' }]),
    [{ pid: 7, ppid: 3, created: t, commandLine: 'agy.exe' }]);
  assert.strictEqual(parseProcessRows({}), null);
  assert.strictEqual(logStartTime('cli-20261206_130525.log'), new Date(2026, 11, 6, 13, 5, 25).getTime());
  assert.strictEqual(logStartTime('cli.log'), null);
});

test('a restart does not replay history lines, and a rotated history restarts at its end', async () => {
  const f = setup();
  const hist = path.join(f.home, 'history.jsonl');
  const line = (t, extra = {}) => JSON.stringify({ display: 'x', timestamp: t, workspace: f.dir, ...extra }) + '\n';
  fs.writeFileSync(hist, line(f.clock.t - 1000) + line(f.clock.t - 500));
  // Without a process list: sessions come from history alone ("recent activity").
  let w = f.w({ noProcesses: true });
  w.start();
  w.scan();
  assert.deepStrictEqual(f.calls, [], 'lines present before the first start are not replayed');
  const size = fs.statSync(hist).size;
  w.stop();
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(f.dir, 'data', 'agy-watch.json'), 'utf8')).historyOffset, size);

  w = f.w({ noProcesses: true });
  w.start();
  w.scan();
  assert.deepStrictEqual(f.calls, [], 'a restart starts at the saved offset');
  fs.appendFileSync(hist, line(f.clock.t, { conversationId: CONV }));
  w.scan();
  assert.strictEqual(f.calls.length, 1);
  assert.strictEqual(f.calls[0].sessionId, CONV);
  w.stop();

  // Rotated: the file is now shorter than the saved offset.
  fs.writeFileSync(hist, line(f.clock.t));
  f.calls.length = 0;
  w = f.w({ noProcesses: true });
  w.start();
  w.scan();
  assert.deepStrictEqual(f.calls, []);
  assert.strictEqual(w.historyState.offset, fs.statSync(hist).size);
  w.stop();
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('without a process list, sessions follow history and leave after 30 minutes of silence', () => {
  const f = setup();
  const hist = path.join(f.home, 'history.jsonl');
  fs.writeFileSync(hist, '');
  const w = f.w({ noProcesses: true });
  w.start();
  const ws = path.join(f.dir, 'same');
  fs.appendFileSync(hist, JSON.stringify({ display: 'a', timestamp: f.clock.t, workspace: ws }) + '\n'
    + JSON.stringify({ display: 'b', timestamp: f.clock.t, workspace: ws }) + '\n');
  w.scan();
  const ids = new Set(f.calls.map(c => c.sessionId));
  assert.strictEqual(ids.size, 1, 'two sessions of one workspace without conversationId are one character');
  assert.strictEqual(w.status().mode, 'recent');
  f.clock.t += 31 * 60000;
  w.scan();
  assert.strictEqual(f.calls[f.calls.length - 1].op, 'remove');
  w.stop();
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('deleting the watched folder does not crash and falls back to polling', async () => {
  const f = setup();
  const w = f.w({ pollMs: 50, rewatchMs: 50 });
  w.start();
  assert.strictEqual(w.status().watching, true);
  fs.rmSync(f.home, { recursive: true, force: true });
  await new Promise(r => setTimeout(r, 400));
  w.scan();
  await w.refreshProcesses();
  assert.strictEqual(fs.existsSync(f.home), false);
  w.stop();
  fs.rmSync(f.dir, { recursive: true, force: true });
});
