// Office appearance: the saved look (data/appearance.json), the catalog of asset packs (the
// built-in character set plus user character sets and furniture/emote packs under data/assets/),
// and the route that serves user PNGs. The live snapshot only carries a small part of it (rev,
// rooms, theme, characterSet, scheduler, assign); the catalog and the full config are page-token reads.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sessionKey, isSessionKey, PROVIDERS } = require('./session-key');
const { labelError, msg, keyed } = require('./labels');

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
const UPLOAD_MARK = '.uploaded';   // empty file in a set or pack made by an upload (source: 'upload')

// A character pack is a whole cast: the set. The shipped characters together are the set "default";
// a user set lives in data/assets/characters/<set>/<character>/<pose>.png. Furniture and emote
// packs are one folder of slots each: data/assets/<kind>/<pack>/<slot>.png.
const DEFAULT_SET = 'default';
const BUILTIN_DIR = path.join(__dirname, '..', 'public', 'assets', 'characters');
// Read once at load (never on a request path): the characters of the default set.
const BUILTIN_CHARACTERS = (() => {
  try {
    return fs.readdirSync(BUILTIN_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
  } catch (e) {
    console.error('appearance: built-in characters unreadable:', e.message);
    return [];
  }
})();

// ---------- names ----------
// A user set or pack name: lower-case shape, not a Windows device name, not the built-in set's name.
function userPackNameOk(name) {
  return typeof name === 'string' && PACK_NAME.test(name) && !DEVICE_NAME.test(name) && name !== DEFAULT_SET;
}
const setIdOk = name => name === DEFAULT_SET || userPackNameOk(name);
// A character inside a set: letters (either case, so the shipped "malePerson" can be copied into a
// set), digits and dashes, not a device name. Only one folder per name in any case on NTFS.
const CHAR_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/;
const charIdOk = name => typeof name === 'string' && CHAR_NAME.test(name) && !DEVICE_NAME.test(name);
const mapKeyOk = k => !RESERVED_KEYS.has(k);

// ---------- config ----------
function defaults() {
  const rooms = Object.create(null);
  for (const k of ROOM_KEYS) rooms[k] = { name: null, color: null };
  return {
    version: 1,
    characterSet: DEFAULT_SET, // the active set; every pick below names a character of it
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
  // Only the shape: a set dropped in while the office was down must not be forgotten before the
  // first scan sees it (until then the default set is shown).
  if (own(raw, 'characterSet')) { if (setIdOk(raw.characterSet)) out.characterSet = raw.characterSet; else bad('characterSet'); }

  const ch = own(raw, 'characters') ? raw.characters : undefined;
  if (ch !== undefined && !isObj(ch)) bad('characters');
  if (isObj(ch)) {
    for (const pool of ['coordinatorPool', 'subagentPool']) {
      if (!own(ch, pool)) continue;
      if (!Array.isArray(ch[pool])) { bad(pool); continue; }
      const list = [];
      for (const id of ch[pool]) {
        if (!charIdOk(id)) { bad(`${pool} character`); continue; }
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
        if (!charIdOk(v)) { bad(`${name} character`); continue; }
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

// ---------- character choice ----------
// Same hash as the page used before the server chose characters, so nobody changes look on update.
function hashOf(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

// The provider an agent runs on. Taken from a.provider, never from kind: an agy session opened in
// its own terminal is a coordinator (kind 'claude') with provider 'agy'. Older agents without the
// field: workflow subagents are 'workflow', CLI calls carry their CLI as type, the rest is Claude.
function providerOf(a) {
  if (a.provider) return a.provider;
  if (a.type === 'workflow-subagent') return 'workflow';
  return a.external ? a.type : 'claude';
}

// The bySession key of a coordinator, or null when its fields do not make a valid key.
function agentSessionKey(a) {
  try {
    return sessionKey({ provider: a.provider || 'claude', machine: a.machine || 'local', sessionId: a.sessionId });
  } catch { return null; }
}

// The set shown: the configured one when the catalog has it as valid, else the default set (a set
// deleted or broken, or not scanned yet). Returns { id, chars } with chars the Set of valid
// character ids of that set, in name order.
function activeSet(cfg, packs) {
  const want = cfg.characterSet;
  const find = id => (packs || []).find(e => e.kind === 'characters' && e.id === id && e.valid);
  const entry = (want !== DEFAULT_SET && find(want)) || find(DEFAULT_SET);
  if (!entry) return { id: DEFAULT_SET, chars: new Set(BUILTIN_CHARACTERS) };
  return { id: entry.id, chars: new Set(entry.characters.filter(c => c.valid).map(c => c.id)) };
}

// A character of the set by a stable hash of key: the configured pool's characters that the set
// has, or every character of the set when none of them is in it (a set just switched to).
function poolPick(pool, chars, key) {
  let list = pool.filter(id => chars.has(id));
  if (!list.length) list = [...chars];
  return list.length ? list[hashOf(key) % list.length] : 'robot';
}

// The character an agent wears, within the active set (chars): its session's pick (coordinators),
// its type's pick (subagents), its provider's pick, then a hash into the coordinator or subagent
// pool. A pick the set does not have (another set's character, a deleted one) is skipped, so
// everyone always wears a character of the active set.
function resolveCharacter(a, cfg, chars) {
  const ch = cfg.characters;
  const pick = (map, key) => (key !== null && Object.hasOwn(map, key) && chars.has(map[key]) ? map[key] : null);
  const coordinator = a.kind === 'claude';
  const hit = (coordinator ? pick(ch.bySession, agentSessionKey(a)) : pick(ch.byType, typeof a.type === 'string' ? a.type : null))
    || pick(ch.byProvider, providerOf(a));
  if (hit) return hit;
  return poolPick(coordinator ? ch.coordinatorPool : ch.subagentPool, chars, coordinator ? a.sessionId : a.type);
}

// The intake-scheduler at the information desk: the set's robot, else one from the subagent pool.
const schedulerCharacter = (cfg, chars) => (chars.has('robot') ? 'robot' : poolPick(cfg.characters.subagentPool, chars, 'intake-scheduler'));

// ---------- module state ----------
let ctx = null;
let assetsRoot = null;
let configFile = null;
let config = defaults();
let catalog = [];
let catalogJson = '';
// Starts from the clock so a page that saw an older run of the server never sees the same rev again.
let rev = Date.now();
let shown = activeSet(config, []); // activeSet() of `shownOf` (config and catalog), for snapshots
let shownOf = null;
let shownCfg = null;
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
  return withWriteLock(() => writeConfig(clean));
}
// Read-modify-write inside the lock, so two page actions at once never lose one another's change.
// change(copy) edits a plain copy of the current config; the result is checked strictly.
function updateConfig(change) {
  return withWriteLock(() => {
    const next = JSON.parse(JSON.stringify(config));
    change(next);
    return writeConfig(sanitizeAppearance(next, { strict: true }));
  });
}
// Only called while holding the write lock.
async function writeConfig(clean) {
  const tmp = `${configFile}.tmp`;
  try { await fs.promises.copyFile(configFile, `${configFile}.bak`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  await fs.promises.writeFile(tmp, JSON.stringify(clean, null, 2));
  await renameRetry(tmp, configFile);
  config = clean;
  rev++;
  return clean;
}

// ---------- character actions ----------
const SCOPES = { session: 'bySession', type: 'byType', provider: 'byProvider' };
const POOLS = { coordinator: 'coordinatorPool', subagent: 'subagentPool' };
const typeKeyOk = k => typeof k === 'string' && TYPE_KEY.test(k) && mapKeyOk(k);
const KEY_OK = { session: isSessionKey, type: typeKeyOk, provider: k => PROVIDERS.includes(k) };
// A character of the set shown now (picks name characters of the active set).
const usableNow = id => typeof id === 'string' && activeSet(config, catalog).chars.has(id);

// { scope: 'session'|'type'|'provider', key, pack|null }: pick a character of the active set for
// one session, every subagent of a type, or every agent of a provider. null clears the pick.
async function setCharacter(body) {
  const { scope, key, pack } = body;
  if (!Object.hasOwn(SCOPES, scope)) throw labelError('AgentOffice.Appearance.Error.BadScope');
  if (!KEY_OK[scope](key)) throw labelError('AgentOffice.Appearance.Error.BadKey');
  if (pack !== null && !usableNow(pack)) throw labelError('AgentOffice.Appearance.Error.BadPack');
  const map = SCOPES[scope];
  if (pack !== null && scope !== 'provider') {
    const cur = config.characters[map];
    const max = scope === 'type' ? MAX_TYPES : MAX_SESSIONS;
    if (!Object.hasOwn(cur, key) && Object.keys(cur).length >= max) throw labelError('AgentOffice.Appearance.Error.TooMany', { n: max });
  }
  await updateConfig(next => {
    if (pack === null) delete next.characters[map][key];
    else next.characters[map][key] = pack;
  });
  return { body: { rev } };
}

// { pool: 'coordinator'|'subagent', pack, on }: add a character to or take it out of a hash pool.
// Taking out works for a character the set no longer has; adding needs one of the active set.
async function setPool(body) {
  const { pool, pack, on } = body;
  if (!Object.hasOwn(POOLS, pool)) throw labelError('AgentOffice.Appearance.Error.BadScope');
  if (typeof on !== 'boolean' || !charIdOk(pack)) throw labelError('AgentOffice.Appearance.Error.BadPack');
  if (on && !usableNow(pack)) throw labelError('AgentOffice.Appearance.Error.BadPack');
  await updateConfig(next => {
    const list = next.characters[POOLS[pool]].filter(id => id !== pack);
    if (on) list.push(pack);
    if (list.length > MAX_POOL) throw labelError('AgentOffice.Appearance.Error.TooMany', { n: MAX_POOL });
    next.characters[POOLS[pool]] = list;
  });
  return { body: { rev } };
}

// { set }: the character set to show. Only a set the catalog lists as valid.
async function setCharacterSet(body) {
  const { set } = body;
  if (!setIdOk(set) || !catalog.some(e => e.kind === 'characters' && e.id === set && e.valid)) {
    throw labelError('AgentOffice.Appearance.Error.BadSet');
  }
  await updateConfig(next => { next.characterSet = set; });
  return { body: { rev } };
}

// The default set and every character pick back to the shipped defaults (rooms and theme stay).
async function resetCharacters() {
  await updateConfig(next => {
    next.characterSet = DEFAULT_SET;
    next.characters = JSON.parse(JSON.stringify(defaults().characters));
  });
  return { body: { rev } };
}

// ---------- office theme and rooms ----------
// A valid furniture or emote pack of the catalog (a pack the theme may name).
const packUsable = (kind, id) => catalog.some(e => !e.builtin && e.kind === kind && e.id === id && e.valid);

// { preset?, floor?, vars?, furniture?, emotes? }: only the fields sent change. vars replaces the
// whole override map; furniture and emotes name a valid pack of their kind, or null for the
// built-in look. A bad field refuses the whole change.
async function setTheme(body) {
  const b = isObj(body) ? body : {};
  if (own(b, 'preset') && !PRESETS.includes(b.preset)) throw labelError('AgentOffice.Appearance.Error.BadTheme');
  if (own(b, 'floor') && !FLOORS.includes(b.floor)) throw labelError('AgentOffice.Appearance.Error.BadTheme');
  if (own(b, 'vars')) {
    if (!isObj(b.vars)) throw labelError('AgentOffice.Appearance.Error.BadTheme');
    for (const k of Object.keys(b.vars)) {
      if (!THEME_VARS.includes(k) || typeof b.vars[k] !== 'string' || !COLOR.test(b.vars[k])) {
        throw labelError('AgentOffice.Appearance.Error.BadThemeVar', { name: String(k).slice(0, 40) });
      }
    }
  }
  for (const kind of ['furniture', 'emotes']) {
    if (own(b, kind) && b[kind] !== null && !(userPackNameOk(b[kind]) && packUsable(kind, b[kind]))) {
      throw labelError('AgentOffice.Appearance.Error.BadPack');
    }
  }
  await updateConfig(next => {
    for (const k of ['preset', 'floor', 'furniture', 'emotes']) if (own(b, k)) next.theme[k] = b[k];
    if (own(b, 'vars')) next.theme.vars = { ...b.vars };
  });
  return { body: { rev } };
}

// { rooms: { <roomKey>: { name?, color? } } }: names and colours of the hall and the six
// departments. An empty name or null goes back to the default ("P<n>", the hall's own text).
// Coordinators (and their subagents) of a department whose colour changed take the new hue.
async function setRooms(body) {
  const rooms = isObj(body) && isObj(body.rooms) ? body.rooms : null;
  if (!rooms) throw labelError('AgentOffice.Appearance.Error.BadRoom');
  const change = Object.create(null);
  for (const k of Object.keys(rooms)) {
    const r = rooms[k];
    if (!ROOM_KEYS.includes(k) || !isObj(r)) throw labelError('AgentOffice.Appearance.Error.BadRoom');
    const c = {};
    if (own(r, 'name')) {
      if (r.name !== null && typeof r.name !== 'string') throw labelError('AgentOffice.Appearance.Error.BadRoomName', { n: ROOM_NAME_MAX });
      const name = r.name === null ? '' : r.name.trim();
      if (name.length > ROOM_NAME_MAX || CONTROL.test(name)) throw labelError('AgentOffice.Appearance.Error.BadRoomName', { n: ROOM_NAME_MAX });
      c.name = name || null;
    }
    if (own(r, 'color')) {
      if (r.color !== null && !(typeof r.color === 'string' && COLOR.test(r.color))) throw labelError('AgentOffice.Appearance.Error.BadColor');
      c.color = r.color === null ? null : r.color.toLowerCase();
    }
    change[k] = c;
  }
  const before = JSON.parse(JSON.stringify(config.rooms));
  await updateConfig(next => {
    for (const k of Object.keys(change)) Object.assign(next.rooms[k], change[k]);
  });
  for (let d = 0; d < 6; d++) {
    const k = `dept${d}`;
    if (before[k].color !== config.rooms[k].color && ctx && typeof ctx.rehueDept === 'function') ctx.rehueDept(d);
  }
  return { body: { rev } };
}

// The name of a room key ('hall', 'dept0'..'dept5') for logs and events: the configured name, else
// "P<n>" for a department and the hall's resource text (a msg, translated on the page).
function roomName(key) {
  const r = typeof key === 'string' && ROOM_KEYS.includes(key) ? config.rooms[key] : null;
  if (r && r.name) return r.name;
  const m = /^dept(\d)$/.exec(key || '');
  return m && ROOM_KEYS.includes(key) ? `P${Number(m[1]) + 1}` : msg('AgentOffice.Room.Hall');
}

// The hue (0-359) of a #rrggbb colour.
function hueOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round(h * 60 + 360) % 360;
}
// The hue of a room's configured colour, or null when it has none (the caller's default applies).
function roomHue(key) {
  const r = typeof key === 'string' && ROOM_KEYS.includes(key) ? config.rooms[key] : null;
  return r && r.color ? hueOf(r.color) : null;
}

// Subagent types seen since the server started (bounded), for the appearance page's type table.
const seenTypes = new Set();
function noteTypes(list) {
  for (const a of list) {
    if (a.kind === 'claude' || seenTypes.size >= MAX_TYPES || !typeKeyOk(a.type)) continue;
    seenTypes.add(a.type);
  }
}

// ---------- catalog ----------
const inside = (root, p) => p === root || p.startsWith(root + path.sep);

function builtinSet() {
  const characters = BUILTIN_CHARACTERS.map(id => {
    let present = [];
    try { present = fs.readdirSync(path.join(BUILTIN_DIR, id)).filter(f => f.endsWith('.png')).map(f => f.slice(0, -4)); } catch { /* listed empty */ }
    const map = poseMap(present.filter(p => POSES.includes(p)));
    const urls = {};
    for (const p of POSES) urls[p] = `/assets/characters/${id}/${map[p]}.png`;
    return { id, valid: true, urls };
  });
  return { kind: 'characters', id: DEFAULT_SET, builtin: true, source: 'builtin', valid: true, license: 'CC0 (Kenney)', characters };
}
// The default set ships with the code: listed once, at load.
const BUILTIN_ENTRIES = [builtinSet()];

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

// The PNG files of one folder: { files, bytes, sub } (sub: the real sub-folders, by name), or null
// when the folder should be skipped this pass (outside the root, or a file still being copied).
// Only files named in `names` are checked and can be served; other names are listed as 'name'.
// clock: { now, trust }: a file changed in the last SETTLE_MS may still be copying, unless it is no
// newer than `trust` (a committed upload is complete when it is renamed in).
async function scanFiles(dir, names, rootReal, seen, clock, meta) {
  if (!inside(rootReal, await fs.promises.realpath(dir))) return null;
  const out = { files: [], bytes: 0, sub: [] };
  for (const d of await fs.promises.readdir(dir, { withFileTypes: true })) {
    if (d.name === UPLOAD_MARK) { if (meta) meta.source = 'upload'; continue; }
    if (d.name.startsWith('.')) continue; // staging and trash folders
    const file = path.join(dir, d.name);
    if (d.name === 'manifest.json') { if (meta) Object.assign(meta, await readManifest(file)); continue; }
    if (IGNORED_FILES.has(d.name.toLowerCase())) continue;
    const st = await fs.promises.lstat(file);
    if (st.isSymbolicLink()) continue; // links are never followed or served
    if (!inside(rootReal, await fs.promises.realpath(file))) continue;
    if (st.isDirectory()) { out.sub.push(d.name); continue; }
    if (!st.isFile()) continue;
    if (clock.now - st.mtimeMs < SETTLE_MS && st.mtimeMs > clock.trust) return null;
    const base = d.name.endsWith('.png') ? d.name.slice(0, -4) : null;
    const rec = { file: d.name, size: st.size, mtimeMs: st.mtimeMs, valid: true };
    if (base === null || !names.includes(base)) { rec.valid = false; rec.reason = 'name'; } else {
      seen.add(`${file}|${st.mtimeMs}|${st.size}`);
      const r = await checkPng(file, st);
      if (!r.ok) { rec.valid = false; rec.reason = r.reason; } else { rec.width = r.width; rec.height = r.height; }
    }
    out.files.push(rec);
    out.bytes += st.size;
  }
  out.files.sort((a, b) => a.file.localeCompare(b.file));
  out.sub.sort();
  return out;
}

// Validity and versioned URLs of a folder of slots. A PNG that fails the check spoils it; a file
// with a name outside the list (interact.png in a copied built-in character, say) is only flagged
// and never served.
function judge(entry, scan, prefix, requiredPoses) {
  entry.files = scan.files;
  entry.bytes = scan.bytes;
  entry.urls = {};
  const good = scan.files.filter(f => f.valid).map(f => f.file.slice(0, -4));
  if (entry.valid && scan.files.some(f => !f.valid && f.reason !== 'name')) { entry.valid = false; entry.reason = 'bad-file'; }
  if (entry.valid && requiredPoses && !REQUIRED_POSES.every(p => good.includes(p))) { entry.valid = false; entry.reason = 'missing-pose'; }
  if (entry.valid && !good.length) { entry.valid = false; entry.reason = 'empty'; }
  const version = f => { const r = scan.files.find(x => x.file === `${f}.png`); return `${r.mtimeMs}-${r.size}`; };
  const url = f => `${prefix}/${f}.png?v=${version(f)}`;
  if (requiredPoses && good.includes('idle')) {
    const map = poseMap(good);
    for (const p of POSES) entry.urls[p] = url(map[p]);
  } else {
    for (const f of good) entry.urls[f] = url(f);
  }
  return entry;
}

// One furniture or emote pack folder, or null to keep the previous entry this pass.
async function scanPack(kind, id, dir, rootReal, seen, clock) {
  const entry = { kind, id, builtin: false, source: 'folder', valid: true };
  if (!userPackNameOk(id)) { entry.valid = false; entry.reason = 'name'; }
  const scan = await scanFiles(dir, FILES_OF[kind], rootReal, seen, clock, entry);
  return scan && judge(entry, scan, `/user-assets/${kind}/${id}`, false);
}

// One character set: data/assets/characters/<set>/<character>/<pose>.png, an optional manifest.json
// (name, license) beside the character folders. Each character is judged like a pack; the set is
// valid with at least one valid character. null keeps the previous entry this pass.
async function scanSet(id, dir, rootReal, seen, clock) {
  const entry = { kind: 'characters', id, builtin: false, source: 'folder', valid: true, bytes: 0, characters: [] };
  if (!userPackNameOk(id)) { entry.valid = false; entry.reason = 'name'; }
  const top = await scanFiles(dir, [], rootReal, seen, clock, entry);
  if (!top) return null;
  entry.bytes = top.bytes; // stray files at the set level count, but are never served
  for (const name of top.sub) {
    const char = { id: name, valid: true };
    if (!charIdOk(name)) { char.valid = false; char.reason = 'name'; }
    const scan = await scanFiles(path.join(dir, name), POSES, rootReal, seen, clock, null);
    if (!scan) return null;
    judge(char, scan, `/user-assets/characters/${id}/${name}`, true);
    entry.bytes += char.bytes;
    entry.characters.push(char);
  }
  if (entry.valid && !entry.characters.some(c => c.valid)) { entry.valid = false; entry.reason = 'empty'; }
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
      const dir = path.join(kindDir, d.name);
      if (d.name.startsWith('.')) { await sweepStale(dir, d.name, now); continue; } // staging and trash folders
      try {
        const st = await fs.promises.lstat(dir);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        const clock = { now, trust: trusted.get(`${kind}/${d.name}`) || 0 };
        const entry = kind === 'characters' ? await scanSet(d.name, dir, rootReal, seen, clock) : await scanPack(kind, d.name, dir, rootReal, seen, clock);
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

// ---------- uploads ----------
// A set or pack is sent one PNG per request into data/assets/<kind>/.staging-<uploadId>/ (the
// catalog skips dot folders, so a half-sent set never shows), then committed: checked as a whole,
// quota-checked against the catalog it would make, and swapped in by rename under the write lock.
const UPLOAD_ID = /^[a-z0-9]{16}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const UPLOAD_BODY_MAX = 1024 * 1024; // one PNG of PNG_MAX_BYTES as base64, plus the JSON around it
const MAX_UPLOADS = 4;               // uploads open at once
const STALE_MS = 60 * 60 * 1000;     // staging and trash folders older than this are removed
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const UPLOAD_FILE = /^(?:([A-Za-z0-9][A-Za-z0-9-]{0,39})\/)?([a-z0-9-]{1,40})\.png$/;
// uploadId -> { kind, pack, at, bytes, sizes: Map(relative file -> size), chars: Map(lower -> name) }
const uploads = new Map();
// `${kind}/${id}` -> when it was committed: its files no newer than that are complete, not copying.
const trusted = new Map();

const PNG_REASON = {
  empty: 'AgentOffice.Appearance.Png.Empty', 'too-large': 'AgentOffice.Appearance.Png.TooLarge',
  'not-png': 'AgentOffice.Appearance.Png.NotPng', truncated: 'AgentOffice.Appearance.Png.Truncated',
  'bad-chunk': 'AgentOffice.Appearance.Png.BadChunk', 'bad-crc': 'AgentOffice.Appearance.Png.BadCrc',
  animated: 'AgentOffice.Appearance.Png.Animated', dimensions: 'AgentOffice.Appearance.Png.Dimensions',
  text: 'AgentOffice.Appearance.Png.Text', 'trailing-data': 'AgentOffice.Appearance.Png.TrailingData',
  'no-image': 'AgentOffice.Appearance.Png.NoImage',
};
const pngError = (file, reason) => labelError('AgentOffice.Appearance.Error.BadPng',
  { file, reason: msg(PNG_REASON[reason] || 'AgentOffice.Appearance.Png.NotPng') });

const quotaError = () => labelError('AgentOffice.Appearance.Error.Quota', { n: MAX_USER_PACKS, mb: MAX_ASSET_BYTES / (1024 * 1024) });
const stagingDir = (kind, uploadId) => path.join(assetsRoot, kind, `.staging-${uploadId}`);
const randomId = () => crypto.randomBytes(8).toString('hex');

// Explorer or an antivirus holding a file past renameRetry's tries: say what to do about it.
async function swapRename(from, to) {
  try { await renameRetry(from, to); } catch (e) {
    if (BUSY.has(e.code)) throw Object.assign(labelError('AgentOffice.Appearance.Error.Busy'), { code: e.code });
    throw e;
  }
}
async function removeQuiet(dir) {
  try { await fs.promises.rm(dir, { recursive: true, force: true }); } catch (e) {
    console.error(`appearance: could not remove ${path.basename(dir)} (removed on a later pass):`, e.message);
  }
}

// A .staging-* or .trash-* folder left behind (a closed tab, a crash, a held file) older than an
// hour, and not an upload still being sent, is removed by the scan.
async function sweepStale(dir, name, now) {
  const m = /^\.(staging|trash)-([a-z0-9]{1,32})$/.exec(name);
  if (!m) return;
  if (m[1] === 'staging' && uploads.has(m[2]) && now - uploads.get(m[2]).at < STALE_MS) return;
  try {
    const st = await fs.promises.lstat(dir);
    if (now - st.mtimeMs < STALE_MS) return;
  } catch { return; }
  await removeQuiet(dir);
}

function checkTarget(kind, pack) {
  if (!KINDS.includes(kind)) throw labelError('AgentOffice.Appearance.Error.BadKind');
  if (!userPackNameOk(pack)) throw labelError('AgentOffice.Appearance.Error.BadName');
}
function checkUploadId(uploadId) {
  if (typeof uploadId !== 'string' || !UPLOAD_ID.test(uploadId)) throw labelError('AgentOffice.Appearance.Error.UploadGone');
}
function pruneUploads(now) {
  for (const [id, up] of uploads) if (now - up.at >= STALE_MS) uploads.delete(id);
}

// { kind, pack, uploadId, file, data }: one PNG of an upload, as base64. file is
// '<character>/<pose>.png' for a character set, '<slot>.png' for a furniture or emote pack.
// The answer carries a warning when a character image is not 3:4 like the shipped 96x128 sprites.
async function uploadFile(body) {
  const { kind, pack, uploadId, file, data } = body;
  checkTarget(kind, pack);
  checkUploadId(uploadId);
  const m = typeof file === 'string' ? UPLOAD_FILE.exec(file) : null;
  const [, char, base] = m || [];
  const fileOk = m && FILES_OF[kind].includes(base) && (kind === 'characters' ? !!char && charIdOk(char) : char === undefined);
  if (!fileOk) throw labelError('AgentOffice.Appearance.Error.BadFile', { file: typeof file === 'string' ? file.slice(0, 100) : '?' });
  if (typeof data !== 'string' || data.length % 4 !== 0 || !BASE64.test(data)) throw pngError(file, 'not-png');
  if (data.length > Math.ceil(PNG_MAX_BYTES / 3) * 4) throw pngError(file, 'too-large');
  const buf = Buffer.from(data, 'base64');
  const png = validatePng(buf);
  if (!png.ok) throw pngError(file, png.reason);

  await withWriteLock(async () => {
    const now = Date.now();
    pruneUploads(now);
    const dir = stagingDir(kind, uploadId);
    let up = uploads.get(uploadId);
    if (up && (up.kind !== kind || up.pack !== pack)) throw labelError('AgentOffice.Appearance.Error.UploadGone');
    if (!up) {
      if (uploads.size >= MAX_UPLOADS) throw labelError('AgentOffice.Appearance.Error.TooManyUploads', { n: MAX_UPLOADS });
      await fs.promises.rm(dir, { recursive: true, force: true }); // left by a server restarted mid-upload
      await fs.promises.mkdir(dir);
      up = { kind, pack, at: now, bytes: 0, sizes: new Map(), chars: new Map() };
      uploads.set(uploadId, up);
    }
    // Two spellings of one character would be one folder on a case-blind disk.
    const known = char && up.chars.get(char.toLowerCase());
    if (known && known !== char) throw labelError('AgentOffice.Appearance.Error.CaseClash', { a: known, b: char });
    const rel = char ? `${char}/${base}.png` : `${base}.png`;
    const bytes = up.bytes - (up.sizes.get(rel) || 0) + buf.length;
    if (bytes > MAX_ASSET_BYTES) throw quotaError();
    if (char) {
      await fs.promises.mkdir(path.join(dir, char), { recursive: true });
      up.chars.set(char.toLowerCase(), char);
    }
    await fs.promises.writeFile(path.join(dir, ...rel.split('/')), buf);
    up.sizes.set(rel, buf.length);
    up.bytes = bytes;
    up.at = Date.now();
  });
  const out = { width: png.width, height: png.height };
  if (kind === 'characters' && png.width * 4 !== png.height * 3) {
    Object.assign(out, keyed('warning', msg('AgentOffice.Appearance.Upload.Ratio', { file, w: png.width, h: png.height })));
  }
  return { body: out };
}

// The folder at target, or null when there is none. Anything else in its place (a file, a link)
// is not ours to replace.
async function existingDir(target) {
  let st;
  try { st = await fs.promises.lstat(target); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (st.isSymbolicLink() || !st.isDirectory()) throw labelError('AgentOffice.Appearance.Error.BadName');
  return st;
}

// Copies into the staging folder what the existing set or pack has and this upload does not: the
// poses (or slots) not sent again, characters not sent at all, and its manifest.json.
async function carryOver(kind, target, staging, up) {
  const copyMissing = async (from, to, names) => {
    for (const d of await fs.promises.readdir(from, { withFileTypes: true })) {
      if (!d.isFile() || !d.name.endsWith('.png') || !names.includes(d.name.slice(0, -4))) continue;
      const dest = path.join(to, d.name);
      if (await fs.promises.access(dest).then(() => true, () => false)) continue;
      await fs.promises.mkdir(to, { recursive: true });
      await fs.promises.copyFile(path.join(from, d.name), dest);
    }
  };
  if (kind === 'characters') {
    for (const d of await fs.promises.readdir(target, { withFileTypes: true })) {
      if (!d.isDirectory() || !charIdOk(d.name)) continue;
      const name = up.chars.get(d.name.toLowerCase()) || d.name; // a character sent again keeps the new spelling
      await copyMissing(path.join(target, d.name), path.join(staging, name), POSES);
    }
  } else {
    await copyMissing(target, staging, FILES_OF[kind]);
  }
  const manifest = path.join(target, 'manifest.json');
  try {
    const st = await fs.promises.lstat(manifest);
    if (st.isFile() && st.size <= MANIFEST_MAX) await fs.promises.copyFile(manifest, path.join(staging, 'manifest.json'));
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// Why a staged set or pack cannot be committed, or null when every part of it is good. An upload
// is stricter than a dropped-in folder: every character must be complete, not just one.
function commitProblem(entry) {
  const firstBad = files => files.find(f => !f.valid);
  const fileError = (f, prefix) => (f.reason === 'name'
    ? labelError('AgentOffice.Appearance.Error.BadFile', { file: prefix + f.file }) : pngError(prefix + f.file, f.reason));
  if (entry.kind === 'characters') {
    if (!entry.characters.length) return labelError('AgentOffice.Appearance.Error.Empty');
    for (const c of entry.characters) {
      if (c.valid) continue;
      if (c.reason === 'name') return labelError('AgentOffice.Appearance.Error.BadFile', { file: c.id });
      const f = firstBad(c.files);
      if (f) return fileError(f, `${c.id}/`);
      return labelError('AgentOffice.Appearance.Error.MissingPose', { character: c.id, poses: REQUIRED_POSES.join(', ') });
    }
    return null;
  }
  if (entry.valid) return null;
  const f = entry.files && firstBad(entry.files);
  return f ? fileError(f, '') : labelError('AgentOffice.Appearance.Error.Empty');
}

// Whether the catalog with `entry` in place of the set or pack of the same kind and id keeps every
// pack valid now still valid, entry included (the same name-order admission as a scan).
function fitsQuota(entry) {
  const list = catalog.filter(e => !e.builtin && !(e.kind === entry.kind && e.id === entry.id) && (e.valid || e.reason === 'quota'))
    .map(e => ({ kind: e.kind, id: e.id, bytes: e.bytes, valid: e.valid, reason: e.reason, before: e.valid }));
  list.push({ kind: entry.kind, id: entry.id, bytes: entry.bytes, valid: true, before: true });
  applyQuota(list);
  return list.every(e => !e.before || e.valid);
}

// { kind, pack, uploadId, replace }: puts an upload in place. Without replace, what the existing
// set or pack has and the upload does not is kept. The old folder is swapped out by rename and
// put back if the new one cannot be renamed in; the staging folder is removed on any failure.
async function commitUpload(body) {
  const { kind, pack, uploadId } = body;
  const replace = body.replace === true;
  checkTarget(kind, pack);
  checkUploadId(uploadId);
  return withWriteLock(async () => {
    const up = uploads.get(uploadId);
    if (!up || up.kind !== kind || up.pack !== pack) throw labelError('AgentOffice.Appearance.Error.UploadGone');
    uploads.delete(uploadId);
    const staging = stagingDir(kind, uploadId);
    const target = path.join(assetsRoot, kind, pack);
    try {
      const old = await existingDir(target);
      if (old && !replace) await carryOver(kind, target, staging, up);
      await fs.promises.writeFile(path.join(staging, UPLOAD_MARK), '');
      const rootReal = await fs.promises.realpath(assetsRoot);
      const clock = { now: Date.now(), trust: Infinity }; // staged files are complete
      const entry = kind === 'characters' ? await scanSet(pack, staging, rootReal, new Set(), clock)
        : await scanPack(kind, pack, staging, rootReal, new Set(), clock);
      const problem = entry ? commitProblem(entry) : labelError('AgentOffice.Appearance.Error.Empty');
      if (problem) throw problem;
      await rescan(); // the quota is checked against the folders as they are now
      if (!fitsQuota(entry)) throw quotaError();
      if (!old) {
        await swapRename(staging, target);
      } else {
        const trash = path.join(assetsRoot, kind, `.trash-${uploadId}`);
        await swapRename(target, trash);
        try {
          await swapRename(staging, target);
        } catch (e) {
          try { await renameRetry(trash, target); } catch (re) {
            console.error(`appearance: could not put ${kind}/${pack} back from ${path.basename(trash)}:`, re.message);
          }
          throw e;
        }
        await removeQuiet(trash);
      }
    } catch (e) {
      await removeQuiet(staging);
      throw e;
    }
    trusted.set(`${kind}/${pack}`, Date.now());
    await rescan();
    rev++;
    return { body: { rev } };
  });
}

// { kind, pack }: removes a user set or pack, a broken or over-quota one too (anything the catalog
// lists that is not built in). The set in use or the theme's pack falls back to the default.
async function deletePack(body) {
  const { kind, pack } = body;
  if (!KINDS.includes(kind)) throw labelError('AgentOffice.Appearance.Error.BadKind');
  if (typeof pack !== 'string') throw labelError('AgentOffice.Appearance.Error.NotFound');
  return withWriteLock(async () => {
    // Catalog ids are folder names read from disk: never '.', '..' or a path.
    const entry = catalog.find(e => !e.builtin && e.kind === kind && e.id === pack);
    if (!entry || pack.startsWith('.')) throw labelError('AgentOffice.Appearance.Error.NotFound');
    const dir = path.join(assetsRoot, kind, pack);
    if (path.dirname(dir) !== path.join(assetsRoot, kind)) throw labelError('AgentOffice.Appearance.Error.NotFound');
    let st = null;
    try { st = await existingDir(dir); } catch { /* a link or a file: not a pack folder */ }
    if (!st) throw labelError('AgentOffice.Appearance.Error.NotFound');
    const trash = path.join(assetsRoot, kind, `.trash-${randomId()}`);
    await swapRename(dir, trash);
    await removeQuiet(trash);
    trusted.delete(`${kind}/${pack}`);
    const inUse = kind === 'characters' ? config.characterSet === pack : config.theme[kind] === pack;
    if (inUse) {
      const next = JSON.parse(JSON.stringify(config));
      if (kind === 'characters') next.characterSet = DEFAULT_SET;
      else next.theme[kind] = null;
      await writeConfig(sanitizeAppearance(next, { strict: true }));
    }
    await rescan();
    rev++;
    return { body: { rev } };
  });
}

// ---------- serving ----------
const PACK_PATH = /^\/user-assets\/(furniture|emotes)\/([a-z0-9][a-z0-9-]{0,39})\/([a-z0-9-]{1,40})\.png$/;
const CHAR_PATH = /^\/user-assets\/characters\/([a-z0-9][a-z0-9-]{0,39})\/([A-Za-z0-9][A-Za-z0-9-]{0,39})\/([a-z0-9-]{1,40})\.png$/;

// The checked file record and the path parts a /user-assets/ URL names, or null. Lookups are
// exact-case against the catalog, so another spelling of a name on a case-blind disk is not served.
function assetOf(pathname) {
  const c = CHAR_PATH.exec(pathname);
  if (c) {
    const [, set, char, base] = c;
    const entry = userPackNameOk(set) && catalog.find(e => !e.builtin && e.kind === 'characters' && e.id === set);
    const ch = entry && entry.valid && charIdOk(char) && entry.characters.find(x => x.id === char);
    const rec = ch && ch.valid && ch.files.find(f => f.file === `${base}.png`);
    return rec && rec.valid ? { rec, rel: ['characters', set, char, `${base}.png`] } : null;
  }
  const m = PACK_PATH.exec(pathname);
  if (!m) return null;
  const [, kind, id, base] = m;
  const entry = userPackNameOk(id) && catalog.find(e => !e.builtin && e.kind === kind && e.id === id);
  const rec = entry && entry.valid && entry.files.find(f => f.file === `${base}.png`);
  return rec && rec.valid ? { rec, rel: [kind, id, `${base}.png`] } : null;
}

function rawJson(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// Only files the last scan checked and found valid, still with the same size and mtime (so an
// unchecked or oversized file is never read). The URL carries ?v=<mtime>-<size>, so the file can
// be cached for good.
async function serveAsset(req, res, pathname) {
  const hit = assetOf(pathname);
  if (!hit) return rawJson(res, 404, { error: 'not found' });
  const { rec } = hit;
  const file = path.resolve(assetsRoot, ...hit.rel);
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
    uploads.clear();
    trusted.clear();
    for (const k of KINDS) fs.mkdirSync(path.join(assetsRoot, k), { recursive: true });
    loadConfig();
    rescan();
    if (scanTimer) clearInterval(scanTimer);
    // Under the write lock, so a pass never sees a set halfway through a commit's swap.
    scanTimer = setInterval(() => withWriteLock(rescan), SCAN_MS);
    scanTimer.unref();
  },

  gets: {
    '/appearance/packs': async () => ({ rev, packs: catalog }),
    '/appearance/config': async () => ({ rev, config, types: [...seenTypes].sort() }),
  },

  actions: {
    '/appearance/character': setCharacter,
    '/appearance/pool': setPool,
    '/appearance/character-set': setCharacterSet,
    '/appearance/characters/reset': resetCharacters,
    '/appearance/theme': setTheme,
    '/appearance/rooms': setRooms,
    '/appearance/assets/upload': uploadFile,
    '/appearance/assets/commit': commitUpload,
    '/appearance/assets/delete': deletePack,
  },

  // One base64 PNG per upload request; every other action keeps the 64 KB page limit.
  actionLimits: { '/appearance/assets/upload': UPLOAD_BODY_MAX },

  // Only /user-assets/: handleRaw has no token check, so nothing else of this module goes through it.
  handleRaw(req, res, pathname) {
    if (!pathname.startsWith('/user-assets/')) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') { rawJson(res, 405, { error: 'method not allowed' }); return true; }
    serveAsset(req, res, pathname).catch(() => rawJson(res, 404, { error: 'not found' }));
    return true;
  },

  // Memory only, never the disk: this runs on every broadcast. The catalog, byType and bySession
  // stay out (GET /state needs no token). characterSet is the set shown (the configured one, or
  // "default" while that one is missing); assign is the character of that set the server chose for
  // each agent present, scheduler the one of the intake-scheduler.
  snapshot() {
    try {
      const list = ctx && typeof ctx.list === 'function' ? ctx.list() : [];
      if (shownOf !== catalog || shownCfg !== config) { shown = activeSet(config, catalog); shownOf = catalog; shownCfg = config; }
      const assign = Object.create(null); // agent ids come from hook payloads
      for (const a of list) assign[a.id] = resolveCharacter(a, config, shown.chars);
      noteTypes(list);
      return { appearance: { rev, rooms: config.rooms, theme: config.theme, characterSet: shown.id,
        scheduler: schedulerCharacter(config, shown.chars), assign } };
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
  updateConfig,
  resolveCharacter,
  activeSet,
  schedulerCharacter,
  providerOf,
  roomName,
  roomHue,
  hueOf,
  rescan,
  withWriteLock,
  renameRetry,
  sanitizeAppearance,
  validatePng,
  poseMap,
  userPackNameOk,
  charIdOk,
  defaults,
  DEFAULT_SET, PROVIDERS, KINDS, POSES, REQUIRED_POSES, FURNITURE_SLOTS, EMOTE_NAMES, ROOM_KEYS, BUILTIN_CHARACTERS,
  PRESETS, FLOORS, THEME_VARS,
};
