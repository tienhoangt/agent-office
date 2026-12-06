'use strict';
// Other machines (lib/machines.js): per-machine keys, the hook's allowed targets, and a real server
// (with a preloaded spy on file opens and child processes) fed by "another machine": a second hook
// process with its own home folder and machine key file, on this machine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const machines = require('../lib/machines');
const { targetKind } = require('../hooks/send-event.cjs');
const { signedHeaders, replyValid } = require('../lib/hook-auth');

const ROOT = path.join(__dirname, '..');

// ---------- pure helpers ----------
test('tailnet addresses are 100.64.0.0/10 only', () => {
  for (const ip of ['100.64.0.1', '100.100.1.2', '100.127.255.255']) assert.ok(machines.isTailnetIp(ip), ip);
  for (const ip of ['100.63.255.255', '100.128.0.1', '192.168.1.10', '10.0.0.1', '100.64.0.256', 'office.ts.net', '']) {
    assert.ok(!machines.isTailnetIp(ip), ip);
  }
});

test('the hook refuses a LAN address, a host name, and 100.x without a Tailscale interface', () => {
  const none = () => ({ Ethernet: [{ family: 'IPv4', address: '192.168.1.5' }] });
  const tailscale = () => ({ ...none(), Tailscale: [{ family: 'IPv4', address: '100.101.102.103' }] });
  const url = u => new URL(u);
  assert.strictEqual(targetKind(url('http://192.168.1.10:4317/event'), true, tailscale), null);
  assert.strictEqual(targetKind(url('http://office.tailnet.ts.net:4317/event'), true, tailscale), null);
  assert.strictEqual(targetKind(url('http://100.90.1.1:4317/event'), true, none), null, 'no tailscale interface: dropped');
  assert.strictEqual(targetKind(url('http://100.90.1.1:4317/event'), false, tailscale), null, 'tailnet needs a machine key');
  assert.strictEqual(targetKind(url('https://100.90.1.1:4317/event'), true, tailscale), null);
  assert.strictEqual(targetKind(url('http://100.90.1.1:4317/event'), true, tailscale), 'tailnet');
  assert.strictEqual(targetKind(url('http://127.0.0.1:4317/event'), true, none), 'loopback', 'ssh -L keeps a loopback target');
  assert.strictEqual(targetKind(url('http://127.0.0.1:4317/event'), false, none), 'loopback');
});

test('key files: only the exact shape is accepted; ids are never "local"', () => {
  const key = 'a'.repeat(64);
  assert.deepStrictEqual(machines.parseKeyFile(machines.keyFileText('laptop', key)), { machine: 'laptop', key });
  assert.strictEqual(machines.parseKeyFile(machines.keyFileText('local', key)), null);
  assert.strictEqual(machines.parseKeyFile(machines.keyFileText('Laptop', key)), null);
  assert.strictEqual(machines.parseKeyFile(machines.keyFileText('laptop', 'b'.repeat(63))), null);
  assert.strictEqual(machines.parseKeyFile('not json'), null);
  assert.strictEqual(machines.slugOf('Máy Đồ họa #2'), 'may-do-hoa-2');
  assert.strictEqual(machines.slugOf('local'), 'machine');
  assert.strictEqual(machines.slugOf('<svg onload=alert(1)>'), 'svg-onload-alert-1');
});

