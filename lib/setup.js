// First-run setup, shared by the CLI (scripts/setup.cjs) and the settings page (lib/setup-routes.js):
// - doctor(): what is ready and what is not, as a versioned JSON report;
// - settingsLayers() / planHookInstall() / applyHookInstall() / uninstallHooks(): the office hooks
//   in Claude Code settings, changed only at the level of the office's own entries;
// - readConfig() / writeConfig(): data/office-config.json (env > config > old defaults);
// - autostartStatus() / enableAutostart() / disableAutostart(): a per-repo logon task on Windows;
// - serverStatus() / serverStart() / serverStop(): the server in the background, stopped only after
//   proving it is this repo's office;
// - nextStep(): the one next thing an agent (or a person) should do, with a loop guard.
//
// Nothing here prints or returns a token, a credential, or settings content other than the office's
// own hook entries: settings files often carry API keys (env, apiKeyHelper, MCP credentials).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { MIN_VERSION: MIN_CCUSAGE, isNewEnough: newEnough } = require('./ccusage');
const manifest = require('./hook-manifest');
const claudeLaunch = require('./claude-launch');
const { msg, labelError } = require('./labels');

const SCHEMA_VERSION = 1;
const DEFAULT_PORT = 4317;
const REPO_DIR = path.join(__dirname, '..');
const CONFIG_FILE = 'office-config.json';
const RECORDS_FILE = 'installed-hooks.json';
const STATE_FILE = 'setup-state.json';
const PID_FILE = 'server.pid';
const BACKUP_KEEP = 5;
const RENAME_RETRY_MS = [100, 300, 900];
const DECLINABLE = ['hooks', 'roots', 'ccusage', 'autostart'];
const MIN_NODE = 18;
const HEX32 = /^[a-f0-9]{32}$/;
const DIR_SCAN_MAX = 3000;

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const hmac = (token, text) => crypto.createHmac('sha256', token).update(text).digest('hex');
const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString('hex');

// Constant-time check of a hex MAC.
function macEquals(given, expected) {
  if (typeof given !== 'string' || !/^[a-f0-9]{64}$/.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'));
}

// A value of an env object, case-insensitively (a copied Windows env keeps "Path", not "PATH").
function envGet(env, name) {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find(k => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

// Options shared by every function. Callers pass what differs (tests: a temp home and data dir).
function resolveOpts(o = {}) {
  if (o.resolved) return o;
  const env = o.env || process.env;
  const repoDir = path.resolve(o.repoDir || REPO_DIR);
  const dataDir = path.resolve(o.dataDir || envGet(env, 'CLAUDE_OFFICE_DATA_DIR') || path.join(repoDir, 'data'));
  const platform = o.platform || process.platform;
  return {
    ...o, resolved: true, env, repoDir, dataDir, platform,
    home: o.home || os.homedir(),
    port: Number(o.port || envGet(env, 'PORT')) || DEFAULT_PORT,
    execPath: o.execPath || process.execPath,
    settingsFile: o.settingsFile ? path.resolve(o.settingsFile) : null,
    managedFiles: o.managedFiles || managedSettingsFiles(platform),
  };
}

const sameFile = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
// Also true for an app execution alias (WindowsAppswt.exe), which stat cannot follow.
const entryExists = p => { try { fs.lstatSync(p); return true; } catch { return false; } };

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

function readJsonQuiet(file) {
  try { return JSON.parse(stripBom(fs.readFileSync(file, 'utf8'))); } catch { return null; }
}

const stripBom = s => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

// Small state files (config, records, setup state): temp file then rename.
function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomHex(4)}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

// ---------- check objects ----------
// { id, level, status, message, messageKey, messageArgs?, fix, fixKey?, fixArgs? }: the plain texts
// are Vietnamese (what CLI users and agents read), the keys let the page show its own language.
function check(id, level, status, message, fix = null) {
  const c = { id, level, status, message: message.text, messageKey: message.key };
  if (message.args) c.messageArgs = message.args;
  c.fix = fix ? fix.text : null;
  if (fix) {
    c.fixKey = fix.key;
    if (fix.args) c.fixArgs = fix.args;
  }
  return c;
}

// ---------- config: data/office-config.json ----------
// Each field is checked on every read; a wrong field (also a hand-edited one) is dropped alone.
function isLocalAbsolute(p) {
  return typeof p === 'string' && p.length > 0 && p.length <= 260 && path.isAbsolute(p)
    && !/^[\\/]{2}/.test(p) && !/[\u0000-\u001f\u007f]/.test(p);
}

function validTimezone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// claude.exe only: an absolute local file whose name is exactly claude.exe (any case).
function validClaudeExe(p) {
  return isLocalAbsolute(p) && path.basename(p).toLowerCase() === 'claude.exe' && isFile(p);
}

// The ccusage CLI: after realpath, a file inside a real ccusage package (a folder named ccusage in
// a node_modules folder, whose package.json says name "ccusage").
function validCcusageCli(p) {
  if (!isLocalAbsolute(p)) return false;
  let real;
  try { real = fs.realpathSync(p); } catch { return false; }
  if (!isFile(real)) return false;
  for (let dir = path.dirname(real); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (path.basename(dir).toLowerCase() === 'ccusage' && path.basename(path.dirname(dir)).toLowerCase() === 'node_modules') {
      const pkg = readJsonQuiet(path.join(dir, 'package.json'));
      return !!pkg && pkg.name === 'ccusage';
    }
  }
  return false;
}

// A root folder as stored: absolute, local, no ";" (the env form separates roots with it).
const validRootShape = p => isLocalAbsolute(p) && !p.includes(';');

// Roots sent from the page are limited further: not a drive root, not the profile folder itself,
// not inside Downloads or the temp folder (where downloaded or unpacked code lands).
function pageRootProblem(p, home) {
  const r = path.resolve(p);
  if (path.parse(r).root.toLowerCase() === (r.endsWith(path.sep) ? r : r + path.sep).toLowerCase()) return 'drive';
  if (sameFile(r, home)) return 'profile';
  const inside = base => {
    const b = path.resolve(base).toLowerCase();
    const x = r.toLowerCase();
    return x === b || x.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
  };
  if (inside(path.join(home, 'Downloads'))) return 'downloads';
  if (inside(os.tmpdir())) return 'temp';
  return null;
}

function cleanConfig(raw) {
  const c = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return c;
  if (Array.isArray(raw.roots)) {
    const roots = raw.roots.filter(validRootShape).slice(0, 50);
    if (roots.length) c.roots = roots;
  }
  if (validTimezone(raw.timezone)) c.timezone = raw.timezone;
  if (validClaudeExe(raw.claudeExe)) c.claudeExe = raw.claudeExe;
  if (validCcusageCli(raw.ccusageCli)) c.ccusageCli = raw.ccusageCli;
  if (typeof raw.setupSeenAt === 'string' && !Number.isNaN(Date.parse(raw.setupSeenAt))) c.setupSeenAt = raw.setupSeenAt;
  if (Array.isArray(raw.declined)) {
    const d = [...new Set(raw.declined.filter(x => DECLINABLE.includes(x)))];
    if (d.length) c.declined = d;
  }
  return c;
}

function readConfig(dataDir) {
  return cleanConfig(readJsonQuiet(path.join(dataDir, CONFIG_FILE)));
}

// patch: config keys to set (null clears one). from 'page' refuses claudeExe/ccusageCli (a leaked page
// token must not become "run any program, again and after a restart") and limits roots further.
function writeConfig(dataDir, patch, { from = 'cli', home = os.homedir() } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw labelError('AgentOffice.Setup.Error.BadConfig', { key: '?' });
  const next = readConfig(dataDir);
  for (const [key, value] of Object.entries(patch)) {
    if ((key === 'claudeExe' || key === 'ccusageCli') && from !== 'cli') throw labelError('AgentOffice.Setup.Error.CliOnly', { key });
    if (value === null) { delete next[key]; continue; }
    switch (key) {
      case 'roots': {
        if (!Array.isArray(value) || value.length > 50) throw labelError('AgentOffice.Setup.Error.BadConfig', { key });
        const roots = [];
        for (const r of value) {
          if (!validRootShape(r) || !isDir(r)) throw labelError('AgentOffice.Setup.Error.BadRoot', { path: String(r).slice(0, 260) });
          if (from !== 'cli' && pageRootProblem(r, home)) throw labelError('AgentOffice.Setup.Error.RootNotAllowed', { path: r });
          if (!roots.some(x => sameFile(x, r))) roots.push(path.resolve(r));
        }
        if (roots.length) next.roots = roots; else delete next.roots;
        break;
      }
      case 'timezone':
        if (!validTimezone(value)) throw labelError('AgentOffice.Setup.Error.BadTimezone', { value: String(value).slice(0, 64) });
        next.timezone = value;
        break;
      case 'claudeExe':
        if (!validClaudeExe(value)) throw labelError('AgentOffice.Setup.Error.BadClaudeExe', { path: String(value).slice(0, 260) });
        next.claudeExe = value;
        break;
      case 'ccusageCli':
        if (!validCcusageCli(value)) throw labelError('AgentOffice.Setup.Error.BadCcusage', { path: String(value).slice(0, 260) });
        next.ccusageCli = value;
        break;
      case 'setupSeenAt':
        if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw labelError('AgentOffice.Setup.Error.BadConfig', { key });
        next.setupSeenAt = value;
        break;
      case 'declined':
        if (!Array.isArray(value) || !value.every(x => DECLINABLE.includes(x))) throw labelError('AgentOffice.Setup.Error.BadConfig', { key });
        if (value.length) next.declined = [...new Set(value)]; else delete next.declined;
        break;
      default:
        throw labelError('AgentOffice.Setup.Error.BadConfig', { key: String(key).slice(0, 40) });
    }
  }
  writeJsonAtomic(path.join(dataDir, CONFIG_FILE), next);
  return next;
}

// ---------- roots ----------
// The old defaults: every repo under D:\Project\git (except the old "hrm" folder) and D:\Brainstorm.
function defaultRoots() {
  const roots = [];
  try {
    for (const d of fs.readdirSync('D:\\Project\\git', { withFileTypes: true })) {
      if (d.isDirectory() && !d.name.startsWith('.') && d.name.toLowerCase() !== 'hrm') roots.push(path.join('D:\\Project\\git', d.name));
    }
  } catch { /* folder missing */ }
  if (fs.existsSync('D:\\Brainstorm')) roots.push('D:\\Brainstorm');
  return roots;
}

// Folders sessions may run in: CLAUDE_OFFICE_ROOTS (";"-separated), else the config, else the defaults.
function effectiveRoots(env = process.env, config = {}) {
  const fromEnv = envGet(env, 'CLAUDE_OFFICE_ROOTS');
  if (fromEnv) return fromEnv.split(';').filter(Boolean);
  if (config.roots && config.roots.length) return config.roots.slice();
  return defaultRoots();
}

// ---------- Claude Code settings layers ----------
function managedSettingsFiles(platform) {
  if (platform === 'win32') {
    return ['C:\\Program Files\\ClaudeCode\\managed-settings.json', 'C:\\ProgramData\\ClaudeCode\\managed-settings.json'];
  }
  if (platform === 'darwin') return ['/Library/Application Support/ClaudeCode/managed-settings.json'];
  return ['/etc/claude-code/managed-settings.json'];
}

// Every settings file Claude Code may read hooks from: the user file, this repo's project files, the
// project files of each root and of each folder directly inside a root, and the managed files.
// Returns the user layer always (exists false when missing) and every other layer that exists:
// [{ scope: 'user'|'target'|'project'|'local'|'managed', file, exists, json?, error? }].
function settingsLayers(opts) {
  const o = resolveOpts(opts);
  const wanted = [{ scope: 'user', file: path.join(o.home, '.claude', 'settings.json') }];
  if (o.settingsFile) wanted.push({ scope: 'target', file: o.settingsFile });
  const dirs = [o.repoDir];
  for (const root of effectiveRoots(o.env, readConfig(o.dataDir))) {
    if (dirs.length >= DIR_SCAN_MAX) break;
    dirs.push(root);
    try {
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (dirs.length >= DIR_SCAN_MAX) break;
        if (d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules') dirs.push(path.join(root, d.name));
      }
    } catch { /* root missing */ }
  }
  for (const dir of dirs) {
    wanted.push({ scope: 'project', file: path.join(dir, '.claude', 'settings.json') });
    wanted.push({ scope: 'local', file: path.join(dir, '.claude', 'settings.local.json') });
  }
  for (const f of o.managedFiles) wanted.push({ scope: 'managed', file: f });
  const layers = [];
  for (const w of wanted) {
    if (layers.some(l => sameFile(l.file, w.file))) continue;
    let raw;
    try { raw = readText(w.file); } catch (e) { layers.push({ ...w, exists: true, error: e.code || 'unreadable' }); continue; }
    if (raw === null) { if (w.scope === 'user') layers.push({ ...w, exists: false }); continue; }
    try {
      const json = JSON.parse(stripBom(raw));
      layers.push(json && typeof json === 'object' && !Array.isArray(json) ? { ...w, exists: true, json } : { ...w, exists: true, error: 'not an object' });
    } catch { layers.push({ ...w, exists: true, error: 'invalid JSON' }); }
  }
  return layers;
}

function readRecords(dataDir) {
  const j = readJsonQuiet(path.join(dataDir, RECORDS_FILE));
  const list = j && Array.isArray(j.records) ? j.records : [];
  return list.filter(r => r && typeof r.file === 'string' && typeof r.event === 'string' && typeof r.command === 'string');
}

// The office entries and the foreign send-event.cjs entries of one settings object.
function officeEntries(json, o, records) {
  const office = [];
  const foreign = {};
  const hooks = json && json.hooks && typeof json.hooks === 'object' && !Array.isArray(json.hooks) ? json.hooks : {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) continue;
      for (const e of g.hooks) {
        const cmd = e && e.command;
        if (manifest.isOfficeHookCommand(cmd, o.repoDir, records, o.execPath)) {
          office.push({ event, command: cmd, async: e.async === true, matcher: g.matcher || '' });
        } else if (typeof cmd === 'string' && cmd.includes('send-event.cjs')) {
          foreign[event] = (foreign[event] || 0) + 1;
        }
      }
    }
  }
  return { office, foreign };
}

