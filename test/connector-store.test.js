'use strict';
// The office's credential store (lib/connector-store.js) and how lib/sources.js uses it: env before
// store, write-only credentials, https base URLs, a new base URL dropping the old token, the test
// action never sending stored credentials to an unsaved URL, the Google sign-in and refresh, the
// one-time import from the skills, and the scheduler going through the adapter table only.
// External HTTP is a recording stand-in for fetch (no real Jira/GitLab/Google account here).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const cs = require('../lib/connector-store');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-store-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let dirN = 0;
const freshDir = () => path.join(tmp, `s${++dirN}`);

// icacls stand-in: answers the listing with one ACE of the given user.
const fakeIcacls = (user, aces) => async (cmd, args) => (args.length === 1 ? `${args[0]} ${(aces || [`${user}:(F)`]).join('\n    ')}\r\n\r\nSuccessfully processed 1 files\r\n` : 'ok');
const unitStore = (opts = {}) => cs.createStore({ dir: freshDir(), platform: 'win32', user: 'PC\\me', run: fakeIcacls('PC\\me'), ...opts });

// ---------- store ----------
test('environment first, then the store; a half-set env pair is not used', async () => {
  const store = unitStore();
  await store.update(s => { s.jira = { baseUrl: 'https://jira.office', token: 'office-token-1', from: 'office' }; });
  const spec = { env: { baseUrl: 'JIRA_BASE_URL', token: 'JIRA_TOKEN' }, required: ['baseUrl', 'token'] };
  const both = store.resolve('jira', spec, { JIRA_BASE_URL: 'https://jira.env', JIRA_TOKEN: 'env-token-1' });
  assert.deepStrictEqual([both.from, both.baseUrl, both.token, both.configured], ['env', 'https://jira.env', 'env-token-1', true]);
  const half = store.resolve('jira', spec, { JIRA_TOKEN: 'env-token-1' });
  assert.deepStrictEqual([half.from, half.baseUrl, half.token], ['office', 'https://jira.office', 'office-token-1']);
  const none = store.resolve('gitlab', spec, {});
  assert.deepStrictEqual([none.configured, none.from], [false, null]);
});

test('a missing or broken store means configured:false, never a crash', async () => {
  const store = unitStore();
  assert.strictEqual(store.resolve('jira', { required: ['token'] }).configured, false);
  fs.mkdirSync(path.dirname(store.file), { recursive: true });
  fs.writeFileSync(store.file, '{ not json');
  assert.strictEqual(store.resolve('jira', { required: ['token'] }, {}).configured, false);
  assert.strictEqual(store.status().readError, 'corrupt');
  fs.writeFileSync(store.file, JSON.stringify({ jira: { token: 42, baseUrl: ['x'] }, 'Bad Name': { token: 'x' } }));
  assert.deepStrictEqual(store.get('jira'), {}, 'non-string values are dropped');
  fs.writeFileSync(store.file, '[1,2]');
  await store.update(s => { s.jira = { token: 'fresh-token-1' }; });
  assert.strictEqual(store.get('jira').token, 'fresh-token-1');
  assert.ok(fs.readdirSync(path.dirname(store.file)).some(f => f.includes('.corrupt-')), 'the broken file is kept aside');
});

test('a dummy channel works without the store knowing it', async () => {
  const store = unitStore();
  await store.update(s => { s.dummy = { token: 'dummy-token-1', from: 'office' }; });
  const c = store.resolve('dummy', { env: { token: 'DUMMY_TOKEN' }, required: ['token'] }, {});
  assert.deepStrictEqual([c.configured, c.token, c.from], [true, 'dummy-token-1', 'office']);
});

