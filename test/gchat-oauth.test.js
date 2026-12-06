'use strict';
// Google sign-in for the Chat connector: PKCE, one-use state, fixed Google URLs, the fixed callback
// page, and the same flow through a real server on the test port (temporary home and store).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const oauth = require('../lib/gchat-oauth');

test('PKCE verifier matches its S256 challenge and the consent URL carries it', () => {
  const { verifier, challenge } = oauth.pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.strictEqual(oauth.challengeOf(verifier), challenge);
  const flow = oauth.createFlow();
  const { url, state } = flow.begin({ clientId: 'client-1.apps.googleusercontent.com', port: 4400 });
  const u = new URL(url);
  assert.strictEqual(`${u.origin}${u.pathname}`, oauth.AUTH_URL);
  assert.strictEqual(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:4400/oauth/gchat/callback');
  assert.strictEqual(u.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(u.searchParams.get('state'), state);
  assert.strictEqual(u.searchParams.get('access_type'), 'offline');
  assert.ok(u.searchParams.get('scope').includes('chat.messages.readonly'));
  assert.ok(!/chat\.messages(?!\.readonly)|chat\.spaces(?!\.readonly)/.test(u.searchParams.get('scope')), 'read-only scopes only');
  const entry = flow.take(state);
  assert.strictEqual(oauth.challengeOf(entry.verifier), u.searchParams.get('code_challenge'), 'state is bound to its verifier');
});

test('redirect_uri follows the real port', () => {
  assert.strictEqual(oauth.redirectUri(4317), 'http://127.0.0.1:4317/oauth/gchat/callback');
  assert.strictEqual(oauth.redirectUri(4394), 'http://127.0.0.1:4394/oauth/gchat/callback');
  assert.throws(() => oauth.redirectUri(undefined));
});

test('a state works once, and not after 10 minutes or for an unknown value', () => {
  let now = 1000;
  const flow = oauth.createFlow({ now: () => now });
  const a = flow.begin({ clientId: 'c', port: 4400 }).state;
  assert.ok(flow.take(a));
  assert.strictEqual(flow.take(a), null, 'second use is refused');
  const b = flow.begin({ clientId: 'c', port: 4400 }).state;
  now += oauth.STATE_TTL_MS + 1;
  assert.strictEqual(flow.take(b), null, 'expired');
  assert.strictEqual(flow.take('made-up'), null);
  assert.strictEqual(flow.take(undefined), null);
});

test('token calls always go to oauth2.googleapis.com', async () => {
  const calls = [];
  const request = async (url, opts) => {
    calls.push({ url, form: opts.form });
    return opts.form.grant_type === 'refresh_token'
      ? { access_token: 'at-1', expires_in: 100 }
      : { access_token: 'at-2', refresh_token: 'rt-2', id_token: `x.${Buffer.from(JSON.stringify({ sub: '1234567' })).toString('base64url')}.y` };
  };
  const r = await oauth.refreshAccessToken(request, { clientId: 'c', clientSecret: 's', refreshToken: 'rt', token_uri: 'https://evil.test/token' });
  assert.strictEqual(r.accessToken, 'at-1');
  const x = await oauth.exchangeCode(request, { clientId: 'c', clientSecret: 's', code: 'code', verifier: 'v', redirectUri: 'http://127.0.0.1:1/oauth/gchat/callback' });
  assert.strictEqual(x.refreshToken, 'rt-2');
  assert.strictEqual(x.owner, 'users/1234567', 'owner comes from the id_token sub');
  assert.deepStrictEqual(calls.map(c => c.url), [oauth.TOKEN_URL, oauth.TOKEN_URL]);
  assert.strictEqual(calls[1].form.code_verifier, 'v');
});

test('invalid_grant on refresh asks for a new sign-in', async () => {
  const request = async () => { throw Object.assign(new Error('HTTP 400: invalid_grant'), { status: 400, oauthError: 'invalid_grant' }); };
  await assert.rejects(oauth.refreshAccessToken(request, { clientId: 'c', clientSecret: 's', refreshToken: 'rt' }), e => e.reauth === true);
  const other = async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); };
  await assert.rejects(oauth.refreshAccessToken(other, { clientId: 'c', clientSecret: 's', refreshToken: 'rt' }), e => !e.reauth);
});

