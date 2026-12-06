// Office appearance: the saved look (data/appearance.json), the catalog of asset packs (the
// built-in characters plus user packs under data/assets/<kind>/<pack>/), and the route that
// serves user PNGs. The live snapshot only carries a small part of it (rev, rooms, theme, assign);
// the catalog and the full config are page-token reads.
'use strict';

const fs = require('fs');
const path = require('path');
const { isSessionKey, PROVIDERS } = require('./session-key');

const KINDS = ['characters', 'furniture', 'emotes'];
const POSES = ['idle', 'back', 'think', 'talk', 'cheer0', 'cheer1',
  'walk0', 'walk1', 'walk2', 'walk3', 'walk4', 'walk5', 'walk6', 'walk7'];
const REQUIRED_POSES = ['idle', 'back', 'think', 'talk'];
const FURNITURE_SLOTS = ['desk-coord', 'desk-dev', 'desk-dev-active', 'chair-aud', 'prop-bookshelf',
  'prop-whiteboard', 'prop-server', 'prop-plant', 'prop-sofa', 'prop-table'];
const EMOTE_NAMES = ['dots1', 'dots2', 'dots3', 'idea', 'star', 'sleeps', 'cloud', 'exclamation'];
const FILES_OF = { characters: POSES, furniture: FURNITURE_SLOTS, emotes: EMOTE_NAMES };
const ROOM_KEYS = ['hall', 'dept0', 'dept1', 'dept2', 'dept3', 'dept4', 'dept5'];
const PRESETS = ['default', 'light', 'night'];
const FLOORS = ['plain', 'tile', 'wood', 'check'];
const THEME_VARS = ['--bg', '--low', '--surface', '--high', '--primary', '--primary-box', '--floor', '--wall', '--line'];

const PACK_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const TYPE_KEY = /^[\w:.-]{1,64}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SESSIONS = 500;
const MAX_TYPES = 200;
const MAX_POOL = 50;
const ROOM_NAME_MAX = 30;

const PNG_MAX_BYTES = 512 * 1024;
const PNG_MIN_SIDE = 16;
const PNG_MAX_SIDE = 512;
const PNG_TEXT_MAX = 4096;
const MAX_USER_PACKS = 50;
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const SCAN_MS = 10000;
const SETTLE_MS = 2000;            // a file changed this recently may still be copying
const MANIFEST_MAX = 4096;
const IGNORED_FILES = new Set(['manifest.json', 'desktop.ini', 'thumbs.db']);

