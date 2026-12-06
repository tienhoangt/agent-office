'use strict';
// The 30-day cost report (lib/usage-analytics.js, lib/ccusage.js): parsing ccusage output (a real
// ccusage 20.1.2 `claude daily --instances` run with the project names replaced), the analytics
// lane (one process, waits for the live lane, Codex failure kept apart), aliases, and a real server
// fed by a fake ccusage CLI.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const usage = require('../lib/usage-analytics');
const { createCcusage, isNewEnough } = require('../lib/ccusage');

const ROOT = path.join(__dirname, '..');
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ccusage-claude-daily.json'), 'utf8'));
const FIXTURE_DAY = Object.values(FIXTURE.projects)[0][0].date;
const close = (a, b) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmpDir = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// ---------- parsing and summary ----------
test('claude daily --instances: every project row is read; totals match ccusage', () => {
  const rows = usage.parseClaudeDaily(FIXTURE, '20.1.2');
  const expected = Object.values(FIXTURE.projects).reduce((n, list) => n + list.length, 0);
  assert.strictEqual(rows.length, expected);
  assert.deepStrictEqual(new Set(rows.map(r => r.project)), new Set(Object.keys(FIXTURE.projects)));
  const cost = rows.reduce((s, r) => s + r.cost, 0);
  const tokens = rows.reduce((s, r) => s + r.tokens, 0);
  assert.ok(close(cost, FIXTURE.totals.totalCost), `${cost} vs ${FIXTURE.totals.totalCost}`);
  assert.strictEqual(tokens, FIXTURE.totals.totalTokens);
  for (const r of rows) assert.ok(Object.keys(r.models).every(m => m.startsWith('claude-')));
});

test('the day total equals the sum of the projects; cards compare with the period before', () => {
  const rows = usage.parseClaudeDaily(FIXTURE, '20.1.2');
  const yesterday = usage.addDays(FIXTURE_DAY, -1);
  rows.push({ date: yesterday, project: 'project-1', cost: 2, tokens: 10, input: 1, output: 9, cacheCreate: 0, cacheRead: 0, models: { 'claude-x': { cost: 2, tokens: 10, input: 1, output: 9 } } });
  const s = usage.summarize({ rows }, { today: FIXTURE_DAY, names: new Map([['project-2', { path: 'C:\\work\\b', alias: 'B' }]]) });
  assert.strictEqual(s.dates.length, usage.SHOW_DAYS);
  assert.strictEqual(s.dates[s.dates.length - 1], FIXTURE_DAY);
  for (let i = 0; i < s.dates.length; i++) {
    const sum = s.projects.reduce((acc, p) => acc + p.daily.cost[i], 0);
    assert.ok(close(s.dailyTotals.cost[i], sum), `day ${s.dates[i]}`);
    assert.strictEqual(s.dailyTotals.tokens[i], s.projects.reduce((acc, p) => acc + p.daily.tokens[i], 0));
  }
  assert.ok(close(s.cards.today.cost, FIXTURE.totals.totalCost));
  assert.ok(close(s.cards.today.prev.cost, 2), 'yesterday is the period before today');
  assert.ok(close(s.cards.week.cost, FIXTURE.totals.totalCost + 2));
  assert.strictEqual(s.cards.week.prev.cost, 0);
  const p2 = s.projects.find(p => p.project === 'project-2');
  assert.deepStrictEqual([p2.path, p2.alias], ['C:\\work\\b', 'B']);
  assert.ok(s.models.length >= 1 && s.models.every(m => m.model.startsWith('claude-')));
  assert.ok(s.projects.every(p => p.topModel === null || p.topModel.startsWith('claude-')));
  assert.strictEqual(s.codex, null);
});

