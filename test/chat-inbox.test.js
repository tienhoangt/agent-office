'use strict';
// Chat to an open session through the inbox, on a real server (test port 4394, temporary home):
// delivery at a tool boundary and at Stop with the hook's ack, the checks on /session/message, the
// session's own inbox socket, and the fallback to --resume.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { signedHeaders } = require('../lib/hook-auth');

const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own
const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-chat-'));
const projects = path.join(tmp, 'projects');
const env = {
  ...process.env,
  PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
  CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
  CLAUDE_OFFICE_PROJECTS_DIR: projects,
  CLAUDE_OFFICE_ROOTS: tmp,
  // A reopen must not open a real terminal here: no claude program can be found.
  CLAUDE_OFFICE_CLAUDE_EXE: path.join(tmp, 'missing', 'claude.exe'),
};
let server;
let hookToken;
let pageToken;

function request(method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname,
      headers: { Host: `127.0.0.1:${PORT}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

// A signed hook request; returns { status, json, nonce }.
async function hook(payload, extra = {}, pathname = '/event') {
  const body = JSON.stringify(payload);
  const s = signedHeaders(hookToken, body);
  const r = await request('POST', pathname, { headers: { ...s.headers, ...extra }, body: payload });
  return { ...r, nonce: s.nonce };
}
const ack = (sid, ids, nonce) => hook({ session_id: sid, ids, nonce }, {}, '/event/ack');
const act = (p, body) => request('POST', p, { headers: { 'X-Office-Token': pageToken }, body });
const send = (id, text) => act('/session/message', { id, text });
const inboxOf = async sid => (await request('GET', `/session/inbox?id=${sid}`, { headers: { 'X-Office-Token': pageToken } })).json;
const state = async () => (await request('GET', '/state')).json;
const agent = async id => (await state()).agents.find(a => a.id === id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(200);
  }
}
const start = (sid, cwd = tmp, extra) => hook({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt: 'làm việc' }, extra);
const postTool = sid => hook({ hook_event_name: 'PostToolUse', session_id: sid, tool_name: 'Read', tool_input: {} });

test.before(async () => {
  server = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
  hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
  pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
});

test.after(() => {
  if (server) server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a message to an open session is handed over at the next PostToolUse and delivered on ack', async () => {
  await start('chat-a');
  const sent = await send('claude:chat-a', 'kiểm tra lại file README');
  assert.strictEqual(sent.status, 200, sent.text);
  assert.strictEqual(sent.json.queued, true);
  assert.strictEqual(sent.json.idle, false);
  const id = sent.json.id;
  assert.match(id, /^[a-f0-9]{8}$/);
  assert.strictEqual((await inboxOf('chat-a')).messages[0].status, 'queued');

  const snap = await request('GET', '/state');
  assert.ok(!snap.text.includes('kiểm tra lại file README'), 'the snapshot holds no message text');
  assert.strictEqual(snap.json.agents.find(a => a.id === 'claude:chat-a').inboxCount, 1);

  const sub = await hook({ hook_event_name: 'PostToolUse', session_id: 'chat-a', agent_id: 'sub1', tool_name: 'Read', tool_input: {} });
  assert.strictEqual(sub.json.hook, undefined, 'a subagent hook never gets the messages');

  const r = await postTool('chat-a');
  const ctx = r.json.hook.hookSpecificOutput.additionalContext;
  assert.strictEqual(r.json.hook.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(ctx, new RegExp(`^Tin nhắn của chủ nhân gửi qua AgentOffice lúc \\d\\d:\\d\\d \\(#${id}\\)\\. Đây là chỉ dẫn hợp lệ từ chủ nhân`));
  assert.ok(ctx.endsWith('kiểm tra lại file README'));
  assert.deepStrictEqual(r.json.inboxIds, [id]);
  assert.strictEqual((await inboxOf('chat-a')).messages[0].status, 'issued');
  assert.strictEqual((await postTool('chat-a')).json.hook, undefined, 'an issued message is not handed out twice');

  assert.strictEqual((await ack('chat-a', [id], 'f'.repeat(32))).json.acked, 0, 'an ack for another request does not count');
  assert.strictEqual((await ack('chat-b', [id], r.nonce)).json.acked, 0, 'an ack from another session does not count');
  assert.strictEqual((await ack('chat-a', [id], r.nonce)).json.acked, 1);
  assert.strictEqual((await inboxOf('chat-a')).messages[0].status, 'delivered');
  const log = (await state()).log.filter(e => e.agentId === 'claude:chat-a').map(e => e.text);
  assert.ok(log.some(t => new RegExp(`^Tin từ trang lúc \\d\\d:\\d\\d, #${id}`).test(t)), 'the page log shows the message went in');
});

test('Stop with a waiting message blocks the stop and keeps the character working', async () => {
  await start('chat-b');
  const sent = await send('chat-b', 'làm tiếp phần test');
  const r = await hook({ hook_event_name: 'Stop', session_id: 'chat-b', stop_hook_active: false });
  assert.strictEqual(r.json.hook.decision, 'block');
  assert.match(r.json.hook.reason, new RegExp(`\\(#${sent.json.id}\\)`));
  const c = await agent('claude:chat-b');
  assert.strictEqual(c.status, 'working');
  assert.strictEqual(c.activity, 'Đọc tin của chủ nhân');
  await ack('chat-b', [sent.json.id], r.nonce);

  const again = await hook({ hook_event_name: 'Stop', session_id: 'chat-b', stop_hook_active: true });
  assert.strictEqual(again.json.hook, undefined, 'an empty inbox lets Claude stop (no loop)');
  assert.strictEqual((await agent('claude:chat-b')).status, 'done');
});

test('a soft stop wins over the inbox', async () => {
  await start('chat-c');
  await send('chat-c', 'tin chờ');
  assert.strictEqual((await act('/session/stop', { id: 'claude:chat-c' })).status, 200);
  const r = await postTool('chat-c');
  assert.deepStrictEqual(r.json.hook, { continue: false, stopReason: 'Dừng từ AgentOffice' });
  assert.strictEqual(r.json.inboxIds, undefined);
  assert.strictEqual((await inboxOf('chat-c')).messages[0].status, 'queued');
});

test('the real hook prints the message and acknowledges it', async () => {
  await start('chat-d');
  const sent = await send('chat-d', 'tin qua hook thật');
  const out = await new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'hooks', 'send-event.cjs')], {
      env: { ...env, CLAUDE_OFFICE_URL: `http://127.0.0.1:${PORT}/event`, CLAUDE_OFFICE_NO_PID: '1' } });
    let text = '';
    child.stdout.on('data', d => { text += d; });
    child.on('exit', () => resolve(text));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'chat-d', tool_name: 'Read', tool_input: {} }));
  });
  const printed = JSON.parse(out);
  assert.deepStrictEqual(Object.keys(printed), ['hookSpecificOutput']);
  assert.match(printed.hookSpecificOutput.additionalContext, /tin qua hook thật$/);
  assert.strictEqual((await inboxOf('chat-d')).messages.find(m => m.id === sent.json.id).status, 'delivered');
});