const BUILTIN_DIR = path.join(__dirname, '..', 'public', 'assets', 'characters');
// Read once at load (never on a request path): the shipped character packs.
const BUILTIN_CHARACTERS = (() => {
  try {
    return fs.readdirSync(BUILTIN_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
  } catch (e) {
    console.error('appearance: built-in characters unreadable:', e.message);
    return [];
  }
})();
const BUILTIN_LOWER = new Set(BUILTIN_CHARACTERS.map(n => n.toLowerCase()));

// ---------- names ----------
// A user pack name: lower-case shape, not a Windows device name, not a built-in name in any case
// (NTFS would put "maleperson" next to "malePerson" and the page could not tell them apart).
function userPackNameOk(name) {
  return typeof name === 'string' && PACK_NAME.test(name) && !DEVICE_NAME.test(name) && !BUILTIN_LOWER.has(name.toLowerCase());
}
// A pack id in the config: a built-in name or a well-formed user name. Only the shape is checked:
// a pack dropped in while the office was down must not be erased before the first scan sees it.
const packIdOk = name => BUILTIN_CHARACTERS.includes(name) || userPackNameOk(name);
const mapKeyOk = k => !RESERVED_KEYS.has(k);

// ---------- config ----------
function defaults() {
  const rooms = Object.create(null);
  for (const k of ROOM_KEYS) rooms[k] = { name: null, color: null };
  return {
    version: 1,
    characters: {
      coordinatorPool: ['malePerson', 'femalePerson'],
      subagentPool: ['maleAdventurer', 'femaleAdventurer', 'zombie', 'malePerson', 'femalePerson'],
      byProvider: Object.assign(Object.create(null), { gemini: 'robot', agy: 'robot', workflow: 'robot' }),
      byType: Object.create(null),
      bySession: Object.create(null),
    },
    rooms,
    theme: { preset: 'default', vars: Object.create(null), floor: 'plain', furniture: null, emotes: null },
  };
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => isObj(o) && Object.hasOwn(o, k);

// The one check for every way a config enters the office: the file at startup, page actions and
// imported bundles. Lenient mode drops each bad item and keeps the rest; strict mode throws on the
// first one. Maps are built on null prototypes and only ever read through Object.hasOwn.
function sanitizeAppearance(raw, { strict = false } = {}) {
  const out = defaults();
  const bad = what => { if (strict) throw new Error(`appearance: invalid ${what}`); };
  if (raw === undefined || raw === null) return out;
  if (!isObj(raw)) { bad('config'); return out; }
  if (own(raw, 'version') && raw.version !== 1) bad('version');

  const ch = own(raw, 'characters') ? raw.characters : undefined;
  if (ch !== undefined && !isObj(ch)) bad('characters');
  if (isObj(ch)) {
    for (const pool of ['coordinatorPool', 'subagentPool']) {
      if (!own(ch, pool)) continue;
      if (!Array.isArray(ch[pool])) { bad(pool); continue; }
      const list = [];
      for (const id of ch[pool]) {
        if (!packIdOk(id)) { bad(`${pool} pack`); continue; }
        if (!list.includes(id)) list.push(id);
      }
      if (list.length > MAX_POOL) bad(`${pool} size`);
      out.characters[pool] = list.slice(0, MAX_POOL);
    }
    const maps = [
      ['byProvider', k => PROVIDERS.includes(k), PROVIDERS.length],
      ['byType', k => TYPE_KEY.test(k), MAX_TYPES],
      ['bySession', isSessionKey, MAX_SESSIONS],
    ];
    for (const [name, keyOk, max] of maps) {
      if (!own(ch, name)) continue;
      if (!isObj(ch[name])) { bad(name); continue; }
      const map = Object.create(null);
      let n = 0;
      for (const k of Object.keys(ch[name])) {
        const v = ch[name][k];
        if (!mapKeyOk(k) || !keyOk(k)) { bad(`${name} key`); continue; }
        if (!packIdOk(v)) { bad(`${name} pack`); continue; }
        if (n >= max) { bad(`${name} size`); continue; }
        map[k] = v;
        n++;
      }
      out.characters[name] = map;
    }
  }

  const rooms = own(raw, 'rooms') ? raw.rooms : undefined;
  if (rooms !== undefined && !isObj(rooms)) bad('rooms');
  if (isObj(rooms)) {
    for (const k of Object.keys(rooms)) {
      if (!ROOM_KEYS.includes(k)) { bad('room key'); continue; }
      const r = rooms[k];
      if (!isObj(r)) { bad('room'); continue; }
      if (own(r, 'name') && r.name !== null) {
        const name = typeof r.name === 'string' ? r.name.trim() : '';
        if (name.length >= 1 && name.length <= ROOM_NAME_MAX && !CONTROL.test(name)) out.rooms[k].name = name;
        else bad('room name');
      }
      if (own(r, 'color') && r.color !== null) {
        if (typeof r.color === 'string' && COLOR.test(r.color)) out.rooms[k].color = r.color.toLowerCase();
        else bad('room color');
      }
    }
  }

  const th = own(raw, 'theme') ? raw.theme : undefined;
  if (th !== undefined && !isObj(th)) bad('theme');
  if (isObj(th)) {
    if (own(th, 'preset')) { if (PRESETS.includes(th.preset)) out.theme.preset = th.preset; else bad('preset'); }
    if (own(th, 'floor')) { if (FLOORS.includes(th.floor)) out.theme.floor = th.floor; else bad('floor'); }
    if (own(th, 'vars')) {
      if (!isObj(th.vars)) bad('theme vars');
      else {
        for (const k of Object.keys(th.vars)) {
          const v = th.vars[k];
          if (THEME_VARS.includes(k) && typeof v === 'string' && COLOR.test(v)) out.theme.vars[k] = v.toLowerCase();
          else bad('theme var');
        }
      }
    }
    for (const k of ['furniture', 'emotes']) {
      if (!own(th, k) || th[k] === null) continue;
      if (userPackNameOk(th[k])) out.theme[k] = th[k];
      else bad(`theme ${k}`);
    }
  }
  return out;
}

// ---------- PNG check ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND',
  'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'pHYs', 'tEXt', 'iTXt', 'zTXt']);
const APNG_CHUNKS = new Set(['acTL', 'fcTL', 'fdAT']);
const TEXT_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt']);

// A still PNG we are willing to serve: signature, every chunk's length and CRC, IHDR first with
// sides of 16-512, an allow-listed set of chunks (no APNG frames), at least one IDAT, IEND last
// with nothing after it. Returns { ok: true, width, height } or { ok: false, reason }.
function validatePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return { ok: false, reason: 'empty' };
  if (buf.length > PNG_MAX_BYTES) return { ok: false, reason: 'too-large' };
  if (buf.length < PNG_SIG.length || !buf.subarray(0, 8).equals(PNG_SIG)) return { ok: false, reason: 'not-png' };
  let pos = 8;
  let width = 0;
  let height = 0;
  let text = 0;
  let idat = false;
  let first = true;
  while (pos < buf.length) {
    if (pos + 12 > buf.length) return { ok: false, reason: 'truncated' };
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const end = pos + 12 + len;
    if (len > 0x7fffffff || end > buf.length) return { ok: false, reason: 'truncated' };
    if (!/^[A-Za-z]{4}$/.test(type)) return { ok: false, reason: 'bad-chunk' };
    if (crc32(buf, pos + 4, pos + 8 + len) !== buf.readUInt32BE(pos + 8 + len)) return { ok: false, reason: 'bad-crc' };
    if (APNG_CHUNKS.has(type)) return { ok: false, reason: 'animated' };
    if (!PNG_CHUNKS.has(type)) return { ok: false, reason: 'bad-chunk' };
    if (first !== (type === 'IHDR')) return { ok: false, reason: 'bad-chunk' };
    if (type === 'IHDR') {
      if (len !== 13) return { ok: false, reason: 'bad-chunk' };
      width = buf.readUInt32BE(pos + 8);
      height = buf.readUInt32BE(pos + 12);
      if (width < PNG_MIN_SIDE || height < PNG_MIN_SIDE || width > PNG_MAX_SIDE || height > PNG_MAX_SIDE) {
        return { ok: false, reason: 'dimensions' };
      }
    }
    if (type === 'IDAT') idat = true;
    if (TEXT_CHUNKS.has(type) && (text += len) > PNG_TEXT_MAX) return { ok: false, reason: 'text' };
    first = false;
    pos = end;
    if (type === 'IEND') {
      if (pos !== buf.length) return { ok: false, reason: 'trailing-data' };
      if (!idat) return { ok: false, reason: 'no-image' };
      return { ok: true, width, height };
    }
  }
  return { ok: false, reason: 'truncated' };
}

// Pose -> file for a character pack: missing cheers use idle, missing walk frames use walk0, else idle.
function poseMap(present) {
  const has = new Set(present);
  const out = {};
  for (const p of POSES) {
    if (has.has(p)) out[p] = p;
    else if (p.startsWith('cheer')) out[p] = 'idle';
    else if (p.startsWith('walk')) out[p] = has.has('walk0') ? 'walk0' : 'idle';
    else out[p] = 'idle';
  }
  return out;
}

// ---------- module state ----------
let ctx = null;
let assetsRoot = null;
let configFile = null;
let config = defaults();
let catalog = [];
let catalogJson = '';
// Starts from the clock so a page that saw an older run of the server never sees the same rev again.
let rev = Date.now();
let scanTimer = null;
let scanning = null;
let rescanWanted = false;
const pngCache = new Map();        // `${path}|${mtimeMs}|${size}` -> validatePng result

// Every write under data/assets and to appearance.json goes through this chain, one at a time,
// so the fixed tmp name and the .bak copy are never raced.
let writeChain = Promise.resolve();
function withWriteLock(fn) {
  const run = writeChain.then(fn);
  writeChain = run.catch(() => {});
  return run;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Explorer, antivirus and indexers hold files on Windows for a moment: retry a busy rename.
async function renameRetry(from, to, tries = 10) {
  for (let i = 0; ; i++) {
    try { return await fs.promises.rename(from, to); } catch (e) {
      if (i >= tries - 1 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await sleep(Math.min(50 * (i + 1), 200));
    }
  }
}

// Startup read. A file that does not parse is renamed aside (not overwritten by the next save).
function loadConfig() {
  let text;
  try { text = fs.readFileSync(configFile, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') console.error('appearance.json unreadable, using the default look:', e.message);
    config = defaults();
    return;
  }
  let raw;
  try {
    raw = JSON.parse(text);
    if (!isObj(raw)) throw new Error('not a JSON object');
  } catch (e) {
    const aside = `${configFile}.corrupt-${Date.now()}`;
    try { fs.renameSync(configFile, aside); } catch (re) { console.error('appearance.json: could not move the broken file aside:', re.message); }
    console.error(`appearance.json is broken (${e.message}); kept as ${path.basename(aside)}, using the default look`);
    config = defaults();
    return;
  }
  config = sanitizeAppearance(raw);
}

// Sanitizes, then writes atomically under the write lock after copying the current file to .bak.
// Memory and rev change only once the file is on disk.
function saveConfig(next, opts) {
  const clean = sanitizeAppearance(next, opts);
  return withWriteLock(async () => {
    const tmp = `${configFile}.tmp`;
    try { await fs.promises.copyFile(configFile, `${configFile}.bak`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    await fs.promises.writeFile(tmp, JSON.stringify(clean, null, 2));
    await renameRetry(tmp, configFile);
    config = clean;
    rev++;
    return clean;
  });
}

// ---------- catalog ----------
const inside = (root, p) => p === root || p.startsWith(root + path.sep);

function builtinEntries() {
  return BUILTIN_CHARACTERS.map(id => {
    let present = [];
    try { present = fs.readdirSync(path.join(BUILTIN_DIR, id)).filter(f => f.endsWith('.png')).map(f => f.slice(0, -4)); } catch { /* listed empty */ }
    const map = poseMap(present.filter(p => POSES.includes(p)));
    const urls = {};
    for (const p of POSES) urls[p] = `/assets/characters/${id}/${map[p]}.png`;
    return { kind: 'characters', id, builtin: true, valid: true, urls };
  });
}
// The built-ins ship with the code: listed once, at load.
const BUILTIN_ENTRIES = builtinEntries();

async function readManifest(file) {
  try {
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size > MANIFEST_MAX) return {};
    const m = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    const out = {};
    for (const k of ['name', 'license']) if (own(m, k) && typeof m[k] === 'string') out[k] = m[k].replace(CONTROL, '').slice(0, 100);
    return out;
  } catch { return {}; }
}

async function checkPng(file, st) {
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  const hit = pngCache.get(key);
  if (hit) return hit;
  const res = st.size > PNG_MAX_BYTES ? { ok: false, reason: 'too-large' } : validatePng(await fs.promises.readFile(file));
  pngCache.set(key, res);
  return res;
}

// One user pack folder, or null when it should be skipped this pass (a link, outside the root,
// or a file still being copied: the previous entry, if any, is kept for that pack).
async function scanPack(kind, id, dir, rootReal, seen, now) {
  const real = await fs.promises.realpath(dir);
  if (!inside(rootReal, real)) return null;
  const entry = { kind, id, builtin: false, valid: true, bytes: 0, files: [], urls: {} };
  if (!userPackNameOk(id)) { entry.valid = false; entry.reason = 'name'; }
  const names = FILES_OF[kind];
  for (const d of await fs.promises.readdir(dir, { withFileTypes: true })) {
    if (d.name.startsWith('.')) continue;
    const file = path.join(dir, d.name);
    if (d.name === 'manifest.json') { Object.assign(entry, await readManifest(file)); continue; }
    if (IGNORED_FILES.has(d.name.toLowerCase())) continue;
    const st = await fs.promises.lstat(file);
    if (st.isSymbolicLink() || !st.isFile()) continue; // links and sub-folders are never served
    if (!inside(rootReal, await fs.promises.realpath(file))) continue;
    if (now - st.mtimeMs < SETTLE_MS) return null;
    const base = d.name.endsWith('.png') ? d.name.slice(0, -4) : null;
    const rec = { file: d.name, size: st.size, mtimeMs: st.mtimeMs, valid: true };
    if (base === null || !names.includes(base)) { rec.valid = false; rec.reason = 'name'; } else {
      seen.add(`${file}|${st.mtimeMs}|${st.size}`);
      const r = await checkPng(file, st);
      if (!r.ok) { rec.valid = false; rec.reason = r.reason; } else { rec.width = r.width; rec.height = r.height; }
    }
    entry.files.push(rec);
    entry.bytes += st.size;
  }
  entry.files.sort((a, b) => a.file.localeCompare(b.file));
  const good = entry.files.filter(f => f.valid).map(f => f.file.slice(0, -4));
  // A PNG that fails the check spoils the pack; a file with a name outside the list (interact.png
  // in a copied built-in pack, say) is only flagged and never served.
  if (entry.valid && entry.files.some(f => !f.valid && f.reason !== 'name')) { entry.valid = false; entry.reason = 'bad-file'; }
  if (entry.valid && kind === 'characters' && !REQUIRED_POSES.every(p => good.includes(p))) { entry.valid = false; entry.reason = 'missing-pose'; }
  if (entry.valid && !good.length) { entry.valid = false; entry.reason = 'empty'; }
  const version = f => { const r = entry.files.find(x => x.file === `${f}.png`); return `${r.mtimeMs}-${r.size}`; };
  const url = f => `/user-assets/${kind}/${id}/${f}.png?v=${version(f)}`;
  if (kind === 'characters' && good.includes('idle')) {
    const map = poseMap(good);
    for (const p of POSES) entry.urls[p] = url(map[p]);
  } else {
    for (const f of good) entry.urls[f] = url(f);
  }
  return entry;
}

async function scanCatalog() {
  const now = Date.now();
  const rootReal = await fs.promises.realpath(assetsRoot);
  const seen = new Set();
  const prev = new Map(catalog.filter(e => !e.builtin).map(e => [`${e.kind}/${e.id}`, e]));
  const user = [];
  for (const kind of KINDS) {
    const kindDir = path.join(assetsRoot, kind);
    let dirents;
    try {
      const st = await fs.promises.lstat(kindDir);
      if (st.isSymbolicLink() || !st.isDirectory() || !inside(rootReal, await fs.promises.realpath(kindDir))) continue;
      dirents = await fs.promises.readdir(kindDir, { withFileTypes: true });
    } catch (e) { if (e.code !== 'ENOENT') console.error(`appearance: cannot list ${kind}:`, e.message); continue; }
    for (const d of dirents) {
      if (d.name.startsWith('.')) continue; // staging and trash folders
      const dir = path.join(kindDir, d.name);
      try {
        const st = await fs.promises.lstat(dir);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        const entry = await scanPack(kind, d.name, dir, rootReal, seen, now);
        if (entry) user.push(entry);
        else if (prev.has(`${kind}/${d.name}`)) user.push(prev.get(`${kind}/${d.name}`));
      } catch (e) {
        if (e.code !== 'ENOENT') console.error(`appearance: cannot read ${kind}/${d.name}:`, e.message);
      }
    }
  }
  for (const k of pngCache.keys()) if (!seen.has(k)) pngCache.delete(k);
  applyQuota(user);
  user.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return [...BUILTIN_ENTRIES, ...user];
}

// The limits hold for dropped-in packs too: valid packs in ascending name order are admitted while
// they fit; a pack that would go over is kept in the list as invalid ('quota').
function applyQuota(user) {
  let count = 0;
  let bytes = 0;
  // A pack carried over from the last pass may hold last pass's verdict: judge it afresh.
  for (const e of user) if (e.reason === 'quota') { e.valid = true; delete e.reason; }
  const order = user.filter(e => e.valid).sort((a, b) => a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind));
  for (const e of order) {
    if (count + 1 > MAX_USER_PACKS || bytes + e.bytes > MAX_ASSET_BYTES) {
      e.valid = false;
      e.reason = 'quota';
      continue;
    }
    count++;
    bytes += e.bytes;
  }
}

// Rescans now; overlapping calls share one scan plus at most one more after it.
function rescan() {
  if (scanning) { rescanWanted = true; return scanning; }
  scanning = (async () => {
    try {
      do {
        rescanWanted = false;
        const next = await scanCatalog();
        const json = JSON.stringify(next);
        if (json !== catalogJson) {
          const first = catalogJson === '';
          catalog = next;
          catalogJson = json;
          if (!first) rev++;
          if (ctx && ctx.broadcast) ctx.broadcast();
        }
      } while (rescanWanted);
    } catch (e) {
      console.error('appearance: asset scan failed:', e.message);
    } finally {
      scanning = null;
    }
    return catalog;
  })();
  return scanning;
}

// ---------- serving ----------
const ASSET_PATH = /^\/user-assets\/(characters|furniture|emotes)\/([a-z0-9][a-z0-9-]{0,39})\/([a-z0-9-]{1,40})\.png$/;

function rawJson(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// Only files the last scan checked and found valid, still with the same size and mtime (so an
// unchecked or oversized file is never read). The URL carries ?v=<mtime>-<size>, so the file can
// be cached for good.
async function serveAsset(req, res, pathname) {
  const m = ASSET_PATH.exec(pathname);
  if (!m) return rawJson(res, 404, { error: 'not found' });
  const [, kind, id, base] = m;
  const entry = catalog.find(e => !e.builtin && e.kind === kind && e.id === id);
  const rec = entry && entry.valid && userPackNameOk(id) && entry.files.find(f => f.file === `${base}.png`);
  if (!rec || !rec.valid) return rawJson(res, 404, { error: 'not found' });
  const file = path.resolve(assetsRoot, kind, id, `${base}.png`);
  if (!inside(assetsRoot, file)) return rawJson(res, 404, { error: 'not found' });
  try {
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size !== rec.size || st.mtimeMs !== rec.mtimeMs || st.size > PNG_MAX_BYTES) {
      return rawJson(res, 404, { error: 'not found' });
    }
    if (!inside(await fs.promises.realpath(assetsRoot), await fs.promises.realpath(file))) return rawJson(res, 404, { error: 'not found' });
    const buf = await fs.promises.readFile(file);
    if (buf.length !== rec.size) return rawJson(res, 404, { error: 'not found' });
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch {
    rawJson(res, 404, { error: 'not found' });
  }
}

module.exports = {
  name: 'appearance',

  init(c) {
    ctx = c;
    configFile = path.join(ctx.DATA_DIR, 'appearance.json');
    assetsRoot = path.resolve(ctx.DATA_DIR, 'assets');
    for (const k of KINDS) fs.mkdirSync(path.join(assetsRoot, k), { recursive: true });
    loadConfig();
    rescan();
    if (scanTimer) clearInterval(scanTimer);
    scanTimer = setInterval(rescan, SCAN_MS);
    scanTimer.unref();
  },

  gets: {
    '/appearance/packs': async () => ({ rev, packs: catalog }),
    '/appearance/config': async () => ({ rev, config }),
  },

  // Only /user-assets/: handleRaw has no token check, so nothing else of this module goes through it.
  handleRaw(req, res, pathname) {
    if (!pathname.startsWith('/user-assets/')) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') { rawJson(res, 405, { error: 'method not allowed' }); return true; }
    serveAsset(req, res, pathname).catch(() => rawJson(res, 404, { error: 'not found' }));
    return true;
  },

  // Memory only, never the disk: this runs on every broadcast. The catalog, byType and bySession
  // stay out (GET /state needs no token). assign is filled by the character resolver.
  snapshot() {
    try {
      return { appearance: { rev, rooms: config.rooms, theme: config.theme, assign: {} } };
    } catch (e) {
      console.error('appearance: snapshot failed:', e.message);
      return {};
    }
  },

  // For the other parts of the module and for tests.
  getConfig: () => config,
  getCatalog: () => catalog,
  getRev: () => rev,
  saveConfig,
  rescan,
  withWriteLock,
  renameRetry,
  sanitizeAppearance,
  validatePng,
  poseMap,
  userPackNameOk,
  defaults,
  PROVIDERS, KINDS, POSES, REQUIRED_POSES, FURNITURE_SLOTS, EMOTE_NAMES, ROOM_KEYS, BUILTIN_CHARACTERS,
};
