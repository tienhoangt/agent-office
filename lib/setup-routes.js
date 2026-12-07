// Server side of first-run setup (lib/setup.js does the work): the settings page's setup actions,
// the identity answers the doctor checks (whoami, probe), one-time approval codes for agents, the
// first-visit redirect to the settings page, and data/server.pid.
//
// No action takes a command or a path from the request: the hook command is always built from this
// repo's folder, and claudeExe/ccusageCli can only be set from the CLI.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const setup = require('./setup');
const { labelError } = require('./labels');

const HEX32 = /^[a-f0-9]{32}$/;
const PROBE_TTL_MS = 60000;
const PROBE_MAX = 16;
const APPROVAL_TTL_MS = 10 * 60000;
const APPROVAL_MAX = 20;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const SCOPES = new Set(['hooks', 'autostart']);

let ctx = null;
const probes = new Map();     // probe id -> received at (ms)
const approvals = new Map();  // code -> { scope, planHash, expires }
let lastDoctor = null;        // { at, report }
let doctorRun = null;         // the doctor run in progress (shared by concurrent requests)

const opts = () => ({ repoDir: ctx.repoDir, dataDir: ctx.DATA_DIR, port: ctx.PORT, env: process.env,
  sourcesStatus: sourcesStatus });

// The "configured" flag of each source channel, straight from the sources module.
async function sourcesStatus() {
  const src = ctx.modules.sources;
  const view = src && src.gets && src.gets['/sources/config'] ? await src.gets['/sources/config']() : null;
  if (!view || !view.channels) return null;
  const out = {};
  for (const k of ['jira', 'gitlab', 'gchat']) if (view.channels[k]) out[k] = !!(view.channels[k].credentials && view.channels[k].credentials.configured);
  return out;
}

// ---------- hook probe (OfficeSetupProbe events, see server.js handleHookPost) ----------
function recordProbe(body) {
  const id = body && body.probe_id;
  if (typeof id !== 'string' || !HEX32.test(id)) return { ok: true, ignored: true };
  const t = Date.now();
  for (const [k, at] of probes) if (t - at > PROBE_TTL_MS) probes.delete(k);
  while (probes.size >= PROBE_MAX) probes.delete(probes.keys().next().value);
  probes.set(id, t);
  return { ok: true };
}

