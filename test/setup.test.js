'use strict';
// First-run setup: hook install/uninstall at entry level, settings layers, config validation, the
// doctor and next contracts, approval codes, server identity (whoami/probe), the CLI exit codes and
// the settings page actions. Server tests run a real server on the test port with a temp home, so
// the real ~/.claude/settings.json, Task Scheduler and registry are never touched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const manifest = require('../lib/hook-manifest');
const setup = require('../lib/setup');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394;
const FREE_PORT = PORT + 5;   // nothing listens there
const FAKE_PORT = PORT + 1;   // impostor / second instance
const CLI = path.join(ROOT, 'scripts', 'setup.cjs');
const EVENTS = manifest.HOOK_EVENTS.claude.map(e => e.event);
const SECRETS = ['sk-ant-FAKEKEY-1234567890', 'helper-FAKE-secret-cmd', 'mcp-FAKE-credential-xyz'];

const tmps = [];
function tmpHome() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'office-setup-'));
  tmps.push(t);
  fs.mkdirSync(path.join(t, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(t, 'roots'), { recursive: true });
  return t;
}
test.after(() => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }); });

const optsFor = (t, extra = {}) => setup.resolveOpts({
  home: t, dataDir: path.join(t, 'data'), repoDir: ROOT, port: FREE_PORT, skipAutostart: true,
  managedFiles: [path.join(t, 'managed-settings.json')],
  env: { ...process.env, CLAUDE_OFFICE_ROOTS: path.join(t, 'roots'), PORT: String(FREE_PORT) }, ...extra,
});
const settingsFile = t => path.join(t, '.claude', 'settings.json');
const writeSettings = (t, obj) => fs.writeFileSync(settingsFile(t), JSON.stringify(obj, null, 2));
const readSettings = t => JSON.parse(fs.readFileSync(settingsFile(t), 'utf8'));
const CMD = manifest.hookCommand(ROOT);

function install(o) {
  const plan = setup.planHookInstall(o);
  return setup.applyHookInstall(o, plan.planHash);
}

// ---------- hook-manifest ----------
test('hookCommand quotes the absolute node path first and refuses shell characters', () => {
  assert.ok(CMD.startsWith(`"${process.execPath.replace(/\\/g, '/')}" "`));
  assert.ok(CMD.endsWith('/hooks/send-event.cjs"'));
  for (const bad of ['C:/x/$(calc)', 'C:/x/a&b', 'C:/x/`id`', 'C:/x/%PATH%', 'C:/x/a\nb']) {
    assert.throws(() => manifest.hookCommand(bad), e => e.code === 'UNSAFE_PATH', bad);
  }
  assert.throws(() => manifest.hookCommand(ROOT, 'C:/evil;/node.exe'), e => e.code === 'UNSAFE_PATH');
});

test('isOfficeHookCommand matches the exact command or an installed record only', () => {
  assert.ok(manifest.isOfficeHookCommand(CMD, ROOT, []));
  assert.ok(!manifest.isOfficeHookCommand('node evil.js # hooks/send-event.cjs', ROOT, []));
  assert.ok(!manifest.isOfficeHookCommand(`${CMD} `, ROOT, []));
  assert.ok(manifest.isOfficeHookCommand('"node" "D:/old/hooks/send-event.cjs"', ROOT, [{ file: 'x', event: 'Stop', command: '"node" "D:/old/hooks/send-event.cjs"' }]));
});

test('install refuses a repo path holding $( or &', () => {
  const t = tmpHome();
  for (const repo of [path.join(t, 'a$(x)'), path.join(t, 'a&b')]) {
    assert.throws(() => setup.planHookInstall(optsFor(t, { repoDir: repo })), e => e.code === 'UNSAFE_PATH');
  }
});

// ---------- install / uninstall ----------
test('install into a missing settings file adds every manifest event with its async flag', () => {
  const t = tmpHome();
  const o = optsFor(t);
  const plan = setup.planHookInstall(o);
  assert.deepStrictEqual(plan.changes.map(c => c.op), EVENTS.map(() => 'add'));
  const r = setup.applyHookInstall(o, plan.planHash);
  assert.strictEqual(r.written, true);
  const s = readSettings(t);
  for (const spec of manifest.HOOK_EVENTS.claude) {
    assert.deepStrictEqual(s.hooks[spec.event], [{ hooks: [{ type: 'command', command: CMD, ...(spec.async ? { async: true } : {}) }] }]);
  }
  const records = setup.readRecords(o.dataDir);
  assert.strictEqual(records.length, EVENTS.length);
  assert.ok(records.every(x => x.command === CMD));
});