const foreignList = foreign => Object.entries(foreign).map(([event, count]) => ({ event, count }));

function targetFile(o) {
  return o.settingsFile || path.join(o.home, '.claude', 'settings.json');
}

// Indentation of a JSON text (to write the file back the way it was written).
function indentOf(raw) {
  const m = raw && /\n([ \t]+)"/.exec(raw);
  return m ? m[1] : 2;
}

// The new settings text and the list of office changes. mode 'install' makes the office entries match
// the manifest; 'uninstall' removes them. Only entries isOfficeHookCommand() accepts are touched;
// a group is dropped only when it became empty by that; everything else keeps its place and order.
function buildPlan(opts, mode) {
  const o = resolveOpts(opts);
  const file = targetFile(o);
  const raw = readText(file);
  let obj = {};
  if (raw !== null && stripBom(raw).trim()) {
    try { obj = JSON.parse(stripBom(raw)); } catch { throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsBroken', { file }), { code: 'SETTINGS_BROKEN' }); }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || (obj.hooks !== undefined && (typeof obj.hooks !== 'object' || obj.hooks === null || Array.isArray(obj.hooks)))) {
    throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsBroken', { file }), { code: 'SETTINGS_BROKEN' });
  }
  const provider = o.provider || 'claude';
  if (!manifest.HOOK_EVENTS[provider]) throw Object.assign(labelError('AgentOffice.Setup.Error.Provider', { provider: String(provider).slice(0, 40) }), { code: 'BAD_ARGS' });
  let command = null;
  if (mode === 'install') {
    try { command = manifest.hookCommand(o.repoDir, o.execPath); } catch {
      throw Object.assign(labelError('AgentOffice.Setup.Error.UnsafePath', { path: `${o.repoDir} | ${o.execPath}` }), { code: 'UNSAFE_PATH' });
    }
  }
  const want = new Map(mode === 'install' ? manifest.HOOK_EVENTS[provider].map(e => [e.event, e]) : []);
  const records = readRecords(o.dataDir);
  const changes = [];
  const foreign = {};
  const hooks = obj.hooks || {};
  const keptEvents = new Set();
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    let kept = false;
    let touched = false;
    const spec = want.get(event);
    const nextGroups = [];
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) { nextGroups.push(g); continue; }
      const before = g.hooks.length;
      // Our entry is kept only in a group whose matcher matches the manifest (none: "" or "*").
      const matcherOk = spec && (spec.matcher ? g.matcher === spec.matcher : !g.matcher || g.matcher === '*');
      g.hooks = g.hooks.filter(entry => {
        const cmd = entry && entry.command;
        if (!manifest.isOfficeHookCommand(cmd, o.repoDir, records, o.execPath)) {
          if (typeof cmd === 'string' && cmd.includes('send-event.cjs')) foreign[event] = (foreign[event] || 0) + 1;
          return true;
        }
        const was = { command: cmd, async: entry.async === true };
        if (spec && matcherOk && !kept) {
          kept = true;
          const now = { command, async: !!spec.async };
          if (was.command !== now.command || was.async !== now.async || entry.type !== 'command') {
            entry.type = 'command';
            entry.command = command;
            if (spec.async) entry.async = true; else delete entry.async;
            changes.push({ event, op: 'update', before: was, after: now });
          }
          return true;
        }
        changes.push({ event, op: 'remove', before: was });
        return false;
      });
      if (g.hooks.length !== before) touched = true;
      if (g.hooks.length || g.hooks.length === before) nextGroups.push(g);
    }
    if (kept) keptEvents.add(event);
    if (touched) {
      if (nextGroups.length) hooks[event] = nextGroups; else delete hooks[event];
    }
  }
  for (const [event, spec] of want) {
    if (hooks[event] !== undefined && !Array.isArray(hooks[event])) {
      throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsBroken', { file }), { code: 'SETTINGS_BROKEN' });
    }
    if (keptEvents.has(event)) continue;
    const entry = { type: 'command', command };
    if (spec.async) entry.async = true;
    const group = spec.matcher ? { matcher: spec.matcher, hooks: [entry] } : { hooks: [entry] };
    hooks[event] = [...(hooks[event] || []), group];
    changes.push({ event, op: 'add', after: { command, async: !!spec.async } });
  }
  if (mode === 'install' && obj.hooks === undefined && Object.keys(hooks).length) obj.hooks = hooks;
  const bom = raw && raw.charCodeAt(0) === 0xfeff ? '\ufeff' : '';
  const newline = raw === null || /\n\s*$/.test(raw) ? '\n' : '';
  const newText = bom + JSON.stringify(obj, null, indentOf(raw)) + newline;
  return { raw, newText, plan: { planHash: hashOf(raw), file, changes, foreign: foreignList(foreign) } };
}

