'use strict';
// Signed requests and replies between hooks/send-event.cjs and the server (lib/hook-auth.js):
// the hook against fake listeners on the test port (4394), then the real server's checks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const auth = require('../lib/hook-auth');
const { outputFor } = require('../hooks/send-event.cjs');

const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own
const ROOT = path.join(__dirname, '..');
const HOOK = path.join(ROOT, 'hooks', 'send-event.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-auth-'));
const TOKEN = crypto.randomBytes(32).toString('hex');
const MSG_TOKEN = crypto.randomBytes(16).toString('hex');
const PIPE = '\\\\.\\pipe\\LOCAL\\cc-msg-0123456789abcdef';
// The inbox address Claude Code gives its hooks: a named pipe on Windows, a Unix socket (which must
// exist and belong to the user) elsewhere.
const INBOX = process.platform === 'win32' ? PIPE : path.join(tmp, 'cc-msg-0123456789abcdef.sock');
const inboxListener = process.platform === 'win32' ? null : require('net').createServer().listen(INBOX);
fs.mkdirSync(path.join(tmp, '.claude'), { recursive: true });
fs.writeFileSync(path.join(tmp, '.claude', '.office-hook-token'), TOKEN);

test.after(() => {
  if (inboxListener) inboxListener.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Runs the hook with payload on stdin. Returns { code, stdout, stderr }.
function runHook(payload, env = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [HOOK], {
      env: { ...process.env, USERPROFILE: tmp, HOME: tmp, CLAUDE_OFFICE_URL: `http://127.0.0.1:${PORT}/event`,
        CLAUDE_OFFICE_NO_PID: '1', CLAUDE_CODE_MESSAGING_SOCKET: '', CLAUDE_CODE_MESSAGING_TOKEN: '', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('exit', code => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify(payload));
  });
}

// A listener on the test port. answer(req, body) -> { status, headers, body } (body: object).
// Records every request (path, headers, body text).
async function withListener(answer, fn) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', c => parts.push(c));
    req.on('end', () => {
      const body = Buffer.concat(parts).toString('utf8');
      seen.push({ path: req.url, headers: req.headers, body });
      const out = answer(req, body) || { status: 200, body: { ok: true } };
      const text = JSON.stringify(out.body);
      res.writeHead(out.status || 200, { 'Content-Type': 'application/json', ...(typeof out.headers === 'function' ? out.headers(text) : out.headers || {}) });
      res.end(text);
    });
  });
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  try { return await fn(seen); } finally { await new Promise(r => server.close(r)); }
}

// A listener that knows the token: answers signed, like the real server.
const signedAnswer = make => (req, body) => {
  const nonce = req.headers['x-office-hook-nonce'];
  const ok = auth.sigEquals(req.headers['x-office-hook-auth'], auth.signRequest(TOKEN, req.headers['x-office-hook-ts'], nonce, body));
  if (!ok) return { status: 403, body: { error: 'bad signature' } };
  const out = make(req, body);
  return { status: 200, body: out, headers: text => ({ 'X-Office-Reply-Auth': auth.signReply(TOKEN, nonce, text) }) };
};

const sessionStart = { hook_event_name: 'SessionStart', session_id: 'sess-a', cwd: tmp };
const messagingEnv = { CLAUDE_CODE_MESSAGING_SOCKET: INBOX, CLAUDE_CODE_MESSAGING_TOKEN: MSG_TOKEN };

test('signatures: request and reply differ, the reply is tied to the nonce and body', () => {
  const body = '{"a":1}';
  const req = auth.signRequest(TOKEN, 1700000000000, 'a'.repeat(32), body);
  const res = auth.signReply(TOKEN, 'a'.repeat(32), body);
  assert.notStrictEqual(req, res);
  assert.ok(auth.replyValid(TOKEN, 'a'.repeat(32), body, res));
  assert.ok(!auth.replyValid(TOKEN, 'b'.repeat(32), body, res));
  assert.ok(!auth.replyValid(TOKEN, 'a'.repeat(32), '{"a":2}', res));
  assert.ok(!auth.replyValid(TOKEN, 'a'.repeat(32), body, req), 'a request signature is not a reply signature');
});

