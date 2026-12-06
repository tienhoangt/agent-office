// Cost and token report of the last 30 days per day, project and model (the Chi phí page,
// public/usage.html), from `ccusage claude daily --instances` and, when this machine has Codex data,
// `ccusage codex daily` (Codex as a daily total only: ccusage does not split it by project).
//
// This is the analytics lane of lib/ccusage.js: at most one ccusage process at a time, 120 s
// timeout, started only while the live lane (today's cost, the 5-hour block) is idle, so the 30-day
// report never freezes the live numbers. Results are cached in data/usage-cache.json so the page
// has numbers right after a restart. Project display names the owner sets live only in
// data/usage-aliases.json.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { labelError, errorMsg, keyed, isMsg } = require('./labels');

const SHOW_DAYS = 30;
const REPORT_DAYS = SHOW_DAYS * 2;       // the 30 days before are fetched too: "vs previous period"
const REFRESH_MS = 30 * 60000;
const TICK_MS = 60000;
const VIEW_RECENT_MS = 3 * 60000;        // the usage page polls more often than this while open
const MANUAL_GAP_MS = 30000;             // "Làm mới" right after a finished run does nothing
const LIVE_POLL_MS = 1000;
const LIVE_WAIT_MAX_MS = 15 * 60000;
const STARTUP_DELAY_MS = 5000;
const PROJECT_MAX = 300;
const ALIAS_MAX = 80;
const ALIASES_MAX = 1000;
const CACHE_VERSION = 1;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// ---------- dates ('YYYY-MM-DD' strings, calendar arithmetic in UTC) ----------
function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const dayIn = (timeZone, at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
const lastDays = (today, n) => Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));

