'use strict';
// Appearance module: config sanitizing and safe saves, the PNG check, the asset catalog (dropped-in
// packs, quota, links out of data/assets), the /user-assets route and the small snapshot. The last
// test runs a real server on the test port and drops a pack into its data folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');
const appearance = require('../lib/appearance');
const { sessionKey, parseSessionKey, isSessionKey } = require('../lib/session-key');

const ROOT = path.join(__dirname, '..');
const BUILTIN = path.join(ROOT, 'public', 'assets', 'characters');
const tmpRoots = [];
const mkTmp = prefix => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpRoots.push(d); return d; };
test.after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

// ---------- PNG builders ----------
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data = Buffer.alloc(0)) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng({ w = 32, h = 32, before = [], trailing = null } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(Math.min(h, 64) * (1 + Math.min(w, 64) * 4)); // image data is not decoded by the check
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...before,
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND')];
  if (trailing) parts.push(trailing);
  return Buffer.concat(parts);
}

const OLD = (Date.now() - 60000) / 1000;
function writeOld(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  fs.utimesSync(file, OLD, OLD); // older than the settle window, as if copied a while ago
}
function writePack(dir, files = ['idle', 'back', 'think', 'talk'], data = makePng()) {
  for (const f of files) writeOld(path.join(dir, `${f}.png`), data);
}

function initModule(dataDir) {
  const ctx = { DATA_DIR: dataDir, broadcast() {} };
  appearance.init(ctx);
  return ctx;
}

// A fake response that resolves once the route has answered.
function callRoute(pathname, method = 'GET') {
  return new Promise(resolve => {
    const res = {
      headersSent: false, writableEnded: false, status: 0, headers: {}, body: null,
      writeHead(code, headers) { this.status = code; this.headers = headers || {}; this.headersSent = true; },
      end(body) { this.body = body; this.writableEnded = true; resolve(this); },
    };
    const handled = appearance.handleRaw({ method }, res, pathname);
    if (!handled) resolve(null);
  });
}

// ---------- session keys ----------
test('session keys: local Claude keeps the short form, other sessions name provider and machine', () => {
  assert.strictEqual(sessionKey({ sessionId: 'abc' }), 'claude:abc');
  assert.strictEqual(sessionKey({ provider: 'gemini', machine: 'laptop', sessionId: 'abc' }), 'gemini@laptop:abc');
  assert.strictEqual(sessionKey({ provider: 'claude', machine: 'laptop', sessionId: 'abc' }), 'claude@laptop:abc');
  assert.deepStrictEqual(parseSessionKey('gemini@laptop:abc'), { provider: 'gemini', machine: 'laptop', sessionId: 'abc' });
  for (const ok of ['claude:abc', 'gemini@laptop:abc', 'agy@local:x-1']) assert.ok(isSessionKey(ok), ok);
  for (const bad of ['abc', 'claude@local:abc', 'foo@laptop:abc', 'gemini@Laptop:abc', 'gemini@laptop:a b', 'claude:', '__proto__']) {
    assert.ok(!isSessionKey(bad), bad);
  }
  assert.throws(() => sessionKey({ provider: 'nope', sessionId: 'a' }));
});

// ---------- sanitizeAppearance ----------
test('sanitize: no input gives the default look', () => {
  const d = appearance.sanitizeAppearance(undefined);
  assert.deepStrictEqual(d.characters.coordinatorPool, ['malePerson', 'femalePerson']);
  assert.strictEqual(d.characters.byProvider.gemini, 'robot');
  assert.deepStrictEqual(Object.keys(d.rooms), appearance.ROOM_KEYS);
  assert.deepStrictEqual({ ...d.rooms.hall }, { name: null, color: null });
  assert.strictEqual(d.theme.preset, 'default');
});

test('sanitize: bad items are dropped one by one, good ones kept', () => {
  const raw = JSON.parse(`{
    "characters": {
      "coordinatorPool": ["malePerson", "con", "maleperson", "my-pack", "Bad Name"],
      "byProvider": {"gemini": "zombie", "martian": "robot", "agy": "nul"},
      "byType": {"tester": "zombie", "__proto__": "robot", "constructor": "robot", "bad key!": "robot"},
      "bySession": {"claude:abc": "my-pack", "gemini@laptop:abc": "robot", "abc": "robot", "claude@local:x": "robot"}
    },
    "rooms": {"hall": {"name": "  Sảnh  ", "color": "#AABBCC"}, "dept0": {"name": "", "color": "red"},
              "dept1": {"name": "x\\u0007y"}, "dept9": {"name": "nope"}},
    "theme": {"preset": "night", "floor": "lava", "vars": {"--bg": "#000000", "--evil": "#111111", "--line": "url(x)"},
              "furniture": "my-furniture", "emotes": "aux"}
  }`);
  const c = appearance.sanitizeAppearance(raw);
  assert.deepStrictEqual(c.characters.coordinatorPool, ['malePerson', 'maleperson', 'my-pack'], 'unknown-but-well-formed characters are kept');
  assert.deepStrictEqual({ ...c.characters.byProvider }, { gemini: 'zombie' });
  assert.deepStrictEqual({ ...c.characters.byType }, { tester: 'zombie' });
  assert.strictEqual(Object.getPrototypeOf(c.characters.byType), null);
  assert.deepStrictEqual({ ...c.characters.bySession }, { 'claude:abc': 'my-pack', 'gemini@laptop:abc': 'robot' });
  assert.deepStrictEqual({ ...c.rooms.hall }, { name: 'Sảnh', color: '#aabbcc' });
  assert.deepStrictEqual({ ...c.rooms.dept0 }, { name: null, color: null });
  assert.strictEqual(c.rooms.dept1.name, null);
  assert.ok(!Object.hasOwn(c.rooms, 'dept9'));
  assert.strictEqual(c.theme.preset, 'night');
  assert.strictEqual(c.theme.floor, 'plain');
  assert.deepStrictEqual({ ...c.theme.vars }, { '--bg': '#000000' });
  assert.strictEqual(c.theme.furniture, 'my-furniture');
  assert.strictEqual(c.theme.emotes, null);
});