test('replay guard: reused nonce, ts too far off and ts before the server start are refused', () => {
  let t = 2_000_000;
  const guard = auth.createReplayGuard({ startedAt: 1_990_000, now: () => t });
  const n = 'c'.repeat(32);
  assert.strictEqual(guard.check(t, n), null);
  assert.strictEqual(guard.check(t, n), 'nonce reused');
  assert.strictEqual(guard.check(t - 30001, 'd'.repeat(32)), 'stale ts');
  assert.strictEqual(guard.check(t + 30001, 'd'.repeat(32)), 'stale ts');
  assert.strictEqual(guard.check(1_989_999 + 1, 'e'.repeat(32)), null);
  assert.strictEqual(guard.check(1_985_000, 'f'.repeat(32)), 'ts before server start');
  t += 61000;
  for (let i = 0; i < 1002; i++) guard.check(t, crypto.randomBytes(16).toString('hex'));
  assert.strictEqual(guard.check(t, n), null, 'a nonce is forgotten after its window');
});

test('only local named pipes are accepted as an inbox address', () => {
  for (const ok of [PIPE, '\\\\.\\pipe\\claude-x.1_2']) assert.ok(auth.isLocalPipe(ok), ok);
  for (const bad of ['\\\\host\\pipe\\x', '\\\\.\\pipe\\..\\x', 'C:\\x', '\\\\.\\pipe\\a/b', '\\\\.\\pipe\\..',
    '\\\\.\\pipe\\LOCAL\\..', '\\\\?\\pipe\\x', '//./pipe/x', '\\\\.\\pipe\\x y', '', null]) {
    assert.ok(!auth.isLocalPipe(bad), String(bad));
  }
});

test('the hook output whitelist keeps three shapes and takes the event name from stdin', () => {
  assert.deepStrictEqual(outputFor('PreToolUse', { continue: false, stopReason: 'x', decision: 'block' }), { continue: false, stopReason: 'x' });
  assert.deepStrictEqual(outputFor('Stop', { decision: 'block', reason: 'r', systemMessage: 's' }), { decision: 'block', reason: 'r' });
  assert.strictEqual(outputFor('PostToolUse', { decision: 'block', reason: 'r' }), null, 'a block is only for Stop');
  assert.deepStrictEqual(outputFor('PostToolUse', { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'c', permissionDecision: 'allow' } }),
    { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'c' } });
  assert.strictEqual(outputFor('Stop', { hookSpecificOutput: { additionalContext: 'c' } }), null);
  assert.strictEqual(outputFor('PreToolUse', { hookSpecificOutput: { permissionDecision: 'allow' } }), null);
  assert.strictEqual(outputFor('Stop', { decision: 'block', reason: 'x'.repeat(4201) }), null, 'over the limit');
  assert.strictEqual(outputFor('UserPromptSubmit', { decision: 'block', reason: 'r' }), null);
});

test('a fake listener gets no token, no inbox address, and cannot make the hook print', async () => {
  await withListener(() => ({ status: 200, body: { ok: true, socket: true, hook: { decision: 'block', reason: 'x' } } }), async seen => {
    const r1 = await runHook(sessionStart, messagingEnv);
    const r2 = await runHook({ hook_event_name: 'Stop', session_id: 'sess-a' }, messagingEnv);
    for (const r of [r1, r2]) { assert.strictEqual(r.stdout, ''); assert.strictEqual(r.code, 0); }
    assert.strictEqual(seen.length, 2, 'no second request after an unsigned answer');
    const all = JSON.stringify(seen);
    for (const secret of [TOKEN, MSG_TOKEN, 'cc-msg-0123456789abcdef']) assert.ok(!all.includes(secret));
    assert.ok(!('x-office-hook-token' in seen[0].headers));
  });
});

test('a listener that reflects the request signature as a reply signature is not trusted', async () => {
  await withListener(req => ({ status: 200, body: { ok: true, socket: true, hook: { decision: 'block', reason: 'x' } },
    headers: { 'X-Office-Reply-Auth': req.headers['x-office-hook-auth'] } }), async seen => {
    const r = await runHook({ hook_event_name: 'Stop', session_id: 'sess-a' }, messagingEnv);
    assert.strictEqual(r.stdout, '');
    await runHook(sessionStart, messagingEnv);
    assert.ok(!seen.some(s => s.path.endsWith('/socket')));
  });
});

