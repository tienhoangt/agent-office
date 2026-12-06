// Credential store of the office's source connectors (Jira, GitLab, Google Chat, ...).
// One JSON file outside data/ and outside the repo:
//   Windows  %LOCALAPPDATA%\claude-office\connectors.json   (Local, not Roaming: never synced to a file server)
//   others   ~/.config/claude-office/connectors.json         (dir 0700, file 0600)
// On Windows the file mode bits do nothing, so after every write the file (and once the folder)
// gets an ACL with inheritance removed and a single full-control entry for the current user, set
// with icacls through execFile (no shell) and read back to verify. A failed check is logged and
// reported through status() so the page can warn.
// Entries are { [channel]: { field: string | boolean } }; the store does not know the channels,
// sources.js does. Every write goes through one in-process queue: a read-modify-write runs whole
// inside one turn of the queue, so an OAuth callback and a page save never overwrite each other.
// The skill import (readSkill) only reads ~/.claude/.jira|.gitlab|.gchat; nothing here writes there.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const FILE_NAME = 'connectors.json';
const CHANNEL = /^[a-z][a-z0-9_-]{0,30}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const MAX_VALUE = 8192;
const ICACLS_TIMEOUT_MS = 10000;

function defaultDir(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'claude-office');
  }
  return path.join(env.HOME || os.homedir(), '.config', 'claude-office');
}