// planHash: SHA-256 of the target file as read (a missing file has its own fixed hash).
const hashOf = raw => sha256(raw === null ? '\u0000missing' : raw);

// Layers other than the target that already hold office hooks.
function officeElsewhere(o, file) {
  const records = readRecords(o.dataDir);
  return settingsLayers(o).filter(l => l.json && !sameFile(l.file, file) && officeEntries(l.json, o, records).office.length)
    .map(l => l.file);
}

// The install plan, safe to show anywhere: { planHash, file, changes, foreign, blocked? }.
// blocked: the office hooks already live in another layer; nothing would be written (no duplicates).
function planHookInstall(opts) {
  const o = resolveOpts(opts);
  const { plan } = buildPlan(o, 'install');
  const elsewhere = officeElsewhere(o, plan.file);
  if (elsewhere.length) return { ...plan, changes: [], blocked: { reason: 'elsewhere', files: elsewhere } };
  return plan;
}

function planHookUninstall(opts) {
  return buildPlan(resolveOpts(opts), 'uninstall').plan;
}

function backupName(file, d = new Date()) {
  return `${file}.office-bak-${d.toISOString().replace(/[-:.]/g, '').replace('T', '-').replace('Z', '')}`;
}

// Writes newText over file: backups first (the first one ever kept forever as .office-bak-original,
// then the 5 newest), a temp file in the same folder, a last hash check right before the rename
// (Claude Code may have written the file meanwhile), and a rename retried on EPERM/EBUSY.
function writeSettings(file, raw, newText, io = {}) {
  const rename = io.rename || fs.renameSync;
  const sleep = io.sleep || (ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup = null;
  if (raw !== null) {
    const original = `${file}.office-bak-original`;
    if (!fs.existsSync(original)) fs.writeFileSync(original, raw, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    let d = new Date();
    while (fs.existsSync(backupName(file, d))) d = new Date(d.getTime() + 1);
    backup = backupName(file, d);
    fs.writeFileSync(backup, raw, { encoding: 'utf8', mode: 0o600 });
    const dir = path.dirname(file);
    const prefix = `${path.basename(file)}.office-bak-`;
    const old = fs.readdirSync(dir).filter(f => f.startsWith(prefix) && /^\d{8}-\d{9}$/.test(f.slice(prefix.length))).sort();
    for (const f of old.slice(0, Math.max(0, old.length - BACKUP_KEEP))) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* in use */ } }
  }
  const tmp = `${file}.office-tmp-${process.pid}-${randomHex(4)}`;
  fs.writeFileSync(tmp, newText, { encoding: 'utf8', mode: 0o600 });
  try {
    if (io.beforeRename) io.beforeRename();
    if (hashOf(readText(file)) !== hashOf(raw)) {
      throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsChanged', { file }), { code: 'SETTINGS_CHANGED' });
    }
    for (let i = 0; ; i++) {
      try { rename(tmp, file); break; } catch (e) {
        if ((e.code !== 'EPERM' && e.code !== 'EBUSY') || i >= RENAME_RETRY_MS.length) {
          throw Object.assign(labelError('AgentOffice.Setup.Error.RenameFailed', { file, code: e.code || 'error' }), { code: 'RENAME_FAILED' });
        }
        sleep(RENAME_RETRY_MS[i]);
      }
    }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* already renamed or gone */ }
    throw e;
  }
  return backup;
}

// Records the office commands now in file (data/installed-hooks.json), so a later run still knows
// them after the repo or node moved.
function saveRecords(o, file) {
  const records = readRecords(o.dataDir).filter(r => !sameFile(r.file, file));
  const json = readJsonQuiet(file);
  for (const e of officeEntries(json, o, readRecords(o.dataDir)).office) records.push({ file, event: e.event, command: e.command });
  writeJsonAtomic(path.join(o.dataDir, RECORDS_FILE), { records });
}

function applyPlan(o, mode, planHash, io) {
  const { raw, newText, plan } = buildPlan(o, mode);
  if (typeof planHash !== 'string' || planHash !== plan.planHash) {
    throw Object.assign(labelError('AgentOffice.Setup.Error.PlanChanged'), { code: 'PLAN_CHANGED' });
  }
  if (mode === 'install') {
    const elsewhere = officeElsewhere(o, plan.file);
    if (elsewhere.length) throw Object.assign(labelError('AgentOffice.Setup.Error.HooksElsewhere', { files: elsewhere }), { code: 'ELSEWHERE' });
  }
  if (!plan.changes.length) return { ...plan, written: false };
  const backup = writeSettings(plan.file, raw, newText, io);
  // Read back: the file must parse and need no further change.
  const again = buildPlan(o, mode).plan;
  if (again.changes.length) throw Object.assign(labelError('AgentOffice.Setup.Error.VerifyFailed', { file: plan.file }), { code: 'VERIFY_FAILED' });
  saveRecords(o, plan.file);
  return { ...plan, written: true, backup };
}

function applyHookInstall(opts, planHash, io) {
  return applyPlan(resolveOpts(opts), 'install', planHash, io);
}

// planHash optional: without it the plan just read is applied (still checked right before the rename).
function uninstallHooks(opts, planHash, io) {
  const o = resolveOpts(opts);
  return applyPlan(o, 'uninstall', planHash || buildPlan(o, 'uninstall').plan.planHash, io);
}

// ---------- Antigravity (agy) hooks (~/.gemini/config/hooks.json) ----------
const AGY_HOOK_NAME = 'agent-office';
const agyHooksFile = o => (o.agyHooksFile ? path.resolve(o.agyHooksFile) : path.join(o.home, '.gemini', 'config', 'hooks.json'));