test('sanitize: set and pack names reject Windows devices, upper case and the built-in set name', () => {
  for (const bad of ['con', 'nul', 'com1', 'lpt9', 'aux', 'default', 'ROBOT', 'Foo', '-x', 'a_b', '']) {
    assert.ok(!appearance.userPackNameOk(bad), bad);
  }
  for (const ok of ['my-pack', 'p1', 'console', 'auxiliary', 'maleperson', 'giangho']) assert.ok(appearance.userPackNameOk(ok), ok);
  for (const ok of ['malePerson', 'hero', 'Kiem-Khach2']) assert.ok(appearance.charIdOk(ok), ok);
  for (const bad of ['con', 'Aux', '-x', 'a_b', 'a b', '', '__proto__', 'x'.repeat(41)]) assert.ok(!appearance.charIdOk(bad), bad);
  assert.strictEqual(appearance.sanitizeAppearance({ characterSet: 'giangho' }).characterSet, 'giangho');
  assert.strictEqual(appearance.sanitizeAppearance({ characterSet: '../x' }).characterSet, 'default');
  assert.throws(() => appearance.sanitizeAppearance({ characterSet: 'Bad' }, { strict: true }), /characterSet/);
});

test('sanitize: map size limits, and strict mode throws on the first bad item', () => {
  const byType = {};
  for (let i = 0; i < 250; i++) byType[`t${i}`] = 'robot';
  const c = appearance.sanitizeAppearance({ characters: { byType } });
  assert.strictEqual(Object.keys(c.characters.byType).length, 200);
  assert.throws(() => appearance.sanitizeAppearance({ characters: { byType } }, { strict: true }), /byType size/);
  assert.throws(() => appearance.sanitizeAppearance({ rooms: { hall: { color: 'blue' } } }, { strict: true }), /room color/);
  assert.throws(() => appearance.sanitizeAppearance({ characters: { bySession: { 'x:y': 'robot' } } }, { strict: true }), /bySession key/);
  assert.throws(() => appearance.sanitizeAppearance(JSON.parse('{"characters":{"byType":{"__proto__":"robot"}}}'), { strict: true }), /byType key/);
  assert.doesNotThrow(() => appearance.sanitizeAppearance({ characters: { bySession: { 'claude:abc': 'robot', 'gemini@laptop:abc': 'zombie' } } }, { strict: true }));
});

// ---------- validatePng ----------
test('validatePng accepts every shipped sprite and emote', () => {
  const dirs = [...appearance.BUILTIN_CHARACTERS.map(c => path.join(BUILTIN, c)), path.join(ROOT, 'public', 'assets', 'emotes')];
  let n = 0;
  for (const dir of dirs) {
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.png'))) {
      const r = appearance.validatePng(fs.readFileSync(path.join(dir, f)));
      assert.ok(r.ok, `${dir}/${f}: ${r.reason}`);
      n++;
    }
  }
  assert.ok(n > 80);
});

test('validatePng rejects fakes, oversized images, trailing data, APNG and bad CRCs', () => {
  const v = b => appearance.validatePng(b);
  assert.strictEqual(v(Buffer.alloc(0)).reason, 'empty');
  assert.strictEqual(v(Buffer.from('<svg onload=alert(1)>')).reason, 'not-png');
  assert.strictEqual(v(makePng({ w: 600, h: 600 })).reason, 'dimensions');
  assert.strictEqual(v(makePng({ w: 8, h: 8 })).reason, 'dimensions');
  assert.strictEqual(v(makePng({ trailing: Buffer.from('<html>') })).reason, 'trailing-data');
  assert.strictEqual(v(makePng({ before: [chunk('acTL', Buffer.alloc(8))] })).reason, 'animated');
  assert.strictEqual(v(makePng({ before: [chunk('eXIf', Buffer.alloc(4))] })).reason, 'bad-chunk');
  assert.strictEqual(v(makePng({ before: [chunk('tEXt', Buffer.alloc(5000))] })).reason, 'text');
  const broken = makePng(); broken[broken.length - 20] ^= 0xff;
  assert.strictEqual(v(broken).reason, 'bad-crc');
  assert.strictEqual(v(makePng().subarray(0, 40)).reason, 'truncated');
  assert.strictEqual(v(Buffer.alloc(600 * 1024)).reason, 'too-large');
  assert.deepStrictEqual(v(makePng({ w: 96, h: 128 })), { ok: true, width: 96, height: 128 });
});

test('missing poses map to stand-ins', () => {
  const m = appearance.poseMap(['idle', 'back', 'think', 'talk']);
  assert.strictEqual(m.cheer0, 'idle');
  assert.strictEqual(m.walk3, 'idle');
  const w = appearance.poseMap(['idle', 'back', 'think', 'talk', 'walk0', 'cheer1']);
  assert.strictEqual(w.walk5, 'walk0');
  assert.strictEqual(w.cheer1, 'cheer1');
  assert.strictEqual(w.cheer0, 'idle');
});