// ---------- approval codes ----------
function newCode() {
  let code = '';
  for (const b of crypto.randomBytes(6)) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

function pruneApprovals() {
  const t = Date.now();
  for (const [c, a] of approvals) if (a.expires <= t) approvals.delete(c);
  while (approvals.size >= APPROVAL_MAX) approvals.delete(approvals.keys().next().value);
}

// One use, right scope, right plan (hooks), not expired. A wrong try leaves other codes alone.
function consumeApproval({ code, scope, planHash }) {
  pruneApprovals();
  const a = typeof code === 'string' ? approvals.get(code.toUpperCase()) : null;
  if (!a) return { valid: false, reason: 'unknown' };
  if (a.scope !== scope) return { valid: false, reason: 'scope' };
  if (a.scope === 'hooks' && a.planHash !== planHash) return { valid: false, reason: 'plan' };
  approvals.delete(code.toUpperCase());
  return { valid: true };
}

// ---------- config ----------
function configView() {
  const config = setup.readConfig(ctx.DATA_DIR);
  return {
    roots: ctx.allowedRoots(),
    configRoots: config.roots || [],
    rootsFromEnv: !!process.env.CLAUDE_OFFICE_ROOTS,
    timezone: process.env.CLAUDE_OFFICE_TZ || config.timezone || null,
    configTimezone: config.timezone || null,
    timezoneFromEnv: !!process.env.CLAUDE_OFFICE_TZ,
    declined: config.declined || [],
    setupSeenAt: config.setupSeenAt || null,
    autostartName: setup.autostartTaskName(ctx.repoDir),
  };
}

// Page action /setup/config: { roots?: string[] | null, timezone?: string | null,
// decline?: { id, on }, seen?: true }. claudeExe and ccusageCli are refused.
function pageConfig(body) {
  const patch = {};
  for (const key of Object.keys(body)) {
    if (key === 'claudeExe' || key === 'ccusageCli') throw labelError('AgentOffice.Setup.Error.CliOnly', { key });
    if (!['roots', 'timezone', 'decline', 'seen'].includes(key)) throw labelError('AgentOffice.Setup.Error.BadConfig', { key: key.slice(0, 40) });
  }
  if ('roots' in body) patch.roots = body.roots;
  if ('timezone' in body) patch.timezone = body.timezone === '' ? null : body.timezone;
  if (body.seen === true) patch.setupSeenAt = setup.readConfig(ctx.DATA_DIR).setupSeenAt || new Date().toISOString();
  if (body.decline !== undefined) {
    const d = body.decline;
    if (!d || !setup.DECLINABLE.includes(d.id) || typeof d.on !== 'boolean') throw labelError('AgentOffice.Setup.Error.BadConfig', { key: 'decline' });
    const set = new Set(setup.readConfig(ctx.DATA_DIR).declined || []);
    if (d.on) set.add(d.id); else set.delete(d.id);
    patch.declined = [...set];
  }
  setup.writeConfig(ctx.DATA_DIR, patch, { from: 'page', home: os.homedir() });
  ctx.configChanged();
  lastDoctor = null;
  return { config: configView() };
}

// ---------- doctor (cached) ----------
function runDoctor() {
  if (!doctorRun) {
    doctorRun = setup.doctor(opts())
      .then(report => { lastDoctor = { at: Date.now(), report }; return report; })
      .finally(() => { doctorRun = null; });
  }
  return doctorRun;
}

// GET /setup/doctor?cached=1 runs nothing: the last report kept in memory, with its age (the map's
// banner reads it; GET / never runs a check). Without cached=1 the checks run for real (the page's
// "check again" button); requests arriving during a run share it.
async function doctorGet(searchParams) {
  if (searchParams.get('cached') === '1') {
    return lastDoctor ? { cached: true, ageMs: Date.now() - lastDoctor.at, report: lastDoctor.report } : { cached: true, report: null };
  }
  return { cached: false, ageMs: 0, report: await runDoctor() };
}

// ---------- raw routes ----------
function send(res, code, obj, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

function handleRaw(req, res, pathname) {
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    // First visit only: until the settings page was opened once (or skipped), / goes there.
    if (setup.readConfig(ctx.DATA_DIR).setupSeenAt) return false;
    res.writeHead(302, { Location: '/settings.html#setup', 'Cache-Control': 'no-store' });
    res.end();
    return true;
  }
  if (req.method === 'GET' && pathname === '/setup/whoami') {
    const nonce = new URL(req.url, 'http://x').searchParams.get('nonce') || '';
    if (!HEX32.test(nonce)) { send(res, 400, { error: 'bad nonce' }); return true; }
    send(res, 200, { instanceId: ctx.instanceId, pid: process.pid,
      mac: setup.hmac(ctx.hookToken, `whoami:${nonce}:${ctx.instanceId}`) });
    return true;
  }
  if (req.method === 'GET' && pathname === '/setup/probe') {
    const sp = new URL(req.url, 'http://x').searchParams;
    const id = sp.get('id') || '';
    const nonce = sp.get('nonce') || '';
    if (!HEX32.test(id) || !HEX32.test(nonce)) { send(res, 400, { error: 'bad probe' }); return true; }
    const at = probes.get(id);
    if (!at || Date.now() - at > PROBE_TTL_MS) { send(res, 200, { received: false, instanceId: ctx.instanceId }); return true; }
    send(res, 200, { received: true, instanceId: ctx.instanceId, mac: setup.hmac(ctx.hookToken, `probe:${id}:${nonce}`) });
    return true;
  }
  if (req.method === 'POST' && pathname === '/setup/approval/consume') {
    // Signed with the hook token like a hook request (the CLI runs on this machine); never from a page.
    ctx.handleHookRequest(req, res, body => ({ ok: true, ...consumeApproval({
      code: body.code, scope: body.scope, planHash: typeof body.planHash === 'string' ? body.planHash : null }) }));
    return true;
  }
  return false;
}

// ---------- data/server.pid ----------
let pidWritten = false;
function pidFile() { return path.join(ctx.DATA_DIR, setup.PID_FILE); }

function onListening() {
  try {
    fs.writeFileSync(pidFile(), JSON.stringify({ pid: process.pid, instanceId: ctx.instanceId, startedAt: new Date().toISOString(), port: ctx.PORT }) + '\n');
    pidWritten = true;
  } catch (e) { console.error('could not write server.pid:', e.message); }
  process.on('exit', removePidFile);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try { process.once(sig, () => process.exit(0)); } catch { /* signal not supported here */ }
  }
}

// Removes the pid file only while it is still this process's own.
function removePidFile() {
  if (!pidWritten) return;
  try {
    const j = JSON.parse(fs.readFileSync(pidFile(), 'utf8'));
    if (j.pid === process.pid && j.instanceId === ctx.instanceId) fs.unlinkSync(pidFile());
  } catch { /* gone already */ }
}