// A report date as 'YYYY-MM-DD': ISO, 'YYYYMMDD', or a written date ('Dec 06, 2026', what older
// Codex reports print). null when unreadable.
function normalizeDate(v) {
  if (typeof v !== 'string') return null;
  if (DATE_RE.test(v)) return v;
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}`;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---------- parsing ----------
const formatError = version => labelError('AgentOffice.Usage.FormatError', { version: version || '-' });

function tokensOf(x) {
  const input = num(x.inputTokens);
  const output = num(x.outputTokens);
  const cacheCreate = num(x.cacheCreationTokens);
  const cacheRead = num(x.cacheReadTokens);
  return { input, output, cacheCreate, cacheRead, tokens: input + output + cacheCreate + cacheRead };
}

// `ccusage claude daily --instances --json`: { projects: { <encoded dir name>: [row] } }. Only
// claude-* models count (a row without a model breakdown counts whole). Throws a labelError when
// the shape is not the expected one (ccusage changed its format).
function parseClaudeDaily(json, version) {
  if (!json || typeof json !== 'object' || !json.projects || typeof json.projects !== 'object' || Array.isArray(json.projects)) {
    throw formatError(version);
  }
  const rows = [];
  for (const [project, list] of Object.entries(json.projects)) {
    if (!Array.isArray(list)) throw formatError(version);
    for (const r of list) {
      if (!r || typeof r !== 'object' || !DATE_RE.test(r.date) || typeof r.totalCost !== 'number') throw formatError(version);
      const parts = Array.isArray(r.modelBreakdowns) ? r.modelBreakdowns : [];
      const row = { date: r.date, project: String(project).slice(0, PROJECT_MAX), cost: 0,
        input: 0, output: 0, cacheCreate: 0, cacheRead: 0, tokens: 0, models: {} };
      if (!parts.length) {
        Object.assign(row, tokensOf(r), { cost: num(r.totalCost) });
      } else {
        for (const m of parts) {
          const name = m && typeof m.modelName === 'string' ? m.modelName : '';
          if (!name.startsWith('claude-')) continue;
          const t = tokensOf(m);
          const cost = num(m.cost);
          row.cost += cost;
          for (const k of ['input', 'output', 'cacheCreate', 'cacheRead', 'tokens']) row[k] += t[k];
          const acc = row.models[name] || (row.models[name] = { cost: 0, tokens: 0, input: 0, output: 0 });
          acc.cost += cost;
          acc.tokens += t.tokens;
          acc.input += t.input;
          acc.output += t.output;
        }
      }
      rows.push(row);
    }
  }
  return rows;
}

// `ccusage codex daily --json`: { daily: [row] } with a date and a cost (costUSD, else totalCost).
function parseCodexDaily(json, version) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.daily)) throw formatError(version);
  return json.daily.map(r => {
    const date = normalizeDate(r && (r.date ?? r.period));
    const cost = r && (typeof r.costUSD === 'number' ? r.costUSD : r.totalCost);
    if (!date || typeof cost !== 'number') throw formatError(version);
    const t = tokensOf(r);
    return { date, cost, tokens: typeof r.totalTokens === 'number' ? r.totalTokens : t.tokens };
  });
}

// ---------- summary for the page ----------
// rows: parseClaudeDaily rows; codex: parseCodexDaily rows or null; today: 'YYYY-MM-DD' in the
// report's time zone; names: Map project -> { path, alias }.
function summarize({ rows = [], codex = null }, { today, names = new Map() }) {
  const dates = lastDays(today, SHOW_DAYS);
  const index = new Map(dates.map((d, i) => [d, i]));
  const zero = () => new Array(SHOW_DAYS).fill(0);
  const dailyTotals = { cost: zero(), tokens: zero() };
  const projects = new Map();
  const models = new Map();
  const total = (from, to) => { // inclusive day range, all projects
    let cost = 0;
    let tokens = 0;
    for (const r of rows) if (r.date >= from && r.date <= to) { cost += r.cost; tokens += r.tokens; }
    return { cost, tokens };
  };
  const period = n => ({ ...total(addDays(today, 1 - n), today), prev: total(addDays(today, 1 - 2 * n), addDays(today, -n)) });

  for (const r of rows) {
    const i = index.get(r.date);
    if (i === undefined) continue;
    dailyTotals.cost[i] += r.cost;
    dailyTotals.tokens[i] += r.tokens;
    let p = projects.get(r.project);
    if (!p) {
      const n = names.get(r.project) || {};
      p = { project: r.project, path: n.path || null, alias: n.alias || null, cost: 0, tokens: 0,
        input: 0, output: 0, cacheCreate: 0, cacheRead: 0, modelCost: {}, daily: { cost: zero(), tokens: zero() } };
      projects.set(r.project, p);
    }
    for (const k of ['cost', 'tokens', 'input', 'output', 'cacheCreate', 'cacheRead']) p[k] += r[k];
    p.daily.cost[i] += r.cost;
    p.daily.tokens[i] += r.tokens;
    for (const [name, m] of Object.entries(r.models)) {
      p.modelCost[name] = (p.modelCost[name] || 0) + m.cost;
      const acc = models.get(name) || { model: name, cost: 0, tokens: 0, input: 0, output: 0 };
      acc.cost += m.cost;
      acc.tokens += m.tokens;
      acc.input += m.input;
      acc.output += m.output;
      models.set(name, acc);
    }
  }

  const projectList = [...projects.values()].map(p => {
    const top = Object.entries(p.modelCost).sort((a, b) => b[1] - a[1])[0];
    const { modelCost, ...rest } = p;
    return { ...rest, topModel: top ? top[0] : null };
  }).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);

  let codexPart = null;
  if (codex) {
    const daily = { cost: zero(), tokens: zero() };
    for (const r of codex) {
      const i = index.get(r.date);
      if (i === undefined) continue;
      daily.cost[i] += r.cost;
      daily.tokens[i] += r.tokens;
    }
    codexPart = { daily, cost: daily.cost.reduce((s, v) => s + v, 0), tokens: daily.tokens.reduce((s, v) => s + v, 0) };
  }

  return {
    today, dates,
    cards: { today: period(1), week: period(7), month: period(SHOW_DAYS) },
    dailyTotals,
    projects: projectList,
    models: [...models.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
    codex: codexPart,
  };
}

// Encoded project folder name (what ccusage --instances prints: the folder under
// ~/.claude/projects) -> real cwd, from the session index (the newest session of each folder).
function projectPaths(entries) {
  const out = new Map();
  for (const e of entries || []) {
    if (!e || typeof e.transcript !== 'string' || typeof e.cwd !== 'string' || !e.cwd) continue;
    const dir = path.basename(path.dirname(e.transcript));
    const old = out.get(dir);
    if (!old || (e.lastAt || 0) > old.lastAt) out.set(dir, { path: e.cwd, lastAt: e.lastAt || 0 });
  }
  return new Map([...out].map(([k, v]) => [k, v.path]));
}

// ---------- aliases ----------
function cleanAlias(project, alias) {
  if (typeof project !== 'string' || !project || project.length > PROJECT_MAX || CONTROL_RE.test(project)) {
    throw labelError('AgentOffice.Usage.Error.BadProject');
  }
  if (alias !== undefined && alias !== null && typeof alias !== 'string') throw labelError('AgentOffice.Usage.Error.BadAlias', { max: ALIAS_MAX });
  const text = String(alias || '').trim();
  if (text.length > ALIAS_MAX || CONTROL_RE.test(text)) throw labelError('AgentOffice.Usage.Error.BadAlias', { max: ALIAS_MAX });
  return { project, alias: text };
}

async function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(tmp, JSON.stringify(value));
  await fs.promises.rename(tmp, file);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') console.error(`${path.basename(file)} unreadable, ignored: ${e.message}`);
    return null;
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- the analytics lane ----------
// ccusage: lib/ccusage.js instance (runAnalytics, version). liveBusy(): the live lane runs now.
// sessionEntries(): session index entries (for project paths). viewers(): pages on the live stream.
// hasCodex(): this machine has Codex session data.
function createUsageAnalytics({ dataDir, ccusage, timezone, liveBusy = () => false, sessionEntries = () => [],
  viewers = () => 0, hasCodex = defaultHasCodex, now = Date.now, livePollMs = LIVE_POLL_MS }) {
  const cacheFile = path.join(dataDir, 'usage-cache.json');
  const aliasFile = path.join(dataDir, 'usage-aliases.json');
  const state = { fetchedAt: null, attemptAt: null, doneAt: null, running: false, error: null, codexError: null,
    version: null, timezone: null, rows: [], codex: null };
  let aliases = {};
  let inflight = null;
  let lastViewAt = 0;
  let aliasWrite = Promise.resolve();

  function load() {
    const cache = readJson(cacheFile);
    if (cache && cache.version === CACHE_VERSION && Array.isArray(cache.rows)) {
      Object.assign(state, { fetchedAt: num(cache.fetchedAt) || null, version: cache.ccusageVersion || null,
        timezone: typeof cache.timezone === 'string' ? cache.timezone : null,
        rows: cache.rows.filter(r => r && DATE_RE.test(r.date) && typeof r.project === 'string' && r.models && typeof r.models === 'object'),
        codex: Array.isArray(cache.codex) ? cache.codex.filter(r => r && DATE_RE.test(r.date)) : null });
    }
    const saved = readJson(aliasFile);
    aliases = {};
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [k, v] of Object.entries(saved).slice(0, ALIASES_MAX)) {
        try { const a = cleanAlias(k, v); if (a.alias) aliases[a.project] = a.alias; } catch { /* dropped */ }
      }
    }
  }

  async function waitLiveIdle() {
    const start = now();
    while (liveBusy()) {
      if (now() - start > LIVE_WAIT_MAX_MS) throw labelError('AgentOffice.Usage.LiveBusy');
      await sleep(livePollMs);
    }
  }

  // One run at a time: a call during a run shares it. manual: the page's "Làm mới" (ignored right
  // after a finished run).
  function refresh({ manual = false } = {}) {
    if (inflight) return inflight;
    if (manual && state.doneAt && now() - state.doneAt < MANUAL_GAP_MS) return Promise.resolve(false);
    state.running = true;
    state.attemptAt = now();
    inflight = (async () => {
      try {
        await waitLiveIdle();
        const tz = timezone();
        const since = addDays(dayIn(tz), 1 - REPORT_DAYS).replace(/-/g, '');
        const v = ccusage.version();
        const version = v ? v.join('.') : null;
        const rows = parseClaudeDaily(await ccusage.runAnalytics('claude', ['daily', '--instances', '--since', since]), version);
        // Codex second, never in parallel; its failure leaves the Codex part empty, not the report.
        let codex = null;
        let codexError = null;
        if (hasCodex()) {
          try { codex = parseCodexDaily(await ccusage.runAnalytics('codex', ['daily', '--since', since]), version); } catch (e) {
            codexError = errorMsg(e);
            console.error('ccusage codex report failed:', e.message);
          }
        }
        Object.assign(state, { rows, codex, codexError, version, timezone: tz, fetchedAt: now(), error: null });
        try {
          await writeJsonAtomic(cacheFile, { version: CACHE_VERSION, fetchedAt: state.fetchedAt, timezone: tz,
            ccusageVersion: version, rows, codex });
        } catch (e) { console.error('usage cache write failed:', e.message); }
        return true;
      } catch (e) {
        state.error = e && isMsg(e.i18n) ? e.i18n : labelError('AgentOffice.Usage.RunFailed').i18n;
        console.error('usage report failed:', (e && e.message) || e);
        return false;
      } finally {
        state.running = false;
        state.doneAt = now();
        inflight = null;
      }
    })();
    return inflight;
  }

  function names() {
    const paths = projectPaths(sessionEntries());
    const out = new Map();
    for (const p of new Set([...state.rows.map(r => r.project)])) out.set(p, { path: paths.get(p) || null, alias: aliases[p] || null });
    return out;
  }

  // GET /usage. Counts as a viewer for the 30-minute refresh.
  function report() {
    lastViewAt = now();
    const tz = state.timezone || timezone();
    return {
      ...summarize({ rows: state.rows, codex: state.codex }, { today: dayIn(tz, new Date(now())), names: names() }),
      timezone: tz,
      fetchedAt: state.fetchedAt,
      running: state.running,
      ccusageVersion: state.version,
      ...keyed('error', state.error),
      ...keyed('codexError', state.codexError),
    };
  }

  async function setAlias(project, alias) {
    const a = cleanAlias(project, alias);
    if (a.alias) {
      if (!(a.project in aliases) && Object.keys(aliases).length >= ALIASES_MAX) throw labelError('AgentOffice.Usage.Error.TooManyAliases');
      aliases[a.project] = a.alias;
    } else {
      delete aliases[a.project];
    }
    const snapshot = { ...aliases };
    aliasWrite = aliasWrite.catch(() => {}).then(() => writeJsonAtomic(aliasFile, snapshot));
    await aliasWrite;
    return { project: a.project, alias: a.alias || null };
  }

  const watching = () => viewers() > 0 || now() - lastViewAt < VIEW_RECENT_MS;
  const due = () => !state.attemptAt || now() - state.attemptAt >= REFRESH_MS;
  const stale = () => !state.fetchedAt || now() - state.fetchedAt >= REFRESH_MS;

  // Startup run (when the cache is older than the refresh period), then every 30 minutes while
  // someone watches the map or the usage page.
  function start() {
    setTimeout(() => { if (stale() && !inflight) refresh(); }, STARTUP_DELAY_MS).unref();
    setInterval(() => { if (watching() && due() && stale()) refresh(); }, TICK_MS).unref();
  }

  load();
  return { refresh, report, setAlias, start, status: () => ({ running: state.running, fetchedAt: state.fetchedAt }) };
}

function defaultHasCodex() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  try { return fs.statSync(path.join(home, 'sessions')).isDirectory(); } catch { return false; }
}

// Feature module (server.js): GET /usage, POST /usage/refresh and /usage/alias.
function createUsageModule(deps) {
  let analytics = null;
  return {
    name: 'usage',
    init(ctx) {
      analytics = createUsageAnalytics({ dataDir: ctx.DATA_DIR, timezone: ctx.timezone, ...deps });
      analytics.start();
    },
    gets: { '/usage': () => analytics.report() },
    actions: {
      '/usage/refresh': async () => {
        analytics.refresh({ manual: true }); // its failure is kept in the report, never thrown here
        return { status: 202, body: { running: analytics.status().running } };
      },
      '/usage/alias': async body => ({ body: await analytics.setAlias(body.project, body.alias) }),
    },
  };
}

module.exports = {
  SHOW_DAYS, REPORT_DAYS, REFRESH_MS,
  addDays, normalizeDate, parseClaudeDaily, parseCodexDaily, summarize, projectPaths, cleanAlias,
  createUsageAnalytics, createUsageModule,
};