// ---------- config file ----------
test('config file: missing gives defaults; a broken file is moved aside; saves keep a .bak', async () => {
  const data = mkTmp('office-app-cfg-');
  initModule(data);
  assert.strictEqual(appearance.getConfig().theme.preset, 'default');

  const file = path.join(data, 'appearance.json');
  fs.writeFileSync(file, '{"rooms": {"hall": ');
  initModule(data);
  const aside = fs.readdirSync(data).filter(f => f.startsWith('appearance.json.corrupt-'));
  assert.strictEqual(aside.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(data, aside[0]), 'utf8'), '{"rooms": {"hall": ');
  assert.ok(!fs.existsSync(file));

  const rev0 = appearance.getRev();
  await appearance.saveConfig({ rooms: { hall: { name: 'Sảnh A' } } });
  assert.ok(appearance.getRev() > rev0);
  assert.ok(!fs.existsSync(`${file}.bak`), 'nothing to back up before the first save');
  const first = fs.readFileSync(file, 'utf8');
  await appearance.saveConfig({ rooms: { hall: { name: 'Sảnh B', color: 'nope' }, dept0: { name: 'Kho' } } });
  assert.strictEqual(fs.readFileSync(`${file}.bak`, 'utf8'), first);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(saved.rooms.hall.name, 'Sảnh B');
  assert.strictEqual(saved.rooms.hall.color, null);
  assert.strictEqual(fs.readFileSync(path.join(data, aside[0]), 'utf8'), '{"rooms": {"hall": ', 'broken file not overwritten');

  // Reload: per-item drop, not the whole file.
  fs.writeFileSync(file, JSON.stringify({ rooms: { dept1: { name: 'Lab', color: '#123456' }, dept2: { color: 'x' } }, characters: { bySession: { 'claude:s1': 'later-pack' } } }));
  initModule(data);
  const c = appearance.getConfig();
  assert.deepStrictEqual({ ...c.rooms.dept1 }, { name: 'Lab', color: '#123456' });
  assert.strictEqual(c.rooms.dept2.color, null);
  assert.strictEqual(c.characters.bySession['claude:s1'], 'later-pack', 'a pack not scanned yet stays assigned');
});

test('saves run one at a time through the write lock', async () => {
  const data = mkTmp('office-app-lock-');
  initModule(data);
  const order = [];
  await Promise.all([
    appearance.withWriteLock(async () => { order.push('a1'); await new Promise(r => setTimeout(r, 30)); order.push('a2'); }),
    appearance.withWriteLock(async () => { order.push('b1'); throw new Error('boom'); }).catch(() => order.push('b-failed')),
    appearance.saveConfig({ rooms: { dept3: { name: 'C' } } }).then(() => order.push('save')),
  ]);
  assert.deepStrictEqual(order, ['a1', 'a2', 'b1', 'b-failed', 'save']);
  assert.strictEqual(appearance.getConfig().rooms.dept3.name, 'C');
});