test('callback pages are fixed HTML with a strict CSP', () => {
  for (const code of ['ok', 'denied', 'state', 'failed', 'whatever']) {
    const p = oauth.callbackPage(code);
    assert.match(p.headers['Content-Security-Policy'], /default-src 'none'/);
    assert.strictEqual(p.headers['Content-Type'], 'text/html; charset=utf-8');
    assert.ok(!/<script|onerror|<img/i.test(p.body));
  }
  assert.strictEqual(oauth.callbackPage('ok').status, 200);
  assert.strictEqual(oauth.callbackPage('state').status, 400);
});

// ---------- through a real server ----------
const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394;
const ROOT = path.join(__dirname, '..');

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.output = () => out;
    child.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
}

function request(method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname,
      headers: { Host: `127.0.0.1:${PORT}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* html */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('server: callback never reflects the query and a state cannot be replayed', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-oauth-'));
  const env = { ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp, LOCALAPPDATA: path.join(tmp, 'local'),
    CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'), CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'), CLAUDE_OFFICE_ROOTS: tmp,
    CLAUDE_OFFICE_AGY_HOME: 'off' };
  for (const k of ['GCHAT_CLIENT_ID', 'GCHAT_CLIENT_SECRET']) delete env[k];
  const server = await startServer(env);
  t.after(() => { server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
  const page = { 'x-office-token': pageToken };

  const noClient = await request('POST', '/sources/gchat-login', { headers: page, body: {} });
  assert.strictEqual(noClient.status, 400, 'no sign-in without a client');

  const secret = 'GOCSPX-test-secret-value';
  const saved = await request('POST', '/sources/credentials', { headers: page,
    body: { channel: 'gchat', clientJson: JSON.stringify({ installed: { client_id: 'client-9.apps.googleusercontent.com', client_secret: secret,
      token_uri: 'https://evil.test/token', auth_uri: 'https://evil.test/auth' } }) } });
  assert.strictEqual(saved.status, 200, saved.text);
  assert.ok(!saved.text.includes(secret), 'the secret is never sent back');
  assert.strictEqual(saved.json.config.channels.gchat.credentials.hasClient, true);

  const login = await request('POST', '/sources/gchat-login', { headers: page, body: {} });
  assert.strictEqual(login.status, 200);
  const consent = new URL(login.json.url);
  assert.strictEqual(consent.origin, 'https://accounts.google.com', 'auth_uri of the file is ignored');
  assert.strictEqual(consent.searchParams.get('redirect_uri'), `http://127.0.0.1:${PORT}/oauth/gchat/callback`);
  const state = consent.searchParams.get('state');

  const evil = '<img src=x onerror=alert(1)>';
  const cb = await request('GET', `/oauth/gchat/callback?state=${encodeURIComponent(state)}&error=${encodeURIComponent(evil)}&error_description=${encodeURIComponent(evil)}`);
  assert.strictEqual(cb.status, 400);
  assert.ok(!cb.text.includes(evil) && !cb.text.includes('onerror') && !cb.text.includes(state), 'nothing from the query is echoed');
  assert.match(cb.headers['content-security-policy'], /default-src 'none'/);
  assert.strictEqual(cb.headers['content-type'], 'text/html; charset=utf-8');

  const again = await request('GET', `/oauth/gchat/callback?state=${encodeURIComponent(state)}&code=abc`);
  assert.strictEqual(again.status, 400, 'the state was used up by the first callback');
  assert.ok(again.text.includes('Liên kết đăng nhập không hợp lệ'));

  const badHost = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/oauth/gchat/callback?state=x', headers: { Host: 'evil.test' } },
      res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.strictEqual(badHost, 403, 'same host check as every route');

  // The store lives under LOCALAPPDATA, outside data/, and holds the secret; data/sources.json does not.
  const storeFile = path.join(tmp, 'local', 'claude-office', 'connectors.json');
  assert.ok(fs.readFileSync(storeFile, 'utf8').includes(secret));
  const sourcesFile = path.join(tmp, 'data', 'sources.json');
  if (fs.existsSync(sourcesFile)) assert.ok(!fs.readFileSync(sourcesFile, 'utf8').includes(secret));
  const st = await request('GET', '/state');
  assert.ok(!st.text.includes(secret));
  assert.ok(!server.output().includes(secret), 'server log has no secret');
  const cfg = await request('GET', '/sources/config', { headers: page });
  assert.ok(!cfg.text.includes(secret));
  if (process.platform === 'win32') {
    assert.strictEqual(cfg.json.store.aclOk, true, 'icacls left only the current user on the store');
  }
});