// DOMAIN\user as icacls prints it (USERDOMAIN is the machine name for a local or Microsoft account).
function currentUser(env = process.env) {
  let name;
  try { name = os.userInfo().username; } catch { name = env.USERNAME || ''; }
  return env.USERDOMAIN ? `${env.USERDOMAIN}\\${name}` : name;
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

function isObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

// Keeps only { channel: { field: string|boolean } } with bounded values; anything else is dropped.
function sanitize(raw) {
  const out = {};
  if (!isObject(raw)) return out;
  for (const [ch, entry] of Object.entries(raw)) {
    if (!CHANNEL.test(ch) || !isObject(entry)) continue;
    const e = {};
    for (const [k, v] of Object.entries(entry)) {
      if (!FIELD.test(k)) continue;
      if (typeof v === 'boolean') e[k] = v;
      else if (typeof v === 'string' && v.length <= MAX_VALUE) e[k] = v;
    }
    out[ch] = e;
  }
  return out;
}

const clone = o => JSON.parse(JSON.stringify(o));

// A base URL credentials may be sent to: https only, no user info, query or fragment; the path
// (a Jira context path such as /jira) is kept without the trailing slash.
function httpsBaseUrl(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  let u;
  try { u = new URL(s); } catch { throw new Error('URL không hợp lệ'); }
  if (u.protocol !== 'https:') throw new Error('URL phải dùng https://');
  if (u.username || u.password) throw new Error('URL không được chứa tên đăng nhập hay mật khẩu');
  if (u.search || u.hash) throw new Error('URL không được có phần ?query hay #');
  if (s.length > 500) throw new Error('URL quá dài');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

// The ACEs listed by `icacls <target>`: the first line starts with the path, the list ends at the
// first blank line (the summary line after it is localized, so it is not parsed).
function parseIcacls(output, target) {
  const lines = String(output).split(/\r?\n/);
  const aces = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (i === 0) {
      if (!line.toLowerCase().startsWith(target.toLowerCase())) return [];
      line = line.slice(target.length);
    }
    if (!line.trim()) break;
    aces.push(line.trim());
  }
  return aces;
}

// Exactly one entry, the user, with full control.
function onlyUserAce(aces, user) {
  if (aces.length !== 1) return false;
  const ace = aces[0];
  const sep = ace.lastIndexOf(':(');
  return sep > 0 && ace.slice(0, sep).toLowerCase() === String(user).toLowerCase() && /\(F\)/.test(ace.slice(sep));
}

function runFile(cmd, args) {
  return new Promise((resolve, reject) => {
    // latin1: one byte per character, so the path prefix of the output keeps its length.
    execFile(cmd, args, { windowsHide: true, timeout: ICACLS_TIMEOUT_MS, encoding: 'latin1' }, (err, stdout) => {
      if (err) reject(err); else resolve(stdout);
    });
  });
}

const stampOf = st => `${st.mtimeMs}:${st.size}:${st.ino}`;

function createStore({ dir = defaultDir(), platform = process.platform, run = runFile, user = currentUser() } = {}) {
  const file = path.join(dir, FILE_NAME);
  let cache = null;
  let cacheStamp = null; // mtime alone misses two writes within the clock's resolution
  let readError = null; // 'corrupt' or an fs error code
  let queue = Promise.resolve();
  let dirSecured = false;
  let acl = { checked: false, ok: null, detail: null };

  function load() {
    let st;
    try { st = fs.statSync(file); } catch (e) {
      cache = {};
      cacheStamp = null;
      readError = e.code === 'ENOENT' ? null : (e.code || 'EIO');
      return cache;
    }
    if (cache && cacheStamp === stampOf(st)) return cache;
    cacheStamp = stampOf(st);
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
      cache = {};
      readError = e.code || 'EIO';
      return cache;
    }
    try {
      const raw = JSON.parse(text.replace(/^﻿/, ''));
      if (!isObject(raw)) throw new Error('bad shape');
      cache = sanitize(raw);
      readError = null;
    } catch {
      cache = {};
      readError = 'corrupt';
    }
    return cache;
  }

  // Windows: icacls /inheritance:r /grant:r <user>:F, then read back. Others: chmod and stat.
  async function secure(target, isDir) {
    if (platform !== 'win32') {
      fs.chmodSync(target, isDir ? 0o700 : 0o600);
      return (fs.statSync(target).mode & 0o077) === 0 ? null : 'mode';
    }
    const grant = isDir ? `${user}:(OI)(CI)F` : `${user}:F`;
    try {
      await run('icacls', [target, '/inheritance:r', '/grant:r', grant]);
      const out = await run('icacls', [target]);
      return onlyUserAce(parseIcacls(out, target), user) ? null : 'acl';
    } catch (e) {
      return `icacls ${e.code || (e.message || '').slice(0, 60)}`;
    }
  }

  async function secureAll() {
    let problem = null;
    if (!dirSecured) {
      problem = await secure(dir, true);
      dirSecured = !problem;
    }
    const fileProblem = fs.existsSync(file) ? await secure(file, false) : null;
    problem = problem || fileProblem;
    acl = { checked: true, ok: !problem, detail: problem };
    if (problem) console.warn(`connector store: could not restrict ${file} to the current user (${problem})`);
    return acl;
  }

  function writeAtomic(data) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (readError === 'corrupt') {
      // Keep the broken file for inspection instead of silently replacing it.
      try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* gone meanwhile */ }
    } else if (readError) {
      throw new Error(`Không ghi kho credential vì file hiện có không đọc được (${readError})`);
    }
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* not created */ }
      throw new Error(`Không ghi được kho credential (${e.code || 'lỗi ghi file'})`);
    }
    cache = data;
    readError = null;
    try { cacheStamp = stampOf(fs.statSync(file)); } catch { cacheStamp = null; }
  }

  return {
    file,
    dir,

    // A copy of one channel's stored fields, or null.
    get(channel) {
      const e = load()[channel];
      return e ? clone(e) : null;
    },

    // Credentials of a channel: the environment first, then the store.
    //   env: { field: 'ENV_NAME' }: used only when every listed variable is set (a half-set pair
    //        never mixes an env token with a stored URL); other fields still come from the store.
    //   required: fields that must be non-empty for configured:true.
    // from: 'env' | 'office' | 'imported' | null.
    resolve(channel, { env = {}, required = [] } = {}, environment = process.env) {
      const stored = load()[channel] || {};
      const names = Object.entries(env);
      const useEnv = names.length > 0 && names.every(([, n]) => typeof environment[n] === 'string' && environment[n].trim());
      const out = { ...stored };
      if (useEnv) for (const [field, n] of names) out[field] = environment[n].trim();
      const from = useEnv ? 'env' : (stored.from === 'imported' ? 'imported' : Object.keys(stored).length ? 'office' : null);
      out.from = from;
      out.configured = required.every(f => typeof out[f] === 'string' && out[f] !== '');
      return out;
    },

    // Queued read-modify-write. fn(data) changes the copy in place or returns the next data.
    update(fn) {
      const job = queue.then(async () => {
        const cur = clone(load());
        const next = sanitize((await fn(cur)) || cur);
        writeAtomic(next);
        await secureAll();
        return clone(next);
      });
      queue = job.catch(() => {});
      return job;
    },

    // Checks (and fixes) the ACL of an existing store, e.g. at startup.
    async check() {
      if (!fs.existsSync(file)) return acl;
      return secureAll();
    },

    status() {
      load();
      return { file, exists: fs.existsSync(file), readError, acl: { ...acl } };
    },
  };
}