test('only claude-* models count; a row without a breakdown counts whole', () => {
  const rows = usage.parseClaudeDaily({ projects: { p: [
    { date: '2026-12-01', totalCost: 3, inputTokens: 30, outputTokens: 3, modelBreakdowns: [
      { modelName: 'claude-sonnet-5', cost: 1, inputTokens: 10, outputTokens: 1 },
      { modelName: 'gpt-5-codex', cost: 2, inputTokens: 20, outputTokens: 2 },
    ] },
    { date: '2026-12-02', totalCost: 4, inputTokens: 5, outputTokens: 5 },
  ] } });
  assert.deepStrictEqual(rows.map(r => [r.cost, r.tokens]), [[1, 11], [4, 10]]);
  assert.deepStrictEqual(Object.keys(rows[0].models), ['claude-sonnet-5']);
});

test('an unexpected report shape is a format error naming the ccusage version', () => {
  for (const bad of [null, {}, { projects: [] }, { projects: { p: {} } }, { projects: { p: [{ date: 'x', totalCost: 1 }] } },
    { projects: { p: [{ date: '2026-12-01' }] } }]) {
    assert.throws(() => usage.parseClaudeDaily(bad, '21.0.0'), e => e.i18n.key === 'AgentOffice.Usage.FormatError' && e.i18n.args.version === '21.0.0');
  }
});

test('codex daily: the real empty report, written dates, and a bad shape', () => {
  // ccusage 20.1.2 on a machine without Codex sessions.
  assert.deepStrictEqual(usage.parseCodexDaily({ daily: [], totals: { costUSD: 0, totalTokens: 0 } }), []);
  assert.deepStrictEqual(usage.parseCodexDaily({ daily: [{ date: 'Dec 06, 2026', costUSD: 1.5, totalTokens: 70 }, { date: '2026-12-05', totalCost: 1, inputTokens: 2, outputTokens: 3 }] }),
    [{ date: '2026-12-06', cost: 1.5, tokens: 70 }, { date: '2026-12-05', cost: 1, tokens: 5 }]);
  assert.throws(() => usage.parseCodexDaily({ data: [] }), e => e.i18n.key === 'AgentOffice.Usage.FormatError');
  const s = usage.summarize({ rows: [], codex: [{ date: '2026-12-06', cost: 1.5, tokens: 70 }] }, { today: '2026-12-06' });
  assert.strictEqual(s.codex.cost, 1.5);
  assert.strictEqual(s.codex.daily.cost[usage.SHOW_DAYS - 1], 1.5);
});

test('project folders map to the cwd of their newest indexed session', () => {
  const sep = path.sep;
  const m = usage.projectPaths([
    { transcript: `x${sep}N--work-a${sep}1.jsonl`, cwd: 'N:\\work\\a-old', lastAt: 1 },
    { transcript: `x${sep}N--work-a${sep}2.jsonl`, cwd: 'N:\\work\\a', lastAt: 2 },
    { transcript: `x${sep}N--work-b${sep}3.jsonl`, cwd: null, lastAt: 3 },
  ]);
  assert.deepStrictEqual([...m], [['N--work-a', 'N:\\work\\a']]);
});

test('aliases: markup is kept as plain text; control characters and long names are refused', () => {
  assert.deepStrictEqual(usage.cleanAlias('p', '  <svg onload=alert(1)>  '), { project: 'p', alias: '<svg onload=alert(1)>' });
  assert.throws(() => usage.cleanAlias('p', 'a\u0007b'), e => e.i18n.key === 'AgentOffice.Usage.Error.BadAlias');
  assert.throws(() => usage.cleanAlias('p', 'x'.repeat(81)), e => e.i18n.key === 'AgentOffice.Usage.Error.BadAlias');
  assert.throws(() => usage.cleanAlias('', 'x'), e => e.i18n.key === 'AgentOffice.Usage.Error.BadProject');
  assert.throws(() => usage.cleanAlias({}, 'x'), e => e.i18n.key === 'AgentOffice.Usage.Error.BadProject');
});