function buildAgyPlan(o, mode) {
  const file = agyHooksFile(o);
  const raw = readText(file);
  let obj = {};
  if (raw !== null && raw.trim() !== '') {
    try { obj = JSON.parse(stripBom(raw)); } catch {
      throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsBroken', { file }), { code: 'SETTINGS_BROKEN' });
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsBroken', { file }), { code: 'SETTINGS_BROKEN' });
  }
  let command = null;
  if (mode === 'install') {
    try { command = manifest.agyHookCommand(o.repoDir, o.execPath); } catch {
      throw Object.assign(labelError('AgentOffice.Setup.Error.UnsafePath', { path: o.repoDir }), { code: 'UNSAFE_PATH' });
    }
  }

  const next = JSON.parse(JSON.stringify(obj));
  const cur = Object.hasOwn(next, AGY_HOOK_NAME) && next[AGY_HOOK_NAME] && typeof next[AGY_HOOK_NAME] === 'object' && !Array.isArray(next[AGY_HOOK_NAME])
    ? next[AGY_HOOK_NAME] : null;
  const changes = [];

  if (mode === 'install') {
    const want = manifest.agyHooksConfig(command, { name: AGY_HOOK_NAME })[AGY_HOOK_NAME];
    for (const { event } of manifest.HOOK_EVENTS.agy) {
      if (!cur || !Object.hasOwn(cur, event)) {
        changes.push({ op: 'add', event, after: { command } });
      } else if (JSON.stringify(cur[event]) !== JSON.stringify(want[event])) {
        changes.push({ op: 'update', event, before: { command: '' }, after: { command } });
      }
    }
    if (cur && cur.enabled === false) {
      changes.push({ op: 'update', event: 'enabled', before: { enabled: false }, after: { command } });
    }
    next[AGY_HOOK_NAME] = want;
  } else if (Object.hasOwn(next, AGY_HOOK_NAME)) {
    const events = cur ? Object.keys(cur).filter(k => k !== 'enabled') : [];
    for (const event of (events.length ? events : [AGY_HOOK_NAME])) {
      changes.push({ op: 'remove', event, before: { command: '' } });
    }
    delete next[AGY_HOOK_NAME];
  }

  const newText = `${JSON.stringify(next, null, 2)}\n`;
  const planHash = sha256(`${file}\n${mode}\n${hashOf(raw)}\n${hashOf(newText)}`);
  return { raw, newText, plan: { file, mode, changes, foreign: [], planHash } };
}

function planAgyHookInstall(opts) {
  return buildAgyPlan(resolveOpts(opts), 'install').plan;
}

function planAgyHookUninstall(opts) {
  return buildAgyPlan(resolveOpts(opts), 'uninstall').plan;
}

function applyAgyPlan(o, mode, planHash, io) {
  const { raw, newText, plan } = buildAgyPlan(o, mode);
  if (typeof planHash !== 'string' || planHash !== plan.planHash) {
    throw Object.assign(labelError('AgentOffice.Setup.Error.PlanChanged'), { code: 'PLAN_CHANGED' });
  }
  if (!plan.changes.length) return { ...plan, written: false };
  const backup = writeSettings(plan.file, raw, newText, io);
  const again = buildAgyPlan(o, mode).plan;
  if (again.changes.length) throw Object.assign(labelError('AgentOffice.Setup.Error.VerifyFailed', { file: plan.file }), { code: 'VERIFY_FAILED' });
  return { ...plan, written: true, backup };
}

function applyAgyHookInstall(opts, planHash, io) {
  return applyAgyPlan(resolveOpts(opts), 'install', planHash, io);
}

function uninstallAgyHooks(opts, planHash, io) {
  const o = resolveOpts(opts);
  return applyAgyPlan(o, 'uninstall', planHash || buildAgyPlan(o, 'uninstall').plan.planHash, io);
}

// ---------- Gemini CLI (~/.gemini/settings.json) & Codex CLI (~/.codex/hooks.json) ----------
const HOOK_PROVIDERS = ['claude', 'agy', 'gemini', 'codex'];

function groupedProviderFile(o, provider) {
  if (provider === 'gemini') return o.geminiSettingsFile ? path.resolve(o.geminiSettingsFile) : path.join(o.home, '.gemini', 'settings.json');
  if (provider === 'codex') return o.codexHooksFile ? path.resolve(o.codexHooksFile) : path.join(o.home, '.codex', 'hooks.json');
  throw Object.assign(labelError('AgentOffice.Setup.Error.Provider', { provider: String(provider).slice(0, 40) }), { code: 'BAD_ARGS' });
}

function isProviderOfficeCmd(cmd, provider, o, records) {
  if (typeof cmd !== 'string' || !cmd) return false;
  try { if (cmd === manifest.providerHookCommand(provider, o.repoDir, o.execPath)) return true; } catch { /* unsafe path */ }
  return Array.isArray(records) && records.some(r => r && r.provider === provider && r.command === cmd);
}

function buildGroupedProviderPlan(o, provider, mode) {
  const file = groupedProviderFile(o, provider);
  const raw = readText(file);
  let obj = {};
  if (raw !== null && stripBom(raw).trim() !== '') {
    try { obj = JSON.parse(stripBom(raw)); } catch {
      throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsBroken', { file }), { code: 'SETTINGS_BROKEN' });
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || (obj.hooks !== undefined && (!obj.hooks || typeof obj.hooks !== 'object' || Array.isArray(obj.hooks)))) {
    throw Object.assign(labelError('AgentOffice.Setup.Error.SettingsBroken', { file }), { code: 'SETTINGS_BROKEN' });
  }
  let command = null;
  if (mode === 'install') {
    try { command = manifest.providerHookCommand(provider, o.repoDir, o.execPath); } catch {
      throw Object.assign(labelError('AgentOffice.Setup.Error.UnsafePath', { path: o.repoDir }), { code: 'UNSAFE_PATH' });
    }
  }

  const desiredHooks = mode === 'install'
    ? (provider === 'gemini' ? manifest.geminiHooksConfig(command) : manifest.codexHooksConfig(command))
    : {};
  const records = readRecords(o.dataDir);
  const next = JSON.parse(JSON.stringify(obj));
  const hooks = next.hooks && typeof next.hooks === 'object' ? next.hooks : {};
  const nextHooks = {};
  const changes = [];
  const handled = new Set();

  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) { nextHooks[event] = groups; continue; }
    const wantGroups = Object.hasOwn(desiredHooks, event) ? desiredHooks[event] : null;
    const keptGroups = [];
    let foundOffice = false;
    let exactMatch = false;

    for (const g of groups) {
      if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) { keptGroups.push(g); continue; }
      const gCopy = JSON.parse(JSON.stringify(g));
      const keptEntries = [];
      for (const entry of gCopy.hooks) {
        const cmd = entry && entry.command;
        if (isProviderOfficeCmd(cmd, provider, o, records)) {
          foundOffice = true;
          if (wantGroups && JSON.stringify(gCopy) === JSON.stringify(wantGroups[0])) exactMatch = true;
        } else {
          keptEntries.push(entry);
        }
      }
      if (keptEntries.length) {
        gCopy.hooks = keptEntries;
        keptGroups.push(gCopy);
      }
    }

    if (wantGroups) {
      handled.add(event);
      keptGroups.push(JSON.parse(JSON.stringify(wantGroups[0])));
      if (!foundOffice) changes.push({ op: 'add', event, after: { command } });
      else if (!exactMatch) changes.push({ op: 'update', event, before: { command: '' }, after: { command } });
    } else if (foundOffice) {
      changes.push({ op: 'remove', event, before: { command: '' } });
    }
    if (keptGroups.length) nextHooks[event] = keptGroups;
  }

  for (const event of Object.keys(desiredHooks)) {
    if (handled.has(event)) continue;
    nextHooks[event] = JSON.parse(JSON.stringify(desiredHooks[event]));
    changes.push({ op: 'add', event, after: { command } });
  }

  if (Object.keys(nextHooks).length) next.hooks = nextHooks;
  else delete next.hooks;

  const newText = `${JSON.stringify(next, null, 2)}\n`;
  const planHash = sha256(`${file}\n${provider}\n${mode}\n${hashOf(raw)}\n${hashOf(newText)}`);
  return { raw, newText, command, plan: { file, provider, mode, changes, foreign: [], planHash } };
}

function saveProviderRecords(o, provider, file, command) {
  const records = readRecords(o.dataDir).filter(r => !sameFile(r.file, file));
  if (command) {
    for (const { event } of manifest.HOOK_EVENTS[provider]) records.push({ file, provider, event, command });
  }
  writeJsonAtomic(path.join(o.dataDir, RECORDS_FILE), { records });
}

function applyGroupedProviderPlan(o, provider, mode, planHash, io) {
  const { raw, newText, command, plan } = buildGroupedProviderPlan(o, provider, mode);
  if (typeof planHash !== 'string' || planHash !== plan.planHash) {
    throw Object.assign(labelError('AgentOffice.Setup.Error.PlanChanged'), { code: 'PLAN_CHANGED' });
  }
  if (!plan.changes.length) return { ...plan, written: false };
  const backup = writeSettings(plan.file, raw, newText, io);
  const again = buildGroupedProviderPlan(o, provider, mode).plan;
  if (again.changes.length) throw Object.assign(labelError('AgentOffice.Setup.Error.VerifyFailed', { file: plan.file }), { code: 'VERIFY_FAILED' });
  saveProviderRecords(o, provider, plan.file, mode === 'install' ? command : null);
  return { ...plan, written: true, backup };
}

function planProviderHookInstall(provider, opts) {
  if (provider === 'claude') return planHookInstall(opts);
  if (provider === 'agy') return planAgyHookInstall(opts);
  if (provider === 'gemini' || provider === 'codex') return buildGroupedProviderPlan(resolveOpts(opts), provider, 'install').plan;
  throw Object.assign(labelError('AgentOffice.Setup.Error.Provider', { provider: String(provider).slice(0, 40) }), { code: 'BAD_ARGS' });
}

function planProviderHookUninstall(provider, opts) {
  if (provider === 'claude') return planHookUninstall(opts);
  if (provider === 'agy') return planAgyHookUninstall(opts);
  if (provider === 'gemini' || provider === 'codex') return buildGroupedProviderPlan(resolveOpts(opts), provider, 'uninstall').plan;
  throw Object.assign(labelError('AgentOffice.Setup.Error.Provider', { provider: String(provider).slice(0, 40) }), { code: 'BAD_ARGS' });
}

function applyProviderHookInstall(provider, opts, planHash, io) {
  if (provider === 'claude') return applyHookInstall(opts, planHash, io);
  if (provider === 'agy') return applyAgyHookInstall(opts, planHash, io);
  if (provider === 'gemini' || provider === 'codex') return applyGroupedProviderPlan(resolveOpts(opts), provider, 'install', planHash, io);
  throw Object.assign(labelError('AgentOffice.Setup.Error.Provider', { provider: String(provider).slice(0, 40) }), { code: 'BAD_ARGS' });
}

function uninstallProviderHooks(provider, opts, planHash, io) {
  if (provider === 'claude') return uninstallHooks(opts, planHash, io);
  if (provider === 'agy') return uninstallAgyHooks(opts, planHash, io);
  if (provider === 'gemini' || provider === 'codex') {
    const o = resolveOpts(opts);
    return applyGroupedProviderPlan(o, provider, 'uninstall', planHash || buildGroupedProviderPlan(o, provider, 'uninstall').plan.planHash, io);
  }
  throw Object.assign(labelError('AgentOffice.Setup.Error.Provider', { provider: String(provider).slice(0, 40) }), { code: 'BAD_ARGS' });
}