test('two concurrent writes (sign-in callback and a page save) are both kept', async () => {
  const store = unitStore();
  const slow = store.update(async s => { await new Promise(r => setTimeout(r, 30)); s.gchat = { refreshToken: 'rt-from-callback' }; });
  const fast = store.update(s => { s.jira = { baseUrl: 'https://jira.x', token: 'page-token-1' }; });
  await Promise.all([slow, fast]);
  const onDisk = JSON.parse(fs.readFileSync(store.file, 'utf8'));
  assert.strictEqual(onDisk.gchat.refreshToken, 'rt-from-callback');
  assert.strictEqual(onDisk.jira.token, 'page-token-1');
  // A failing writer does not block the queue.
  await assert.rejects(store.update(() => { throw new Error('nope'); }));
  await store.update(s => { s.gitlab = { token: 'after-failure' }; });
  assert.strictEqual(store.get('gitlab').token, 'after-failure');
});

test('ACL check: exactly one full-control entry of the current user', async () => {
  assert.ok(cs.onlyUserAce(['PC\\me:(F)'], 'PC\\me'));
  assert.ok(cs.onlyUserAce(['PC\\me:(OI)(CI)(F)'], 'pc\\ME'));
  assert.ok(!cs.onlyUserAce(['PC\\me:(F)', 'BUILTIN\\Administrators:(F)'], 'PC\\me'));
  assert.ok(!cs.onlyUserAce(['PC\\other:(F)'], 'PC\\me'));
  assert.ok(!cs.onlyUserAce(['PC\\me:(R)'], 'PC\\me'));
  assert.deepStrictEqual(cs.parseIcacls('C:\\x\\f.json PC\\me:(F)\r\n                BUILTIN\\Users:(R)\r\n\r\nSuccessfully processed 1 files', 'C:\\x\\f.json'),
    ['PC\\me:(F)', 'BUILTIN\\Users:(R)']);
  const store = unitStore({ run: fakeIcacls('PC\\me', ['PC\\me:(F)', 'Everyone:(R)']) });
  const warn = console.warn;
  console.warn = () => {};
  try { await store.update(s => { s.jira = { token: 'acl-token-1' }; }); } finally { console.warn = warn; }
  assert.strictEqual(store.status().acl.ok, false, 'an extra entry is reported for the page warning');
});

test('real icacls leaves only the current user on the store (Windows)', { skip: process.platform !== 'win32' }, async () => {
  const store = cs.createStore({ dir: freshDir() });
  await store.update(s => { s.jira = { token: 'real-acl-token-1' }; });
  assert.strictEqual(store.status().acl.ok, true, JSON.stringify(store.status().acl));
  const out = execFileSync('icacls', [store.file], { encoding: 'latin1' });
  const aces = cs.parseIcacls(out, store.file);
  assert.strictEqual(aces.length, 1, out);
  assert.ok(aces[0].toLowerCase().startsWith(cs.currentUser().toLowerCase()), out);
});

test('the store lives in LOCALAPPDATA on Windows, ~/.config elsewhere', () => {
  assert.strictEqual(cs.defaultDir({ LOCALAPPDATA: 'C:\\L' }, 'win32'), path.join('C:\\L', 'claude-office'));
  assert.strictEqual(cs.defaultDir({ HOME: '/home/u' }, 'linux'), path.join('/home/u', '.config', 'claude-office'));
});

test('base URLs: https only, no user info, query or fragment', () => {
  assert.strictEqual(cs.httpsBaseUrl(' https://jira.x/jira/ '), 'https://jira.x/jira');
  for (const bad of ['http://jira.x', 'ftp://jira.x', 'javascript:alert(1)', 'https://u:p@jira.x', 'https://jira.x/?a=1', 'jira.x', '']) {
    assert.throws(() => cs.httpsBaseUrl(bad), bad);
  }
});

// ---------- lib/sources.js with the store ----------
const local = path.join(tmp, 'local');
const home = path.join(tmp, 'home');
const PORT = 4499;
Object.assign(process.env, { LOCALAPPDATA: local, HOME: home, USERPROFILE: home });
for (const k of ['JIRA_BASE_URL', 'JIRA_TOKEN', 'GITLAB_BASE_URL', 'GITLAB_TOKEN', 'GITLAB_DEFAULT_GROUP', 'GCHAT_CLIENT_ID', 'GCHAT_CLIENT_SECRET']) delete process.env[k];