// What the Claude skills of this machine hold, read once on the owner's request (read only):
//   ~/.claude/.jira/config.json, ~/.claude/.gitlab/config.json,
//   ~/.claude/.gchat/config.json + token.json + the OAuth client file it names + inbox-state.json.
// token_uri / auth_uri of the client file are ignored: Google endpoints are fixed in gchat-oauth.js.
// Returns { entries: { channel: fields }, skipped: { channel: reason }, gchat: { targets, processed } }.
function readSkill(skillHome) {
  const rj = rel => readJsonFile(path.join(skillHome, rel));
  const str = v => (typeof v === 'string' ? v.trim() : '');
  const entries = {};
  const skipped = {};
  const gchat = { targets: [], processed: [] };
  for (const [channel, rel] of [['jira', '.jira/config.json'], ['gitlab', '.gitlab/config.json']]) {
    const f = rj(rel);
    if (!f) continue;
    if (!str(f.base_url) || !str(f.token)) { skipped[channel] = 'incomplete'; continue; }
    let baseUrl;
    try { baseUrl = httpsBaseUrl(f.base_url); } catch (e) { skipped[channel] = e.message; continue; }
    entries[channel] = { baseUrl, token: str(f.token), from: 'imported' };
    if (channel === 'gitlab' && str(f.default_group)) entries.gitlab.defaultGroup = str(f.default_group);
  }
  const conf = rj('.gchat/config.json');
  if (conf) {
    const tok = rj('.gchat/token.json') || {};
    const client = str(conf.client_secret_file) ? readJsonFile(str(conf.client_secret_file)) : null;
    const section = client && (client.installed || client.web);
    if (!section || !str(section.client_id) || !str(section.client_secret)) {
      skipped.gchat = 'client';
    } else {
      entries.gchat = { clientId: str(section.client_id), clientSecret: str(section.client_secret), from: 'imported' };
      if (str(tok.refresh_token)) entries.gchat.refreshToken = str(tok.refresh_token);
      if (/^users\/\d{1,40}$/.test(str(conf.owner_user_id))) entries.gchat.owner = str(conf.owner_user_id);
      if (str(conf.task_marker)) entries.gchat.marker = str(conf.task_marker).slice(0, 40);
    }
    const whitelist = Array.isArray(conf.whitelist) ? conf.whitelist : [];
    gchat.targets = whitelist.filter(e => e && typeof e.target === 'string' && e.read === true)
      .map(e => ({ target: e.target.trim(), label: str(e.label) || e.target.trim() }));
    const st = rj('.gchat/inbox-state.json');
    if (st && Array.isArray(st.processed)) gchat.processed = st.processed.filter(x => typeof x === 'string');
  }
  return { entries, skipped, gchat };
}

module.exports = { createStore, defaultDir, currentUser, httpsBaseUrl, parseIcacls, onlyUserAce, readSkill, sanitize };
