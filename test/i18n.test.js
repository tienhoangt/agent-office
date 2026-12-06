'use strict';
// Loads the page's label helper and resource files in a sandbox and checks key lookup and that
// every language defines the same keys.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.join(__dirname, '..', 'public');
const LOCALES = fs.readdirSync(path.join(PUBLIC, 'locales')).filter(f => f.endsWith('.js'));

function page(search = '') {
  const store = new Map();
  const ctx = {
    location: { search }, URLSearchParams,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    document: { addEventListener() {} },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'i18n.js'), 'utf8'), ctx);
  for (const f of LOCALES) vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'locales', f), 'utf8'), ctx);
  return vm.runInContext('({ t, actionKey, actionLabel, L: window.OFFICE_LOCALES })', ctx);
}

test('tools map to AgentOffice.Agent.Action.<Tool> keys and Vietnamese labels by default', () => {
  const { actionKey, actionLabel, t } = page();
  assert.strictEqual(actionKey('Bash'), 'AgentOffice.Agent.Action.Bash');
  assert.strictEqual(actionKey('mcp__github__create_issue'), 'AgentOffice.Agent.Action.Mcp');
  assert.strictEqual(actionKey('gemini'), 'AgentOffice.Agent.Action.Gemini');
  assert.strictEqual(t('AgentOffice.Agent.Action.Thinking'), 'Suy nghĩ');
  assert.strictEqual(actionLabel('PowerShell'), 'Thực thi');
  assert.strictEqual(actionLabel('Edit'), 'Chỉnh sửa');
  assert.strictEqual(actionLabel('mcp__x__y'), 'Dùng MCP');
  assert.strictEqual(actionLabel('SomeNewTool'), 'SomeNewTool', 'unknown tools keep their name');
  assert.strictEqual(t('AgentOffice.Agent.Status.Waiting', { n: 3 }), 'Chờ 3 subagent');
});

test('?lang picks a resource file; a missing key falls back to Vietnamese', () => {
  assert.strictEqual(page('?lang=en').actionLabel('Bash'), 'Running');
  assert.strictEqual(page('?lang=kiemhiep').t('AgentOffice.Agent.Status.Error'), 'Tẩu hỏa nhập ma');
  assert.strictEqual(page('?lang=xx').actionLabel('Edit'), 'Chỉnh sửa');
});

test('every resource file defines the same keys as Vietnamese', () => {
  const { L } = page();
  const keys = Object.keys(L.vi).sort();
  for (const [code, table] of Object.entries(L)) {
    assert.deepStrictEqual(Object.keys(table).sort(), keys, `${code} keys`);
    for (const [k, v] of Object.entries(table)) assert.ok(typeof v === 'string' && v.trim(), `${code} ${k} is empty`);
  }
});

// ---------- every key the pages and the server use exists ----------
const ROOT = path.join(__dirname, '..');
const KEY_RE = /AgentOffice\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)+/;

function viKeys() {
  return new Set(Object.keys(page().L.vi));
}

test('every data-i18n* key in the pages exists in Vietnamese', () => {
  const vi = viKeys();
  const html = fs.readdirSync(PUBLIC).filter(f => f.endsWith('.html'));
  assert.ok(html.length >= 3);
  let seen = 0;
  for (const f of html) {
    const text = fs.readFileSync(path.join(PUBLIC, f), 'utf8');
    for (const [, key] of text.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]*)"/g)) {
      seen++;
      assert.ok(vi.has(key), `${f}: ${key}`);
    }
  }
  assert.ok(seen > 100, `found ${seen} keys`);
});

test('every literal key in page scripts and server code exists in Vietnamese', () => {
  const vi = viKeys();
  const files = [
    ...['app.js', 'tasks.js', 'sources.js', 'settings.js', 'appearance.js', 'machines.js', 'usage.js', 'office-theme.js', 'i18n.js'].map(f => path.join(PUBLIC, f)),
    path.join(ROOT, 'server.js'),
    ...fs.readdirSync(path.join(ROOT, 'lib')).filter(f => f.endsWith('.js')).map(f => path.join(ROOT, 'lib', f)),
  ];
  let seen = 0;
  for (const file of files) {
    // sources.js builds its keys from a prefix constant.
    const text = fs.readFileSync(file, 'utf8').replace(/\$\{S\}/g, 'AgentOffice.Sources.');
    // A whole key is quoted on both sides; prefixes that code completes at run time are not.
    for (const [, key] of text.matchAll(new RegExp(`['"\`](${KEY_RE.source})['"\`]`, 'g'))) {
      seen++;
      assert.ok(vi.has(key), `${path.relative(ROOT, file)}: ${key}`);
    }
  }
  assert.ok(seen > 300, `found ${seen} keys`);
});