// Everything printed while lib/sources.js runs, to check that no secret reaches a log.
const printed = [];
for (const m of ['log', 'warn', 'error']) {
  const orig = console[m];
  console[m] = (...a) => { printed.push(a.join(' ')); if (process.env.SHOW_LOGS) orig(...a); };
}

// Recording fetch: routes[] are [test(url), handler(url, opts) -> {status, body}].
const calls = [];
let routes = [];
globalThis.fetch = async (url, opts = {}) => {
  const body = opts.body ? String(opts.body) : '';
  calls.push({ url: String(url), headers: { ...(opts.headers || {}) }, body });
  const r = routes.find(([m]) => m(String(url)));
  if (!r) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const { status = 200, body: out } = await r[1](String(url), opts);
  return new Response(JSON.stringify(out), { status, headers: { 'Content-Type': 'application/json' } });
};
const host = h => url => new URL(url).host === h;

const tasks = [];
const logs = [];
const sources = require('../lib/sources');
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true }); // server.js creates it before init
sources.init({
  DATA_DIR: path.join(tmp, 'data'), PORT,
  modules: { tasks: { createTask: async t => { tasks.push(t); return { receivedAt: Date.now() }; } } },
  addLog: (agent, m) => logs.push(m), broadcast() {},
});
const act = (p, body = {}) => sources.actions[p](body).then(r => r.body);
const config = () => sources.gets['/sources/config']();
const SECRETS = new Set();
const secret = s => { SECRETS.add(s); return s; };

function assertNoSecrets(text, where) {
  for (const s of SECRETS) assert.ok(!String(text).includes(s), `${where} contains a secret`);
}

test('credentials are write only and never reach the page, data/sources.json or the snapshot', async () => {
  const tok = secret('jira-token-AAAA1111');
  const out = await act('/sources/credentials', { channel: 'jira', baseUrl: 'https://jira.test/', token: tok });
  const view = out.config.channels.jira.credentials;
  assert.deepStrictEqual([view.configured, view.from, view.baseUrl, view.hasToken], [true, 'office', 'https://jira.test', true]);
  assertNoSecrets(JSON.stringify(out), 'config view');
  assertNoSecrets(JSON.stringify(sources.snapshot()), 'snapshot');
  await act('/sources/save', { channel: 'jira', enabled: false });
  assertNoSecrets(fs.readFileSync(path.join(tmp, 'data', 'sources.json'), 'utf8'), 'data/sources.json');
});

test('http:// base URLs are refused', async () => {
  await assert.rejects(act('/sources/credentials', { channel: 'gitlab', baseUrl: 'http://gitlab.test', token: 'gitlab-token-1' }), /https/);
  assert.strictEqual((await config()).channels.gitlab.credentials.configured, false);
});

test('a new base URL without a token drops the stored token', async () => {
  const out = await act('/sources/credentials', { channel: 'jira', baseUrl: 'https://jira-other.test' });
  const view = out.config.channels.jira.credentials;
  assert.deepStrictEqual([view.configured, view.baseUrl, view.hasToken], [false, 'https://jira-other.test', false]);
  // Same URL again with a token: configured.
  const tok = secret('jira-token-BBBB2222');
  const back = await act('/sources/credentials', { channel: 'jira', baseUrl: 'https://jira.test', token: tok });
  assert.strictEqual(back.config.channels.jira.credentials.configured, true);
  // Same URL without token keeps the token.
  const same = await act('/sources/credentials', { channel: 'jira', baseUrl: 'https://jira.test' });
  assert.strictEqual(same.config.channels.jira.credentials.configured, true);
});