// ---------- catalog and route ----------
test('catalog: dropped-in character sets are checked like uploads; bad characters are listed but never served', async () => {
  const data = mkTmp('office-app-cat-');
  const chars = path.join(data, 'assets', 'characters');
  const at = (set, char = 'hero') => path.join(chars, set, char);
  initModule(data);
  writePack(at('good-pack'), ['idle', 'back', 'think', 'talk', 'walk0']);
  writePack(at('good-pack', 'Sidekick'));
  writePack(at('good-pack', 'broken'));
  writeOld(path.join(at('good-pack', 'broken'), 'talk.png'), Buffer.from('not a png at all'));
  writePack(at('good-pack', 'con'));
  writeOld(path.join(chars, 'good-pack', 'manifest.json'), JSON.stringify({ name: 'Tốt', license: 'CC0' }));
  writeOld(path.join(chars, 'good-pack', 'stray.png'), makePng()); // set level: never served
  writePack(at('fake-pack'));
  writeOld(path.join(at('fake-pack'), 'talk.png'), Buffer.from('not a png at all'));
  writePack(at('big-pack'));
  writeOld(path.join(at('big-pack'), 'idle.png'), makePng({ w: 600, h: 600 }));
  writePack(at('tail-pack'));
  writeOld(path.join(at('tail-pack'), 'idle.png'), makePng({ trailing: Buffer.from('junk') }));
  writePack(at('zero-pack'));
  writeOld(path.join(at('zero-pack'), 'back.png'), Buffer.alloc(0));
  writePack(at('short-pack'), ['idle', 'back', 'think']);
  writePack(path.join(chars, 'flat-pack')); // the old one-character layout: no character folder
  writePack(at('default'));
  writePack(at('.staging-abc'));
  writePack(at('fresh-pack'));
  fs.writeFileSync(path.join(at('fresh-pack'), 'idle.png'), makePng()); // still being copied
  writePack(path.join(data, 'assets', 'emotes', 'my-emotes'), ['idea', 'star']);

  await appearance.rescan();
  const byId = new Map(appearance.getCatalog().filter(e => !e.builtin).map(e => [`${e.kind}/${e.id}`, e]));
  const good = byId.get('characters/good-pack');
  assert.strictEqual(good.valid, true);
  assert.strictEqual(good.name, 'Tốt');
  const char = id => good.characters.find(c => c.id === id);
  assert.deepStrictEqual(good.characters.map(c => [c.id, c.valid, c.reason]).sort(),
    [['Sidekick', true, undefined], ['broken', false, 'bad-file'], ['con', false, 'name'], ['hero', true, undefined]]);
  assert.match(char('hero').urls.idle, /^\/user-assets\/characters\/good-pack\/hero\/idle\.png\?v=\d+(\.\d+)?-\d+$/);
  assert.match(char('hero').urls.walk4, /\/walk0\.png\?v=/);
  assert.match(char('hero').urls.cheer0, /\/idle\.png\?v=/);
  assert.strictEqual(char('broken').files.find(f => f.file === 'talk.png').reason, 'not-png');
  for (const [id, charReason] of [['fake-pack', 'bad-file'], ['big-pack', 'bad-file'], ['tail-pack', 'bad-file'],
    ['zero-pack', 'bad-file'], ['short-pack', 'missing-pose']]) {
    const e = byId.get(`characters/${id}`);
    assert.ok(e, id);
    assert.strictEqual(e.valid, false, id);
    assert.strictEqual(e.reason, 'empty', id);
    assert.strictEqual(e.characters[0].reason, charReason, id);
  }
  assert.strictEqual(byId.get('characters/big-pack').characters[0].files.find(f => f.file === 'idle.png').reason, 'dimensions');
  assert.strictEqual(byId.get('characters/zero-pack').characters[0].files.find(f => f.file === 'back.png').reason, 'empty');
  assert.strictEqual(byId.get('characters/flat-pack').reason, 'empty', 'PNGs straight in the set folder are no character');
  assert.strictEqual(byId.get('characters/default').reason, 'name', 'the built-in set name is taken');
  assert.ok(!byId.has('characters/.staging-abc'));
  assert.ok(!byId.has('characters/fresh-pack'), 'a set still being copied waits for the next pass');
  assert.strictEqual(byId.get('emotes/my-emotes').valid, true);
  const builtin = appearance.getCatalog().find(e => e.builtin);
  assert.strictEqual(builtin.id, 'default');
  assert.ok(builtin.characters.some(c => c.id === 'robot' && c.urls.idle === '/assets/characters/robot/idle.png'));

  const ok = await callRoute(char('hero').urls.idle.split('?')[0]);
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.headers['Content-Type'], 'image/png');
  assert.strictEqual(ok.headers['Cache-Control'], 'public, max-age=31536000, immutable');
  assert.ok(!('ETag' in ok.headers));
  assert.strictEqual((await callRoute('/user-assets/characters/good-pack/Sidekick/idle.png')).status, 200);
  assert.strictEqual((await callRoute('/user-assets/emotes/my-emotes/idea.png')).status, 200);
  for (const p of ['/user-assets/characters/fake-pack/hero/idle.png', '/user-assets/characters/big-pack/hero/back.png',
    '/user-assets/characters/good-pack/broken/idle.png', '/user-assets/characters/good-pack/con/idle.png',
    '/user-assets/characters/good-pack/idle.png', '/user-assets/characters/good-pack/stray.png',
    '/user-assets/characters/good-pack/HERO/idle.png', '/user-assets/characters/good-pack/sidekick/idle.png',
    '/user-assets/characters/default/hero/idle.png', '/user-assets/characters/default/robot/idle.png',
    '/user-assets/characters/good-pack/hero/IDLE.png', '/user-assets/characters/good-pack/hero/idle.svg',
    '/user-assets/characters/good-pack/../good-pack/hero/idle.png', '/user-assets/characters/%2e%2e/good-pack/hero/idle.png',
    '/user-assets/characters/good-pack/hero/%2e%2e%2fidle.png', '/user-assets/characters/fresh-pack/hero/idle.png',
    '/user-assets/characters/flat-pack/idle.png', '/user-assets/emotes/my-emotes/hero/idea.png',
    '/user-assets/sounds/good-pack/hero/idle.png', '/user-assets/characters/good-pack/manifest.json']) {
    const r = await callRoute(p);
    assert.strictEqual(r.status, 404, p);
  }
  assert.strictEqual((await callRoute('/user-assets/characters/good-pack/hero/idle.png', 'POST')).status, 405);
  assert.strictEqual(await callRoute('/state'), null, 'other paths are left to the server');

  // A file changed after the scan is not served until the next pass has checked it.
  writeOld(path.join(at('good-pack'), 'back.png'), makePng({ w: 64, h: 64 }));
  assert.strictEqual((await callRoute('/user-assets/characters/good-pack/hero/back.png')).status, 404);
  const rev = appearance.getRev();
  await appearance.rescan();
  assert.ok(appearance.getRev() > rev, 'a changed catalog bumps rev');
  assert.strictEqual((await callRoute('/user-assets/characters/good-pack/hero/back.png')).status, 200);
});

test('catalog: links and junctions out of data/assets are skipped', async () => {
  const data = mkTmp('office-app-link-');
  const outside = mkTmp('office-app-outside-');
  writePack(path.join(outside, 'loot', 'hero'));
  initModule(data);
  const chars = path.join(data, 'assets', 'characters');
  fs.symlinkSync(path.join(outside, 'loot'), path.join(chars, 'evil-link'), 'junction');
  writePack(path.join(chars, 'mixed-pack', 'hero'));
  fs.symlinkSync(path.join(outside, 'loot', 'hero'), path.join(chars, 'mixed-pack', 'evil-char'), 'junction');
  let fileLink = true;
  try { fs.symlinkSync(path.join(outside, 'loot', 'hero', 'idle.png'), path.join(chars, 'mixed-pack', 'hero', 'walk0.png'), 'file'); } catch { fileLink = false; } // needs Developer Mode on Windows
  await appearance.rescan();
  const ids = appearance.getCatalog().filter(e => !e.builtin).map(e => e.id);
  assert.ok(!ids.includes('evil-link'));
  const mixed = appearance.getCatalog().find(e => e.id === 'mixed-pack');
  assert.strictEqual(mixed.valid, true);
  assert.deepStrictEqual(mixed.characters.map(c => c.id), ['hero'], 'a linked character folder is not listed');
  assert.ok(!mixed.characters[0].files.some(f => f.file === 'walk0.png'), `file link listed (link created: ${fileLink})`);
  assert.strictEqual((await callRoute('/user-assets/characters/evil-link/hero/idle.png')).status, 404);
  assert.strictEqual((await callRoute('/user-assets/characters/mixed-pack/evil-char/idle.png')).status, 404);
  assert.strictEqual((await callRoute('/user-assets/characters/mixed-pack/hero/walk0.png')).status, 404);
});