test('the page builds every label with textContent or createElementNS, never from markup', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public', 'usage.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|DOMParser|document\.write|createContextualFragment/.test(js));
  assert.ok(js.includes("createElementNS(SVG, tag)"));
});

// ---------- the analytics lane ----------
function fakeCcusage({ delayMs = 0, codex = () => ({ daily: [] }) } = {}) {
  const calls = [];
  return {
    calls,
    version: () => [20, 1, 2],
    async runAnalytics(agent, args) {
      calls.push([agent, ...args]);
      await sleep(delayMs);
      return agent === 'claude' ? FIXTURE : codex();
    },
  };
}

test('five refreshes in a row start one ccusage run; the result is cached on disk', async () => {
  const dir = tmpDir('office-usage-');
  try {
    const cc = fakeCcusage({ delayMs: 50 });
    const a = usage.createUsageAnalytics({ dataDir: dir, ccusage: cc, timezone: () => 'Asia/Bangkok', hasCodex: () => false });
    const runs = [a.refresh(), a.refresh(), a.refresh({ manual: true }), a.refresh(), a.refresh()];
    assert.strictEqual(new Set(runs).size, 1, 'calls during a run share it');
    assert.deepStrictEqual(await Promise.all(runs), [true, true, true, true, true]);
    assert.strictEqual(cc.calls.length, 1);
    assert.deepStrictEqual(cc.calls[0].slice(0, 4), ['claude', 'daily', '--instances', '--since']);
    assert.match(cc.calls[0][4], /^\d{8}$/);
    assert.strictEqual(await a.refresh({ manual: true }), false, '"Làm mới" right after a run does nothing');
    assert.strictEqual(cc.calls.length, 1);
    const cache = JSON.parse(fs.readFileSync(path.join(dir, 'usage-cache.json'), 'utf8'));
    assert.strictEqual(cache.rows.length, Object.values(FIXTURE.projects).flat().length);
    // A new instance (a restart) has the numbers at once, without running ccusage.
    const cc2 = fakeCcusage();
    const b = usage.createUsageAnalytics({ dataDir: dir, ccusage: cc2, timezone: () => 'Asia/Bangkok' });
    const r = b.report();
    assert.strictEqual(r.fetchedAt, cache.fetchedAt);
    assert.strictEqual(r.projects.length, Object.keys(FIXTURE.projects).length);
    assert.strictEqual(cc2.calls.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the analytics lane waits while the live lane is busy', async () => {
  const dir = tmpDir('office-usage-');
  try {
    let busy = true;
    const cc = fakeCcusage();
    const a = usage.createUsageAnalytics({ dataDir: dir, ccusage: cc, timezone: () => 'UTC', liveBusy: () => busy,
      hasCodex: () => false, livePollMs: 10 });
    const run = a.refresh();
    await sleep(80);
    assert.strictEqual(cc.calls.length, 0, 'no ccusage while the live lane runs');
    assert.strictEqual(a.report().running, true);
    busy = false;
    assert.strictEqual(await run, true);
    assert.strictEqual(cc.calls.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Codex runs after Claude; its failure leaves the Claude part intact', async () => {
  const dir = tmpDir('office-usage-');
  try {
    const cc = fakeCcusage({ codex: () => { throw new Error('codex boom'); } });
    const a = usage.createUsageAnalytics({ dataDir: dir, ccusage: cc, timezone: () => 'UTC', hasCodex: () => true });
    assert.strictEqual(await a.refresh(), true);
    assert.deepStrictEqual(cc.calls.map(c => c[0]), ['claude', 'codex']);
    const r = a.report();
    assert.strictEqual(r.codex, null);
    assert.ok(r.codexErrorKey, 'the Codex error is reported apart');
    assert.strictEqual(r.error, null);
    assert.strictEqual(r.projects.length, Object.keys(FIXTURE.projects).length);

    const bad = fakeCcusage({ codex: () => ({ nothing: true }) });
    const b = usage.createUsageAnalytics({ dataDir: dir, ccusage: bad, timezone: () => 'UTC', hasCodex: () => true });
    await b.refresh();
    assert.strictEqual(b.report().codexErrorKey, 'AgentOffice.Usage.FormatError');
    assert.strictEqual(b.report().projects.length, Object.keys(FIXTURE.projects).length);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a failed run keeps the last numbers and reports the error', async () => {
  const dir = tmpDir('office-usage-');
  try {
    const a = usage.createUsageAnalytics({ dataDir: dir, ccusage: fakeCcusage(), timezone: () => 'UTC', hasCodex: () => false });
    await a.refresh();
    const failing = { version: () => [21, 0, 0], runAnalytics: async () => ({ changed: 'format' }) };
    const b = usage.createUsageAnalytics({ dataDir: dir, ccusage: failing, timezone: () => 'UTC', hasCodex: () => false });
    assert.strictEqual(await b.refresh(), false);
    const r = b.report();
    assert.strictEqual(r.errorKey, 'AgentOffice.Usage.FormatError');
    assert.deepStrictEqual(r.errorArgs, { version: '21.0.0' });
    assert.strictEqual(r.projects.length, Object.keys(FIXTURE.projects).length, 'cached numbers stay');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('aliases live in data/usage-aliases.json only', async () => {
  const dir = tmpDir('office-usage-');
  try {
    const a = usage.createUsageAnalytics({ dataDir: dir, ccusage: fakeCcusage(), timezone: () => 'UTC', hasCodex: () => false });
    await a.refresh();
    await a.setAlias('project-1', '<svg onload=alert(1)>');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'usage-aliases.json'), 'utf8')), { 'project-1': '<svg onload=alert(1)>' });
    const b = usage.createUsageAnalytics({ dataDir: dir, ccusage: fakeCcusage(), timezone: () => 'UTC' });
    assert.strictEqual(b.report().projects.find(p => p.project === 'project-1').alias, '<svg onload=alert(1)>');
    await b.setAlias('project-1', '');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'usage-aliases.json'), 'utf8')), {});
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- lib/ccusage.js ----------
// A fake ccusage package <dir>/ccusage/{package.json,src/cli.js} that logs its arguments.
function writeFakeCli(dir, version, body) {
  const pkg = path.join(dir, 'ccusage');
  fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'ccusage', version }));
  fs.writeFileSync(path.join(pkg, 'src', 'cli.js'), body);
  return path.join(pkg, 'src', 'cli.js');
}