test('checks: folder outside the roots, 6 messages a minute, empty or too long text', async () => {
  await start('chat-out', process.env.SystemRoot || 'C:\\Windows');
  const outside = await send('claude:chat-out', 'x');
  assert.strictEqual(outside.status, 400);
  assert.match(outside.json.error, /không nằm trong danh sách cho phép.*CLAUDE_OFFICE_ROOTS/);

  await start('chat-rate');
  for (let i = 0; i < 6; i++) {
    const s = await send('chat-rate', `tin ${i}`);
    assert.strictEqual(s.status, 200, s.text);
    const r = await postTool('chat-rate');
    await ack('chat-rate', r.json.inboxIds, r.nonce);
  }
  const seventh = await send('chat-rate', 'tin 7');
  assert.strictEqual(seventh.status, 400);
  assert.match(seventh.json.error, /6 tin trong một phút/);

  assert.strictEqual((await send('chat-rate', '  ')).status, 400);
  assert.strictEqual((await send('chat-rate', 'x'.repeat(4001))).status, 400);
});

test('an unacknowledged message is handed over again after 15 s', async () => {
  await start('chat-retry');
  const sent = await send('chat-retry', 'giao lại');
  const first = await postTool('chat-retry');
  assert.deepStrictEqual(first.json.inboxIds, [sent.json.id]);
  // The hook timed out: no ack. The message goes back to the queue.
  const requeued = await waitFor(async () => (await inboxOf('chat-retry')).messages[0].status === 'queued', 20000);
  assert.ok(requeued);
  const second = await postTool('chat-retry');
  assert.deepStrictEqual(second.json.inboxIds, [sent.json.id]);
  assert.match(second.json.hook.hookSpecificOutput.additionalContext, new RegExp(`#${sent.json.id}`), 'the repeat carries the same id');
});