test('catalog: sets past the 50-set quota are marked quota, in name order', async () => {
  const data = mkTmp('office-app-quota-');
  initModule(data);
  const png = makePng();
  for (let i = 0; i < 51; i++) {
    const set = path.join(data, 'assets', 'characters', `q-${String(i).padStart(2, '0')}`);
    writePack(path.join(set, 'a'), undefined, png);
    writePack(path.join(set, 'b'), undefined, png); // two characters, still one set
  }
  await appearance.rescan();
  const user = appearance.getCatalog().filter(e => !e.builtin);
  assert.strictEqual(user.filter(e => e.valid).length, 50);
  const over = user.filter(e => !e.valid);
  assert.deepStrictEqual(over.map(e => [e.id, e.reason]), [['q-50', 'quota']]);
  assert.strictEqual((await callRoute('/user-assets/characters/q-50/a/idle.png')).status, 404);
  fs.rmSync(path.join(data, 'assets', 'characters', 'q-00'), { recursive: true });
  await appearance.rescan();
  assert.strictEqual(appearance.getCatalog().find(e => e.id === 'q-50').valid, true, 'room again after a delete');
});

// ---------- snapshot ----------
test('snapshot reads memory only and carries no catalog, byType or bySession', async () => {
  const data = mkTmp('office-app-snap-');
  fs.writeFileSync(path.join(data, 'appearance.json'), JSON.stringify({ characters: { byType: { tester: 'zombie' }, bySession: { 'claude:a': 'robot' } } }));
  initModule(data);
  await appearance.rescan();
  let calls = 0;
  const restore = [];
  for (const target of [fs, fs.promises]) {
    for (const k of Object.keys(target)) {
      if (typeof target[k] !== 'function' || /^[A-Z]/.test(k)) continue;
      const orig = target[k];
      target[k] = function (...a) { calls++; return orig.apply(this, a); };
      restore.push(() => { target[k] = orig; });
    }
  }
  let snap;
  try { snap = appearance.snapshot(); } finally { for (const r of restore) r(); }
  assert.strictEqual(calls, 0);
  assert.deepStrictEqual(Object.keys(snap), ['appearance']);
  assert.deepStrictEqual(Object.keys(snap.appearance).sort(), ['assign', 'characterSet', 'rev', 'rooms', 'scheduler', 'theme']);
  const json = JSON.stringify(snap);
  assert.ok(!json.includes('bySession') && !json.includes('byType') && !json.includes('tester') && !json.includes('packs'));
  assert.ok(json.length < 2000);
});

// ---------- real server ----------
const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394; // parallel worktrees each set their own

function request(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method: 'GET', path: pathname, headers: { Host: `127.0.0.1:${PORT}`, ...headers } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, buf, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('server: a pack copied into data/assets shows up within 10 s and is served immutable', { timeout: 40000 }, async () => {
  const tmp = mkTmp('office-app-srv-');
  const env = { ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
    CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'), CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'), CLAUDE_OFFICE_ROOTS: tmp };
  const child = await new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(c); });
    c.stderr.on('data', d => { out += d; });
    c.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
  try {
    const token = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const auth = { 'x-office-token': token };
    assert.strictEqual((await request('/appearance/packs')).status, 403, 'the catalog needs the page token');
    assert.strictEqual((await request('/appearance/config')).status, 403);
    const state = (await request('/state')).json;
    assert.ok(state.appearance && state.appearance.rooms.hall, 'snapshot has the appearance key');
    assert.ok(!('bySession' in state.appearance));

    // Copy the whole shipped cast as a user set, as Explorer would (file times kept).
    const dest = path.join(tmp, 'data', 'assets', 'characters', 'test-pack');
    fs.cpSync(BUILTIN, dest, { recursive: true, preserveTimestamps: true });
    for (const d of fs.readdirSync(dest, { withFileTypes: true })) {
      const p = path.join(dest, d.name);
      if (d.isDirectory()) for (const f of fs.readdirSync(p)) fs.utimesSync(path.join(p, f), OLD, OLD);
      fs.utimesSync(p, OLD, OLD);
    }
    const start = Date.now();
    let pack = null;
    while (!pack && Date.now() - start < 12000) {
      const r = await request('/appearance/packs', auth);
      assert.strictEqual(r.status, 200);
      pack = r.json.packs.find(p => p.id === 'test-pack' && p.valid);
      if (!pack) await new Promise(r2 => setTimeout(r2, 500));
    }
    assert.ok(pack, 'test-pack listed as valid within the scan interval');
    assert.deepStrictEqual(pack.characters.filter(c => c.valid).map(c => c.id), appearance.BUILTIN_CHARACTERS);
    const robot = pack.characters.find(c => c.id === 'robot');
    assert.ok(robot.files.some(f => f.file === 'interact.png' && f.reason === 'name'), 'unknown file names are flagged');
    assert.strictEqual((await request('/user-assets/characters/test-pack/robot/interact.png')).status, 404, 'and never served');
    const img = await request(robot.urls.idle);
    assert.strictEqual(img.status, 200);
    assert.strictEqual(img.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.strictEqual(img.headers['content-type'], 'image/png');
    assert.ok(img.buf.equals(fs.readFileSync(path.join(dest, 'robot', 'idle.png'))));
    assert.strictEqual((await request('/user-assets/characters/test-pack/../../../server.js')).status, 404);
    const cfg = await request('/appearance/config', auth);
    assert.strictEqual(cfg.status, 200);
    assert.strictEqual(cfg.json.config.version, 1);
    assert.strictEqual(cfg.json.config.characterSet, 'default');

    // Switch the cast through the page action: the snapshot names the set shown.
    const post = (p, body, headers) => new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request({ host: '127.0.0.1', port: PORT, method: 'POST', path: p,
        headers: { Host: `127.0.0.1:${PORT}`, 'Content-Type': 'application/json', ...headers } }, res => {
        let t = ''; res.on('data', c => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t || '{}') }));
      });
      req.on('error', reject);
      req.end(data);
    });
    assert.strictEqual((await post('/appearance/character-set', { set: 'test-pack' }, {})).status, 403, 'page token needed');
    assert.strictEqual((await post('/appearance/character-set', { set: 'nope' }, auth)).status, 400);
    assert.strictEqual((await post('/appearance/character-set', { set: 'test-pack' }, auth)).status, 200);
    const after = (await request('/state')).json.appearance;
    assert.strictEqual(after.characterSet, 'test-pack');
    assert.strictEqual(after.scheduler, 'robot');
  } finally {
    child.kill();
    await new Promise(r => child.once('exit', r));
  }
});