test('the analytics lane needs ccusage 20.1+ and never falls back to npx', async () => {
  const dir = tmpDir('office-ccusage-');
  try {
    assert.ok(isNewEnough([20, 1, 0]) && isNewEnough([21, 0]) && !isNewEnough([20, 0, 9]));
    const state = { warning: null };
    const missing = createCcusage({ explicitCli: () => '', timezone: () => 'UTC', state, appData: dir });
    await assert.rejects(missing.runAnalytics('claude', ['daily']), e => e.code === 'ccusage-missing' && e.i18n.key === 'AgentOffice.Usage.CcusageRequired');
    assert.strictEqual(state.warning, null, 'the analytics lane leaves the live warning alone');
    const oldCli = writeFakeCli(path.join(dir, 'old'), '19.4.0', 'process.stdout.write("{}")');
    const old = createCcusage({ explicitCli: () => oldCli, timezone: () => 'UTC', state });
    await assert.rejects(old.runAnalytics('codex', ['daily']), e => e.code === 'ccusage-old' && e.i18n.args.version === '19.4.0');
    await assert.rejects(old.runAnalytics('gemini', ['daily']), /unknown ccusage agent/);
    const cli = writeFakeCli(path.join(dir, 'new'), '20.1.2', 'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2) }))');
    const ok = createCcusage({ explicitCli: () => cli, timezone: () => 'Asia/Bangkok', state });
    const out = await ok.runAnalytics('claude', ['daily', '--instances']);
    assert.deepStrictEqual(out.argv, ['claude', 'daily', '--instances', '--json', '--offline', '-z', 'Asia/Bangkok']);
    // The live lane keeps its old behavior: the global install, else npx with a warning.
    const live = missing.command(['daily'], false);
    assert.strictEqual(live[0], 'npx');
    assert.strictEqual(state.warning.key, 'AgentOffice.Cost.CcusageMissing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- a real server with a fake ccusage ----------
const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394;
const tmp = tmpDir('office-usage-server-');
const projects = path.join(tmp, 'projects');
const ccLog = path.join(tmp, 'ccusage-calls.log');
const fixtureFile = path.join(__dirname, 'fixtures', 'ccusage-claude-daily.json');
// Logs each run; `claude daily` takes FAKE_CLAUDE_MS and returns the fixture dated today (Bangkok).
const FAKE_CLI = `
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_CCUSAGE_LOG, JSON.stringify({ argv, at: Date.now() }) + '\\n');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const out = o => process.stdout.write(JSON.stringify(o));
if (argv[0] === 'claude') {
  const j = JSON.parse(fs.readFileSync(process.env.FAKE_CCUSAGE_FIXTURE, 'utf8'));
  for (const rows of Object.values(j.projects)) for (const r of rows) r.date = today;
  setTimeout(() => out(j), Number(process.env.FAKE_CLAUDE_MS || 0));
} else if (argv[0] === 'codex') out({ daily: [{ date: today, costUSD: 0.5, totalTokens: 1234 }] });
else if (argv[0] === 'blocks') out({ blocks: [{ isActive: true, startTime: new Date(Date.now() - 3600000).toISOString(), endTime: new Date(Date.now() + 3600000).toISOString(), costUSD: 1.25, totalTokens: 10, tokenCounts: { outputTokens: 5 } }] });
else if (argv[0] === 'daily') out({ daily: [] });
else if (argv[0] === 'session') out({ session: [] });
else out({});
`;
const fakeCli = writeFakeCli(path.join(tmp, 'npm-global'), '20.1.2', FAKE_CLI);
const env = {
  ...process.env,
  PORT: String(PORT), USERPROFILE: tmp, HOME: tmp, APPDATA: path.join(tmp, 'appdata'),
  CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
  CLAUDE_OFFICE_PROJECTS_DIR: projects,
  CLAUDE_OFFICE_ROOTS: tmp,
  CLAUDE_OFFICE_TZ: 'Asia/Bangkok',
  CCUSAGE_CLI: fakeCli,
  FAKE_CCUSAGE_LOG: ccLog,
  FAKE_CCUSAGE_FIXTURE: fixtureFile,
  FAKE_CLAUDE_MS: '3000',
};
let server;
let pageToken;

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
function stopServer() {
  return new Promise(resolve => {
    if (!server || server.exitCode !== null) return resolve();
    server.removeAllListeners('exit');
    server.once('exit', () => resolve());
    server.kill();
  });
}

function request(method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname,
      headers: { Host: `127.0.0.1:${PORT}`, Origin: `http://127.0.0.1:${PORT}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      const parts = [];
      res.on('data', c => parts.push(c));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}
const withToken = () => ({ 'x-office-token': pageToken });
const getUsage = () => request('GET', '/usage', { headers: withToken() });
const calls = () => (fs.existsSync(ccLog) ? fs.readFileSync(ccLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await sleep(100);
  }
}

test.before(async () => {
  // project-1 has an indexed session, so the page shows its real folder instead of the encoded name.
  fs.mkdirSync(path.join(projects, 'project-1'), { recursive: true });
  fs.mkdirSync(path.join(tmp, '.codex', 'sessions'), { recursive: true });
  const line = { type: 'user', cwd: 'C:\\work\\alpha', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hi' } };
  fs.writeFileSync(path.join(projects, 'project-1', 'a1b2c3.jsonl'), JSON.stringify(line) + '\n');
  server = await startServer();
  pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
});

test.after(async () => {
  await stopServer();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('server: the report needs the page token; usage.html gets it', async () => {
  assert.strictEqual((await request('GET', '/usage')).status, 403);
  const page = await request('GET', '/usage.html');
  assert.strictEqual(page.status, 200);
  assert.ok(page.text.includes('name="office-token"'));
  assert.strictEqual((await request('GET', '/usage.js')).status, 200);
  assert.strictEqual((await request('GET', '/usage.css')).status, 200);
});

test('server: five refreshes run ccusage once; the live lane keeps running meanwhile', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await request('POST', '/usage/refresh', { headers: withToken(), body: {} });
    assert.strictEqual(r.status, 202);
  }
  assert.strictEqual((await getUsage()).json.running, true);
  // The live lane (today's cost and the 5-hour block) runs while the 30-day report runs.
  assert.strictEqual((await request('POST', '/cost/refresh', { headers: withToken(), body: {} })).status, 202);
  const state = await until(async () => { const s = (await request('GET', '/state')).json; return s.cost.block ? s : null; }, 2500);
  assert.strictEqual(state.cost.block.usd, 1.25);
  assert.strictEqual((await getUsage()).json.running, true, 'the block came while the report still ran');
  const r = await until(async () => { const u = (await getUsage()).json; return u.running ? null : u; });
  await sleep(6000); // past the startup run's delay: it must not run again (the cache is fresh)
  const claudeRuns = calls().filter(c => c.argv[0] === 'claude');
  assert.strictEqual(claudeRuns.length, 1, JSON.stringify(calls().map(c => c.argv[0])));
  assert.ok(claudeRuns[0].argv.includes('--instances'));
  assert.ok(!calls().some(c => c.argv.includes('npx')));
  assert.strictEqual(r.error, null);
  assert.strictEqual(r.projects.length, Object.keys(FIXTURE.projects).length);
  assert.ok(close(r.cards.today.cost, FIXTURE.totals.totalCost));
  assert.strictEqual(r.codex.cost, 0.5, 'Codex total from ccusage codex daily');
  const p1 = r.projects.find(p => p.project === 'project-1');
  assert.strictEqual(p1.path, 'C:\\work\\alpha', 'encoded folder name mapped through the session index');
  assert.strictEqual(r.projects.find(p => p.project === 'project-2').path, null, 'no session: encoded name only');
  assert.ok(fs.existsSync(path.join(tmp, 'data', 'usage-cache.json')));
});

test('server: an alias with markup comes back as the same plain string', async () => {
  const bad = await request('POST', '/usage/alias', { headers: withToken(), body: { project: 'project-1', alias: 'x\u0000y' } });
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(bad.json.errorKey, 'AgentOffice.Usage.Error.BadAlias');
  const ok = await request('POST', '/usage/alias', { headers: withToken(), body: { project: 'project-1', alias: '<svg onload=alert(1)>' } });
  assert.strictEqual(ok.status, 200);
  const r = (await getUsage()).json;
  assert.strictEqual(r.projects.find(p => p.project === 'project-1').alias, '<svg onload=alert(1)>');
});

test('server: after a restart the cached report answers at once without ccusage', async () => {
  const before = (await getUsage()).json;
  await stopServer();
  const runsBefore = calls().filter(c => c.argv[0] === 'claude').length;
  server = await startServer();
  const t0 = Date.now();
  const r = (await getUsage()).json;
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(r.fetchedAt, before.fetchedAt);
  assert.strictEqual(r.projects.length, before.projects.length);
  assert.strictEqual(r.projects.find(p => p.project === 'project-1').alias, '<svg onload=alert(1)>');
  await sleep(6000);
  assert.strictEqual(calls().filter(c => c.argv[0] === 'claude').length, runsBefore, 'a fresh cache: no startup run');
});