test('the test action never sends stored credentials to an unsaved base URL', async () => {
  routes = [
    [host('jira.test'), url => (url.includes('/myself') ? { body: { name: 'owner' } } : { body: { total: 0, issues: [] } })],
    [host('evil.test'), () => ({ body: { name: 'evil' } })],
  ];
  calls.length = 0;
  const r = await act('/sources/test', { channel: 'jira', baseUrl: 'https://evil.test' });
  assert.strictEqual(r.ok, true, r.message);
  assert.ok(calls.length > 0);
  assert.ok(calls.every(c => new URL(c.url).host === 'jira.test'), 'only the saved URL is called');
  assert.ok(calls[0].url.endsWith('/rest/api/2/myself'), 'light endpoint first');
  // http override is refused before any call.
  calls.length = 0;
  const h = await act('/sources/test', { channel: 'jira', baseUrl: 'http://evil.test' });
  assert.strictEqual(h.ok, false);
  assert.strictEqual(calls.length, 0);
  // A new URL with its own token: that token only, never the stored one.
  const typed = 'typed-token-CCCC3333';
  const o = await act('/sources/test', { channel: 'jira', baseUrl: 'https://evil.test', token: typed });
  assert.strictEqual(o.ok, true, o.message);
  assert.ok(calls.every(c => new URL(c.url).host === 'evil.test' && c.headers.Authorization === `Bearer ${typed}`));
  assertNoSecrets(JSON.stringify(calls.map(c => c.headers)), 'headers sent to the unsaved URL');
  // Meaningful errors: 401 and a network failure.
  routes = [[host('jira.test'), () => ({ status: 401, body: { errorMessages: ['nope'] } })]];
  const denied = await act('/sources/test', { channel: 'jira' });
  assert.match(denied.message, /401/);
  routes = [];
  const down = await act('/sources/test', { channel: 'jira' });
  assert.match(down.message, /Không kết nối được/);
  assert.ok(!/skill/i.test(denied.message + down.message));
});

test('the scheduler reads a channel only through CONNECTORS[channel].fetch', async () => {
  const orig = sources.CONNECTORS.gitlab;
  let fetched = 0;
  sources.CONNECTORS.gitlab = {
    creds: () => ({ configured: true }),
    test: async () => ({ pingMs: 0, who: '' }),
    fetch: async () => { fetched++; return { items: [{ externalId: 'dummy-1', title: 'Dummy', url: '', prompt: 'p' }] }; },
  };
  try {
    calls.length = 0;
    await act('/sources/save', { channel: 'gitlab', enabled: true, route: 'queue' });
    const out = await act('/sources/sync');
    assert.strictEqual(fetched, 1);
    assert.ok(out.results.some(r => r.channel === 'gitlab' && r.created === 1));
    assert.ok(tasks.some(t => t.externalId === 'dummy-1'));
    assert.strictEqual(calls.length, 0, 'no other network path');
  } finally {
    sources.CONNECTORS.gitlab = orig;
    await act('/sources/save', { channel: 'gitlab', enabled: false });
  }
});

test('Jira prompts carry the description and name no skill', async () => {
  routes = [[host('jira.test'), () => ({ body: { total: 1, issues: [{ key: 'ABC-1', fields: {
    summary: 'Sửa lỗi', description: 'Mô tả chi tiết của issue', status: { name: 'Open' }, priority: { name: 'High' }, issuetype: { name: 'Bug' } } }] } })]];
  tasks.length = 0;
  await act('/sources/save', { channel: 'jira', enabled: true });
  await act('/sources/sync');
  await act('/sources/save', { channel: 'jira', enabled: false });
  const t = tasks.find(x => x.externalId === 'ABC-1');
  assert.ok(t, 'task created');
  assert.ok(t.prompt.includes('Mô tả chi tiết của issue'));
  assert.ok(t.prompt.includes('công cụ chỉ đọc sẵn có (MCP/CLI/API)'));
  assert.ok(!/skill/i.test(t.prompt));
  assert.match(t.prompt, /Không sửa, chuyển trạng thái hay bình luận/);
});