// ---------- character choice ----------
const usableBuiltins = () => new Set(appearance.BUILTIN_CHARACTERS);
const cfgWith = characters => appearance.sanitizeAppearance({ characters });

test('resolveCharacter: an agy session opened in its own terminal is a robot by default', () => {
  const cfg = cfgWith({});
  assert.strictEqual(appearance.resolveCharacter({ id: 'agy:s1', kind: 'claude', provider: 'agy', sessionId: 's1' }, cfg, usableBuiltins()), 'robot');
  assert.ok(['malePerson', 'femalePerson'].includes(
    appearance.resolveCharacter({ id: 'claude:s1', kind: 'claude', provider: 'claude', sessionId: 's1' }, cfg, usableBuiltins())));
});

test('resolveCharacter: session picks use the session key, so one session id on two machines differs', () => {
  const cfg = cfgWith({ bySession: { 'claude@laptop:same': 'zombie', 'claude@desk:same': 'maleAdventurer', 'claude:same': 'robot' } });
  const at = machine => ({ id: `x-${machine}`, kind: 'claude', provider: 'claude', machine, sessionId: 'same' });
  assert.strictEqual(appearance.resolveCharacter(at('laptop'), cfg, usableBuiltins()), 'zombie');
  assert.strictEqual(appearance.resolveCharacter(at('desk'), cfg, usableBuiltins()), 'maleAdventurer');
  assert.strictEqual(appearance.resolveCharacter({ id: 'claude:same', kind: 'claude', provider: 'claude', sessionId: 'same' }, cfg, usableBuiltins()), 'robot');
});

test('resolveCharacter: type, then provider, then pool; a character the set lacks falls to the next level', () => {
  const cfg = cfgWith({ byType: { tester: 'zombie', gone: 'my-pack' }, byProvider: { codex: 'femaleAdventurer', workflow: 'my-pack' }, subagentPool: ['malePerson'] });
  const sub = (type, extra = {}) => ({ id: `s-${type}`, kind: 'subagent', type, ...extra });
  const usable = usableBuiltins();
  assert.strictEqual(appearance.resolveCharacter(sub('tester'), cfg, usable), 'zombie');
  assert.strictEqual(appearance.resolveCharacter(sub('runner', { provider: 'codex' }), cfg, usable), 'femaleAdventurer');
  assert.strictEqual(appearance.resolveCharacter({ id: 'codex:1', kind: 'claude', provider: 'codex', sessionId: '1' }, cfg, usable), 'femaleAdventurer');
  // my-pack is not in the set: the type pick and the workflow provider pick are skipped.
  assert.strictEqual(appearance.resolveCharacter(sub('gone'), cfg, usable), 'malePerson');
  assert.strictEqual(appearance.resolveCharacter(sub('workflow-subagent'), cfg, usable), 'malePerson');
  assert.strictEqual(appearance.resolveCharacter(sub('workflow-subagent'), cfg, new Set([...usable, 'my-pack'])), 'my-pack');
  // Old agents without provider: CLI calls carry the CLI as type.
  assert.strictEqual(appearance.providerOf(sub('gemini', { external: true })), 'gemini');
  assert.strictEqual(appearance.resolveCharacter(sub('gemini', { external: true }), cfgWith({}), usable), 'robot');
  // A pool with nothing of the set left: a stable hash over every character of the set.
  const empty = cfgWith({ subagentPool: ['my-pack'] });
  const first = appearance.resolveCharacter(sub('tester'), empty, usable);
  assert.ok(usable.has(first));
  assert.strictEqual(appearance.resolveCharacter(sub('tester'), empty, usable), first, 'stable');
});