test('install keeps the user\'s own hooks and keys, in order', () => {
  const t = tmpHome();
  const user = {
    model: 'opus', env: { FOO: 'bar' },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-guard.sh' }] }], Custom: [{ hooks: [{ type: 'command', command: 'x' }] }] },
    permissions: { allow: ['Read'] },
  };
  writeSettings(t, user);
  install(optsFor(t));
  const s = readSettings(t);
  assert.deepStrictEqual(Object.keys(s), ['model', 'env', 'hooks', 'permissions']);
  assert.deepStrictEqual(s.hooks.PreToolUse[0], user.hooks.PreToolUse[0]);
  assert.deepStrictEqual(s.hooks.PreToolUse[1], { hooks: [{ type: 'command', command: CMD }] });
  assert.deepStrictEqual(s.hooks.Custom, user.hooks.Custom);
  assert.deepStrictEqual(s.permissions, user.permissions);
});

test('an install with an old path (known from installed-hooks.json) is updated in place', () => {
  const t = tmpHome();
  const o = optsFor(t);
  const old = '"C:/old/node.exe" "D:/old-office/hooks/send-event.cjs"';
  const hooks = {};
  for (const spec of manifest.HOOK_EVENTS.claude) hooks[spec.event] = [{ hooks: [{ type: 'command', command: old }] }];
  writeSettings(t, { hooks });
  fs.mkdirSync(o.dataDir, { recursive: true });
  fs.writeFileSync(path.join(o.dataDir, 'installed-hooks.json'), JSON.stringify({ records: EVENTS.map(event => ({ file: settingsFile(t), event, command: old })) }));
  const plan = setup.planHookInstall(o);
  assert.ok(plan.changes.every(c => c.op === 'update' && c.before.command === old && c.after.command === CMD));
  setup.applyHookInstall(o, plan.planHash);
  const s = readSettings(t);
  for (const spec of manifest.HOOK_EVENTS.claude) assert.strictEqual(s.hooks[spec.event][0].hooks[0].command, CMD);
  assert.strictEqual(s.hooks.SessionStart[0].hooks[0].async, true);
  assert.strictEqual(s.hooks.Stop[0].hooks[0].async, undefined);
});

test('an install that is already right changes nothing and writes nothing', () => {
  const t = tmpHome();
  const o = optsFor(t);
  install(o);
  const before = fs.readFileSync(settingsFile(t), 'utf8');
  const mtime = fs.statSync(settingsFile(t)).mtimeMs;
  const plan = setup.planHookInstall(o);
  assert.deepStrictEqual(plan.changes, []);
  assert.strictEqual(setup.applyHookInstall(o, plan.planHash).written, false);
  assert.strictEqual(fs.readFileSync(settingsFile(t), 'utf8'), before);
  assert.strictEqual(fs.statSync(settingsFile(t)).mtimeMs, mtime);
});

test('broken JSON stops the plan and leaves the file as it was', () => {
  const t = tmpHome();
  fs.writeFileSync(settingsFile(t), '{ "hooks": {, }');
  assert.throws(() => setup.planHookInstall(optsFor(t)), e => e.code === 'SETTINGS_BROKEN');
  assert.strictEqual(fs.readFileSync(settingsFile(t), 'utf8'), '{ "hooks": {, }');
});