function providerHooksPlan(provider) {
  try {
    return { plan: setup.planProviderHookInstall(provider, opts()), uninstall: setup.planProviderHookUninstall(provider, opts()) };
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
}

module.exports = {
  name: 'setup',
  init(c) { ctx = c; },
  recordProbe,
  onListening,
  actions: {
    '/setup/hooks/plan': async () => {
      const plan = setup.planHookInstall(opts());
      const uninstall = setup.planHookUninstall(opts());
      const agy = providerHooksPlan('agy');
      const gemini = providerHooksPlan('gemini');
      const codex = providerHooksPlan('codex');
      return { body: { plan, uninstall, agy, providers: { claude: { plan, uninstall }, agy, gemini, codex } } };
    },
    '/setup/hooks/apply': async body => {
      if (typeof body.planHash !== 'string') throw labelError('AgentOffice.Setup.Error.PlanChanged');
      const result = setup.applyHookInstall(opts(), body.planHash);
      lastDoctor = null;
      return { body: { result } };
    },
    '/setup/hooks/uninstall': async body => {
      if (typeof body.planHash !== 'string') throw labelError('AgentOffice.Setup.Error.PlanChanged');
      const result = setup.uninstallHooks(opts(), body.planHash);
      lastDoctor = null;
      return { body: { result } };
    },
    '/setup/agy-hooks/apply': async body => {
      if (typeof body.planHash !== 'string') throw labelError('AgentOffice.Setup.Error.PlanChanged');
      const result = setup.applyAgyHookInstall(opts(), body.planHash);
      return { body: { result } };
    },
    '/setup/agy-hooks/uninstall': async body => {
      if (typeof body.planHash !== 'string') throw labelError('AgentOffice.Setup.Error.PlanChanged');
      const result = setup.uninstallAgyHooks(opts(), body.planHash);
      return { body: { result } };
    },
    '/setup/provider-hooks/apply': async body => {
      const provider = typeof body.provider === 'string' ? body.provider : '';
      if (!setup.HOOK_PROVIDERS.includes(provider)) throw labelError('AgentOffice.Setup.Error.Provider', { provider: provider.slice(0, 40) });
      if (typeof body.planHash !== 'string') throw labelError('AgentOffice.Setup.Error.PlanChanged');
      const result = setup.applyProviderHookInstall(provider, opts(), body.planHash);
      if (provider === 'claude') lastDoctor = null;
      return { body: { result } };
    },
    '/setup/provider-hooks/uninstall': async body => {
      const provider = typeof body.provider === 'string' ? body.provider : '';
      if (!setup.HOOK_PROVIDERS.includes(provider)) throw labelError('AgentOffice.Setup.Error.Provider', { provider: provider.slice(0, 40) });
      if (typeof body.planHash !== 'string') throw labelError('AgentOffice.Setup.Error.PlanChanged');
      const result = setup.uninstallProviderHooks(provider, opts(), body.planHash);
      if (provider === 'claude') lastDoctor = null;
      return { body: { result } };
    },
    '/setup/config': async body => ({ body: pageConfig(body) }),
    '/setup/autostart': async body => {
      if (typeof body.on !== 'boolean') throw labelError('AgentOffice.Setup.Error.BadConfig', { key: 'on' });
      const result = body.on ? await setup.enableAutostart(opts()) : await setup.disableAutostart(opts());
      lastDoctor = null;
      return { body: { result, status: await setup.autostartStatus(opts()) } };
    },
    // A one-time code a person hands to an agent: scope hooks (tied to the current plan) or autostart.
    // Needs an Origin header from this office's own page, on top of the page token.
    '/setup/approval': async (body, req) => {
      const origin = req && req.headers.origin;
      if (!origin || !ctx.LOCAL_ORIGINS.has(origin)) throw labelError('AgentOffice.Setup.Error.Origin');
      if (!SCOPES.has(body.scope)) throw labelError('AgentOffice.Setup.Error.BadConfig', { key: 'scope' });
      const planHash = body.scope === 'hooks' ? setup.planHookInstall(opts()).planHash : null;
      pruneApprovals();
      const code = newCode();
      const expires = Date.now() + APPROVAL_TTL_MS;
      approvals.set(code, { scope: body.scope, planHash, expires });
      return { body: { code, scope: body.scope, expiresAt: expires } };
    },
  },
  gets: {
    '/setup/doctor': doctorGet,
    '/setup/config': async () => configView(),
    '/setup/autostart': async () => setup.autostartStatus(opts()),
  },
  handleRaw,
  // for tests
  _consumeApproval: consumeApproval,
};