test('resolveCharacter: after a set switch everyone wears a character of the new set', () => {
  const cfg = cfgWith({ byType: { tester: 'zombie' }, bySession: { 'claude:s1': 'malePerson' } });
  const giangho = new Set(['daohiep', 'kiemkhach', 'tieunhi']);
  const agents = [
    { id: 'claude:s1', kind: 'claude', provider: 'claude', sessionId: 's1' },
    { id: 'claude:s2', kind: 'claude', provider: 'claude', sessionId: 's2' },
    { id: 'agy:s3', kind: 'claude', provider: 'agy', sessionId: 's3' },
    { id: 'sub-1', kind: 'subagent', type: 'tester' },
    { id: 'ext-1', kind: 'subagent', type: 'gemini', external: true },
  ];
  const picks = agents.map(a => appearance.resolveCharacter(a, cfg, giangho));
  for (const p of picks) assert.ok(giangho.has(p), p);
  assert.deepStrictEqual(agents.map(a => appearance.resolveCharacter(a, cfg, giangho)), picks, 'deterministic');
  // A pick that names a character of the new set applies again.
  const cfg2 = cfgWith({ byType: { tester: 'kiemkhach' } });
  assert.strictEqual(appearance.resolveCharacter(agents[3], cfg2, giangho), 'kiemkhach');
  // The scheduler: the set's robot when it has one, else one of the pool.
  assert.strictEqual(appearance.schedulerCharacter(cfg, usableBuiltins()), 'robot');
  assert.ok(giangho.has(appearance.schedulerCharacter(cfg, giangho)));
  assert.strictEqual(appearance.schedulerCharacter(cfg, new Set([...giangho, 'robot'])), 'robot');
});

test('activeSet: the configured set when valid, else the default set', () => {
  const user = { kind: 'characters', id: 'giangho', builtin: false, valid: true, characters: [{ id: 'kiemkhach', valid: true }, { id: 'x', valid: false }] };
  const builtin = { kind: 'characters', id: 'default', builtin: true, valid: true, characters: appearance.BUILTIN_CHARACTERS.map(id => ({ id, valid: true })) };
  const cfg = cfgWith({});
  cfg.characterSet = 'giangho';
  assert.deepStrictEqual([...appearance.activeSet(cfg, [builtin, user]).chars], ['kiemkhach']);
  assert.strictEqual(appearance.activeSet(cfg, [builtin, user]).id, 'giangho');
  assert.strictEqual(appearance.activeSet(cfg, [builtin, { ...user, valid: false }]).id, 'default');
  assert.strictEqual(appearance.activeSet(cfg, [builtin]).id, 'default', 'a deleted set falls back');
  assert.deepStrictEqual([...appearance.activeSet(cfg, []).chars], appearance.BUILTIN_CHARACTERS, 'before the first scan');
});

test('resolveCharacter: the pool hash matches the page fallback (same pick before and after the update)', () => {
  const cfg = cfgWith({});
  const hashOf = text => { let h = 0; for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  const SUB = ['maleAdventurer', 'femaleAdventurer', 'zombie', 'malePerson', 'femalePerson'];
  for (const type of ['tester', 'Explore', 'code-reviewer', 'planner']) {
    assert.strictEqual(appearance.resolveCharacter({ id: type, kind: 'subagent', type }, cfg, usableBuiltins()), SUB[hashOf(type) % SUB.length]);
  }
});

test('character actions: bad scope, key and pack are refused; null clears; changes are saved', async () => {
  const data = mkTmp('office-app-act-');
  initModule(data);
  await appearance.rescan();
  const act = appearance.actions['/appearance/character'];
  const bad = [
    { scope: 'room', key: 'x', pack: 'zombie' },
    { scope: 'type', key: '__proto__', pack: 'zombie' },
    { scope: 'type', key: 'constructor', pack: 'zombie' },
    { scope: 'type', key: 'has space', pack: 'zombie' },
    { scope: 'type', key: 'x'.repeat(65), pack: 'zombie' },
    { scope: 'provider', key: 'openai', pack: 'zombie' },
    { scope: 'provider', key: '__proto__', pack: 'zombie' },
    { scope: 'session', key: 'claude@local:abc', pack: 'zombie' },
    { scope: 'session', key: 'not a key', pack: 'zombie' },
    { scope: 'type', key: 'tester', pack: 'no-such-pack' },
    { scope: 'type', key: 'tester', pack: '../robot' },
    { scope: 'type', key: 'tester', pack: 42 },
    { scope: 'type', key: 'tester' },
  ];
  for (const body of bad) await assert.rejects(act(body), /./, JSON.stringify(body));
  assert.ok(!fs.existsSync(path.join(data, 'appearance.json')), 'nothing written for refused actions');

  const rev0 = appearance.getRev();
  await act({ scope: 'type', key: 'tester', pack: 'zombie' });
  await act({ scope: 'provider', key: 'gemini', pack: 'femalePerson' });
  await act({ scope: 'session', key: 'claude@laptop:abc', pack: 'maleAdventurer' });
  await act({ scope: 'session', key: 'claude@desk:abc', pack: 'robot' });
  assert.ok(appearance.getRev() > rev0);
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'appearance.json'), 'utf8')).characters;
  assert.strictEqual(saved.byType.tester, 'zombie');
  assert.strictEqual(saved.byProvider.gemini, 'femalePerson');
  assert.deepStrictEqual(saved.bySession, { 'claude@laptop:abc': 'maleAdventurer', 'claude@desk:abc': 'robot' });

  await act({ scope: 'session', key: 'claude@desk:abc', pack: null });
  await act({ scope: 'provider', key: 'agy', pack: null });
  const after = appearance.getConfig().characters;
  assert.deepStrictEqual({ ...after.bySession }, { 'claude@laptop:abc': 'maleAdventurer' });
  assert.ok(!Object.hasOwn(after.byProvider, 'agy'), 'the agy default is cleared');
  assert.strictEqual(after.byProvider.gemini, 'femalePerson');

  // Survives a restart (the module reads the file again).
  initModule(data);
  assert.strictEqual(appearance.getConfig().characters.byType.tester, 'zombie');
});