test('store: add, revoke at once, ids never reused, keys never listed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-machines-'));
  try {
    const file = path.join(dir, 'machines.json');
    const store = machines.createMachineStore({ file });
    const a = await store.add('Laptop');
    const b = await store.add('Laptop');
    assert.strictEqual(a.machine.id, 'laptop');
    assert.strictEqual(b.machine.id, 'laptop-2');
    const keyA = machines.parseKeyFile(a.keyFile).key;
    assert.strictEqual(store.keyFor('laptop'), keyA);
    assert.ok(!JSON.stringify(store.list()).includes(keyA), 'the list never carries a key');
    await store.revoke('laptop');
    assert.strictEqual(store.keyFor('laptop'), null, 'revoked: refused at once');
    const c = await store.add('Laptop');
    assert.strictEqual(c.machine.id, 'laptop-3', 'a revoked id is not given out again');
    await assert.rejects(store.add('   '), e => e.i18n && e.i18n.key === 'AgentOffice.Machines.Error.BadName');
    await assert.rejects(store.revoke('nope'), e => e.i18n && e.i18n.key === 'AgentOffice.Machines.Error.NotFound');
    // Read back from disk by a new store.
    const again = machines.createMachineStore({ file });
    assert.strictEqual(again.keyFor('laptop'), null);
    assert.strictEqual(again.keyFor('laptop-2'), machines.parseKeyFile(b.keyFile).key);
    assert.deepStrictEqual(fs.readdirSync(dir), ['machines.json'], 'no temp file left');
    if (process.platform === 'win32') {
      const acl = execFileSync('icacls', [file], { encoding: 'utf8' });
      const entries = acl.split(/\r?\n/).slice(0, -3).filter(l => l.includes(':('));
      assert.strictEqual(entries.length, 1, `only the user has access:\n${acl}`);
      assert.ok(!/\(I\)/.test(acl), 'no inherited entry');
    } else {
      assert.strictEqual(fs.statSync(file).mode & 0o077, 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- a real server ----------
const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own
const TAILNET = '127.0.0.2'; // a loopback address stands in for the Tailscale one
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-multi-'));
const projects = path.join(tmp, 'projects');
const spyLog = path.join(tmp, 'spy.log');
const spyFile = path.join(tmp, 'spy.cjs');
const REMOTE_PID = '424242';
const LOCAL_PID = '434343';
// Logs every file open and child process whose arguments mention a watched string.
fs.writeFileSync(spyFile, `
const fs = require('fs');
const cp = require('child_process');
const LOG = process.env.OFFICE_SPY_LOG;
const WATCH = process.env.OFFICE_SPY_WATCH.split(',');
const note = (kind, what) => {
  const s = String(what);
  if (WATCH.some(w => s.includes(w))) fs.appendFileSync(LOG, JSON.stringify({ kind, what: s }) + '\\n');
};
for (const name of ['openSync', 'open', 'readFileSync', 'createReadStream']) {
  const orig = fs[name];
  fs[name] = function (p, ...rest) { note(name, p); return orig.call(this, p, ...rest); };
}
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) {
  const orig = cp[name];
  cp[name] = function (cmd, args, ...rest) { note(name, [cmd].concat(Array.isArray(args) ? args : []).join(' ')); return orig.call(this, cmd, args, ...rest); };
}
`);
const env = {
  ...process.env,
  PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
  CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
  CLAUDE_OFFICE_PROJECTS_DIR: projects,
  CLAUDE_OFFICE_ROOTS: tmp,
  CLAUDE_OFFICE_TAILNET_ADDR: TAILNET,
  OFFICE_SPY_LOG: spyLog,
  OFFICE_SPY_WATCH: ['remote-spy-transcript', 'local-spy-transcript', REMOTE_PID, LOCAL_PID].join(','),
};
let server;
let hookToken;
let pageToken;
let keyA, keyB; // { machine, key }

function startServer(extraEnv = {}, args = ['-r', spyFile]) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...args, path.join(ROOT, 'server.js')], { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => reject(Object.assign(new Error(`server exited ${code}: ${out}`), { code, out })));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
}

function request(method, pathname, { headers = {}, body, raw, host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host, port: PORT, method, path: pathname,
      headers: { Host: `${host}:${PORT}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      const parts = [];
      res.on('data', c => parts.push(c));
      res.on('end', () => {
        const text = Buffer.concat(parts);
        let json = null;
        try { json = JSON.parse(text.toString('utf8')); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, text, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

// A hook request signed with key, as machine (undefined: a local hook with the hook token).
function hookPost(payload, { key = hookToken, machine, pathname = '/event', host, headers = {} } = {}) {
  const raw = JSON.stringify(payload);
  const signed = signedHeaders(key, raw);
  return request('POST', pathname, { raw, host,
    headers: { ...signed.headers, ...(machine ? { 'X-Office-Machine': machine } : {}), ...headers } })
    .then(r => ({ ...r, nonce: signed.nonce, signedOk: r.status === 200 && replyValid(key, signed.nonce, r.text, r.headers['x-office-reply-auth']) }));
}
const fromA = (payload, opts = {}) => hookPost(payload, { key: keyA.key, machine: keyA.machine, ...opts });
const act = (pathname, body) => request('POST', pathname, { headers: { 'x-office-token': pageToken }, body });
const state = async () => (await request('GET', '/state')).json;
const agentOf = async id => (await state()).agents.find(a => a.id === id);
const spied = () => (fs.existsSync(spyLog) ? fs.readFileSync(spyLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const sleep = ms => new Promise(r => setTimeout(r, ms));

test.before(async () => {
  fs.mkdirSync(path.join(projects, 'p'), { recursive: true });
  server = await startServer();
  hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
  pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
  const a = await act('/machines/add', { name: 'Laptop A' });
  const b = await act('/machines/add', { name: 'Máy B' });
  assert.strictEqual(a.status, 200);
  keyA = machines.parseKeyFile(a.json.keyFile);
  keyB = machines.parseKeyFile(b.json.keyFile);
  assert.ok(keyA && keyB);
});

test.after(() => {
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the machines page lists machines without keys; the snapshot only has names', async () => {
  const list = await request('GET', '/machines', { headers: { 'x-office-token': pageToken } });
  assert.strictEqual(list.status, 200);
  assert.deepStrictEqual(list.json.machines.map(m => m.id), ['laptop-a', 'may-b']);
  assert.ok(!list.text.includes(keyA.key) && !list.text.includes(keyB.key));
  assert.strictEqual((await request('GET', '/machines')).status, 403, 'page token required');
  const s = await request('GET', '/state');
  assert.ok(!s.text.includes(keyA.key));
  assert.deepStrictEqual(s.json.machines.find(m => m.id === 'laptop-a'), { id: 'laptop-a', name: 'Laptop A', revoked: false });
  const page = await request('GET', '/machines.html');
  assert.match(page.text.toString(), /<meta name="office-token"/, 'machines.html gets the page token');
});

test('wrong key, key of A claiming B, unknown machine, and machine requests on local-only routes are refused', async () => {
  const p = { hook_event_name: 'SessionStart', session_id: 'mm-refused' };
  assert.strictEqual((await hookPost(p, { key: 'c'.repeat(64), machine: 'laptop-a' })).status, 403);
  assert.strictEqual((await hookPost(p, { key: keyA.key, machine: 'may-b' })).status, 403, 'signed by A, claims B');
  assert.strictEqual((await hookPost(p, { key: keyA.key, machine: 'nobody' })).status, 403);
  assert.strictEqual((await hookPost(p, { key: hookToken, machine: 'laptop-a' })).status, 403, 'the hook token is not a machine key');
  assert.strictEqual((await hookPost(p, { key: keyA.key })).status, 403, 'a machine key without the header is not the hook token');
  const socket = await fromA({ session_id: 'mm-refused', socket: '\\\\.\\pipe\\x', token: 'x'.repeat(20) }, { pathname: '/event/socket' });
  assert.strictEqual(socket.status, 403, 'no inbox socket from another machine');
  assert.strictEqual(await agentOf('claude@laptop-a:mm-refused'), undefined);
  const ok = await fromA(p);
  assert.strictEqual(ok.status, 200);
  assert.ok(ok.signedOk, 'the answer is signed with the key of A');
  assert.ok(!ok.json.socket, 'the office never asks another machine for its inbox socket');
});

test('the same session id on two machines is two agents; SessionEnd of a machine leaves the local one alone', async () => {
  await hookPost({ hook_event_name: 'UserPromptSubmit', session_id: 'mm-same', prompt: 'x', cwd: tmp });
  await fromA({ hook_event_name: 'UserPromptSubmit', session_id: 'mm-same', prompt: 'y', cwd: '/home/a/proj' });
  await hookPost({ hook_event_name: 'UserPromptSubmit', session_id: 'mm-same', prompt: 'z' }, { key: keyB.key, machine: 'may-b' });
  const s = await state();
  const ids = s.agents.filter(a => a.sessionId === 'mm-same').map(a => a.id).sort();
  assert.deepStrictEqual(ids, ['claude:mm-same', 'claude@laptop-a:mm-same', 'claude@may-b:mm-same']);
  const remote = s.agents.find(a => a.id === 'claude@laptop-a:mm-same');
  assert.strictEqual(remote.machine, 'laptop-a');
  assert.strictEqual(remote.provider, 'claude');
  await hookPost({ hook_event_name: 'SessionEnd', session_id: 'mm-same' }, { key: keyB.key, machine: 'may-b' });
  const after = (await state()).agents.filter(a => a.sessionId === 'mm-same').map(a => a.id).sort();
  assert.deepStrictEqual(after, ['claude:mm-same', 'claude@laptop-a:mm-same']);
  // The payload cannot pick the machine.
  await fromA({ hook_event_name: 'SessionStart', session_id: 'mm-claim', machine: 'local', provider: 'gemini' });
  assert.ok(await agentOf('claude@laptop-a:mm-claim'));
  assert.strictEqual(await agentOf('claude:mm-claim'), undefined);
});

test('a transcript path from another machine is never opened (spy on fs.openSync)', async () => {
  const line = JSON.stringify({ type: 'summary', summary: 'Tiêu đề bí mật' });
  const remoteFile = path.join(projects, 'p', 'remote-spy-transcript.jsonl');
  const localFile = path.join(projects, 'p', 'local-spy-transcript.jsonl');
  fs.writeFileSync(remoteFile, `${line}\n`);
  fs.writeFileSync(localFile, `${line}\n`);
  await fromA({ hook_event_name: 'SessionStart', session_id: 'mm-tr', transcript_path: remoteFile, cwd: '/home/a/proj' });
  await fromA({ hook_event_name: 'UserPromptSubmit', session_id: 'mm-tr', transcript_path: remoteFile, prompt: 'x' });
  // Positive control: the same kind of path from a local hook is read, so the spy does see opens.
  await hookPost({ hook_event_name: 'SessionStart', session_id: 'mm-tr-local', transcript_path: localFile, cwd: tmp });
  await sleep(1500); // the background scan runs on a timer
  const opens = spied().filter(e => /open|read/i.test(e.kind));
  assert.ok(opens.some(e => e.what.includes('local-spy-transcript')), 'control: the local transcript was opened');
  assert.ok(!opens.some(e => e.what.includes('remote-spy-transcript')), `remote transcript opened: ${JSON.stringify(opens)}`);
  const messages = await request('GET', '/session/messages?id=claude%40laptop-a%3Amm-tr', { headers: { 'x-office-token': pageToken } });
  assert.strictEqual(messages.status, 200);
  assert.deepStrictEqual(messages.json.messages, []);
});

test('pid headers from another machine start no process lookup (no powershell)', async () => {
  await fromA({ hook_event_name: 'SessionStart', session_id: 'mm-pid' },
    { headers: { 'X-Office-Claude-Pid': REMOTE_PID, 'X-Office-Hook-Ppid': REMOTE_PID } });
  await hookPost({ hook_event_name: 'SessionStart', session_id: 'mm-pid-local' }, { headers: { 'X-Office-Claude-Pid': LOCAL_PID } });
  await sleep(1500);
  const runs = spied().filter(e => !/open|read/i.test(e.kind));
  assert.ok(runs.some(e => e.what.includes(LOCAL_PID)), `control: the local pid was looked up: ${JSON.stringify(runs)}`);
  assert.ok(!runs.some(e => e.what.includes(REMOTE_PID)), `remote pid looked up: ${JSON.stringify(runs)}`);
  assert.ok(!(await agentOf('claude@laptop-a:mm-pid')).pid);
});

test('kill and reopen refuse a session of another machine, whatever the route', async () => {
  const sid = '0f8e2a52-1c1d-4f4e-9a55-6f2b8c1d0e11';
  const key = `claude@laptop-a:${sid}`;
  await fromA({ hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'x', cwd: tmp });
  const kill = await act('/session/kill', { id: key });
  assert.strictEqual(kill.status, 400);
  assert.strictEqual(kill.json.errorKey, 'AgentOffice.Error.RemoteMachine');
  assert.match(kill.json.error, /Phiên ở máy Laptop A: chỉ hỗ trợ xem, chat, dừng mềm/);
  const viaNew = await act('/session/new', { resume: key });
  assert.strictEqual(viaNew.json.errorKey, 'AgentOffice.Error.RemoteMachine');
  // Gone from the office: a message would reopen it, which is refused too.
  await fromA({ hook_event_name: 'SessionEnd', session_id: sid });
  const viaMessage = await act('/session/message', { id: key, text: 'mở lại đi' });
  assert.strictEqual(viaMessage.status, 400);
  assert.strictEqual(viaMessage.json.errorKey, 'AgentOffice.Error.RemoteMachine');
  const viaNewLeft = await act('/session/new', { resume: key });
  assert.strictEqual(viaNewLeft.json.errorKey, 'AgentOffice.Error.RemoteMachine');
  const left = await request('GET', '/session/left?page=0', { headers: { 'x-office-token': pageToken } });
  const item = left.json.items.find(i => i.sessionKey === key);
  assert.ok(item && item.canReopen === false);
  assert.ok(!(await state()).recentSessions.some(r => r.sessionKey === key), 'never offered as a recent session');
});

test('chat goes through the hook inbox, in an answer signed for that machine; soft stop works', async () => {
  await fromA({ hook_event_name: 'UserPromptSubmit', session_id: 'mm-chat', prompt: 'x', cwd: '/home/a' });
  const sent = await act('/session/message', { id: 'claude@laptop-a:mm-chat', text: 'xin chào máy A' });
  assert.strictEqual(sent.status, 200, sent.text.toString());
  assert.strictEqual(sent.json.via, 'hook');
  // Another machine's PostToolUse for the same raw id does not take it.
  const other = await hookPost({ hook_event_name: 'PostToolUse', session_id: 'mm-chat', tool_name: 'Read', tool_input: {} },
    { key: keyB.key, machine: 'may-b' });
  assert.strictEqual(other.json.hook, undefined);
  const r = await fromA({ hook_event_name: 'PostToolUse', session_id: 'mm-chat', tool_name: 'Read', tool_input: {} });
  assert.ok(r.signedOk);
  assert.match(r.json.hook.hookSpecificOutput.additionalContext, /xin chào máy A/);
  const ack = await fromA({ session_id: 'mm-chat', ids: r.json.inboxIds, nonce: r.nonce }, { pathname: '/event/ack' });
  assert.strictEqual(ack.json.acked, 1);
  const inbox = await request('GET', '/session/inbox?id=claude%40laptop-a%3Amm-chat', { headers: { 'x-office-token': pageToken } });
  assert.strictEqual(inbox.json.messages[0].status, 'delivered');

  await fromA({ hook_event_name: 'PreToolUse', session_id: 'mm-chat', tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.strictEqual((await act('/session/stop', { id: 'claude@laptop-a:mm-chat' })).status, 200);
  const stop = await fromA({ hook_event_name: 'PostToolUse', session_id: 'mm-chat', tool_name: 'Bash', tool_input: {} });
  assert.deepStrictEqual(stop.json.hook, { continue: false, stopReason: 'Dừng từ AgentOffice' });
});

test('a revoked machine is refused at once', async () => {
  const r = await act('/machines/add', { name: 'Tạm' });
  const k = machines.parseKeyFile(r.json.keyFile);
  const p = { hook_event_name: 'SessionStart', session_id: 'mm-rev' };
  assert.strictEqual((await hookPost(p, { key: k.key, machine: k.machine })).status, 200);
  assert.strictEqual((await act('/machines/revoke', { id: k.machine })).status, 200);
  assert.strictEqual((await hookPost(p, { key: k.key, machine: k.machine })).status, 403);
});

test('the tailnet listener answers only signed machine events', async () => {
  for (const [method, p] of [['GET', '/'], ['GET', '/index.html'], ['GET', '/events'], ['GET', '/state'], ['GET', '/debug'],
    ['POST', '/session/new'], ['GET', '/machines'], ['POST', '/machines/add'], ['GET', '/event']]) {
    const r = await request(method, p, { host: TAILNET, headers: { 'x-office-token': pageToken }, body: method === 'POST' ? {} : undefined });
    assert.strictEqual(r.status, 404, `${method} ${p}`);
  }
  const local = await hookPost({ hook_event_name: 'SessionStart', session_id: 'mm-tn' }, { host: TAILNET });
  assert.strictEqual(local.status, 403, 'the hook token is not accepted there');
  const ok = await fromA({ hook_event_name: 'SessionStart', session_id: 'mm-tn' }, { host: TAILNET });
  assert.strictEqual(ok.status, 200);
  assert.ok(ok.signedOk);
  assert.ok(await agentOf('claude@laptop-a:mm-tn'));
});

test('a markup cwd or machine name stays plain text data', async () => {
  const evil = '<svg onload=alert(1)>';
  const r = await act('/machines/add', { name: evil });
  assert.strictEqual(r.json.machine.name, evil);
  const k = machines.parseKeyFile(r.json.keyFile);
  await hookPost({ hook_event_name: 'SessionStart', session_id: 'mm-xss', cwd: `/tmp/${evil}` }, { key: k.key, machine: k.machine });
  const a = await agentOf(`claude@${k.machine}:mm-xss`);
  assert.strictEqual(a.cwd, `/tmp/${evil}`);
  assert.strictEqual(a.name, evil);
  // The pages put these strings in text only.
  const page = fs.readFileSync(path.join(ROOT, 'public', 'machines.js'), 'utf8');
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(page), 'machines.js builds no HTML from strings');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  for (const m of app.matchAll(/innerHTML\s*=\s*([^;]+);/g)) {
    assert.ok(!/\$\{[^}]*(\.name|\.cwd|machine)/i.test(m[1]), `innerHTML with external text: ${m[1]}`);
  }
});

test('the real hook as another machine: own key, no pid, message printed and acknowledged', async () => {
  const homeB = fs.mkdtempSync(path.join(os.tmpdir(), 'office-machine-b-'));
  try {
    fs.mkdirSync(path.join(homeB, '.claude'));
    fs.writeFileSync(path.join(homeB, '.claude', '.office-machine-key'), machines.keyFileText(keyB.machine, keyB.key), { mode: 0o600 });
    const runHook = (payload, url = `http://127.0.0.1:${PORT}/event`) => new Promise(resolve => {
      const child = spawn(process.execPath, [path.join(ROOT, 'hooks', 'send-event.cjs')], {
        env: { ...process.env, USERPROFILE: homeB, HOME: homeB, CLAUDE_OFFICE_URL: url, CLAUDE_PID: REMOTE_PID } });
      let out = '';
      let err = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err += d; });
      child.on('exit', code => resolve({ out, err, code }));
      child.stdin.end(JSON.stringify(payload));
    });
    await runHook({ hook_event_name: 'UserPromptSubmit', session_id: 'mm-real', prompt: 'x', cwd: '/home/b' });
    const c = await agentOf('claude@may-b:mm-real');
    assert.ok(c, 'the session shows up as machine B');
    assert.ok(!c.pid, 'no pid from another machine');
    const sent = await act('/session/message', { id: 'claude@may-b:mm-real', text: 'tin cho máy B' });
    assert.strictEqual(sent.status, 200);
    const r = await runHook({ hook_event_name: 'PostToolUse', session_id: 'mm-real', tool_name: 'Read', tool_input: {} });
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /tin cho máy B$/);
    await sleep(300);
    const inbox = await request('GET', '/session/inbox?id=claude%40may-b%3Amm-real', { headers: { 'x-office-token': pageToken } });
    assert.strictEqual(inbox.json.messages[0].status, 'delivered');
    // A LAN target is dropped without sending anything.
    const lan = await runHook({ hook_event_name: 'SessionStart', session_id: 'mm-lan' }, 'http://192.168.1.10:4317/event');
    assert.strictEqual(lan.out, '');
    assert.strictEqual(lan.code, 0);
    assert.ok(!spied().some(e => e.what.includes(REMOTE_PID)), 'the CLAUDE_PID of machine B started no lookup');
  } finally {
    fs.rmSync(homeB, { recursive: true, force: true });
  }
});

// ---------- startup ----------
test('a taken tailnet port or a non-tailnet address stops the server with a clear message', async () => {
  const port = PORT + 1;
  const blocker = net.createServer().listen(port, TAILNET);
  await new Promise(r => blocker.once('listening', r));
  try {
    const dataDir = path.join(tmp, 'data-2');
    const e = await startServer({ PORT: String(port), CLAUDE_OFFICE_DATA_DIR: dataDir }, []).then(() => null, x => x);
    assert.ok(e && e.code === 1, String(e && e.message));
    assert.match(e.out, new RegExp(`Cổng ${port} đang bị chiếm \\(${TAILNET.replace(/\./g, '\\.')}\\)`));
  } finally {
    blocker.close();
  }
  const bad = await startServer({ PORT: String(port), CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data-3'), CLAUDE_OFFICE_TAILNET_ADDR: '192.168.1.10' }, [])
    .then(() => null, x => x);
  assert.ok(bad && bad.code === 1);
  assert.match(bad.out, /CLAUDE_OFFICE_TAILNET_ADDR/);
});