test('uninstall removes only office entries, also from a group shared with a user entry', () => {
  const t = tmpHome();
  const o = optsFor(t);
  writeSettings(t, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-me.sh' }, { type: 'command', command: CMD }] }] } });
  install(o); // Stop's office entry is kept in the shared group
  let s = readSettings(t);
  assert.strictEqual(s.hooks.Stop.length, 1);
  assert.strictEqual(s.hooks.Stop[0].hooks.length, 2);
  setup.uninstallHooks(o);
  s = readSettings(t);
  assert.deepStrictEqual(s.hooks, { Stop: [{ hooks: [{ type: 'command', command: 'notify-me.sh' }] }] });
});

test('another tool\'s send-event.cjs is reported as foreign and never changed or removed', () => {
  const t = tmpHome();
  const o = optsFor(t);
  const others = ['"node" "D:/other-tool/hooks/send-event.cjs"', 'node evil.js # hooks/send-event.cjs'];
  writeSettings(t, { hooks: { Stop: others.map(command => ({ hooks: [{ type: 'command', command }] })) } });
  const plan = setup.planHookInstall(o);
  assert.deepStrictEqual(plan.foreign, [{ event: 'Stop', count: 2 }]);
  setup.applyHookInstall(o, plan.planHash);
  setup.uninstallHooks(o);
  assert.deepStrictEqual(readSettings(t).hooks.Stop.map(g => g.hooks[0].command), others);
});

test('backups: the 5 newest are kept, plus the original that is never deleted', () => {
  const t = tmpHome();
  const o = optsFor(t);
  const first = JSON.stringify({ model: 'first' });
  fs.writeFileSync(settingsFile(t), first);
  for (let i = 0; i < 4; i++) { install(o); setup.uninstallHooks(o); }
  const files = fs.readdirSync(path.join(t, '.claude'));
  assert.strictEqual(files.filter(f => /^settings\.json\.office-bak-\d{8}-\d{9}$/.test(f)).length, 5);
  assert.strictEqual(fs.readFileSync(`${settingsFile(t)}.office-bak-original`, 'utf8'), first);
  assert.ok(!files.some(f => f.includes('office-tmp')));
});

test('a planHash that does not match the file is refused', () => {
  const t = tmpHome();
  const o = optsFor(t);
  const plan = setup.planHookInstall(o);
  writeSettings(t, { model: 'changed meanwhile' });
  assert.throws(() => setup.applyHookInstall(o, plan.planHash), e => e.code === 'PLAN_CHANGED');
  assert.deepStrictEqual(readSettings(t), { model: 'changed meanwhile' });
});

test('a file changed between reading and the rename is left alone and the temp file removed', () => {
  const t = tmpHome();
  const o = optsFor(t);
  writeSettings(t, { model: 'a' });
  const plan = setup.planHookInstall(o);
  assert.throws(() => setup.applyHookInstall(o, plan.planHash, { beforeRename: () => writeSettings(t, { model: 'b' }) }),
    e => e.code === 'SETTINGS_CHANGED');
  assert.deepStrictEqual(readSettings(t), { model: 'b' });
  assert.ok(!fs.readdirSync(path.join(t, '.claude')).some(f => f.includes('office-tmp')));
});

test('a rename failing with EPERM twice is retried and succeeds', () => {
  const t = tmpHome();
  const o = optsFor(t);
  let fails = 2;
  const waits = [];
  const rename = (a, b) => { if (fails-- > 0) throw Object.assign(new Error('busy'), { code: 'EPERM' }); fs.renameSync(a, b); };
  const plan = setup.planHookInstall(o);
  assert.strictEqual(setup.applyHookInstall(o, plan.planHash, { rename, sleep: ms => waits.push(ms) }).written, true);
  assert.deepStrictEqual(waits, [100, 300]);
  assert.ok(readSettings(t).hooks.Stop);
});

// ---------- layers ----------
test('office hooks already in a project settings.local.json: no second install; two layers fail the doctor', async () => {
  const t = tmpHome();
  const o = optsFor(t);
  const proj = path.join(t, 'roots', 'proj');
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  const hooks = {};
  for (const spec of manifest.HOOK_EVENTS.claude) hooks[spec.event] = [{ hooks: [{ type: 'command', command: CMD, ...(spec.async ? { async: true } : {}) }] }];
  fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks }));
  const plan = setup.planHookInstall(o);
  assert.deepStrictEqual(plan.changes, []);
  assert.deepStrictEqual(plan.blocked.files, [path.join(proj, '.claude', 'settings.local.json')]);
  assert.throws(() => setup.applyHookInstall(o, plan.planHash), e => e.code === 'ELSEWHERE');
  assert.ok(!fs.existsSync(settingsFile(t)));
  let report = await setup.doctor(o);
  assert.strictEqual(report.checks.find(c => c.id === 'hooks').status, 'pass');
  writeSettings(t, { hooks });
  report = await setup.doctor(o);
  const h = report.checks.find(c => c.id === 'hooks');
  assert.strictEqual(h.status, 'fail');
  assert.strictEqual(h.messageKey, 'AgentOffice.Setup.Check.HooksDuplicate');
});

test('disableAllHooks in any layer fails settings-policy', async () => {
  const t = tmpHome();
  writeSettings(t, { disableAllHooks: true });
  const r = await setup.doctor(optsFor(t));
  const c = r.checks.find(x => x.id === 'settings-policy');
  assert.strictEqual(c.status, 'fail');
  assert.ok(c.message.includes(settingsFile(t)));
  assert.strictEqual(r.ok, false);
});

// ---------- config ----------
test('config: each bad field is dropped alone; env > config > defaults for roots', () => {
  const t = tmpHome();
  const dataDir = path.join(t, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'office-config.json'), JSON.stringify({
    roots: [path.join(t, 'roots'), '\\\\server\\share', 'relative'], timezone: 'Mars/Base', claudeExe: 'C:\\Windows\\System32\\cmd.exe',
    declined: ['hooks', 'bogus'], setupSeenAt: 'yesterday-ish',
  }));
  const c = setup.readConfig(dataDir);
  assert.deepStrictEqual(c, { roots: [path.join(t, 'roots')], declined: ['hooks'] });
  assert.deepStrictEqual(setup.effectiveRoots({ CLAUDE_OFFICE_ROOTS: 'E:\\a;E:\\b' }, c), ['E:\\a', 'E:\\b']);
  assert.deepStrictEqual(setup.effectiveRoots({}, c), [path.join(t, 'roots')]);
  assert.deepStrictEqual(setup.effectiveRoots({}, setup.readConfig(path.join(t, 'none'))), setup.defaultRoots());
});