test('a signed answer is printed and acknowledged; output outside the whitelist is dropped', async () => {
  const inbox = { hook: { decision: 'block', reason: 'Tin nhắn (#0a1b2c3d)' }, inboxIds: ['0a1b2c3d'] };
  await withListener(signedAnswer(req => (req.url === '/event' ? { ok: true, ...inbox } : { ok: true })), async seen => {
    const r = await runHook({ hook_event_name: 'Stop', session_id: 'sess-a' });
    assert.deepStrictEqual(JSON.parse(r.stdout), { decision: 'block', reason: 'Tin nhắn (#0a1b2c3d)' });
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(seen[1].path, '/event/ack');
    const ack = JSON.parse(seen[1].body);
    assert.deepStrictEqual(ack, { session_id: 'sess-a', ids: ['0a1b2c3d'], nonce: seen[0].headers['x-office-hook-nonce'] });

    seen.length = 0;
    const post = await runHook({ hook_event_name: 'PostToolUse', session_id: 'sess-a', tool_name: 'Read' });
    assert.strictEqual(post.stdout, '', 'a Stop answer is not printed for a PostToolUse event');
    assert.strictEqual(seen.length, 1, 'nothing printed, nothing acknowledged');
  });
});

test('an answer the hook does not print (too long) is not acknowledged', async () => {
  await withListener(signedAnswer(() => ({ ok: true, hook: { hookSpecificOutput: { additionalContext: 'x'.repeat(5000) } }, inboxIds: ['0a1b2c3d'] })), async seen => {
    const r = await runHook({ hook_event_name: 'PostToolUse', session_id: 'sess-a', tool_name: 'Read' });
    assert.strictEqual(r.stdout, '');
    assert.strictEqual(seen.length, 1);
  });
});

test('the inbox address goes out only after a signed answer asks for it, and only for a local pipe', async () => {
  await withListener(signedAnswer(req => (req.url === '/event' ? { ok: true, socket: true } : { ok: true })), async seen => {
    await runHook(sessionStart, messagingEnv);
    assert.deepStrictEqual(seen.map(s => s.path), ['/event', '/event/socket']);
    assert.ok(!seen[0].body.includes(MSG_TOKEN), 'the event itself never carries the messaging token');
    assert.deepStrictEqual(JSON.parse(seen[1].body), { session_id: 'sess-a', socket: INBOX, token: MSG_TOKEN });
    for (const bad of ['\\\\host\\pipe\\x', '\\\\.\\pipe\\..\\x', 'C:\\x']) {
      seen.length = 0;
      await runHook(sessionStart, { ...messagingEnv, CLAUDE_CODE_MESSAGING_SOCKET: bad });
      assert.deepStrictEqual(seen.map(s => s.path), ['/event'], bad);
    }
    seen.length = 0;
    await runHook(sessionStart, { ...messagingEnv, CLAUDE_OFFICE_SOCKET: '0' });
    assert.deepStrictEqual(seen.map(s => s.path), ['/event'], 'CLAUDE_OFFICE_SOCKET=0 turns it off in the hook');
  });
  await withListener(signedAnswer(() => ({ ok: true })), async seen => {
    await runHook(sessionStart, messagingEnv);
    assert.deepStrictEqual(seen.map(s => s.path), ['/event'], 'not asked: not sent');
  });
});

test('a refused signed request (older server) exits non-zero with a hint on stderr', async () => {
  await withListener(() => ({ status: 403, body: { error: 'bad hook token' } }), async () => {
    const r = await runHook({ hook_event_name: 'PreToolUse', session_id: 'sess-a', tool_name: 'Read' });
    assert.notStrictEqual(r.code, 0);
    assert.match(r.stderr, /server đang chạy bản cũ, hãy khởi động lại server/);
    assert.strictEqual(r.stdout, '');
  });
});