// ---------- HTTP to the local server ----------
function httpRequest(port, method, pathname, { body, headers = {}, timeout = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : body;
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, timeout,
      headers: { Host: `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, res => {
      const parts = [];
      let size = 0;
      res.on('data', c => { size += c.length; if (size <= 256 * 1024) parts.push(c); });
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, text, headers: res.headers });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end(data);
  });
}

function readToken(home, name, bytes) {
  try {
    const t = fs.readFileSync(path.join(home, '.claude', name), 'utf8').trim();
    return new RegExp(`^[a-f0-9]{${bytes * 2}}$`).test(t) ? t : null;
  } catch { return null; }
}
const hookToken = o => readToken(o.home, '.office-hook-token', 32);
const pageToken = o => readToken(o.home, '.office-page-token', 24);

// Who holds the port: { state: 'free' | 'office' | 'foreign' | 'unverified', instanceId?, pid? }.
// 'office' only with a valid HMAC over a fresh nonce: a stranger on the port cannot fake it without
// the hook token.
async function whoami(opts) {
  const o = resolveOpts(opts);
  const nonce = randomHex(16);
  let res;
  try {
    res = await httpRequest(o.port, 'GET', `/setup/whoami?nonce=${nonce}`, { timeout: 2500 });
  } catch (e) {
    if (e.code === 'ECONNREFUSED') return { state: 'free' };
    return { state: 'foreign', error: e.code || 'error' };
  }
  const token = hookToken(o);
  if (!token) return { state: 'unverified' };
  const j = res.json;
  if (res.status === 200 && j && typeof j.instanceId === 'string' && HEX32.test(j.instanceId)
    && macEquals(j.mac, hmac(token, `whoami:${nonce}:${j.instanceId}`))) {
    return { state: 'office', instanceId: j.instanceId, pid: Number.isInteger(j.pid) ? j.pid : null };
  }
  return { state: 'foreign' };
}

function run(file, args, { timeout = 10000, env, input } = {}) {
  return new Promise(resolve => {
    const child = execFile(file, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

// PowerShell with the script as -EncodedCommand (no quoting of the script on the command line).
function powershell(script, timeout = 20000) {
  const encoded = Buffer.from(`$ProgressPreference='SilentlyContinue'\n${script}`, 'utf16le').toString('base64');
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { timeout });
}
const psQuote = s => `'${String(s).replace(/'/g, "''")}'`;

// The process listening on the port, for a person to look at: { pid, path } (never killed here).
async function portOwner(o) {
  const ps = o.powershell || powershell;
  if (o.platform === 'win32') {
    const r = await run('netstat.exe', ['-ano', '-p', 'TCP'], { timeout: 5000 });
    const line = r.stdout.split(/\r?\n/).find(l => new RegExp(`^\\s*TCP\\s+\\S+:${o.port}\\s+\\S+\\s+LISTENING\\s+\\d+`).test(l));
    const pid = line ? Number(line.trim().split(/\s+/).pop()) : null;
    if (!pid) return null;
    const p = await ps(`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $p.ExecutablePath }`, 8000);
    return { pid, path: p.stdout.trim() || null };
  }
  const r = await run('lsof', ['-nP', `-iTCP:${o.port}`, '-sTCP:LISTEN', '-Fp'], { timeout: 5000 });
  const m = /^p(\d+)/m.exec(r.stdout);
  return m ? { pid: Number(m[1]), path: null } : null;
}

// ---------- hook round trip ----------
// The shell Claude Code runs hooks with. On Windows it is Git Bash (checked on Claude Code 2.1.337:
// a hook printed $BASH_VERSION and /usr/bin/bash); C:\Windows\System32\bash.exe is WSL and is never used.
function hookShell(o) {
  if (o.platform !== 'win32') return { file: '/bin/sh', args: ['-c'] };
  const candidates = [];
  const fromEnv = envGet(o.env, 'CLAUDE_CODE_GIT_BASH_PATH');
  if (fromEnv) candidates.push(fromEnv);
  for (const dir of String(envGet(o.env, 'PATH') || '').split(';').filter(Boolean)) {
    const d = dir.replace(/"/g, '');
    if (isFile(path.join(d, 'git.exe'))) candidates.push(path.join(d, '..', 'bin', 'bash.exe'), path.join(d, '..', '..', 'bin', 'bash.exe'));
  }
  for (const base of [envGet(o.env, 'ProgramFiles'), 'C:\\Program Files']) if (base) candidates.push(path.join(base, 'Git', 'bin', 'bash.exe'));
  const file = candidates.map(f => path.resolve(f)).find(f => isFile(f) && !/\\system32\\/i.test(f));
  return file ? { file, args: ['-c'] } : null;
}

// Runs the registered hook command, exactly as written in settings, through the hook shell with an
// OfficeSetupProbe payload, then asks the server whether that probe id arrived. Passes only when the
// answer's MAC is valid and comes from the instance whoami saw on the port being checked.
async function hookRoundtrip(o, command, who) {
  const shell = hookShell(o);
  if (!shell) return { ok: false, why: 'shell' };
  const probeId = randomHex(16);
  const payload = JSON.stringify({ hook_event_name: 'OfficeSetupProbe', session_id: 'office-setup-probe', probe_id: probeId });
  await new Promise(resolve => {
    let child;
    try {
      child = spawn(shell.file, [...shell.args, command], { env: o.env, cwd: o.repoDir, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    } catch { return resolve(); }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 10000);
    child.on('error', () => { clearTimeout(timer); resolve(); });
    child.on('exit', () => { clearTimeout(timer); resolve(); });
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
  });
  const token = hookToken(o);
  if (!token) return { ok: false, why: 'token' };
  const nonce = randomHex(16);
  let res;
  try { res = await httpRequest(o.port, 'GET', `/setup/probe?id=${probeId}&nonce=${nonce}`); } catch { return { ok: false, why: 'server' }; }
  const j = res.json;
  if (!j || j.received !== true || !macEquals(j.mac, hmac(token, `probe:${probeId}:${nonce}`))) return { ok: false, why: 'missing' };
  if (j.instanceId !== who.instanceId) return { ok: false, why: 'instance' };
  return { ok: true };
}

// ---------- ccusage, claude, wt ----------
function versionOf(text) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? m.slice(1, 4).map(Number) : null;
}

// The global ccusage CLI file: CCUSAGE_CLI, the config, the npm global folder on Windows, or a
// ccusage on PATH resolved to its package.
function ccusageCliFile(o, config) {
  const explicit = envGet(o.env, 'CCUSAGE_CLI') || config.ccusageCli;
  if (explicit) return explicit;
  const appData = envGet(o.env, 'APPDATA');
  if (appData) {
    const f = path.join(appData, 'npm', 'node_modules', 'ccusage', 'src', 'cli.js');
    if (isFile(f)) return f;
  }
  for (const dir of String(envGet(o.env, 'PATH') || '').split(path.delimiter).filter(Boolean)) {
    const f = path.join(dir.replace(/"/g, ''), 'ccusage');
    try { const real = fs.realpathSync(f); if (validCcusageCli(real)) return real; } catch { /* not here */ }
  }
  return null;
}

function ccusageVersion(file) {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const pkg = readJsonQuiet(path.join(dir, 'package.json'));
    if (pkg && pkg.name === 'ccusage') return versionOf(pkg.version);
  }
  return null;
}

function findOnPath(o, names) {
  for (const dir of String(envGet(o.env, 'PATH') || '').split(path.delimiter).filter(Boolean)) {
    for (const n of names) {
      const f = path.join(dir.replace(/"/g, ''), n);
      if (isFile(f) || entryExists(f)) return f;
    }
  }
  return null;
}

// ---------- autostart (Windows logon task) ----------
// One task per clone: ClaudeOffice-<first 8 hex of SHA-256 of the lower-cased repo path>.
function autostartTaskName(repoDir) {
  return `ClaudeOffice-${sha256(path.resolve(repoDir).toLowerCase()).slice(0, 8)}`;
}

function autostartAction(o) {
  const vbs = path.join(o.repoDir, 'scripts', 'start-hidden.vbs');
  return { execute: 'wscript.exe', arguments: `"${vbs}" "${o.execPath}"`, workingDirectory: o.repoDir };
}

// Why autostart may not be turned on for this repo (null when it may).
function autostartProblem(o) {
  if (o.platform !== 'win32') return 'unsupported';
  const r = path.resolve(o.repoDir);
  if (/^[\\/]{2}/.test(r)) return 'unc';
  if (manifest.UNSAFE_PATH.test(r) || manifest.UNSAFE_PATH.test(o.execPath)) return 'unsafe';
  const lower = r.toLowerCase() + path.sep;
  const under = base => base && lower.startsWith(path.resolve(base).toLowerCase() + path.sep);
  if (under(os.tmpdir()) || under(envGet(o.env, 'TEMP'))) return 'temp';
  if (under(path.join(o.home, 'Downloads'))) return 'downloads';
  return null;
}

// The PowerShell that registers the task: logon trigger of the current user, normal rights
// (Limited), runs on battery, no time limit (the default 72 h would stop the server), one instance.
function autostartEnableScript(o) {
  const name = autostartTaskName(o.repoDir);
  const a = autostartAction(o);
  return [
    "$ErrorActionPreference = 'Stop'",
    '$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
    `$action = New-ScheduledTaskAction -Execute ${psQuote(a.execute)} -Argument ${psQuote(a.arguments)} -WorkingDirectory ${psQuote(a.workingDirectory)}`,
    '$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user',
    '$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
    '$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew',
    `Register-ScheduledTask -TaskName ${psQuote(name)} -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description ${psQuote(`AgentOffice server (${o.repoDir})`)} -Force | Out-Null`,
    "'ok'",
  ].join('\n');
}

function autostartDisableScript(o) {
  const name = autostartTaskName(o.repoDir);
  return [
    `$t = Get-ScheduledTask -TaskName ${psQuote(name)} -ErrorAction SilentlyContinue`,
    `if ($t) { Unregister-ScheduledTask -TaskName ${psQuote(name)} -Confirm:$false -ErrorAction Stop; 'removed' } else { 'absent' }`,
  ].join('\n');
}

function autostartStatusScript(o) {
  const name = autostartTaskName(o.repoDir);
  const drive = /^[A-Za-z]:/.test(o.repoDir) ? o.repoDir[0] : '';
  return [
    `$n = ${psQuote(name)}`,
    '$o = @{ exists = $false; others = @() }',
    "$o.others = @(Get-ScheduledTask -TaskName 'ClaudeOffice-*' -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -ne $n } | ForEach-Object { $_.TaskName })",
    drive ? `try { $o.network = ((New-Object System.IO.DriveInfo ${psQuote(drive)}).DriveType -eq 'Network') } catch { $o.network = $false }` : '$o.network = $false',
    '$t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue',
    'if ($t) {',
    '  $i = Get-ScheduledTaskInfo -TaskName $n',
    '  $o.exists = $true; $o.execute = [string]$t.Actions[0].Execute; $o.arguments = [string]$t.Actions[0].Arguments',
    '  $o.lastResult = [int64]$i.LastTaskResult',
    '  $o.battery = (-not $t.Settings.DisallowStartIfOnBatteries) -and (-not $t.Settings.StopIfGoingOnBatteries)',
    '}',
    '$o | ConvertTo-Json -Compress',
  ].join('\n');
}

const TASK_RUNNING = 267009;  // 0x41301: the task is running right now
const TASK_NOT_RUN = 267011;  // 0x41303: the task has not run yet

async function autostartStatus(opts) {
  const o = resolveOpts(opts);
  const name = autostartTaskName(o.repoDir);
  if (o.platform !== 'win32') return { supported: false, name };
  const r = await (o.powershell || powershell)(autostartStatusScript(o));
  let j = null;
  try { j = JSON.parse(r.stdout.trim()); } catch { /* PowerShell failed */ }
  if (!j) return { supported: true, name, error: true };
  const a = autostartAction(o);
  const others = Array.isArray(j.others) ? j.others : j.others ? [j.others] : [];
  return {
    supported: true, name, exists: !!j.exists, network: !!j.network, others,
    actionOk: !!j.exists && String(j.execute).toLowerCase() === a.execute && String(j.arguments) === a.arguments,
    lastResult: j.exists ? j.lastResult : null,
    battery: !!j.battery,
  };
}

async function enableAutostart(opts, { dryRun = false } = {}) {
  const o = resolveOpts(opts);
  const problem = autostartProblem(o);
  if (problem === 'unsupported') return { status: 'unsupported' };
  if (problem) throw Object.assign(labelError('AgentOffice.Setup.Error.AutostartPlace', { reason: problem }), { code: 'AUTOSTART_PLACE' });
  const script = autostartEnableScript(o);
  if (dryRun) return { status: 'dry-run', name: autostartTaskName(o.repoDir), action: autostartAction(o), script };
  const r = await (o.powershell || powershell)(script, 30000);
  if (!r.ok || !/ok/.test(r.stdout)) {
    throw Object.assign(labelError('AgentOffice.Setup.Error.AutostartFailed', { error: (r.stderr || r.stdout).trim().split(/\r?\n/)[0].slice(0, 300) }), { code: 'AUTOSTART_FAILED' });
  }
  return { status: 'on', name: autostartTaskName(o.repoDir) };
}

async function disableAutostart(opts, { dryRun = false } = {}) {
  const o = resolveOpts(opts);
  if (o.platform !== 'win32') return { status: 'unsupported' };
  const script = autostartDisableScript(o);
  if (dryRun) return { status: 'dry-run', name: autostartTaskName(o.repoDir), script };
  const r = await (o.powershell || powershell)(script, 30000);
  if (!r.ok) throw Object.assign(labelError('AgentOffice.Setup.Error.AutostartFailed', { error: r.stderr.trim().split(/\r?\n/)[0].slice(0, 300) }), { code: 'AUTOSTART_FAILED' });
  return { status: r.stdout.includes('removed') ? 'off' : 'absent', name: autostartTaskName(o.repoDir) };
}

// ---------- the server in the background ----------
function readPidFile(dataDir) {
  const j = readJsonQuiet(path.join(dataDir, PID_FILE));
  return j && Number.isInteger(j.pid) && j.pid > 0 && typeof j.instanceId === 'string' ? j : null;
}

async function serverStatus(opts) {
  const o = resolveOpts(opts);
  const who = await whoami(o);
  return { running: who.state === 'office', state: who.state, instanceId: who.instanceId || null, pidFile: readPidFile(o.dataDir), port: o.port };
}

// Starts the server hidden (Windows: wscript + scripts/start-hidden.vbs; elsewhere a detached node
// writing to data/logs/), unless this office already answers on the port. A port held by anything
// else is left alone: { status: 'port-taken', owner }.
async function serverStart(opts) {
  const o = resolveOpts(opts);
  const before = await whoami(o);
  if (before.state === 'office') return { status: 'running', instanceId: before.instanceId, port: o.port };
  if (before.state !== 'free') return { status: 'port-taken', owner: await portOwner(o).catch(() => null), port: o.port };
  const logDir = path.join(o.dataDir, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  if (o.platform === 'win32') {
    const child = spawn('wscript.exe', [path.join(o.repoDir, 'scripts', 'start-hidden.vbs'), o.execPath],
      { cwd: o.repoDir, env: o.env, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } else {
    const day = new Date().toISOString().slice(0, 10);
    const fd = fs.openSync(path.join(logDir, `server-${day}.log`), 'a');
    const child = spawn(o.execPath, [path.join(o.repoDir, 'server.js')], { cwd: o.repoDir, env: o.env, detached: true, stdio: ['ignore', fd, fd] });
    child.on('error', () => {});
    child.unref();
    fs.closeSync(fd);
  }
  const until = Date.now() + (o.startTimeoutMs || 20000);
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, 300));
    const who = await whoami(o);
    if (who.state === 'office') return { status: 'started', instanceId: who.instanceId, port: o.port };
  }
  return { status: 'failed', logDir, port: o.port };
}

// The command line of a pid: { name, commandLine } or null.
async function processInfo(o, pid) {
  if (o.platform === 'win32') {
    const r = await (o.powershell || powershell)(`Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" | Select-Object Name, CommandLine | ConvertTo-Json -Compress`, 10000);
    try { const j = JSON.parse(r.stdout.trim()); return j ? { name: String(j.Name || ''), commandLine: String(j.CommandLine || '') } : null; } catch { return null; }
  }
  const r = await run('ps', ['-o', 'comm=', '-o', 'args=', '-p', String(pid)], { timeout: 5000 });
  const line = r.stdout.trim();
  if (!line) return null;
  return { name: line.split(/\s+/)[0], commandLine: line };
}

// Stops the server only when all of these hold: whoami on the port answers with a valid MAC and the
// instanceId written in data/server.pid; that pid's command line is node running this repo's
// server.js. Otherwise it refuses and says why; nothing is killed.
async function serverStop(opts) {
  const o = resolveOpts(opts);
  const kill = o.kill || ((pid) => process.kill(pid));
  const who = await whoami(o);
  if (who.state === 'free') return { status: 'not-running' };
  const pidFile = readPidFile(o.dataDir);
  if (who.state !== 'office') return { status: 'refused', reason: 'identity' };
  if (!pidFile || pidFile.instanceId !== who.instanceId) return { status: 'refused', reason: 'pid-file' };
  const info = await processInfo(o, pidFile.pid);
  const serverJs = path.join(o.repoDir, 'server.js').replace(/\\/g, '/').toLowerCase();
  if (!info || !/^node(\.exe)?$/i.test(path.basename(info.name)) || !info.commandLine.replace(/\\/g, '/').toLowerCase().includes(serverJs)) {
    return { status: 'refused', reason: 'command-line' };
  }
  try { kill(pidFile.pid); } catch (e) { return { status: 'failed', reason: e.code || 'kill' }; }
  const until = Date.now() + 10000;
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, 200));
    if ((await whoami(o)).state === 'free') break;
  }
  try { fs.unlinkSync(path.join(o.dataDir, PID_FILE)); } catch { /* the server removed it */ }
  return { status: 'stopped', pid: pidFile.pid };
}

// ---------- doctor ----------
// Which checks each declined id covers.
const DECLINE_COVERS = { hooks: ['hooks', 'hook-roundtrip'], roots: ['roots'], ccusage: ['ccusage'], autostart: ['autostart'] };

async function doctor(opts) {
  const o = resolveOpts(opts);
  const config = readConfig(o.dataDir);
  const checks = [];
  const add = c => { checks.push(c); return c; };

  // node
  const major = Number(process.versions.node.split('.')[0]);
  add(major >= MIN_NODE
    ? check('node', 'required', 'pass', msg('AgentOffice.Setup.Check.NodeOk', { version: process.version }))
    : check('node', 'required', 'fail', msg('AgentOffice.Setup.Check.NodeOld', { version: process.version, min: MIN_NODE }), msg('AgentOffice.Setup.Fix.Node', { min: MIN_NODE })));

  // port and server
  const who = await whoami(o);
  if (who.state === 'free') {
    add(check('port', 'required', 'pass', msg('AgentOffice.Setup.Check.PortFree', { port: o.port })));
    add(check('server', 'required', 'fail', msg('AgentOffice.Setup.Check.ServerDown', { port: o.port }), msg('AgentOffice.Setup.Fix.ServerStart')));
  } else if (who.state === 'office') {
    add(check('port', 'required', 'pass', msg('AgentOffice.Setup.Check.PortOffice', { port: o.port })));
    add(check('server', 'required', 'pass', msg('AgentOffice.Setup.Check.ServerOk', { port: o.port, instance: who.instanceId })));
  } else {
    const owner = await portOwner(o).catch(() => null);
    const args = { port: o.port, pid: owner ? owner.pid : '?', path: owner && owner.path ? owner.path : '?' };
    add(check('port', 'required', 'fail', msg('AgentOffice.Setup.Check.PortForeign', args), msg('AgentOffice.Setup.Fix.PortForeign', args)));
    add(check('server', 'required', 'fail', msg('AgentOffice.Setup.Check.ServerUnverified', { port: o.port }), msg('AgentOffice.Setup.Fix.PortForeign', args)));
  }

  // tokens: only whether they exist and look right, never their values
  const tokensOk = !!hookToken(o) && !!pageToken(o);
  add(tokensOk
    ? check('tokens', 'required', 'pass', msg('AgentOffice.Setup.Check.TokensOk'))
    : check('tokens', 'required', 'fail', msg('AgentOffice.Setup.Check.TokensMissing'), msg('AgentOffice.Setup.Fix.ServerStart')));

  // settings layers: policy and hooks
  const layers = settingsLayers(o);
  const policy = [];
  for (const l of layers) {
    if (!l.json) continue;
    if (l.json.disableAllHooks === true) policy.push(l.file);
    if (l.scope === 'managed' && l.json.allowManagedHooksOnly === true) policy.push(l.file);
  }
  const broken = layers.filter(l => l.error).map(l => l.file);
  add(policy.length
    ? check('settings-policy', 'required', 'fail', msg('AgentOffice.Setup.Check.PolicyBlocks', { files: policy }), msg('AgentOffice.Setup.Fix.Policy'))
    : check('settings-policy', 'required', 'pass', msg('AgentOffice.Setup.Check.PolicyOk')));

  const records = readRecords(o.dataDir);
  const withOffice = layers.filter(l => l.json).map(l => ({ l, ...officeEntries(l.json, o, records) })).filter(x => x.office.length);
  const foreignCount = layers.filter(l => l.json).reduce((n, l) => n + foreignList(officeEntries(l.json, o, records).foreign).reduce((a, f) => a + f.count, 0), 0);
  let expected = null;
  try { expected = manifest.hookCommand(o.repoDir, o.execPath); } catch { /* unsafe path: reported below */ }
  let hooksCheck;
  if (!expected) {
    hooksCheck = check('hooks', 'required', 'fail', msg('AgentOffice.Setup.Check.UnsafePath', { path: o.repoDir }), msg('AgentOffice.Setup.Fix.UnsafePath'));
  } else if (broken.length && !withOffice.length) {
    hooksCheck = check('hooks', 'required', 'fail', msg('AgentOffice.Setup.Check.SettingsBroken', { files: broken }), msg('AgentOffice.Setup.Fix.SettingsBroken'));
  } else if (!withOffice.length) {
    hooksCheck = check('hooks', 'required', 'fail', msg('AgentOffice.Setup.Check.HooksMissing'), msg('AgentOffice.Setup.Fix.InstallHooks'));
  } else if (withOffice.length > 1) {
    hooksCheck = check('hooks', 'required', 'fail', msg('AgentOffice.Setup.Check.HooksDuplicate', { files: withOffice.map(x => x.l.file) }), msg('AgentOffice.Setup.Fix.HooksDuplicate'));
  } else {
    const { l, office } = withOffice[0];
    const problems = [];
    for (const spec of manifest.HOOK_EVENTS.claude) {
      const mine = office.filter(e => e.event === spec.event);
      if (mine.length !== 1 || mine[0].command !== expected || mine[0].async !== !!spec.async) problems.push(spec.event);
    }
    for (const e of office) if (!manifest.HOOK_EVENTS.claude.some(s => s.event === e.event)) problems.push(e.event);
    hooksCheck = problems.length
      ? check('hooks', 'required', 'fail', msg('AgentOffice.Setup.Check.HooksWrong', { file: l.file, events: [...new Set(problems)] }), msg('AgentOffice.Setup.Fix.InstallHooks'))
      : check('hooks', 'required', 'pass', msg('AgentOffice.Setup.Check.HooksOk', { file: l.file }));
    hooksCheck.file = l.file;
  }
  if (foreignCount) {
    hooksCheck.foreign = foreignCount;
    if (hooksCheck.status === 'pass') {
      hooksCheck.status = 'warn';
      hooksCheck.message = msg('AgentOffice.Setup.Check.HooksForeign', { count: foreignCount }).text;
      hooksCheck.messageKey = 'AgentOffice.Setup.Check.HooksForeign';
      hooksCheck.messageArgs = { count: foreignCount };
    }
  }
  add(hooksCheck);

  // hook round trip: the registered command, through the hook shell, to this instance
  if (hooksCheck.status === 'fail' || !expected) {
    add(check('hook-roundtrip', 'required', 'fail', msg('AgentOffice.Setup.Check.RoundtripSkipped'), msg('AgentOffice.Setup.Fix.InstallHooks')));
  } else if (who.state !== 'office') {
    add(check('hook-roundtrip', 'required', 'fail', msg('AgentOffice.Setup.Check.RoundtripNoServer'), msg('AgentOffice.Setup.Fix.ServerStart')));
  } else {
    const rt = await hookRoundtrip(o, expected, who);
    add(rt.ok
      ? check('hook-roundtrip', 'required', 'pass', msg('AgentOffice.Setup.Check.RoundtripOk', { instance: who.instanceId }))
      : check('hook-roundtrip', 'required', 'fail', msg('AgentOffice.Setup.Check.RoundtripFailed', { why: rt.why }), msg(rt.why === 'shell' ? 'AgentOffice.Setup.Fix.GitBash' : 'AgentOffice.Setup.Fix.Roundtrip', { port: o.port })));
  }

  // claude
  if (o.platform === 'win32') {
    try {
      const r = claudeLaunch.resolveClaude({ override: envGet(o.env, 'CLAUDE_OFFICE_CLAUDE_EXE') || config.claudeExe || '', homedir: o.home,
        pathEnv: envGet(o.env, 'PATH') || '', nodeExe: o.execPath });
      const viaShim = /node_modules[\\/]@anthropic-ai[\\/]claude-code/i.test(r.exe) || !/claude\.exe$/i.test(r.exe);
      add(viaShim
        ? check('claude', 'required', 'warn', msg('AgentOffice.Setup.Check.ClaudeShim', { path: r.exe }), msg('AgentOffice.Setup.Fix.Claude'))
        : check('claude', 'required', 'pass', msg('AgentOffice.Setup.Check.ClaudeOk', { path: r.exe })));
    } catch {
      add(check('claude', 'required', 'fail', msg('AgentOffice.Setup.Check.ClaudeMissing'), msg('AgentOffice.Setup.Fix.Claude')));
    }
  } else {
    const f = findOnPath(o, ['claude']);
    add(f ? check('claude', 'required', 'pass', msg('AgentOffice.Setup.Check.ClaudeOk', { path: f }))
      : check('claude', 'required', 'fail', msg('AgentOffice.Setup.Check.ClaudeMissing'), msg('AgentOffice.Setup.Fix.Claude')));
  }

  // roots
  const roots = effectiveRoots(o.env, config).filter(isDir);
  add(roots.length
    ? check('roots', 'recommended', 'pass', msg('AgentOffice.Setup.Check.RootsOk', { count: roots.length }))
    : check('roots', 'recommended', 'fail', msg('AgentOffice.Setup.Check.RootsMissing'), msg('AgentOffice.Setup.Fix.Roots')));

  // ccusage (never installed for the user: the fix is for a person)
  const cli = ccusageCliFile(o, config);
  const ver = cli && isFile(cli) ? ccusageVersion(cli) : null;
  const minText = MIN_CCUSAGE.slice(0, 2).join('.');
  if (!ver) add(check('ccusage', 'recommended', 'fail', msg('AgentOffice.Setup.Check.CcusageMissing'), msg('AgentOffice.Setup.Fix.Ccusage', { min: minText })));
  else if (!newEnough(ver, MIN_CCUSAGE)) add(check('ccusage', 'recommended', 'fail', msg('AgentOffice.Setup.Check.CcusageOld', { version: ver.join('.'), min: minText }), msg('AgentOffice.Setup.Fix.Ccusage', { min: minText })));
  else add(check('ccusage', 'recommended', 'pass', msg('AgentOffice.Setup.Check.CcusageOk', { version: ver.join('.') })));

  // wt
  if (o.platform === 'win32') {
    const local = envGet(o.env, 'LOCALAPPDATA');
    const wt = findOnPath(o, ['wt.exe']) || (local && entryExists(path.join(local, 'Microsoft', 'WindowsApps', 'wt.exe')) ? 'wt.exe' : null);
    add(wt ? check('wt', 'optional', 'pass', msg('AgentOffice.Setup.Check.WtOk'))
      : check('wt', 'optional', 'warn', msg('AgentOffice.Setup.Check.WtMissing'), msg('AgentOffice.Setup.Fix.Wt')));
  } else {
    add(check('wt', 'optional', 'warn', msg('AgentOffice.Setup.Check.WindowsOnly')));
  }

  // sources: only the "configured" flags
  let channels = null;
  try { channels = o.sourcesStatus ? await o.sourcesStatus() : await sourcesFromServer(o, who); } catch { channels = null; }
  if (!channels) add(check('sources', 'optional', 'warn', msg('AgentOffice.Setup.Check.SourcesUnknown'), msg('AgentOffice.Setup.Fix.Sources')));
  else {
    const on = Object.entries(channels).filter(([, v]) => v).map(([k]) => k);
    add(on.length ? check('sources', 'optional', 'pass', msg('AgentOffice.Setup.Check.SourcesSome', { channels: on }))
      : check('sources', 'optional', 'warn', msg('AgentOffice.Setup.Check.SourcesNone'), msg('AgentOffice.Setup.Fix.Sources')));
  }

  // agy (no hooks: only the data folder the watcher reads)
  const agyEnv = envGet(o.env, 'CLAUDE_OFFICE_AGY_HOME');
  const agyHome = agyEnv && agyEnv !== 'off' ? path.resolve(agyEnv) : path.join(o.home, '.gemini', 'antigravity-cli');
  add(isDir(agyHome)
    ? check('agy', 'optional', 'pass', msg('AgentOffice.Setup.Check.AgyOk'))
    : check('agy', 'optional', 'warn', msg('AgentOffice.Setup.Check.AgyMissing')));

  // autostart
  if (o.skipAutostart) {
    add(check('autostart', 'optional', 'warn', msg('AgentOffice.Setup.Check.AutostartUnknown')));
  } else {
    const st = await autostartStatus(o).catch(() => ({ supported: true, error: true }));
    if (!st.supported) add(check('autostart', 'optional', 'warn', msg('AgentOffice.Setup.Check.WindowsOnly')));
    else if (st.error) add(check('autostart', 'optional', 'warn', msg('AgentOffice.Setup.Check.AutostartUnknown')));
    else if (!st.exists) {
      add(check('autostart', 'optional', 'warn',
        st.others.length ? msg('AgentOffice.Setup.Check.AutostartOther', { tasks: st.others }) : msg('AgentOffice.Setup.Check.AutostartOff'),
        msg('AgentOffice.Setup.Fix.Autostart')));
    } else {
      const issues = [];
      if (!st.actionOk) issues.push('action');
      if (!(st.lastResult === 0 || st.lastResult === TASK_RUNNING)) issues.push(st.lastResult === TASK_NOT_RUN ? 'not-run-yet' : `result ${st.lastResult}`);
      if (!st.battery) issues.push('battery');
      if (who.state !== 'office') issues.push('server');
      if (st.network) issues.push('network-drive');
      if (st.others.length) issues.push(`other clones: ${st.others.join(', ')}`);
      add(issues.length
        ? check('autostart', 'optional', 'warn', msg('AgentOffice.Setup.Check.AutostartIssues', { name: st.name, issues }), msg('AgentOffice.Setup.Fix.Autostart'))
        : check('autostart', 'optional', 'pass', msg('AgentOffice.Setup.Check.AutostartOk', { name: st.name })));
    }
  }

  // declined items are reported, not failed
  const declined = new Set((config.declined || []).flatMap(d => DECLINE_COVERS[d] || []));
  for (const c of checks) {
    if (declined.has(c.id) && c.status !== 'pass') { c.status = 'warn'; c.declined = true; }
  }
  const ok = !checks.some(c => c.level === 'required' && c.status === 'fail');
  return { schemaVersion: SCHEMA_VERSION, ok, checks };
}

// The "configured" flag of each source channel, read from the running office (page token stays local).
async function sourcesFromServer(o, who) {
  if (who.state !== 'office') return null;
  const token = pageToken(o);
  if (!token) return null;
  const res = await httpRequest(o.port, 'GET', '/sources/config', { headers: { 'X-Office-Token': token } });
  const ch = res.status === 200 && res.json && res.json.channels;
  if (!ch) return null;
  const out = {};
  for (const k of ['jira', 'gitlab', 'gchat']) if (ch[k]) out[k] = !!(ch[k].credentials && ch[k].credentials.configured);
  return out;
}

// ---------- next step ----------
// argv only ever comes from this fixed list: no path, no text from the environment.
const ARGV = {
  serverStart: ['npm', 'run', '-s', 'setup', '--', 'server', 'start'],
  doctor: ['npm', 'run', '-s', 'doctor', '--', '--json'],
  next: ['npm', 'run', '-s', 'setup', '--', 'next', '--json'],
};
// Checks that decide "done": every required one must not fail, every recommended one must pass or be
// declined; optional ones never block.
const GATING_LEVELS = new Set(['required', 'recommended']);

function readState(dataDir) {
  const j = readJsonQuiet(path.join(dataDir, STATE_FILE));
  return j && j.steps && typeof j.steps === 'object' ? j : { steps: {} };
}

// The one next thing to do. An agent loops: run next; run argv when there is one; stop and ask a
// person when needsHuman is true; finish at status "done". The same step returned again with the
// same check result becomes "blocked" (data/setup-state.json counts it), so the loop always ends.
async function nextStep(opts, report) {
  const o = resolveOpts(opts);
  const r = report || await doctor(o);
  const by = Object.fromEntries(r.checks.map(c => [c.id, c]));
  const failing = id => by[id] && by[id].status === 'fail';
  const notDone = id => by[id] && by[id].status !== 'pass' && !by[id].declined;
  const STEPS = [
    { step: 'node', when: () => failing('node'), human: 'AgentOffice.Setup.Human.Node' },
    { step: 'port', when: () => failing('port'), human: 'AgentOffice.Setup.Human.Port' },
    { step: 'server', when: () => failing('server'), argv: ARGV.serverStart },
    { step: 'tokens', when: () => failing('tokens'), human: 'AgentOffice.Setup.Human.Tokens' },
    { step: 'settings-policy', when: () => failing('settings-policy'), human: 'AgentOffice.Setup.Human.Policy' },
    { step: 'claude', when: () => failing('claude'), human: 'AgentOffice.Setup.Human.Claude' },
    { step: 'hooks', when: () => failing('hooks'), human: 'AgentOffice.Setup.Human.Hooks' },
    { step: 'hook-roundtrip', when: () => failing('hook-roundtrip'), human: 'AgentOffice.Setup.Human.Roundtrip' },
    { step: 'roots', when: () => notDone('roots'), human: 'AgentOffice.Setup.Human.Roots' },
    { step: 'ccusage', when: () => notDone('ccusage'), human: 'AgentOffice.Setup.Human.Ccusage' },
  ];
  const gating = r.checks.filter(c => GATING_LEVELS.has(c.level)).map(c => c.id);
  const state = readState(o.dataDir);
  // A step's counter is cleared once its check passes.
  for (const id of Object.keys(state.steps)) if (by[id] && by[id].status === 'pass') delete state.steps[id];
  const found = STEPS.find(s => s.when());
  const out = { schemaVersion: SCHEMA_VERSION, status: 'done', step: 'done', why: msg('AgentOffice.Setup.Next.Done').text,
    needsHuman: false, verify: { argv: ARGV.doctor }, attempts: 0, gating };
  if (found) {
    const c = by[found.step];
    const sig = sha256(`${c.status}\n${c.message}`);
    const prev = state.steps[found.step];
    const attempts = prev && prev.sig === sig ? prev.count + 1 : 1;
    state.steps[found.step] = { sig, count: attempts };
    out.step = found.step;
    out.why = c.message;
    out.attempts = attempts;
    out.verify = { argv: found.argv ? ARGV.next : ARGV.doctor };
    if (attempts >= 2) {
      out.status = 'blocked';
      out.needsHuman = true;
      out.reason = msg('AgentOffice.Setup.Next.Blocked', { step: found.step, n: attempts }).text;
      out.humanAction = msg(found.human || 'AgentOffice.Setup.Human.Server').text;
    } else if (found.argv) {
      out.status = 'todo';
      out.argv = found.argv.slice();
    } else {
      out.status = 'needs-human';
      out.needsHuman = true;
      out.humanAction = msg(found.human).text;
    }
  }
  try { writeJsonAtomic(path.join(o.dataDir, STATE_FILE), state); } catch { /* read-only data dir: no loop guard */ }
  return out;
}

module.exports = {
  SCHEMA_VERSION, DECLINABLE, ARGV, HOOK_PROVIDERS,
  resolveOpts, readConfig, writeConfig, cleanConfig, effectiveRoots, defaultRoots, pageRootProblem, validTimezone,
  settingsLayers, planHookInstall, planHookUninstall, applyHookInstall, uninstallHooks, readRecords,
  planAgyHookInstall, planAgyHookUninstall, applyAgyHookInstall, uninstallAgyHooks,
  planProviderHookInstall, planProviderHookUninstall, applyProviderHookInstall, uninstallProviderHooks,
  whoami, hookShell, doctor, nextStep,
  autostartTaskName, autostartStatus, enableAutostart, disableAutostart,
  serverStatus, serverStart, serverStop, readPidFile, PID_FILE,
  hmac, macEquals, httpRequest,
};