test('config: claudeExe must be a real claude.exe, ccusageCli a real ccusage package', () => {
  const t = tmpHome();
  const dataDir = path.join(t, 'data');
  assert.throws(() => setup.writeConfig(dataDir, { claudeExe: 'C:\\Windows\\System32\\cmd.exe' }), e => e.i18n.key === 'AgentOffice.Setup.Error.BadClaudeExe');
  fs.writeFileSync(path.join(t, 'cli.js'), '');
  assert.throws(() => setup.writeConfig(dataDir, { ccusageCli: path.join(t, 'cli.js') }), e => e.i18n.key === 'AgentOffice.Setup.Error.BadCcusage');
  const pkg = path.join(t, 'node_modules', 'ccusage');
  fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'ccusage', version: '20.2.0' }));
  fs.writeFileSync(path.join(pkg, 'src', 'cli.js'), '');
  fs.writeFileSync(path.join(t, 'claude.exe'), '');
  const c = setup.writeConfig(dataDir, { ccusageCli: path.join(pkg, 'src', 'cli.js'), claudeExe: path.join(t, 'claude.exe'), timezone: 'Asia/Tokyo' });
  assert.strictEqual(c.timezone, 'Asia/Tokyo');
  assert.strictEqual(setup.readConfig(dataDir).ccusageCli, path.join(pkg, 'src', 'cli.js'));
  assert.throws(() => setup.writeConfig(dataDir, { claudeExe: path.join(t, 'claude.exe') }, { from: 'page' }), e => e.i18n.key === 'AgentOffice.Setup.Error.CliOnly');
});

test('config: roots from the page refuse a drive root, the profile, Downloads and the temp folder', () => {
  const t = tmpHome();
  const dataDir = path.join(t, 'data');
  fs.mkdirSync(path.join(t, 'Downloads', 'x'), { recursive: true });
  const drive = path.parse(ROOT).root;
  for (const r of [drive, t, path.join(t, 'Downloads', 'x'), os.tmpdir()]) {
    assert.throws(() => setup.writeConfig(dataDir, { roots: [r] }, { from: 'page', home: t }), e => e.i18n.key === 'AgentOffice.Setup.Error.RootNotAllowed', r);
  }
  // the CLI may set them (the owner is at the terminal)
  assert.deepStrictEqual(setup.writeConfig(dataDir, { roots: [path.join(t, 'roots')] }, { from: 'cli' }).roots, [path.join(t, 'roots')]);
  assert.deepStrictEqual(setup.writeConfig(dataDir, { roots: [ROOT] }, { from: 'page', home: t }).roots, [ROOT]);
});

// ---------- doctor / next contracts ----------
const DOCTOR_KEYS = ['checks', 'ok', 'schemaVersion'];
const CHECK_KEYS = ['fix', 'id', 'level', 'message', 'messageKey', 'status'];
const NEXT_KEYS = ['attempts', 'gating', 'needsHuman', 'schemaVersion', 'status', 'step', 'verify', 'why'];
const CHECK_IDS = ['node', 'port', 'server', 'tokens', 'settings-policy', 'hooks', 'hook-roundtrip', 'claude', 'roots', 'ccusage', 'wt', 'sources', 'agy', 'autostart'];

test('doctor and next keep their versioned JSON shape', async () => {
  const t = tmpHome();
  const o = optsFor(t);
  const r = await setup.doctor(o);
  assert.deepStrictEqual(Object.keys(r).sort(), DOCTOR_KEYS);
  assert.strictEqual(r.schemaVersion, 1);
  assert.deepStrictEqual(r.checks.map(c => c.id), CHECK_IDS);
  for (const c of r.checks) {
    for (const k of CHECK_KEYS) assert.ok(k in c, `${c.id}.${k}`);
    assert.ok(['required', 'recommended', 'optional'].includes(c.level));
    assert.ok(['pass', 'warn', 'fail'].includes(c.status));
  }
  const n = await setup.nextStep(o, r);
  for (const k of NEXT_KEYS) assert.ok(k in n, k);
  assert.strictEqual(n.schemaVersion, 1);
  assert.ok(Array.isArray(n.verify.argv));
  assert.deepStrictEqual(n.gating, CHECK_IDS.filter(id => r.checks.find(c => c.id === id).level !== 'optional'));
});