// ---------- Google Chat ----------
const CLIENT_ID = 'client-7.apps.googleusercontent.com';
const idToken = sub => `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;

// GET /oauth/gchat/callback?<query> through the module's raw handler; resolves with the response.
function callback(query) {
  return new Promise(resolve => {
    const res = {
      headersSent: false,
      writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; },
      end(body) { this.body = body; resolve(this); },
    };
    assert.ok(sources.handleRaw({ method: 'GET', url: `/oauth/gchat/callback?${query}` }, res, '/oauth/gchat/callback'));
  });
}

test('Google sign-in: PKCE verifier sent, refresh token stored, cursors and cache follow', async () => {
  const clientSecret = secret('GOCSPX-unit-secret-1');
  await act('/sources/credentials', { channel: 'gchat', clientJson: JSON.stringify({ installed: {
    client_id: CLIENT_ID, client_secret: clientSecret, token_uri: 'https://evil.test/token' } }) });
  const { url } = await act('/sources/gchat-login');
  const consent = new URL(url);
  assert.strictEqual(consent.searchParams.get('redirect_uri'), `http://127.0.0.1:${PORT}/oauth/gchat/callback`);
  const refresh = secret('rt-unit-refresh-1');
  routes = [[host('oauth2.googleapis.com'), () => ({ body: { access_token: secret('at-unit-access-1'), expires_in: 3600, refresh_token: refresh, id_token: idToken('42') } })]];
  calls.length = 0;
  const res = await callback(`state=${consent.searchParams.get('state')}&code=the-code`);
  assert.strictEqual(res.status, 200, res.body);
  const form = new URLSearchParams(calls[0].body);
  const challenge = require('../lib/gchat-oauth').challengeOf(form.get('code_verifier'));
  assert.strictEqual(challenge, consent.searchParams.get('code_challenge'), 'the verifier of this sign-in');
  assert.strictEqual(new URL(calls[0].url).host, 'oauth2.googleapis.com');
  const view = (await config()).channels.gchat.credentials;
  assert.deepStrictEqual([view.configured, view.signedIn, view.ownerKnown, view.needsReauth], [true, true, true, false]);
  // Replay of the same state is refused.
  const replay = await callback(`state=${consent.searchParams.get('state')}&code=the-code`);
  assert.strictEqual(replay.status, 400);
});

test('callback and a page save at the same time: both are kept', async () => {
  const { url } = await act('/sources/gchat-login');
  const state = new URL(url).searchParams.get('state');
  const refresh = secret('rt-unit-refresh-2');
  routes = [[host('oauth2.googleapis.com'), async () => { await new Promise(r => setTimeout(r, 40)); return { body: { access_token: 'at-x-123456', refresh_token: refresh, id_token: idToken('42') } }; }]];
  const tok = secret('gitlab-token-DDDD4444');
  const [res] = await Promise.all([
    callback(`state=${state}&code=c2`),
    act('/sources/credentials', { channel: 'gitlab', baseUrl: 'https://gitlab.test', token: tok }),
  ]);
  assert.strictEqual(res.status, 200);
  const file = JSON.parse(fs.readFileSync(path.join(local, 'claude-office', 'connectors.json'), 'utf8'));
  assert.strictEqual(file.gchat.refreshToken, refresh);
  assert.strictEqual(file.gitlab.token, tok);
});