test('English has no Vietnamese text left', () => {
  const { L } = page();
  const viLetters = /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/i;
  for (const [k, v] of Object.entries(L.en)) assert.ok(!viLetters.test(v), `en ${k}: ${v}`);
});

test('labels with arguments keep the same placeholders in every language', () => {
  const { L } = page();
  const names = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
  for (const [k, v] of Object.entries(L.vi)) {
    for (const [code, table] of Object.entries(L)) assert.strictEqual(names(table[k]), names(v), `${code} ${k}`);
  }
});

// ---------- the server sends keys with its texts ----------
const { spawn } = require('child_process');
const http = require('http');
const os = require('os');
const { signedHeaders } = require('../lib/hook-auth');

const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-i18n-'));
const env = {
  ...process.env,
  PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
  CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
  CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
  CLAUDE_OFFICE_ROOTS: tmp,
};

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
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
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('snapshot activities, log lines and API errors carry resource keys', async t => {
  const server = await startServer();
  t.after(() => { server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
  const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
  const hook = p => request('POST', '/event', { headers: signedHeaders(hookToken, JSON.stringify(p)).headers, body: p });
  const state = async () => (await request('GET', '/state')).json;
  const vi = page().L.vi;
  const sid = 'i18n-a';
  const me = s => s.agents.find(a => a.id === `claude:${sid}`);

  await hook({ hook_event_name: 'SessionStart', session_id: sid, cwd: tmp });
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'Sửa lỗi đăng nhập' });
  let s = await state();
  const prompt = s.log.find(e => e.agentId === `claude:${sid}` && e.key === 'AgentOffice.Log.PromptReceived');
  assert.ok(prompt, 'prompt log line has a key');
  assert.strictEqual(prompt.args.prompt, 'Sửa lỗi đăng nhập', 'user content travels untranslated in args');
  assert.ok(s.log.some(e => e.agentId === `claude:${sid}` && e.key === 'AgentOffice.Log.SessionStarted'));

  await hook({ hook_event_name: 'PreToolUse', session_id: sid, tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: path.join(tmp, 'a.txt') } });
  s = await state();
  assert.strictEqual(me(s).activityKey, 'AgentOffice.Activity.ToolFile');
  assert.ok(me(s).activityArgs && me(s).activityArgs.file, 'activity args carry the file');

  await hook({ hook_event_name: 'PreToolUse', session_id: sid, tool_name: 'Agent', tool_use_id: 'a1',
    tool_input: { description: 'Kiểm tra test', subagent_type: 'general-purpose', prompt: 'x' } });
  s = await state();
  const delegated = s.log.find(e => e.key === 'AgentOffice.Log.Delegated');
  assert.ok(delegated && delegated.args.description === 'Kiểm tra test');

  await hook({ hook_event_name: 'Stop', session_id: sid });
  await hook({ hook_event_name: 'SessionEnd', session_id: sid });
  s = await state();
  for (const e of s.log.filter(x => x.agentId === `claude:${sid}`)) {
    assert.ok(e.key, `log line "${e.text}" has a key`);
    assert.ok(vi[e.key], `${e.key} is a resource key`);
  }
  assert.ok(s.log.some(e => e.agentId === `claude:${sid}` && e.key === 'AgentOffice.Log.LeftOffice'));
  for (const a of s.agents) if (a.activity) assert.ok(a.activityKey === null || vi[a.activityKey], `${a.id} ${a.activityKey}`);

  const bad = await request('POST', '/session/rename', { headers: { 'x-office-token': pageToken }, body: { id: 'nobody', name: 'x' } });
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(bad.json.errorKey, 'AgentOffice.Error.RenameCoordinatorOnly');
  assert.strictEqual(bad.json.error, vi['AgentOffice.Error.RenameCoordinatorOnly'], 'the Vietnamese text stays as the fallback');
});