// A fake doctor report: every check passes except the ids given.
function fakeReport(fails = {}, declined = []) {
  const checks = CHECK_IDS.map(id => ({ id, level: ['wt', 'sources', 'agy', 'autostart'].includes(id) ? 'optional' : ['roots', 'ccusage'].includes(id) ? 'recommended' : 'required',
    status: fails[id] || 'pass', message: `${id} ${fails[id] || 'pass'}`, messageKey: 'x', fix: null }));
  for (const c of checks) if (declined.includes(c.id)) { c.status = 'warn'; c.declined = true; }
  return { schemaVersion: 1, ok: true, checks };
}

test('next walks the steps in order, ends at done, and never hands out argv for human work', async () => {
  const t = tmpHome();
  const o = optsFor(t);
  const seq = [
    [{ server: 'fail', tokens: 'fail', hooks: 'fail', 'hook-roundtrip': 'fail', roots: 'fail', ccusage: 'fail' }, 'server', 'todo'],
    [{ hooks: 'fail', 'hook-roundtrip': 'fail', roots: 'fail', ccusage: 'fail' }, 'hooks', 'needs-human'],
    [{ roots: 'fail', ccusage: 'fail' }, 'roots', 'needs-human'],
    [{ ccusage: 'fail' }, 'ccusage', 'needs-human'],
    [{ wt: 'warn', autostart: 'warn' }, 'done', 'done'],
  ];
  for (const [fails, step, status] of seq) {
    const n = await setup.nextStep(o, fakeReport(fails));
    assert.strictEqual(n.step, step);
    assert.strictEqual(n.status, status);
    assert.strictEqual(n.needsHuman, status === 'needs-human' || status === 'blocked');
    if (status === 'todo') assert.deepStrictEqual(n.argv, ['npm', 'run', '-s', 'setup', '--', 'server', 'start']);
    else assert.strictEqual(n.argv, undefined);
  }
  // declined recommended items do not block done
  assert.strictEqual((await setup.nextStep(o, fakeReport({}, ['roots', 'ccusage']))).status, 'done');
});

test('next: the same step with the same result twice becomes blocked; a pass clears the counter', async () => {
  const t = tmpHome();
  const o = optsFor(t);
  const r = fakeReport({ port: 'fail', server: 'fail' });
  const first = await setup.nextStep(o, r);
  assert.strictEqual(first.status, 'needs-human');
  const second = await setup.nextStep(o, r);
  assert.strictEqual(second.status, 'blocked');
  assert.strictEqual(second.needsHuman, true);
  assert.ok(second.reason && second.humanAction);
  assert.strictEqual(second.argv, undefined);
  await setup.nextStep(o, fakeReport({ server: 'fail' })); // port passes now
  const again = await setup.nextStep(o, fakeReport({ port: 'fail', server: 'fail' }));
  assert.strictEqual(again.status, 'needs-human');
  assert.strictEqual(again.attempts, 1);
});

// ---------- autostart (dry runs only: Task Scheduler is never touched here) ----------
test('autostart: one task name per clone, a quoted logon task with normal rights, refused in temp folders', async () => {
  const a = setup.autostartTaskName('N:\\office');
  assert.match(a, /^ClaudeOffice-[0-9a-f]{8}$/);
  assert.strictEqual(setup.autostartTaskName('n:\\OFFICE'), a);
  assert.notStrictEqual(setup.autostartTaskName('D:\\other-clone'), a);
  const o = setup.resolveOpts({ repoDir: ROOT, platform: 'win32', home: tmpHome() });
  const plan = await setup.enableAutostart(o, { dryRun: true });
  assert.strictEqual(plan.action.execute, 'wscript.exe');
  assert.strictEqual(plan.action.arguments, `"${path.join(ROOT, 'scripts', 'start-hidden.vbs')}" "${process.execPath}"`);
  for (const part of ['-AtLogOn', '-RunLevel Limited', '-AllowStartIfOnBatteries', '-DontStopIfGoingOnBatteries', '[TimeSpan]::Zero', `-TaskName '${setup.autostartTaskName(ROOT)}'`]) {
    assert.ok(plan.script.includes(part), part);
  }
  const t = tmpHome();
  await assert.rejects(setup.enableAutostart(setup.resolveOpts({ repoDir: t, platform: 'win32', home: t }), { dryRun: true }), e => e.code === 'AUTOSTART_PLACE');
  await assert.rejects(setup.enableAutostart(setup.resolveOpts({ repoDir: '\\\\host\\share\\office', platform: 'win32', home: t }), { dryRun: true }), e => e.code === 'AUTOSTART_PLACE');
  assert.strictEqual((await setup.enableAutostart(setup.resolveOpts({ repoDir: ROOT, platform: 'linux', home: t }))).status, 'unsupported');
  assert.strictEqual((await setup.disableAutostart(setup.resolveOpts({ repoDir: ROOT, platform: 'linux', home: t }))).status, 'unsupported');
});