test('refresh ignores the token_uri of the client file and invalid_grant asks for a new sign-in', async () => {
  // Saving the same client again clears the cached access token (and keeps the refresh token).
  await act('/sources/credentials', { channel: 'gchat', clientId: CLIENT_ID, clientSecret: 'GOCSPX-unit-secret-1' });
  routes = [[host('oauth2.googleapis.com'), () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } })]];
  calls.length = 0;
  const r = await act('/sources/test', { channel: 'gchat' });
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /Đăng nhập lại Google/);
  assert.ok(calls.length >= 1 && calls.every(c => new URL(c.url).host === 'oauth2.googleapis.com'), 'never the file\'s token_uri');
  const view = (await config()).channels.gchat.credentials;
  assert.deepStrictEqual([view.configured, view.signedIn, view.needsReauth], [false, false, true]);
  const file = JSON.parse(fs.readFileSync(path.join(local, 'claude-office', 'connectors.json'), 'utf8'));
  assert.strictEqual(file.gchat.refreshToken, undefined, 'the dead refresh token is removed');
  const st = sources.snapshot().sources.channels.find(c => c.key === 'gchat');
  assert.ok(st);
});

test('chat tasks carry the thread context; e-mail cursors move to the space name', async () => {
  const { url } = await act('/sources/gchat-login');
  routes = [[host('oauth2.googleapis.com'), () => ({ body: { access_token: 'at-chat-123456', refresh_token: secret('rt-unit-refresh-3'), id_token: idToken('42') } })]];
  await callback(`state=${new URL(url).searchParams.get('state')}&code=c3`);
  const oldCursor = new Date(Date.now() - 3600000).toISOString();
  const cfgFile = path.join(tmp, 'data', 'sources.json');
  // An older config: a DM target and cursor keyed by e-mail.
  await act('/sources/save', { channel: 'gchat', enabled: false, spaces: ['spaces/AAA', 'boss@example.com'], keywords: '#claude', ownerOnly: true });
  const raw = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.deepStrictEqual(raw.channels.gchat.spaces, ['spaces/AAA', 'boss@example.com']);
  const msgTime = new Date().toISOString();
  routes = [
    [host('oauth2.googleapis.com'), () => ({ body: { access_token: 'at-chat-123456', expires_in: 3600 } })],
    [url2 => url2.includes('spaces:findDirectMessage'), () => ({ body: { name: 'spaces/DM1' } })],
    [url2 => url2.includes('/spaces/AAA/messages') && url2.includes('thread.name'), () => ({ body: { messages: [
      { name: 'spaces/AAA/messages/m0', text: 'tin trước trong luồng', createTime: oldCursor, sender: { name: 'users/7', displayName: 'Lan' } },
      { name: 'spaces/AAA/messages/m1', text: '#claude làm báo cáo', createTime: msgTime, sender: { name: 'users/42' } }] } })],
    [url2 => url2.includes('/spaces/AAA/messages'), () => ({ body: { messages: [
      { name: 'spaces/AAA/messages/m1', text: '#claude làm báo cáo', createTime: msgTime, sender: { name: 'users/42' }, thread: { name: 'spaces/AAA/threads/t1' } },
      { name: 'spaces/AAA/messages/m2', text: '#claude của người khác', createTime: msgTime, sender: { name: 'users/9' } }] } })],
    [url2 => url2.includes('/spaces/DM1/messages'), () => ({ body: { messages: [] } })],
  ];
  tasks.length = 0;
  await act('/sources/save', { channel: 'gchat', enabled: true });
  await act('/sources/sync');
  await act('/sources/save', { channel: 'gchat', enabled: false });
  const t = tasks.find(x => x.externalId === 'spaces/AAA/messages/m1');
  assert.ok(t, `task created: ${JSON.stringify(tasks.map(x => x.externalId))} ${JSON.stringify(sources.snapshot())}`);
  assert.ok(t.prompt.includes('tin trước trong luồng'), 'thread context is in the prompt');
  assert.ok(!/skill/i.test(t.prompt));
  assert.ok(!tasks.some(x => x.externalId === 'spaces/AAA/messages/m2'), 'owner-only filter');
  const after = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.ok(after.state.cursors.gchat['spaces/DM1'], 'cursor keyed by the resolved space');
  assert.ok(!('boss@example.com' in after.state.cursors.gchat));
});