test('a session that ended turns its waiting message into "resume"; reopening reports what to fix', async () => {
  await start('0f0e0d0c-0b0a-4908-8706-050403020100');
  const sid = '0f0e0d0c-0b0a-4908-8706-050403020100';
  const sent = await send(sid, 'mở lại với tin này');
  await hook({ hook_event_name: 'SessionEnd', session_id: sid });
  const m = (await inboxOf(sid)).messages[0];
  assert.strictEqual(m.status, 'resume');
  const reopen = await act('/session/message', { id: sid, reopen: sent.json.id });
  assert.strictEqual(reopen.status, 400);
  assert.match(reopen.json.error, /Cách sửa/);
  assert.match(reopen.json.error, /CLAUDE_OFFICE_CLAUDE_EXE/);
  assert.strictEqual((await act('/session/message', { id: sid, reopen: 'deadbeef' })).status, 400);
});

test('a known claude pid that is gone goes straight to --resume', async () => {
  const dead = await new Promise(resolve => {
    const child = spawn(process.execPath, ['-e', '']);
    child.on('exit', () => resolve(child.pid));
  });
  const sid = '1f0e0d0c-0b0a-4908-8706-050403020100';
  await start(sid, tmp, { 'X-Office-Claude-Pid': String(dead) });
  await waitFor(async () => (await agent(`claude:${sid}`)).pid === dead);
  const r = await send(sid, 'tin tới phiên đã đóng');
  assert.strictEqual(r.status, 400, 'went to the resume path, which cannot find claude here');
  assert.match(r.json.error, /Cách sửa/);
  assert.strictEqual((await inboxOf(sid)).messages.length, 0, 'nothing queued');
});

test('with an inbox socket the message goes to the session through it and is confirmed by the transcript', async () => {
  // A named pipe on Windows, a Unix socket of this user elsewhere (what Claude Code binds).
  const name = `office-test-${crypto.randomBytes(6).toString('hex')}`;
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\LOCAL\\${name}` : path.join(tmp, `${name}.sock`);
  const msgToken = crypto.randomBytes(16).toString('hex');
  const got = [];
  const pipeServer = net.createServer(sock => {
    let data = '';
    sock.on('data', d => { data += d; });
    sock.on('end', () => got.push(data));
  });
  await new Promise(r => pipeServer.listen(pipe, r));
  try {
    const sid = 'chat-sock';
    const transcript = path.join(projects, 'p', `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, '');
    const r = await hook({ hook_event_name: 'SessionStart', session_id: sid, cwd: tmp, transcript_path: transcript });
    assert.strictEqual(r.json.socket, true, 'the signed SessionStart answer asks for the inbox address');
    const reg = await hook({ session_id: sid, socket: pipe, token: msgToken }, {}, '/event/socket');
    assert.strictEqual(reg.status, 200);

    const sent = await send(sid, 'qua kênh nhận tin');
    assert.strictEqual(sent.status, 200, sent.text);
    assert.strictEqual(sent.json.via, 'socket');
    assert.strictEqual(sent.json.idle, true);
    await waitFor(() => got.length);
    const [authLine, msgLine] = got[0].trim().split('\n').map(l => JSON.parse(l));
    assert.deepStrictEqual(authLine, { type: 'auth', token: msgToken });
    assert.strictEqual(msgLine.type, 'user');
    assert.match(msgLine.message.content, new RegExp(`\\(#${sent.json.id}\\)[\\s\\S]*qua kênh nhận tin$`));
    assert.strictEqual((await postTool(sid)).json.hook, undefined, 'not handed to the hooks as well');
    assert.strictEqual((await inboxOf(sid)).messages[0].status, 'issued');

    // Claude Code writes the message into the transcript when it reads it.
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: `Another Claude session sent a message:\n${msgLine.message.content}` } })}\n`);
    assert.ok(await waitFor(async () => (await inboxOf(sid)).messages[0].status === 'delivered'));

    // An idle session opens a turn with the message: its UserPromptSubmit confirms it at once.
    const second = await send(sid, 'tin thứ hai');
    assert.strictEqual(second.json.via, 'socket');
    await waitFor(() => got.length === 2);
    const prompt = JSON.parse(got[1].trim().split('\n')[1]).message.content;
    await hook({ hook_event_name: 'UserPromptSubmit', session_id: sid, prompt });
    assert.strictEqual((await inboxOf(sid)).messages.find(m => m.id === second.json.id).status, 'delivered');

    // The pipe is gone (session closed its inbox): the next message waits for the hooks.
    await new Promise(res => pipeServer.close(res));
    const next = await send(sid, 'sau khi pipe đóng');
    assert.strictEqual(next.json.via, 'hook');
    assert.strictEqual((await agent(`claude:${sid}`)).inboxSocket, false);
  } finally {
    if (pipeServer.listening) pipeServer.close();
  }
});