// ---------- approval codes (in process) ----------
test('approval codes are single use, scoped, tied to the plan, need an Origin and expire', async () => {
  const routes = require('../lib/setup-routes');
  const t = tmpHome();
  const origins = new Set([`http://127.0.0.1:${FREE_PORT}`]);
  routes.init({ repoDir: ROOT, DATA_DIR: path.join(t, 'data'), PORT: FREE_PORT, LOCAL_ORIGINS: origins, modules: {},
    allowedRoots: () => [], configChanged() {} });
  // the hooks scope reads the settings plan: point the home at the temp folder meanwhile
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, CLAUDE_OFFICE_ROOTS: process.env.CLAUDE_OFFICE_ROOTS };
  Object.assign(process.env, { USERPROFILE: t, HOME: t, CLAUDE_OFFICE_ROOTS: path.join(t, 'roots') });
  test.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const ask = scope => routes.actions['/setup/approval']({ scope }, { headers: { origin: `http://127.0.0.1:${FREE_PORT}` } });
  await assert.rejects(routes.actions['/setup/approval']({ scope: 'autostart' }, { headers: {} }), e => e.i18n.key === 'AgentOffice.Setup.Error.Origin');
  const a = (await ask('autostart')).body;
  assert.match(a.code, /^[A-Z2-9]{6}$/);
  assert.deepStrictEqual(routes._consumeApproval({ code: a.code, scope: 'hooks', planHash: 'x' }), { valid: false, reason: 'scope' });
  assert.deepStrictEqual(routes._consumeApproval({ code: a.code, scope: 'autostart' }), { valid: true });
  assert.deepStrictEqual(routes._consumeApproval({ code: a.code, scope: 'autostart' }), { valid: false, reason: 'unknown' });
  assert.strictEqual(routes._consumeApproval({ code: 'WRONG1', scope: 'autostart' }).valid, false);
  const h = (await ask('hooks')).body;
  assert.deepStrictEqual(routes._consumeApproval({ code: h.code, scope: 'hooks', planHash: 'other-plan' }), { valid: false, reason: 'plan' });
  const late = (await ask('autostart')).body;
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60000;
  try { assert.strictEqual(routes._consumeApproval({ code: late.code, scope: 'autostart' }).valid, false); } finally { Date.now = realNow; }
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

// ---------- with a real server ----------
function request(port, method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname,
      headers: { Host: `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, text, headers: res.headers }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
}

function cli(env, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, input: '', encoding: 'utf8', timeout: 90000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* text output */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}

test.describe('with a running server', () => {
  const home = tmpHome();
  const dataDir = path.join(home, 'data');
  const env = {
    ...process.env, PORT: String(PORT), USERPROFILE: home, HOME: home,
    CLAUDE_OFFICE_DATA_DIR: dataDir, CLAUDE_OFFICE_PROJECTS_DIR: path.join(home, 'projects'),
    CLAUDE_OFFICE_ROOTS: path.join(home, 'roots'), CLAUDE_OFFICE_URL: `http://127.0.0.1:${PORT}/event`,
    CLAUDE_OFFICE_AGY_HOME: 'off',
  };
  let server;
  let pageToken;
  const page = (method, p, body, extra = {}) => request(PORT, method, p, { headers: { 'x-office-token': pageToken, ...extra }, body });
  const o = () => setup.resolveOpts({ home, dataDir, repoDir: ROOT, port: PORT, env, skipAutostart: true });

  test.before(async () => {
    // A user settings file with fake secrets: none of them may show up in any output.
    writeSettings(home, { env: { ANTHROPIC_API_KEY: SECRETS[0] }, apiKeyHelper: SECRETS[1],
      mcpServers: { x: { env: { TOKEN: SECRETS[2] } } } });
    server = await startServer(env);
    pageToken = fs.readFileSync(path.join(home, '.claude', '.office-page-token'), 'utf8').trim();
  });
  test.after(() => { if (server) server.kill(); });

  test('GET / redirects to the settings page once, until it was opened; it runs no doctor', async () => {
    const r = await request(PORT, 'GET', '/');
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.location, '/settings.html#setup');
    assert.strictEqual((await page('GET', '/setup/doctor?cached=1')).json.report, null);
    const settings = await request(PORT, 'GET', '/settings.html');
    assert.strictEqual(settings.status, 200);
    assert.ok(settings.text.includes('name="office-token"'));
    assert.strictEqual((await page('POST', '/setup/config', { seen: true })).status, 200);
    assert.strictEqual((await request(PORT, 'GET', '/')).status, 200);
    assert.strictEqual((await page('GET', '/setup/doctor?cached=1')).json.report, null);
  });

  test('data/server.pid holds the server\'s own pid and whoami proves the instance', async () => {
    const pid = JSON.parse(fs.readFileSync(path.join(dataDir, 'server.pid'), 'utf8'));
    assert.strictEqual(pid.pid, server.pid);
    const who = await setup.whoami(o());
    assert.strictEqual(who.state, 'office');
    assert.strictEqual(who.instanceId, pid.instanceId);
  });

  test('a second server on the same port exits with code 1 and says why', async () => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const code = await new Promise(resolve => child.on('exit', resolve));
    assert.strictEqual(code, 1);
    assert.match(out, new RegExp(`Cổng ${PORT} đang bị chiếm`));
    // the running server's pid file is untouched
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'server.pid'), 'utf8')).pid, server.pid);
  });

  test('an OfficeSetupProbe event is answered but creates no agent', async () => {
    const { signedHeaders } = require('../lib/hook-auth');
    const token = fs.readFileSync(path.join(home, '.claude', '.office-hook-token'), 'utf8').trim();
    const payload = { hook_event_name: 'OfficeSetupProbe', session_id: 'office-setup-probe', probe_id: 'a'.repeat(32) };
    const r = await request(PORT, 'POST', '/event', { headers: signedHeaders(token, JSON.stringify(payload)).headers, body: payload });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual((await request(PORT, 'GET', '/state')).json.agents, []);
  });

  test('the page actions refuse claudeExe/ccusageCli and limited roots', async () => {
    for (const body of [{ claudeExe: 'C:\\Windows\\System32\\cmd.exe' }, { ccusageCli: path.join(home, 'cli.js') }, { roots: [os.tmpdir()] }]) {
      const r = await page('POST', '/setup/config', body);
      assert.strictEqual(r.status, 400, JSON.stringify(body));
    }
    const ok = await page('POST', '/setup/config', { roots: [ROOT], timezone: 'Asia/Bangkok' });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.json.config.configRoots, [ROOT]);
    await page('POST', '/setup/config', { roots: null });
  });

  test('install-hooks: no secret in any output; --yes without approval on a pipe exits 3 and writes nothing', async () => {
    const planRes = await page('POST', '/setup/hooks/plan', {});
    assert.strictEqual(planRes.status, 200);
    assert.strictEqual(planRes.json.plan.changes.length, EVENTS.length);
    const dry = cli(env, ['install-hooks', '--dry-run', '--json']);
    assert.strictEqual(dry.code, 0);
    assert.strictEqual(dry.json.plan.planHash, planRes.json.plan.planHash);
    const before = fs.readFileSync(settingsFile(home), 'utf8');
    const yes = cli(env, ['install-hooks', '--yes', '--plan-hash', dry.json.plan.planHash, '--json']);
    assert.strictEqual(yes.code, 3);
    assert.strictEqual(yes.json.needsHuman, true);
    assert.strictEqual(fs.readFileSync(settingsFile(home), 'utf8'), before);
    for (const text of [planRes.text, dry.out, yes.out]) for (const s of SECRETS) assert.ok(!text.includes(s), s);
    const wrong = cli(env, ['install-hooks', '--yes', '--plan-hash', dry.json.plan.planHash, '--approval', 'ZZZZZZ', '--json']);
    assert.strictEqual(wrong.code, 3);
    assert.strictEqual(fs.readFileSync(settingsFile(home), 'utf8'), before);
    const bad = cli(env, ['install-hooks', '--yes', '--approval']);
    assert.strictEqual(bad.code, 2);
  });

  test('the page apply refuses a stale planHash; a code for another plan is refused by the CLI', async () => {
    const stale = await page('POST', '/setup/hooks/apply', { planHash: 'f'.repeat(64) });
    assert.strictEqual(stale.status, 400);
    const origin = { origin: `http://127.0.0.1:${PORT}` };
    const code = (await page('POST', '/setup/approval', { scope: 'hooks' }, origin)).json.code;
    // the settings change after the code was given: the code belongs to the old plan
    const s = readSettings(home);
    s.model = 'opus';
    writeSettings(home, s);
    const dry = cli(env, ['install-hooks', '--dry-run', '--json']);
    const r = cli(env, ['install-hooks', '--yes', '--plan-hash', dry.json.plan.planHash, '--approval', code, '--json']);
    assert.strictEqual(r.code, 3);
    assert.ok(!readSettings(home).hooks);
  });

  test('with an approval code from the page the CLI installs; the code works once; the hook round trip passes', async () => {
    const origin = { origin: `http://127.0.0.1:${PORT}` };
    assert.strictEqual((await page('POST', '/setup/approval', { scope: 'hooks' })).status, 400, 'Origin is required');
    const code = (await page('POST', '/setup/approval', { scope: 'hooks' }, origin)).json.code;
    const dry = cli(env, ['install-hooks', '--dry-run', '--json']);
    const r = cli(env, ['install-hooks', '--yes', '--plan-hash', dry.json.plan.planHash, '--approval', code, '--json']);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.strictEqual(r.json.result.written, true);
    const s = readSettings(home);
    assert.strictEqual(s.env.ANTHROPIC_API_KEY, SECRETS[0]);
    assert.strictEqual(s.hooks.Stop[0].hooks[0].command, CMD);
    // the same code again (uninstall with it) is refused
    const again = cli(env, ['uninstall-hooks', '--yes', '--approval', code, '--json']);
    assert.strictEqual(again.code, 3);
    // doctor through the CLI: hooks pass and the registered command reaches this very instance
    const doc = cli(env, ['doctor', '--json']);
    const by = Object.fromEntries(doc.json.checks.map(c => [c.id, c]));
    assert.strictEqual(by.server.status, 'pass');
    assert.strictEqual(by.hooks.status, 'pass', by.hooks.message);
    assert.strictEqual(by['hook-roundtrip'].status, 'pass', by['hook-roundtrip'].message);
    assert.ok(by['hook-roundtrip'].message.includes((await setup.whoami(o())).instanceId));
    const next = cli(env, ['next', '--json']);
    assert.strictEqual(next.code, next.json.needsHuman ? 3 : 0);
    for (const text of [doc.out, next.out]) for (const s2 of SECRETS) assert.ok(!text.includes(s2));
    for (const text of [doc.out, next.out]) assert.ok(!text.includes(pageToken));
  });

  test('a probe sent to another instance fails hook-roundtrip; an impostor on the port fails port and is not stopped', async () => {
    // A second real office with the same home on another port; the hooks still go to the first one.
    const env2 = { ...env, PORT: String(FAKE_PORT), CLAUDE_OFFICE_DATA_DIR: path.join(home, 'data2') };
    const second = await startServer(env2);
    try {
      const r = await setup.doctor(setup.resolveOpts({ home, dataDir: path.join(home, 'data2'), repoDir: ROOT, port: FAKE_PORT, env: env2, skipAutostart: true }));
      const rt = r.checks.find(c => c.id === 'hook-roundtrip');
      assert.strictEqual(r.checks.find(c => c.id === 'server').status, 'pass');
      assert.strictEqual(rt.status, 'fail');
    } finally { second.kill(); await new Promise(res => second.on('exit', res)); }

    // An impostor answering whoami with a wrong MAC, and a pid file pointing at an innocent process.
    const victim = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    const fake = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ instanceId: 'b'.repeat(32), pid: victim.pid, mac: 'c'.repeat(64) }));
    });
    await new Promise(res => fake.listen(FAKE_PORT, '127.0.0.1', res));
    const fakeData = path.join(home, 'data3');
    fs.mkdirSync(fakeData, { recursive: true });
    fs.writeFileSync(path.join(fakeData, 'server.pid'), JSON.stringify({ pid: victim.pid, instanceId: 'b'.repeat(32) }));
    try {
      const fo = setup.resolveOpts({ home, dataDir: fakeData, repoDir: ROOT, port: FAKE_PORT, env, skipAutostart: true });
      const r = await setup.doctor(fo);
      assert.strictEqual(r.checks.find(c => c.id === 'port').status, 'fail');
      assert.strictEqual(r.checks.find(c => c.id === 'server').status, 'fail');
      const stop = await setup.serverStop(fo);
      assert.strictEqual(stop.status, 'refused');
      assert.strictEqual(stop.reason, 'identity');
      assert.doesNotThrow(() => process.kill(victim.pid, 0), 'the innocent process is still alive');
      const n = await setup.nextStep(fo, r);
      assert.strictEqual(n.step, 'port');
      assert.strictEqual(n.needsHuman, true);
      assert.strictEqual(n.argv, undefined);
      assert.strictEqual((await setup.nextStep(fo, r)).status, 'blocked');
    } finally {
      fake.close();
      victim.kill();
    }
  });

  test('uninstall from the page removes only the office hooks; server stop verifies and stops this server', async () => {
    const planRes = await page('POST', '/setup/hooks/plan', {});
    assert.strictEqual(planRes.status, 200, planRes.text);
    const plan = planRes.json;
    const r = await page('POST', '/setup/hooks/uninstall', { planHash: plan.uninstall.planHash });
    assert.strictEqual(r.status, 200);
    const s = readSettings(home);
    assert.ok(!s.hooks || !Object.keys(s.hooks).length);
    assert.strictEqual(s.apiKeyHelper, SECRETS[1]);
    const stop = await setup.serverStop(o());
    assert.strictEqual(stop.status, 'stopped', JSON.stringify(stop));
    assert.strictEqual((await setup.whoami(o())).state, 'free');
    server = null;
  });
});