test('character actions: concurrent picks are all kept; pools toggle; reset restores defaults', async () => {
  const data = mkTmp('office-app-pool-');
  initModule(data);
  await appearance.rescan();
  const act = appearance.actions['/appearance/character'];
  await Promise.all(['a', 'b', 'c', 'd'].map(k => act({ scope: 'type', key: k, pack: 'zombie' })));
  assert.deepStrictEqual(Object.keys(appearance.getConfig().characters.byType).sort(), ['a', 'b', 'c', 'd']);

  const pool = appearance.actions['/appearance/pool'];
  await pool({ pool: 'coordinator', pack: 'zombie', on: true });
  await pool({ pool: 'coordinator', pack: 'malePerson', on: false });
  assert.deepStrictEqual(appearance.getConfig().characters.coordinatorPool, ['femalePerson', 'zombie']);
  await assert.rejects(pool({ pool: 'coordinator', pack: 'no-such-pack', on: true }));
  await assert.rejects(pool({ pool: 'everyone', pack: 'zombie', on: true }));
  await assert.rejects(pool({ pool: 'subagent', pack: 'zombie', on: 'yes' }));
  // A pack that is gone can still be taken out of a pool.
  await appearance.saveConfig({ characters: { subagentPool: ['zombie', 'gone-pack'] } });
  await pool({ pool: 'subagent', pack: 'gone-pack', on: false });
  assert.deepStrictEqual(appearance.getConfig().characters.subagentPool, ['zombie']);

  await appearance.saveConfig({ characterSet: 'some-set', characters: { byType: { a: 'zombie' } } });
  await appearance.actions['/appearance/characters/reset']({});
  assert.strictEqual(appearance.getConfig().characterSet, 'default');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(appearance.getConfig().characters)),
    JSON.parse(JSON.stringify(appearance.defaults().characters)));
});

test('snapshot assign: one character of the active set per agent present, chosen by the server', async () => {
  const data = mkTmp('office-app-assign-');
  const ctx = initModule(data);
  await appearance.rescan();
  await appearance.actions['/appearance/character']({ scope: 'type', key: 'tester', pack: 'zombie' });
  const agents = [
    { id: 'claude:s1', kind: 'claude', provider: 'claude', sessionId: 's1' },
    { id: 'agy:s2', kind: 'claude', provider: 'agy', sessionId: 's2' },
    { id: 'sub-1', kind: 'subagent', type: 'tester', sessionId: 's1' },
  ];
  ctx.list = () => agents;
  const { assign } = appearance.snapshot().appearance;
  assert.strictEqual(assign['sub-1'], 'zombie');
  assert.strictEqual(assign['agy:s2'], 'robot');
  assert.ok(['malePerson', 'femalePerson'].includes(assign['claude:s1']));
  const { types } = await appearance.gets['/appearance/config']();
  assert.ok(types.includes('tester'), 'types seen are listed for the appearance page');
  assert.strictEqual(appearance.snapshot().appearance.characterSet, 'default');
  assert.strictEqual(appearance.snapshot().appearance.scheduler, 'robot');

  // A user set: only a valid set can be chosen; then every agent wears one of its characters.
  writePack(path.join(data, 'assets', 'characters', 'mine', 'hero'));
  writePack(path.join(data, 'assets', 'characters', 'mine', 'sage'));
  writePack(path.join(data, 'assets', 'characters', 'bad-set', 'x'), ['idle']);
  await appearance.rescan();
  const setAct = appearance.actions['/appearance/character-set'];
  for (const set of ['nope', 'bad-set', '__proto__', '../mine', 42, undefined]) await assert.rejects(setAct({ set }), /./, String(set));
  await assert.rejects(appearance.actions['/appearance/character']({ scope: 'type', key: 'tester', pack: 'hero' }), /./,
    'picks name characters of the active set');
  await setAct({ set: 'mine' });
  let snap = appearance.snapshot().appearance;
  assert.strictEqual(snap.characterSet, 'mine');
  for (const id of Object.keys(snap.assign)) assert.ok(['hero', 'sage'].includes(snap.assign[id]), `${id}: ${snap.assign[id]}`);
  assert.ok(['hero', 'sage'].includes(snap.scheduler), 'no robot in the set: the scheduler takes one of the pool');
  await appearance.actions['/appearance/character']({ scope: 'type', key: 'tester', pack: 'sage' });
  assert.strictEqual(appearance.snapshot().appearance.assign['sub-1'], 'sage');

  // The set folder deleted: back to the default set at the next snapshot, without a config change.
  fs.rmSync(path.join(data, 'assets', 'characters', 'mine'), { recursive: true });
  await appearance.rescan();
  snap = appearance.snapshot().appearance;
  assert.strictEqual(snap.characterSet, 'default');
  assert.strictEqual(appearance.getConfig().characterSet, 'mine', 'the choice is kept for when the set comes back');
  assert.ok(appearance.defaults().characters.subagentPool.includes(snap.assign['sub-1']), snap.assign['sub-1']);
  assert.strictEqual(snap.scheduler, 'robot');
});

test('the appearance page builds untrusted text with textContent only and its keys exist in every language', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'appearance.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src), 'no HTML strings on the appearance page');
  const keys = [...src.matchAll(/'(AgentOffice\.[\w.]+)'/g)].map(m => m[1]);
  assert.ok(keys.length > 5);
  for (const lang of ['vi', 'en', 'kiemhiep']) {
    const text = fs.readFileSync(path.join(ROOT, 'public', 'locales', `${lang}.js`), 'utf8');
    for (const k of keys) assert.ok(text.includes(`'${k}'`), `${k} in ${lang}`);
  }
});