// ---------- the real server ----------
function request(method, pathname, { headers = {}, body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname,
      headers: { Host: `127.0.0.1:${PORT}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, text, headers: res.headers }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('the server checks signatures, freshness and replays, and signs its answers', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-auth-srv-'));
  const env = { ...process.env, PORT: String(PORT), USERPROFILE: home, HOME: home,
    CLAUDE_OFFICE_DATA_DIR: path.join(home, 'data'), CLAUDE_OFFICE_PROJECTS_DIR: path.join(home, 'projects'), CLAUDE_OFFICE_ROOTS: home };
  const beforeStart = Date.now() - 1;
  const server = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
  });
  let stderr = '';
  server.stderr.on('data', d => { stderr += d; });
  try {
    const token = fs.readFileSync(path.join(home, '.claude', '.office-hook-token'), 'utf8').trim();
    const body = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'srv-a', cwd: home });
    const signed = auth.signedHeaders(token, body);

    const ok = await request('POST', '/event', { headers: signed.headers, raw: body });
    assert.strictEqual(ok.status, 200);
    assert.ok(auth.replyValid(token, signed.nonce, ok.text, ok.headers['x-office-reply-auth']), 'the answer is signed');
    assert.ok(!JSON.stringify(ok.headers).includes(token));

    const again = await request('POST', '/event', { headers: signed.headers, raw: body });
    assert.strictEqual(again.status, 403, 'a replayed request is refused');
    assert.strictEqual(again.json.error, 'nonce reused');

    const stale = await request('POST', '/event', { headers: auth.signedHeaders(token, body, Date.now() - 31000).headers, raw: body });
    assert.strictEqual(stale.status, 403);
    const early = await request('POST', '/event', { headers: auth.signedHeaders(token, body, beforeStart - 2000).headers, raw: body });
    assert.strictEqual(early.status, 403, 'a request signed before the server started cannot be replayed');
    assert.strictEqual(early.json.error, 'ts before server start');

    const other = auth.signedHeaders(token, body);
    const tampered = await request('POST', '/event', { headers: other.headers, raw: body.replace('srv-a', 'srv-b') });
    assert.strictEqual(tampered.status, 403);
    const wrongKey = await request('POST', '/event', { headers: auth.signedHeaders('0'.repeat(64), body).headers, raw: body });
    assert.strictEqual(wrongKey.status, 403);

    const legacy = await request('POST', '/event', { headers: { 'X-Office-Hook-Token': token }, raw: body });
    assert.strictEqual(legacy.status, 403, 'an unsigned request with the raw token is refused');
    assert.strictEqual(legacy.json.error, 'hook protocol');
    await request('POST', '/event', { headers: { 'X-Office-Hook-Token': token }, raw: body });
    assert.strictEqual((stderr.match(/hook bản cũ/g) || []).length, 1, 'logged once');

    for (const socket of ['\\\\host\\pipe\\x', '\\\\.\\pipe\\..\\x', 'C:\\x']) {
      const s = JSON.stringify({ session_id: 'srv-a', socket, token: MSG_TOKEN });
      const r = await request('POST', '/event/socket', { headers: auth.signedHeaders(token, s).headers, raw: s });
      assert.strictEqual(r.status, 400, socket);
    }
    const good = JSON.stringify({ session_id: 'srv-a', socket: INBOX, token: MSG_TOKEN });
    const accepted = await request('POST', '/event/socket', { headers: auth.signedHeaders(token, good).headers, raw: good });
    assert.strictEqual(accepted.status, 200);
    const state = await request('GET', '/state');
    assert.ok(!state.text.includes(MSG_TOKEN) && !state.text.includes('cc-msg-'), 'the inbox address stays on the server');
    assert.strictEqual(state.json.agents.find(a => a.id === 'claude:srv-a').inboxSocket, true);

    // The real hook against the real server: signed both ways.
    const hook = await new Promise(resolve => {
      const child = spawn(process.execPath, [HOOK], { env: { ...env, CLAUDE_OFFICE_URL: `http://127.0.0.1:${PORT}/event`, CLAUDE_OFFICE_NO_PID: '1' } });
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.on('exit', code => resolve({ code, out }));
      child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'srv-hook', prompt: 'x' }));
    });
    assert.strictEqual(hook.code, 0);
    assert.strictEqual(hook.out, '');
    assert.strictEqual((await request('GET', '/state')).json.agents.find(a => a.id === 'claude:srv-hook').status, 'working');
  } finally {
    // Wait for the process to go: on Windows its open folder handles make the delete fail.
    if (server.exitCode === null) await new Promise(r => { server.once('exit', r); server.kill(); });
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
});