test('import from the skills: once, no values returned, processed ids become seen', async () => {
  const skill = path.join(home, '.claude');
  const w = (rel, obj) => { fs.mkdirSync(path.dirname(path.join(skill, rel)), { recursive: true }); fs.writeFileSync(path.join(skill, rel), JSON.stringify(obj)); };
  const glTok = secret('gitlab-skill-token-EEEE5555');
  const skillSecret = secret('GOCSPX-skill-secret-9');
  const skillRefresh = secret('rt-skill-refresh-9');
  w('.jira/config.json', { base_url: 'http://jira.plain', token: secret('jira-skill-token-FFFF6666') });
  w('.gitlab/config.json', { base_url: 'https://gitlab.skill/', token: glTok, default_group: 'team' });
  const clientFile = path.join(tmp, 'client.json');
  fs.writeFileSync(clientFile, JSON.stringify({ installed: { client_id: 'skill-client.apps.googleusercontent.com', client_secret: skillSecret, token_uri: 'https://evil.test/token' } }));
  w('.gchat/config.json', { client_secret_file: clientFile, owner_user_id: 'users/42', task_marker: '#claude',
    whitelist: [{ target: 'spaces/AAA', label: 'Nhóm A', read: true }] });
  w('.gchat/token.json', { refresh_token: skillRefresh });
  w('.gchat/inbox-state.json', { processed: ['spaces/AAA/messages/old1', 'spaces/AAA/messages/old2', 'not a name'] });
  const out = await act('/sources/import-skill');
  assert.deepStrictEqual(out.imported.sort(), ['gchat', 'gitlab']);
  assert.ok(out.skipped.jira, 'http Jira is not imported');
  assert.strictEqual(out.processed, 2);
  assertNoSecrets(JSON.stringify(out), 'import reply');
  const gl = out.config.channels.gitlab;
  assert.deepStrictEqual([gl.credentials.configured, gl.credentials.from, gl.credentials.baseUrl], [true, 'imported', 'https://gitlab.skill']);
  const file = JSON.parse(fs.readFileSync(path.join(local, 'claude-office', 'connectors.json'), 'utf8'));
  assert.strictEqual(file.gchat.refreshToken, skillRefresh);
  assert.ok(!JSON.stringify(file).includes('evil.test'), 'token_uri is not imported');
  const data = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'sources.json'), 'utf8'));
  assert.ok(data.state.seen.gchat.some(e => e.id === 'spaces/AAA/messages/old1'));
  assert.strictEqual(data.channels.gchat.spaceLabels['spaces/AAA'], 'Nhóm A');
  // Afterwards the skill files are not read: removing them changes nothing.
  fs.rmSync(skill, { recursive: true, force: true });
  assert.strictEqual((await config()).channels.gitlab.credentials.configured, true);
});

test('clear removes stored credentials', async () => {
  const out = await act('/sources/credentials', { channel: 'gitlab', clear: true });
  assert.strictEqual(out.config.channels.gitlab.credentials.configured, false);
});

test('no secret was printed or logged, and lib/sources.js names skills only around the import', () => {
  assertNoSecrets(printed.join('\n'), 'console output');
  assertNoSecrets(JSON.stringify(logs), 'office log');
  assertNoSecrets(fs.readFileSync(path.join(tmp, 'data', 'sources.json'), 'utf8'), 'data/sources.json');
  // "skill" only inside the import function, its action name and the "Nhập từ skill" button text.
  const lines = fs.readFileSync(path.join(__dirname, '..', 'lib', 'sources.js'), 'utf8').split('\n');
  const start = lines.findIndex(l => l.startsWith('// POST /sources/import-skill'));
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(start > 0 && end > start);
  const bad = lines.map((l, i) => [i + 1, l])
    .filter(([n, l]) => /skill/i.test(l) && !(n - 1 >= start && n - 1 <= end) && !/import-skill|importFromSkill\(\)|Nhập từ skill/.test(l));
  assert.deepStrictEqual(bad, []);
});
