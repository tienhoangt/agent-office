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
  assert.strictEqual(d.characters.byProvider.workflow, 'robot');
  assert.strictEqual(d.characters.byProvider.gemini, undefined);
  assert.strictEqual(d.characters.byProvider.agy, undefined);
  assert.deepStrictEqual(Object.keys(d.rooms), appearance.ROOM_KEYS);
  assert.deepStrictEqual({ ...d.rooms.hall }, { name: null, color: null });
  assert.strictEqual(d.theme.preset, 'default');
  assert.strictEqual(d.theme.action, 'working');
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
              "dept1": {"name": "x\\u0007y"}, "dept10": {"name": "nope"}},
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
  assert.ok(!Object.hasOwn(c.rooms, 'dept10'));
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
  assert.strictEqual(m.interact, 'talk');
  const w = appearance.poseMap(['idle', 'back', 'think', 'talk', 'interact', 'walk0', 'cheer1']);
  assert.strictEqual(w.walk5, 'walk0');
  assert.strictEqual(w.cheer1, 'cheer1');
  assert.strictEqual(w.cheer0, 'idle');
  assert.strictEqual(w.interact, 'interact');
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

// A real server on the test port with a temp home and data folder.
function startServer(tmp) {
  const env = { ...process.env, PORT: String(PORT), USERPROFILE: tmp, HOME: tmp,
    CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'), CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'), CLAUDE_OFFICE_ROOTS: tmp };
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(c); });
    c.stderr.on('data', d => { out += d; });
    c.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
}
async function stopServer(child) {
  child.kill();
  await new Promise(r => child.once('exit', r));
}
// POST with a JSON body (or a raw string), answers { status, json }.
function post(p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, method: 'POST', path: p,
      headers: { Host: `127.0.0.1:${PORT}`, 'Content-Type': 'application/json', ...headers } }, res => {
      let t = ''; res.on('data', c => { t += c; }); res.on('end', () => { let json = null; try { json = JSON.parse(t || '{}'); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('server: a pack copied into data/assets shows up within 10 s and is served immutable', { timeout: 40000 }, async () => {
  const tmp = mkTmp('office-app-srv-');
  const child = await startServer(tmp);
  try {
    const token = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const auth = { 'x-office-token': token };
    assert.strictEqual((await request('/appearance/packs')).status, 403, 'the catalog needs the page token');
    assert.strictEqual((await request('/appearance/config')).status, 403);
    const state = (await request('/state')).json;
    assert.ok(state.appearance && state.appearance.rooms.hall, 'snapshot has the appearance key');
    assert.ok(!('bySession' in state.appearance));

    // Copy the whole shipped cast as a user set, as Explorer would (file times kept), plus one unknown file.
    const dest = path.join(tmp, 'data', 'assets', 'characters', 'test-pack');
    fs.cpSync(BUILTIN, dest, { recursive: true, preserveTimestamps: true });
    writeOld(path.join(dest, 'robot', 'extra.png'), makePng());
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
    assert.ok(robot.files.some(f => f.file === 'extra.png' && f.reason === 'name'), 'unknown file names are flagged');
    assert.strictEqual((await request('/user-assets/characters/test-pack/robot/extra.png')).status, 404, 'and never served');
    assert.strictEqual((await request(robot.urls.interact)).status, 200, 'interact.png is a valid pose');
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
    assert.strictEqual((await post('/appearance/character-set', { set: 'test-pack' }, {})).status, 403, 'page token needed');
    assert.strictEqual((await post('/appearance/character-set', { set: 'nope' }, auth)).status, 400);
    assert.strictEqual((await post('/appearance/character-set', { set: 'test-pack' }, auth)).status, 200);
    const after = (await request('/state')).json.appearance;
    assert.strictEqual(after.characterSet, 'test-pack');
    assert.strictEqual(after.scheduler, 'robot');
  } finally {
    await stopServer(child);
  }
});

test('server: upload a character folder as a set over HTTP; body limits per action', { timeout: 60000 }, async () => {
  const tmp = mkTmp('office-app-srv-up-');
  const child = await startServer(tmp);
  try {
    const token = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const auth = { 'x-office-token': token };
    // 1 MB for an upload request, 64 KB for every other action.
    const big = JSON.stringify({ data: 'A'.repeat(2 * 1024 * 1024) });
    assert.strictEqual((await post('/appearance/assets/upload', big, auth)).status, 413);
    assert.strictEqual((await post('/move', big, auth)).status, 413);
    assert.strictEqual((await post('/move', JSON.stringify({ data: 'A'.repeat(100 * 1024) }), auth)).status, 413);
    const mid = await post('/appearance/assets/upload', { kind: 'characters', pack: 'x', uploadId: 'a'.repeat(16), file: 'hero/idle.png', data: 'A'.repeat(700 * 1024) }, auth);
    assert.strictEqual(mid.status, 400, 'under the 1 MB body limit: read, then refused by the PNG check');
    assert.strictEqual(mid.json.errorKey, 'AgentOffice.Appearance.Error.BadPng');
    assert.strictEqual((await post('/appearance/assets/upload', {}, {})).status, 403, 'page token needed');

    // The shipped femalePerson folder as the character of a new set "my-person" (extras like
    // interact.png are not poses and are left out, as the page does).
    const src = path.join(BUILTIN, 'femalePerson');
    const uploadId = 'b'.repeat(16);
    for (const f of fs.readdirSync(src).filter(n => appearance.POSES.includes(n.slice(0, -4)))) {
      const r = await post('/appearance/assets/upload', { kind: 'characters', pack: 'my-person', uploadId,
        file: `femalePerson/${f}`, data: fs.readFileSync(path.join(src, f)).toString('base64') }, auth);
      assert.strictEqual(r.status, 200, `${f}: ${JSON.stringify(r.json)}`);
      assert.ok(!r.json.warning, 'the shipped sprites are 3:4');
    }
    let packs = (await request('/appearance/packs', auth)).json.packs;
    assert.ok(!packs.some(p => p.id === 'my-person'), 'not listed before commit');
    assert.strictEqual((await post('/appearance/assets/commit', { kind: 'characters', pack: 'my-person', uploadId }, auth)).status, 200);
    packs = (await request('/appearance/packs', auth)).json.packs;
    const set = packs.find(p => p.id === 'my-person');
    assert.ok(set && set.valid, 'listed and valid right after commit');
    assert.strictEqual(set.source, 'upload');
    const img = await request(set.characters[0].urls.walk3);
    assert.strictEqual(img.status, 200);
    assert.ok(img.buf.equals(fs.readFileSync(path.join(src, 'walk3.png'))));
    assert.strictEqual((await post('/appearance/character-set', { set: 'my-person' }, auth)).status, 200);
    assert.strictEqual((await post('/appearance/character', { scope: 'type', key: 'tester', pack: 'femalePerson' }, auth)).status, 200);
    assert.strictEqual((await request('/state')).json.appearance.characterSet, 'my-person');

    // Only the four required poses: walking and cheering use idle.
    const four = 'c'.repeat(16);
    for (const p of appearance.REQUIRED_POSES) {
      await post('/appearance/assets/upload', { kind: 'characters', pack: 'my-person', uploadId: four,
        file: `walker/${p}.png`, data: fs.readFileSync(path.join(src, `${p}.png`)).toString('base64') }, auth);
    }
    assert.strictEqual((await post('/appearance/assets/commit', { kind: 'characters', pack: 'my-person', uploadId: four }, auth)).status, 200);
    const walker = (await request('/appearance/packs', auth)).json.packs.find(p => p.id === 'my-person').characters.find(c => c.id === 'walker');
    assert.ok(walker.valid);
    assert.match(walker.urls.walk3, /\/walker\/idle\.png\?v=/);
    assert.strictEqual((await request(walker.urls.walk3)).status, 200);

    // Delete through the page action: the set in use falls back to the default set.
    assert.strictEqual((await post('/appearance/assets/delete', { kind: 'characters', pack: 'my-person' }, auth)).status, 200);
    assert.strictEqual((await request('/state')).json.appearance.characterSet, 'default');
  } finally {
    await stopServer(child);
  }
});

// ---------- character choice ----------
const usableBuiltins = () => new Set(appearance.BUILTIN_CHARACTERS);
const cfgWith = characters => appearance.sanitizeAppearance({ characters });

test('resolveCharacter: agy and gemini sessions use the coordinator pool like claude by default', () => {
  const cfg = cfgWith({});
  assert.ok(['malePerson', 'femalePerson'].includes(
    appearance.resolveCharacter({ id: 'agy:s1', kind: 'claude', provider: 'agy', sessionId: 's1' }, cfg, usableBuiltins())));
  assert.ok(['malePerson', 'femalePerson'].includes(
    appearance.resolveCharacter({ id: 'gemini:s1', kind: 'claude', provider: 'gemini', sessionId: 's1' }, cfg, usableBuiltins())));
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
  // Old agents without provider: CLI calls carry the CLI as type and use the subagent pool like normal agents.
  assert.strictEqual(appearance.providerOf(sub('gemini', { external: true })), 'gemini');
  assert.ok(appearance.defaults().characters.subagentPool.includes(
    appearance.resolveCharacter(sub('gemini', { external: true }), cfgWith({}), usable)));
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
  // Multiple subagents of the same type spread across the pool by their unique id.
  const cast = new Set(['goku', 'vegeta', 'gohan', 'trunks', 'piccolo', 'krillin', 'bulma', 'android18', 'frieza', 'beerus']);
  const spread = new Set(Array.from({ length: 15 }, (_, i) =>
    appearance.resolveCharacter({ id: `sub:agy:sess:conv-${i}-xyz`, kind: 'subagent', type: 'research' }, cfg, cast)));
  assert.ok(spread.size >= 5, `expected distinct characters for same-type subagents, got ${spread.size}`);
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
  await act({ scope: 'provider', key: 'workflow', pack: null });
  const after = appearance.getConfig().characters;
  assert.deepStrictEqual({ ...after.bySession }, { 'claude@laptop:abc': 'maleAdventurer' });
  assert.ok(!Object.hasOwn(after.byProvider, 'workflow'), 'the workflow default is cleared');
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
  assert.ok(['malePerson', 'femalePerson'].includes(assign['agy:s2']));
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

// ---------- uploads ----------
const upload = (body) => appearance.actions['/appearance/assets/upload'](body);
const commit = (body) => appearance.actions['/appearance/assets/commit'](body);
const remove = (body) => appearance.actions['/appearance/assets/delete'](body);
let idSeq = 0;
const newUploadId = () => `up${String(++idSeq).padStart(14, '0')}`;
// Sends the given files ({ 'hero/idle.png': buf }) as one upload; returns its id and the answers.
async function sendAll(pack, files, uploadId = newUploadId(), kind = 'characters') {
  const answers = [];
  for (const [file, buf] of Object.entries(files)) {
    answers.push((await upload({ kind, pack, uploadId, file, data: buf.toString('base64') })).body);
  }
  return { uploadId, answers };
}
const fourPoses = (char, png = makePng({ w: 96, h: 128 })) =>
  Object.fromEntries(appearance.REQUIRED_POSES.map(p => [`${char}/${p}.png`, png]));
const userSet = id => appearance.getCatalog().find(e => !e.builtin && e.kind === 'characters' && e.id === id);
const errKey = e => e && e.i18n && e.i18n.key;
const rejectsWith = (p, key, what) => assert.rejects(p, e => { assert.strictEqual(errKey(e), key, what); return true; });

test('upload: bad files, names and set names are refused with a clear reason; nothing is staged for them', async () => {
  const data = mkTmp('office-app-up-bad-');
  initModule(data);
  await appearance.rescan();
  const id = newUploadId();
  const send = (over) => upload({ kind: 'characters', pack: 'my-set', uploadId: id, file: 'hero/idle.png', data: makePng().toString('base64'), ...over });
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const badCrc = makePng(); badCrc[badCrc.length - 20] ^= 0xff;
  const png = (b) => ({ data: b.toString('base64') });
  const cases = [
    [png(jpg), 'AgentOffice.Appearance.Error.BadPng', 'not-png', 'a JPG renamed to .png'],
    [png(makePng({ w: 1024, h: 1024 })), 'AgentOffice.Appearance.Error.BadPng', 'dimensions', '1024x1024'],
    [png(badCrc), 'AgentOffice.Appearance.Error.BadPng', 'bad-crc', 'bad CRC'],
    [png(makePng({ trailing: Buffer.from('<html>') })), 'AgentOffice.Appearance.Error.BadPng', 'trailing-data', 'bytes after IEND'],
    [png(makePng({ before: [chunk('acTL', Buffer.alloc(8))] })), 'AgentOffice.Appearance.Error.BadPng', 'animated', 'APNG'],
    [{ data: 'not base64!' }, 'AgentOffice.Appearance.Error.BadPng', 'not-png', 'not base64'],
    [{ data: 'A'.repeat(800 * 1024) }, 'AgentOffice.Appearance.Error.BadPng', 'too-large', 'over 512 KB'],
    [{ file: 'hero/dance.png' }, 'AgentOffice.Appearance.Error.BadFile', null, 'unknown pose'],
    [{ file: 'hero/IDLE.png' }, 'AgentOffice.Appearance.Error.BadFile', null, 'pose in upper case'],
    [{ file: 'idle.png' }, 'AgentOffice.Appearance.Error.BadFile', null, 'a set file needs its character'],
    [{ file: 'con/idle.png' }, 'AgentOffice.Appearance.Error.BadFile', null, 'character named as a device'],
    [{ file: '../hero/idle.png' }, 'AgentOffice.Appearance.Error.BadFile', null, 'path out'],
    [{ file: 'a/b/idle.png' }, 'AgentOffice.Appearance.Error.BadFile', null, 'nested folder'],
    [{ pack: 'default' }, 'AgentOffice.Appearance.Error.BadName', null, 'the built-in set name'],
    [{ pack: 'Default' }, 'AgentOffice.Appearance.Error.BadName', null, 'built-in name in another case'],
    [{ pack: 'aux' }, 'AgentOffice.Appearance.Error.BadName', null, 'Windows device'],
    [{ pack: 'COM1' }, 'AgentOffice.Appearance.Error.BadName', null, 'Windows device, upper case'],
    [{ pack: '../x' }, 'AgentOffice.Appearance.Error.BadName', null, 'path out'],
    [{ kind: 'sounds' }, 'AgentOffice.Appearance.Error.BadKind', null, 'kind'],
    [{ uploadId: 'short' }, 'AgentOffice.Appearance.Error.UploadGone', null, 'upload id shape'],
    [{ kind: 'emotes', file: 'hero/idea.png' }, 'AgentOffice.Appearance.Error.BadFile', null, 'emote packs have no characters'],
  ];
  for (const [over, key, reason, what] of cases) {
    await assert.rejects(send(over), e => {
      assert.strictEqual(errKey(e), key, what);
      if (reason) assert.strictEqual(e.i18n.args.reason.key, `AgentOffice.Appearance.Png.${reason.replace(/(^|-)(\w)/g, (m, d, c) => c.toUpperCase())}`, what);
      return true;
    });
  }
  assert.deepStrictEqual(fs.readdirSync(path.join(data, 'assets', 'characters')), [], 'nothing staged for refused files');
  // Two spellings of one character in one upload would be one folder on NTFS.
  await send({});
  await rejectsWith(send({ file: 'Hero/back.png' }), 'AgentOffice.Appearance.Error.CaseClash');
  // The same upload id for another set is refused.
  await rejectsWith(send({ pack: 'other-set' }), 'AgentOffice.Appearance.Error.UploadGone');
  await rejectsWith(commit({ kind: 'characters', pack: 'my-set', uploadId: newUploadId() }), 'AgentOffice.Appearance.Error.UploadGone');
});

test('upload: a set is invisible until commit, then listed whole and served; missing poses use stand-ins', async () => {
  const data = mkTmp('office-app-up-ok-');
  initModule(data);
  await appearance.rescan();
  const files = { ...fourPoses('hero'), ...fourPoses('sage', makePng({ w: 32, h: 32 })), 'hero/walk0.png': makePng({ w: 96, h: 128 }) };
  const { uploadId, answers } = await sendAll('my-person', files);
  assert.ok(answers.slice(0, 4).every(a => !a.warning), '96x128 is the shipped ratio');
  assert.ok(answers.slice(4, 8).every(a => a.warningKey === 'AgentOffice.Appearance.Upload.Ratio'), 'other ratios are accepted with a warning');
  assert.deepStrictEqual(answers[4].width, 32);

  await appearance.rescan();
  assert.strictEqual(userSet('my-person'), undefined, 'nothing listed before commit');
  assert.ok(fs.readdirSync(path.join(data, 'assets', 'characters')).every(n => n.startsWith('.staging-')));

  const rev = appearance.getRev();
  await commit({ kind: 'characters', pack: 'my-person', uploadId });
  assert.ok(appearance.getRev() > rev);
  const set = userSet('my-person');
  assert.ok(set, 'listed right after commit, without waiting for the settle window');
  assert.strictEqual(set.valid, true);
  assert.strictEqual(set.source, 'upload');
  assert.deepStrictEqual(set.characters.map(c => [c.id, c.valid]), [['hero', true], ['sage', true]]);
  const hero = set.characters.find(c => c.id === 'hero');
  assert.match(hero.urls.walk5, /\/hero\/walk0\.png\?v=/, 'missing walk frames use walk0');
  assert.match(set.characters.find(c => c.id === 'sage').urls.walk5, /\/sage\/idle\.png\?v=/, 'no walk at all: idle');
  assert.match(hero.urls.cheer1, /\/hero\/idle\.png\?v=/);
  assert.ok(fs.readFileSync(path.join(data, 'assets', 'characters', 'my-person', 'hero', 'walk0.png')).equals(files['hero/walk0.png']));
  assert.strictEqual((await callRoute(hero.urls.idle.split('?')[0])).status, 200);
  assert.ok(!fs.readdirSync(path.join(data, 'assets', 'characters')).some(n => n.startsWith('.')), 'no staging or trash left');
  await rejectsWith(commit({ kind: 'characters', pack: 'my-person', uploadId }), 'AgentOffice.Appearance.Error.UploadGone', 'an upload commits once');

  // The set can be put in use and its characters assigned.
  await appearance.actions['/appearance/character-set']({ set: 'my-person' });
  await appearance.actions['/appearance/character']({ scope: 'type', key: 'tester', pack: 'sage' });
  assert.strictEqual(appearance.getConfig().characters.byType.tester, 'sage');

  // A character missing a required pose: refused as a whole, the staging folder removed.
  const short = await sendAll('short-set', { 'hero/idle.png': makePng(), 'hero/back.png': makePng() });
  await assert.rejects(commit({ kind: 'characters', pack: 'short-set', uploadId: short.uploadId }), e => {
    assert.strictEqual(errKey(e), 'AgentOffice.Appearance.Error.MissingPose');
    assert.strictEqual(e.i18n.args.character, 'hero');
    return true;
  });
  assert.ok(!fs.readdirSync(path.join(data, 'assets', 'characters')).some(n => n.startsWith('.')));
  assert.strictEqual(userSet('short-set'), undefined);
});

test('upload: sending a set in use again swaps it whole at commit; replace drops what was not sent', async () => {
  const data = mkTmp('office-app-up-swap-');
  initModule(data);
  await appearance.rescan();
  const all = Object.fromEntries(appearance.POSES.map(p => [`hero/${p}.png`, makePng({ w: 96, h: 128 })]));
  await commit({ kind: 'characters', pack: 'cast', uploadId: (await sendAll('cast', { ...all, ...fourPoses('sage') })).uploadId });
  await appearance.actions['/appearance/character-set']({ set: 'cast' });
  const before = userSet('cast').characters.find(c => c.id === 'hero').urls;

  // A new idle only: until commit the catalog keeps the old set with all 14 poses.
  const { uploadId } = await sendAll('cast', { 'hero/idle.png': makePng({ w: 48, h: 64 }) });
  await appearance.rescan();
  assert.deepStrictEqual(userSet('cast').characters.find(c => c.id === 'hero').urls, before);
  await commit({ kind: 'characters', pack: 'cast', uploadId });
  const after = userSet('cast');
  const hero = after.characters.find(c => c.id === 'hero');
  assert.notStrictEqual(hero.urls.idle, before.idle, 'the new idle has a new URL');
  for (const p of appearance.POSES) assert.match(hero.urls[p], new RegExp(`/hero/${p}\\.png\\?v=`), `${p} kept as its own file`);
  assert.deepStrictEqual(after.characters.map(c => c.id), ['hero', 'sage'], 'characters not sent are kept');
  assert.strictEqual(appearance.snapshot().appearance.characterSet, 'cast', 'still in use, never fell back');

  // replace: the upload is the whole set.
  const rep = await sendAll('cast', fourPoses('ninja'));
  await commit({ kind: 'characters', pack: 'cast', uploadId: rep.uploadId, replace: true });
  assert.deepStrictEqual(userSet('cast').characters.map(c => c.id), ['ninja']);
  assert.deepStrictEqual(fs.readdirSync(path.join(data, 'assets', 'characters', 'cast')).sort(), ['.uploaded', 'ninja']);
});

test('upload: a busy rename is retried; one that never frees leaves the old set in place', async () => {
  const data = mkTmp('office-app-up-busy-');
  initModule(data);
  await appearance.rescan();
  await commit({ kind: 'characters', pack: 'held', uploadId: (await sendAll('held', fourPoses('hero'))).uploadId });
  const chars = path.join(data, 'assets', 'characters');
  const realRename = fs.promises.rename;
  const busy = () => Object.assign(new Error('resource busy'), { code: 'EBUSY' });
  try {
    // Busy twice, then free: the commit goes through.
    let fails = 2;
    fs.promises.rename = async (a, b) => { if (fails > 0) { fails--; throw busy(); } return realRename(a, b); };
    const one = await sendAll('held', { 'hero/walk0.png': makePng() });
    await commit({ kind: 'characters', pack: 'held', uploadId: one.uploadId });
    assert.strictEqual(fails, 0);
    assert.ok(userSet('held').characters[0].files.some(f => f.file === 'walk0.png'));

    // The new folder never renames in: the old one is put back, nothing half-done stays.
    fs.promises.rename = async (a, b) => { if (path.basename(a).startsWith('.staging-')) throw busy(); return realRename(a, b); };
    const two = await sendAll('held', fourPoses('other'));
    await rejectsWith(commit({ kind: 'characters', pack: 'held', uploadId: two.uploadId }), 'AgentOffice.Appearance.Error.Busy');
    assert.deepStrictEqual(fs.readdirSync(chars), ['held']);
    assert.deepStrictEqual(fs.readdirSync(path.join(chars, 'held')).sort(), ['.uploaded', 'hero']);

    // The old folder itself is held: nothing moves at all.
    fs.promises.rename = async () => { throw busy(); };
    const three = await sendAll('held', fourPoses('third'));
    await rejectsWith(commit({ kind: 'characters', pack: 'held', uploadId: three.uploadId }), 'AgentOffice.Appearance.Error.Busy');
    assert.deepStrictEqual(fs.readdirSync(chars), ['held']);
    await appearance.rescan();
    assert.deepStrictEqual(userSet('held').characters.map(c => [c.id, c.valid]), [['hero', true]]);
  } finally {
    fs.promises.rename = realRename;
  }
});

test('upload: the 50-set quota counts the result of the commit', async () => {
  const data = mkTmp('office-app-up-quota-');
  initModule(data);
  for (let i = 0; i < 50; i++) writePack(path.join(data, 'assets', 'characters', `q-${String(i).padStart(2, '0')}`, 'a'));
  await appearance.rescan();
  const extra = await sendAll('zz-new', fourPoses('hero'));
  await rejectsWith(commit({ kind: 'characters', pack: 'zz-new', uploadId: extra.uploadId }), 'AgentOffice.Appearance.Error.Quota');
  assert.strictEqual(userSet('zz-new'), undefined);
  // Replacing a set already counted is fine: one out, one in.
  const again = await sendAll('q-00', fourPoses('hero'));
  await commit({ kind: 'characters', pack: 'q-00', uploadId: again.uploadId });
  assert.strictEqual(userSet('q-00').valid, true);
});

test('delete: user sets go, broken ones too; the set in use falls back to default; built-ins stay', async () => {
  const data = mkTmp('office-app-del-');
  initModule(data);
  const chars = path.join(data, 'assets', 'characters');
  writePack(path.join(chars, 'good', 'hero'));
  writePack(path.join(chars, 'broken', 'hero'), ['idle']);
  writePack(path.join(chars, 'Bad Name', 'hero'));
  writePack(path.join(data, 'assets', 'emotes', 'my-emotes'), ['idea']);
  await appearance.rescan();
  await appearance.actions['/appearance/character-set']({ set: 'good' });
  await appearance.saveConfig({ ...appearance.getConfig(), theme: { ...appearance.getConfig().theme, emotes: 'my-emotes' } });

  for (const body of [{ kind: 'characters', pack: 'default' }, { kind: 'characters', pack: 'nope' }, { kind: 'characters', pack: '..' },
    { kind: 'characters', pack: '../characters/good' }, { kind: 'characters', pack: 42 }]) {
    await rejectsWith(remove(body), 'AgentOffice.Appearance.Error.NotFound', JSON.stringify(body));
  }
  await rejectsWith(remove({ kind: 'sounds', pack: 'good' }), 'AgentOffice.Appearance.Error.BadKind');

  assert.strictEqual(userSet('broken').valid, false);
  await remove({ kind: 'characters', pack: 'broken' });
  await remove({ kind: 'characters', pack: 'Bad Name' });
  const rev = appearance.getRev();
  await remove({ kind: 'characters', pack: 'good' });
  assert.ok(appearance.getRev() > rev);
  await remove({ kind: 'emotes', pack: 'my-emotes' });
  assert.deepStrictEqual(fs.readdirSync(chars), []);
  assert.strictEqual(appearance.getConfig().characterSet, 'default', 'the deleted set is no longer the one chosen');
  assert.strictEqual(appearance.getConfig().theme.emotes, null);
  assert.deepStrictEqual(appearance.getCatalog().filter(e => !e.builtin), []);
  assert.ok(appearance.getCatalog().some(e => e.builtin && e.id === 'default'));
  assert.ok(fs.existsSync(path.join(BUILTIN, 'robot', 'idle.png')));
});

test('scan: staging and trash folders older than an hour are removed, fresh ones kept', async () => {
  const data = mkTmp('office-app-sweep-');
  initModule(data);
  const chars = path.join(data, 'assets', 'characters');
  const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  for (const name of ['.staging-abcdefabcdefabcd', '.trash-0123456789abcdef']) {
    writePack(path.join(chars, name, 'hero'));
    fs.utimesSync(path.join(chars, name), old, old);
  }
  writePack(path.join(chars, '.staging-ffffffffffffffff', 'hero'));
  fs.mkdirSync(path.join(chars, '.keep-me'));
  fs.utimesSync(path.join(chars, '.keep-me'), old, old);
  await appearance.rescan();
  assert.deepStrictEqual(fs.readdirSync(chars).sort(), ['.keep-me', '.staging-ffffffffffffffff']);
});

// ---------- office theme and rooms ----------
const setTheme = body => appearance.actions['/appearance/theme'](body);
const setRooms = body => appearance.actions['/appearance/rooms'](body);

test('theme: colour overrides outside the list or not #RRGGBB are dropped on load and refused by the action', async () => {
  const c = appearance.sanitizeAppearance({ theme: { vars: { '--bg': '#ABCDEF', '--text': '#000000', '--wall': 'red',
    '--floor': '#12345', '--line': '#123456; background:url(x)', '--primary': '#00ff00' } } });
  assert.deepStrictEqual({ ...c.theme.vars }, { '--bg': '#abcdef', '--primary': '#00ff00' });
  assert.throws(() => appearance.sanitizeAppearance({ theme: { vars: { '--text': '#000000' } } }, { strict: true }), /theme var/);
  assert.throws(() => appearance.sanitizeAppearance({ rooms: { dept1: { color: '#E8A87' } } }, { strict: true }), /room color/,
    'an imported bundle with a bad room colour is refused');

  const data = mkTmp('office-app-theme-');
  initModule(data);
  await appearance.rescan();
  for (const body of [{ preset: 'neon' }, { floor: 'lava' }, { action: 'fly' }, { vars: 'x' }, { vars: { '--text': '#000000' } },
    { vars: { '--bg': 'red' } }, { vars: { '--bg': '#000000', '--evil': '#111111' } }, { furniture: 'no-such-pack' },
    { emotes: '../x' }, { furniture: 'default' }]) {
    await assert.rejects(setTheme(body), e => !!errKey(e), JSON.stringify(body));
  }
  assert.ok(!fs.existsSync(path.join(data, 'appearance.json')), 'nothing written for refused changes');

  const rev0 = appearance.getRev();
  await setTheme({ preset: 'night', floor: 'wood', action: 'perform', vars: { '--bg': '#101010', '--floor': '#202020' } });
  await setTheme({ vars: { '--wall': '#303030' } }); // vars replaces the whole map
  const th = appearance.getConfig().theme;
  assert.strictEqual(th.preset, 'night');
  assert.strictEqual(th.floor, 'wood');
  assert.strictEqual(th.action, 'perform');
  assert.deepStrictEqual({ ...th.vars }, { '--wall': '#303030' });
  assert.ok(appearance.getRev() > rev0);
  initModule(data);
  assert.strictEqual(appearance.getConfig().theme.floor, 'wood', 'kept across a restart');
  assert.strictEqual(appearance.getConfig().theme.action, 'perform', 'action kept across a restart');
  for (const act of ['sparring', 'arena', 'working']) {
    await setTheme({ action: act });
    assert.strictEqual(appearance.getConfig().theme.action, act);
  }
});

test('theme: a furniture or emote pack is chosen whole; a slot it lacks stays built in', async () => {
  const data = mkTmp('office-app-packs-');
  initModule(data);
  const png = makePng({ w: 52, h: 42 });
  writePack(path.join(data, 'assets', 'furniture', 'wood-desks'), ['desk-dev'], png);
  writePack(path.join(data, 'assets', 'emotes', 'mono'), ['idea', 'star'], makePng());
  writePack(path.join(data, 'assets', 'furniture', 'broken'), ['desk-dev'], Buffer.from('not a png'));
  await appearance.rescan();
  const desks = appearance.getCatalog().find(e => e.kind === 'furniture' && e.id === 'wood-desks');
  assert.ok(desks.valid);
  assert.deepStrictEqual(Object.keys(desks.urls), ['desk-dev'], 'only the slot it has: desk-dev-active stays built in');
  await rejectsWith(setTheme({ furniture: 'broken' }), 'AgentOffice.Appearance.Error.BadPack');
  await rejectsWith(setTheme({ furniture: 'mono' }), 'AgentOffice.Appearance.Error.BadPack', 'an emote pack is not furniture');
  await setTheme({ furniture: 'wood-desks', emotes: 'mono' });
  assert.strictEqual(appearance.getConfig().theme.furniture, 'wood-desks');
  assert.strictEqual(appearance.getConfig().theme.emotes, 'mono');
  assert.strictEqual(appearance.snapshot().appearance.theme.furniture, 'wood-desks');
  await setTheme({ emotes: null });
  assert.strictEqual(appearance.getConfig().theme.emotes, null);
  // A furniture pack goes through the same upload routes as a character set, one slot per file.
  const { uploadId } = await sendAll('wood-desks', { 'desk-dev-active.png': png }, undefined, 'furniture');
  await commit({ kind: 'furniture', pack: 'wood-desks', uploadId });
  const after = appearance.getCatalog().find(e => e.kind === 'furniture' && e.id === 'wood-desks');
  assert.deepStrictEqual(Object.keys(after.urls).sort(), ['desk-dev', 'desk-dev-active'], 'the slot not sent again is kept');
  await rejectsWith(upload({ kind: 'furniture', pack: 'wood-desks', uploadId: newUploadId(), file: 'desk-xl.png', data: png.toString('base64') }),
    'AgentOffice.Appearance.Error.BadFile', 'unknown slot');
  const up = await upload({ kind: 'emotes', pack: 'mono', uploadId: newUploadId(), file: 'cloud.png', data: makePng().toString('base64') });
  assert.ok(!up.body.warning, 'no 3:4 warning outside character sets');
  await remove({ kind: 'furniture', pack: 'wood-desks' });
  assert.strictEqual(appearance.getConfig().theme.furniture, null, 'deleting the pack in use goes back to the built-in look');
});

test('rooms: names are stored as typed, colours must be #RRGGBB, roomName and roomHue follow the config', async () => {
  const data = mkTmp('office-app-rooms-');
  const ctx = initModule(data);
  const rehued = [];
  ctx.rehueDept = d => rehued.push(d);
  await appearance.rescan();
  assert.strictEqual(appearance.roomName('dept1'), 'P2');
  assert.strictEqual(appearance.roomName('hall').key, 'AgentOffice.Room.Hall', 'the hall is translated on the page');
  assert.strictEqual(appearance.roomHue('dept1'), null);
  for (const body of [{}, { rooms: 'x' }, { rooms: { dept10: { name: 'x' } } }, { rooms: { lounge: {} } },
    { rooms: { dept1: { color: '#E8A87' } } }, { rooms: { dept1: { color: 'red' } } }, { rooms: { dept1: { color: 'url(x)' } } },
    { rooms: { dept1: { name: 'x'.repeat(31) } } }, { rooms: { dept1: { name: 'a\u0007b' } } }, { rooms: { dept1: { name: 5 } } },
    { rooms: { dept1: 'Backend' } }]) {
    await assert.rejects(setRooms(body), e => !!errKey(e), JSON.stringify(body));
  }
  assert.ok(!fs.existsSync(path.join(data, 'appearance.json')));
  const xss = '<img src=x onerror=alert(1)>';
  await setRooms({ rooms: { dept1: { name: '  Backend ', color: '#E8A87C' }, dept2: { name: xss }, hall: { color: '#112233' } } });
  const rooms = appearance.getConfig().rooms;
  assert.deepStrictEqual({ ...rooms.dept1 }, { name: 'Backend', color: '#e8a87c' });
  assert.strictEqual(appearance.roomName('dept1'), 'Backend');
  assert.strictEqual(appearance.roomName('dept2'), xss, 'stored verbatim: the pages only ever set it as text');
  assert.strictEqual(appearance.roomHue('dept1'), 24);
  assert.strictEqual(appearance.hueOf('#0000ff'), 240);
  assert.strictEqual(appearance.hueOf('#808080'), 0);
  assert.deepStrictEqual(rehued, [1], 'only departments whose colour changed are re-hued (the hall only changes its floor)');
  rehued.length = 0;
  await setRooms({ rooms: { dept1: { name: '', color: null } } });
  assert.strictEqual(appearance.roomName('dept1'), 'P2', 'an empty name goes back to the default');
  assert.strictEqual(appearance.roomHue('dept1'), null);
  assert.deepStrictEqual(rehued, [1]);
  assert.strictEqual(appearance.snapshot().appearance.rooms.dept2.name, xss);
});

test('the shared page helpers set colours and names without HTML or CSS strings', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'office-theme.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|cssText/.test(src));
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(!/querySelector\('use'\)/.test(app), 'a lit desk swaps its slot, it never edits a <use> in place');
  assert.ok(!/style="background:\$\{/.test(app), 'the sidebar dot colour is set through style.background');
  // Every room name goes through the room-name helpers: no "P<n>" is built anywhere else.
  for (const f of ['app.js', 'tasks.js', 'sources.js', 'appearance.js']) {
    const text = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8');
    assert.ok(!/`P\$\{/.test(text), `${f} builds no room name of its own`);
  }
  for (const f of ['server.js', ...fs.readdirSync(path.join(ROOT, 'lib')).filter(n => n.endsWith('.js')).map(n => `lib/${n}`)]) {
    const hits = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter(l => /`P\$\{/.test(l));
    assert.ok(f === 'lib/appearance.js' ? hits.length === 1 : !hits.length, `${f}: ${hits.join(' | ')}`);
  }
});

test('server: room colours re-hue the coordinator and its subagents; new names reach logs, tasks and sources', { timeout: 60000 }, async () => {
  const { signedHeaders } = require('../lib/hook-auth');
  const tmp = mkTmp('office-app-srv-rooms-');
  const child = await startServer(tmp);
  try {
    const token = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const hookToken = fs.readFileSync(path.join(tmp, '.claude', '.office-hook-token'), 'utf8').trim();
    const auth = { 'x-office-token': token };
    const hook = payload => post('/event', payload, signedHeaders(hookToken, JSON.stringify(payload)).headers);
    const state = async () => (await request('/state')).json;
    await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'room-a', prompt: 'x' });
    await hook({ hook_event_name: 'PreToolUse', session_id: 'room-a', agent_id: 'sub-a', agent_type: 'Explore', tool_name: 'Grep', tool_input: { pattern: 'a' } });
    let s = await state();
    const coord = () => s.agents.find(a => a.id === 'claude:room-a');
    const sub = () => s.agents.find(a => a.agentId === 'sub-a');
    assert.strictEqual(coord().dept, 0);
    assert.strictEqual(coord().hue, 210, 'no colour set: the built-in hue');
    assert.strictEqual(sub().hue, 210);
    assert.strictEqual(s.capacity.hues[0], 210);

    assert.strictEqual((await post('/appearance/rooms', { rooms: { dept0: { color: 'red' } } }, auth)).status, 400);
    const r = await post('/appearance/rooms', { rooms: { dept0: { color: '#e8a87c' }, dept1: { name: 'Backend' } } }, auth);
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    s = await state();
    assert.strictEqual(coord().hue, 24);
    assert.strictEqual(sub().hue, 24, 'its subagent follows');
    assert.strictEqual(s.capacity.hues[0], 24);
    assert.strictEqual(s.appearance.rooms.dept1.name, 'Backend');

    // The coordinator moves to P2: the log line names the room by its new name.
    const moved = await post('/move', { id: 'claude:room-a', room: 'dept1' }, auth);
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.json));
    s = await state();
    assert.ok(s.log.some(l => l.key === 'AgentOffice.Log.MovedTo' && l.args && l.args.room === 'Backend'), JSON.stringify(s.log.slice(0, 3)));
    assert.strictEqual(coord().hue, 140, 'dept1 has no colour: its built-in hue');

    // Tasks: an assignment event names the room by its new name.
    const created = await post('/tasks/create', { title: 'Đổi tên phòng' }, auth);
    const id = created.json.task.id;
    assert.strictEqual((await post('/tasks/assign', { id, room: 'dept1' }, auth)).status, 200);
    const got = (await request(`/tasks/get?id=${id}`, auth)).json;
    const ev = got.log.find(e => e.key && e.key.startsWith('AgentOffice.Task.Event.Assigned'));
    assert.ok(ev, JSON.stringify(got.log));
    assert.strictEqual(ev.args.room, 'Backend');

    // Sources: a webhook item routed to P2 is logged with the new name.
    const saved = await post('/sources/save', { channel: 'webhook', enabled: true, route: 'dept1', names: ['ci-build'] }, auth);
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.json));
    const hooked = await post('/hooks/ci-build', { title: 'build failed' });
    assert.strictEqual(hooked.status, 202, JSON.stringify(hooked.json));
    s = await state();
    assert.ok(s.log.some(l => l.key === 'AgentOffice.Sources.Log.WebhookItem' && l.args && l.args.route === 'Backend'), 'sources use the new name');
  } finally {
    await stopServer(child);
  }
});

// ---------- export and import ----------
const crypto = require('crypto');
const { monitorEventLoopDelay } = require('perf_hooks');
const exportLook = (q = '') => appearance.gets['/appearance/export'](new URLSearchParams(q));
const checkImport = bundle => appearance.actions['/appearance/import/check']({ bundle });
const commitImport = body => appearance.actions['/appearance/import/commit'](body);
const cancelImport = body => appearance.actions['/appearance/import/cancel'](body);
const copyOf = v => JSON.parse(JSON.stringify(v)); // as if saved to a file and read back
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
// Every file under root (relative posix path -> sha256); dot folders and upload marks are left
// out unless `all`.
function treeOf(root, { all = false } = {}) {
  const out = {};
  const walk = (dir, rel) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!all && d.name.startsWith('.')) continue;
      const p = path.join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(p, r); else out[r] = sha(fs.readFileSync(p));
    }
  };
  if (fs.existsSync(root)) walk(root, '');
  return out;
}
const ls = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
// A set with the four required poses for each character, as bundle assets.
const bundleSet = (pack, chars, png = makePng({ w: 96, h: 128 })) => chars.flatMap(c => appearance.REQUIRED_POSES.map(p =>
  ({ kind: 'characters', pack, file: `${c}/${p}.png`, data: png.toString('base64') })));
const bundleOf = (assets, config = {}, extra = {}) => ({ format: 'claude-office-appearance', version: 1, config, assets, manifests: [], ...extra });

// Office A: a cast with a manifest, a furniture pack and an emote pack, all in use.
async function seedOffice(data) {
  initModule(data);
  const cast = path.join(data, 'assets', 'characters', 'cast');
  writePack(path.join(cast, 'hero'), ['idle', 'back', 'think', 'talk', 'walk0', 'cheer0'], makePng({ w: 96, h: 128 }));
  writePack(path.join(cast, 'Sage'), appearance.REQUIRED_POSES, makePng({ w: 48, h: 64 }));
  writeOld(path.join(cast, 'manifest.json'), JSON.stringify({ name: 'Giang hồ', license: 'CC-BY 4.0 (Tác giả A)' }, null, 2));
  writePack(path.join(data, 'assets', 'furniture', 'wood'), ['desk-coord', 'prop-plant'], makePng({ w: 64, h: 40 }));
  writePack(path.join(data, 'assets', 'emotes', 'faces'), ['idea', 'star'], makePng({ w: 24, h: 24 }));
  await appearance.rescan();
  await appearance.updateConfig(next => {
    next.characterSet = 'cast';
    next.theme.furniture = 'wood';
    next.theme.emotes = 'faces';
    next.theme.preset = 'night';
    next.rooms.dept0 = { name: 'Kho', color: '#112233' };
    next.characters.byType.tester = 'Sage';
    next.characters.bySession['claude:abc'] = 'hero';
  });
}

test('export then import into an empty office gives the same config and the same files', async () => {
  const A = mkTmp('office-app-ex-a-');
  await seedOffice(A);
  const bundle = await exportLook('sessions=0');
  assert.strictEqual(bundle.format, 'claude-office-appearance');
  assert.strictEqual(bundle.version, 1);
  assert.ok(!Object.hasOwn(bundle.config.characters, 'bySession'), 'session picks stay home by default');
  assert.deepStrictEqual(bundle.skipped, []);
  assert.ok(!bundle.assets.some(a => a.pack === 'default'), 'the built-in set is never exported');
  assert.deepStrictEqual(bundle.manifests, [{ kind: 'characters', pack: 'cast', data: { name: 'Giang hồ', license: 'CC-BY 4.0 (Tác giả A)' } }]);
  assert.strictEqual((await exportLook('sessions=1')).config.characters.bySession['claude:abc'], 'hero');
  const cfgA = JSON.parse(fs.readFileSync(path.join(A, 'appearance.json'), 'utf8'));
  const filesA = treeOf(path.join(A, 'assets'));

  const B = mkTmp('office-app-ex-b-');
  initModule(B);
  await appearance.rescan();
  const checked = await checkImport(copyOf(bundle));
  const s = checked.body;
  assert.match(s.importId, /^[a-z0-9]{16}$/);
  assert.deepStrictEqual([s.newCount, s.conflictCount], [3, 0]);
  assert.deepStrictEqual(s.quota, { keep: true, overwrite: true });
  assert.deepStrictEqual(s.warnings, []);
  assert.deepStrictEqual(s.configChanges, ['characterSet', 'byType', 'rooms', 'theme']);
  assert.strictEqual(s.packs.find(p => p.pack === 'cast').license, 'CC-BY 4.0 (Tác giả A)');
  assert.deepStrictEqual(treeOf(path.join(B, 'assets'), { all: true }), {}, 'nothing written by the check');

  const done = (await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'all' })).body;
  assert.deepStrictEqual([done.imported, done.overwritten, done.kept, done.config], [3, 0, 0, true]);
  assert.deepStrictEqual(treeOf(path.join(B, 'assets')), filesA, 'same PNGs and manifest.json, byte for byte');
  const cfgB = JSON.parse(fs.readFileSync(path.join(B, 'appearance.json'), 'utf8'));
  assert.deepStrictEqual(cfgB.characters.bySession, {}, 'no session picks came along');
  delete cfgA.characters.bySession;
  delete cfgB.characters.bySession;
  assert.deepStrictEqual(cfgB, cfgA);
  assert.strictEqual(appearance.snapshot().appearance.characterSet, 'cast', 'the imported set is in use at once');
  assert.ok(appearance.getCatalog().filter(e => !e.builtin).every(e => e.valid && e.source === 'upload'));
  // Held no more: the same id cannot be committed twice.
  const again = await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'all' });
  assert.strictEqual(again.status, 410);
  assert.strictEqual(again.body.errorKey, 'AgentOffice.Appearance.Import.Error.Gone');
});

test('import: one fake PNG refuses the whole bundle at the check; nothing in data/ changes', async () => {
  const data = mkTmp('office-app-im-bad-');
  initModule(data);
  writePack(path.join(data, 'assets', 'characters', 'mine', 'hero'));
  await appearance.rescan();
  await appearance.updateConfig(next => { next.rooms.hall.name = 'Sảnh'; });
  const before = treeOf(data, { all: true });
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const assets = [...bundleSet('good', ['a']), ...bundleSet('bad', ['b'])];
  assets[assets.length - 1].data = jpg.toString('base64');
  await rejectsWith(checkImport(bundleOf(assets)), 'AgentOffice.Appearance.Error.BadPng');
  const one = over => bundleOf([{ ...bundleSet('p', ['a'])[0], ...over }]);
  const cases = [
    [{ ...bundleOf([]), format: 'zip' }, 'AgentOffice.Appearance.Import.Error.Format'],
    [{ ...bundleOf([]), version: 2 }, 'AgentOffice.Appearance.Import.Error.Format'],
    [one({ pack: '../x' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ file: '../../server.js' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ file: 'a/../../idle.png' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ file: 'idle.png' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ kind: 'sounds' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ pack: 'Default' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ pack: 'default' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ pack: 'nul' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ file: 'con/idle.png' }), 'AgentOffice.Appearance.Import.Error.Item'],
    [one({ data: makePng({ w: 1024, h: 1024 }).toString('base64') }), 'AgentOffice.Appearance.Error.BadPng'],
    [one({ data: 'not base64!' }), 'AgentOffice.Appearance.Error.BadPng'],
    [bundleOf([...bundleSet('p', ['a']), bundleSet('p', ['a'])[0]]), 'AgentOffice.Appearance.Import.Error.Item'],
    [bundleOf(bundleSet('p', ['a']).slice(1)), 'AgentOffice.Appearance.Error.MissingPose'],
    [bundleOf([...bundleSet('p', ['hero']), ...bundleSet('p', ['Hero'])]), 'AgentOffice.Appearance.Error.CaseClash'],
    [bundleOf(bundleSet('p', ['a']), { characters: { byType: { tester: 'con' } } }), 'AgentOffice.Appearance.Import.Error.Config'],
    [bundleOf(bundleSet('p', ['a']), {}, { manifests: [{ kind: 'characters', pack: 'other', data: { name: 'x' } }] }), 'AgentOffice.Appearance.Import.Error.Item'],
    [bundleOf(bundleSet('p', ['a']), {}, { manifests: [{ kind: 'characters', pack: 'p', data: { name: 'x', script: 'y' } }] }), 'AgentOffice.Appearance.Import.Error.Item'],
    [bundleOf(bundleSet('p', ['a']), {}, { manifests: [{ kind: 'characters', pack: 'p', data: { license: 'x'.repeat(5000) } }] }), 'AgentOffice.Appearance.Import.Error.Item'],
  ];
  for (const [bundle, key] of cases) await rejectsWith(checkImport(bundle), key, JSON.stringify(bundle).slice(0, 200));
  assert.deepStrictEqual(treeOf(data, { all: true }), before, 'data/ untouched');
  // A refused check holds nothing: the next one goes through.
  assert.ok((await checkImport(bundleOf(bundleSet('fine', ['a'])))).body.importId);
});

test('import merges: sets the bundle lacks stay; keep leaves a same-name set alone; overwrite moves it to .bak', async () => {
  const data = mkTmp('office-app-im-merge-');
  initModule(data);
  const chars = path.join(data, 'assets', 'characters');
  writePack(path.join(chars, 'a', 'hero'));
  writePack(path.join(chars, 'b', 'hero'));
  await appearance.rescan();

  let s = (await checkImport(bundleOf(bundleSet('c', ['ninja'])))).body;
  await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'all' });
  assert.deepStrictEqual(ls(chars).filter(n => !n.startsWith('.')), ['a', 'b', 'c']);

  // b again, with another character: keep leaves the local b exactly as it was.
  const bFiles = treeOf(path.join(chars, 'b'));
  const other = makePng({ w: 40, h: 40 });
  s = (await checkImport(bundleOf([...bundleSet('b', ['monk'], other), ...bundleSet('d', ['monk'], other)]))).body;
  assert.deepStrictEqual([s.newCount, s.conflictCount], [1, 1]);
  assert.strictEqual(s.packs.find(p => p.pack === 'b').conflict, true);
  const kept = (await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'assets' })).body;
  assert.deepStrictEqual([kept.imported, kept.kept], [1, 1]);
  assert.deepStrictEqual(treeOf(path.join(chars, 'b')), bFiles, 'keep: not overwritten');
  assert.deepStrictEqual(ls(chars).filter(n => !n.startsWith('.')), ['a', 'b', 'c', 'd']);

  // Overwrite: the old b is kept under data/assets/.bak/<importId>/characters/b.
  s = (await checkImport(bundleOf(bundleSet('b', ['monk'], other)))).body;
  const over = (await commitImport({ importId: s.importId, onConflict: 'overwrite', scope: 'assets' })).body;
  assert.deepStrictEqual([over.imported, over.overwritten], [1, 1]);
  assert.deepStrictEqual(ls(path.join(chars, 'b')), ['.uploaded', 'monk']);
  assert.deepStrictEqual(treeOf(path.join(data, 'assets', '.bak', s.importId, 'characters', 'b')), bFiles);
  assert.deepStrictEqual(ls(chars).filter(n => n.startsWith('.')), [], 'no import folders left');
  assert.ok(appearance.getCatalog().filter(e => !e.builtin).every(e => e.valid));

  // Only the three newest .bak folders are kept.
  const ids = [s.importId];
  for (let i = 0; i < 3; i++) {
    await new Promise(r => setTimeout(r, 30)); // distinct folder times
    const next = (await checkImport(bundleOf(bundleSet('b', ['monk'], makePng({ w: 41 + i, h: 40 }))))).body;
    await commitImport({ importId: next.importId, onConflict: 'overwrite', scope: 'assets' });
    ids.push(next.importId);
  }
  assert.deepStrictEqual(ls(path.join(data, 'assets', '.bak')), ids.slice(1).sort());
});

test('import scope assets keeps appearance.json byte for byte; scope all keeps this machine\'s bySession', async () => {
  const data = mkTmp('office-app-im-scope-');
  initModule(data);
  await appearance.rescan();
  await appearance.updateConfig(next => { next.characters.bySession['claude:here'] = 'robot'; next.rooms.hall.name = 'Nhà'; });
  await appearance.updateConfig(next => { next.rooms.dept1.name = 'Hai'; });
  const file = path.join(data, 'appearance.json');
  const before = fs.readFileSync(file);
  const bakBefore = fs.readFileSync(`${file}.bak`);
  const config = { rooms: { hall: { name: 'Sảnh khác' } }, theme: { preset: 'light' } };
  let s = (await checkImport(bundleOf(bundleSet('only', ['a']), config))).body;
  assert.ok(s.configChanges.includes('rooms') && !s.configChanges.includes('bySession'));
  const r = (await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'assets' })).body;
  assert.strictEqual(r.config, false);
  assert.ok(fs.readFileSync(file).equals(before), 'appearance.json unchanged');
  assert.ok(fs.readFileSync(`${file}.bak`).equals(bakBefore), 'and no new .bak for it');
  assert.ok(ls(path.join(data, 'assets', 'characters')).includes('only'));

  s = (await checkImport(bundleOf(bundleSet('only2', ['a']), config))).body;
  await commitImport({ importId: s.importId, onConflict: 'keep' }); // scope defaults to all
  const cfg = appearance.getConfig();
  assert.strictEqual(cfg.rooms.hall.name, 'Sảnh khác');
  assert.strictEqual(cfg.rooms.dept1.name, null, 'the bundle config replaces this one');
  assert.strictEqual(cfg.theme.preset, 'light');
  assert.deepStrictEqual({ ...cfg.characters.bySession }, { 'claude:here': 'robot' }, 'kept from this machine');
  assert.ok(fs.readFileSync(`${file}.bak`).equals(before), 'the config before the import is the .bak');

  // A bundle that carries bySession replaces it.
  s = (await checkImport(bundleOf([], { characters: { bySession: { 'gemini@laptop:x': 'zombie' } } }))).body;
  assert.ok(s.hasSessions && s.configChanges.includes('bySession'));
  await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'all' });
  assert.deepStrictEqual({ ...appearance.getConfig().characters.bySession }, { 'gemini@laptop:x': 'zombie' });
  await rejectsWith(commitImport({ importId: 'x', onConflict: 'merge', scope: 'all' }), 'AgentOffice.Appearance.Import.Error.Choice');
  await rejectsWith(commitImport({ importId: 'x', onConflict: 'keep', scope: 'config' }), 'AgentOffice.Appearance.Import.Error.Choice');
});

test('import: a rename held forever on the second set undoes the first; held twice then free goes through', async () => {
  const data = mkTmp('office-app-im-busy-');
  initModule(data);
  const chars = path.join(data, 'assets', 'characters');
  writePack(path.join(chars, 'bb-two', 'old'));
  await appearance.rescan();
  await appearance.updateConfig(next => { next.rooms.hall.name = 'Trước'; });
  const cfgFile = path.join(data, 'appearance.json');
  const cfgBefore = fs.readFileSync(cfgFile);
  const before = treeOf(path.join(data, 'assets'));
  const bundle = bundleOf([...bundleSet('aa-one', ['hero']), ...bundleSet('bb-two', ['hero'])], { rooms: { hall: { name: 'Sau' } } });
  const realRename = fs.promises.rename;
  const busy = () => Object.assign(new Error('resource busy'), { code: 'EBUSY' });
  try {
    const s = (await checkImport(copyOf(bundle))).body;
    fs.promises.rename = async (a, b) => { if (path.basename(a).endsWith('-bb-two')) throw busy(); return realRename(a, b); };
    await rejectsWith(commitImport({ importId: s.importId, onConflict: 'overwrite', scope: 'all' }), 'AgentOffice.Appearance.Error.Busy');
    fs.promises.rename = realRename;
    assert.deepStrictEqual(ls(chars), ['bb-two'], 'aa-one undone, bb-two back, no import folders');
    assert.deepStrictEqual(treeOf(path.join(data, 'assets')), before);
    assert.ok(fs.readFileSync(cfgFile).equals(cfgBefore), 'appearance.json unchanged');
    assert.deepStrictEqual(ls(path.join(data, 'assets', '.bak')), [], 'nothing left in .bak');
    await appearance.rescan();
    assert.deepStrictEqual(appearance.getCatalog().filter(e => !e.builtin).map(e => [e.id, e.valid]), [['bb-two', true]]);

    // The bundle is still held: close Explorer, retry. Busy twice, then free.
    let fails = 2;
    fs.promises.rename = async (a, b) => { if (fails > 0) { fails--; throw busy(); } return realRename(a, b); };
    const done = (await commitImport({ importId: s.importId, onConflict: 'overwrite', scope: 'all' })).body;
    assert.strictEqual(fails, 0);
    assert.deepStrictEqual([done.imported, done.overwritten], [2, 1]);
    assert.deepStrictEqual(ls(chars), ['aa-one', 'bb-two']);
    assert.strictEqual(appearance.getConfig().rooms.hall.name, 'Sau');
  } finally {
    fs.promises.rename = realRename;
  }
});

test('import: a second check while one is held is 409; an expired or unknown id is 410; cancel frees it', async () => {
  const data = mkTmp('office-app-im-lock-');
  initModule(data);
  await appearance.rescan();
  const first = (await checkImport(bundleOf(bundleSet('one', ['a'])))).body;
  const second = await checkImport(bundleOf(bundleSet('two', ['a'])));
  assert.strictEqual(second.status, 409);
  assert.strictEqual(second.body.ok, false);
  assert.strictEqual(second.body.errorKey, 'AgentOffice.Appearance.Import.Error.Busy');
  const wrong = await commitImport({ importId: 'zzzzzzzzzzzzzzzz', onConflict: 'keep', scope: 'all' });
  assert.strictEqual(wrong.status, 410);
  await cancelImport({ importId: 'zzzzzzzzzzzzzzzz' });
  assert.strictEqual((await checkImport(bundleOf([]))).status, 409, 'a wrong id cancels nothing');
  await cancelImport({ importId: first.importId });
  const gone = await commitImport({ importId: first.importId, onConflict: 'keep', scope: 'all' });
  assert.strictEqual(gone.status, 410);

  // Two checks at once: one is held, the other turned away.
  const both = await Promise.all([checkImport(bundleOf(bundleSet('x1', ['a']))), checkImport(bundleOf(bundleSet('x2', ['a'])))]);
  assert.deepStrictEqual(both.map(r => r.status || 200).sort(), [200, 409]);
  const held = both.find(r => !r.status).body;
  // Five minutes later the held bundle is gone.
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 5 * 60 * 1000 + 1;
    const late = await commitImport({ importId: held.importId, onConflict: 'keep', scope: 'all' });
    assert.strictEqual(late.status, 410);
    assert.strictEqual(late.body.errorKey, 'AgentOffice.Appearance.Import.Error.Gone');
    assert.ok((await checkImport(bundleOf([]))).body.importId, 'an expired hold does not block the next check');
  } finally {
    Date.now = realNow;
  }
  assert.ok(!ls(path.join(data, 'assets', 'characters')).some(n => n === 'x1' || n === 'x2'));
});

test('export leaves out what the catalog does not list as valid, lists it in skipped, and the bundle imports', async () => {
  const A = mkTmp('office-app-ex-skip-');
  initModule(A);
  writePack(path.join(A, 'assets', 'emotes', 'huge'), ['idea'], makePng({ w: 1024, h: 1024 }));
  writePack(path.join(A, 'assets', 'emotes', 'fine'), ['idea', 'star'], makePng({ w: 24, h: 24 }));
  const cast = path.join(A, 'assets', 'characters', 'mixed');
  writePack(path.join(cast, 'good'));
  writePack(path.join(cast, 'big'), appearance.REQUIRED_POSES, makePng({ w: 600, h: 600 }));
  writePack(path.join(cast, 'half'), ['idle']);
  writeOld(path.join(cast, 'good', 'interact.png'), makePng());
  await appearance.rescan();
  const bundle = await exportLook();
  assert.deepStrictEqual([...new Set(bundle.assets.map(a => `${a.kind}/${a.pack}`))].sort(), ['characters/mixed', 'emotes/fine']);
  assert.ok(bundle.assets.filter(a => a.pack === 'mixed').every(a => a.file.startsWith('good/') && !a.file.endsWith('interact.png')));
  const skipped = bundle.skipped.map(s => `${s.kind}/${s.pack}/${s.file}:${s.reason}`).sort();
  assert.deepStrictEqual(skipped, [
    'characters/mixed/big/back.png:dimensions', 'characters/mixed/big/idle.png:dimensions',
    'characters/mixed/big/talk.png:dimensions', 'characters/mixed/big/think.png:dimensions',
    'characters/mixed/half/:missing-pose', 'emotes/huge/idea.png:dimensions',
  ]);
  const B = mkTmp('office-app-ex-skip-b-');
  initModule(B);
  await appearance.rescan();
  const s = (await checkImport(copyOf(bundle))).body;
  await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'all' });
  assert.deepStrictEqual(appearance.getCatalog().filter(e => !e.builtin).map(e => [e.id, e.valid]), [['mixed', true], ['fine', true]]);
});

test('import: room names are taken as text; a colour that is not #RRGGBB refuses the whole bundle', async () => {
  const data = mkTmp('office-app-im-xss-');
  initModule(data);
  await appearance.rescan();
  const evil = '<img src=x onerror=alert(1)>';
  const s = (await checkImport(bundleOf([], { rooms: { hall: { name: evil } } }))).body;
  await commitImport({ importId: s.importId, onConflict: 'keep', scope: 'all' });
  assert.strictEqual(appearance.getConfig().rooms.hall.name, evil, 'stored as typed; pages set it with textContent');
  const refused = [{ rooms: { dept0: { color: 'red;background:url(x)' } } }, { theme: { vars: { '--bg': 'url(x)' } } },
    { theme: { furniture: '../x' } }, { characterSet: 'Bad Set' }, JSON.parse('{"characters":{"bySession":{"__proto__":"robot"}}}')];
  for (const config of refused) {
    await rejectsWith(checkImport(bundleOf(bundleSet('never', ['a']), config)), 'AgentOffice.Appearance.Import.Error.Config', JSON.stringify(config));
  }
  assert.ok(!ls(path.join(data, 'assets', 'characters')).includes('never'));
  assert.strictEqual(appearance.getConfig().rooms.dept0.color, null);
});

test('import check of a ~25 MB bundle never blocks the event loop for 100 ms', { timeout: 60000 }, async () => {
  const data = mkTmp('office-app-im-perf-');
  initModule(data);
  await appearance.rescan();
  // 48 PNGs of ~400 KB (random image data: the check walks chunks and CRCs, it does not decode):
  // about 19 MB of PNG, 25 MB as base64, under the 20 MB asset quota.
  const bigPng = () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(96, 0); ihdr.writeUInt32BE(128, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
      chunk('IDAT', crypto.randomBytes(400 * 1024)), chunk('IEND')]);
  };
  const assets = [];
  for (let set = 0; set < 3; set++) {
    for (let c = 0; c < 4; c++) {
      for (const p of appearance.REQUIRED_POSES) assets.push({ kind: 'characters', pack: `big-${set}`, file: `c${c}/${p}.png`, data: bigPng().toString('base64') });
    }
  }
  const bundle = bundleOf(assets);
  assert.ok(JSON.stringify(bundle).length > 25 * 1000 * 1000);
  const h = monitorEventLoopDelay({ resolution: 5 });
  h.enable();
  const s = (await checkImport(bundle)).body;
  h.disable();
  assert.ok(s.importId, 'checked and held');
  assert.deepStrictEqual(s.quota, { keep: true, overwrite: true });
  assert.ok(h.max / 1e6 < 100, `event loop blocked ${Math.round(h.max / 1e6)} ms`);
  await cancelImport({ importId: s.importId });
});

test('server: export needs the page token, is JSON and never served raw; an office exported imports into another', { timeout: 90000 }, async () => {
  assert.strictEqual(await callRoute('/appearance/export'), null, 'handleRaw does not answer the export');
  const tmpA = mkTmp('office-app-srv-ex-a-');
  let child = await startServer(tmpA);
  let stateA;
  let bundleText;
  try {
    const token = fs.readFileSync(path.join(tmpA, '.claude', '.office-page-token'), 'utf8').trim();
    const auth = { 'x-office-token': token };
    const src = path.join(BUILTIN, 'femalePerson');
    const uploadId = 'e'.repeat(16);
    for (const f of fs.readdirSync(src).filter(n => appearance.POSES.includes(n.slice(0, -4)))) {
      await post('/appearance/assets/upload', { kind: 'characters', pack: 'my-person', uploadId,
        file: `femalePerson/${f}`, data: fs.readFileSync(path.join(src, f)).toString('base64') }, auth);
    }
    assert.strictEqual((await post('/appearance/assets/commit', { kind: 'characters', pack: 'my-person', uploadId }, auth)).status, 200);
    assert.strictEqual((await post('/appearance/character-set', { set: 'my-person' }, auth)).status, 200);
    assert.strictEqual((await post('/appearance/rooms', { rooms: { dept2: { name: 'Thiết kế', color: '#aa5500' } } }, auth)).status, 200);
    assert.strictEqual((await post('/appearance/theme', { preset: 'light', floor: 'wood' }, auth)).status, 200);

    assert.strictEqual((await request('/appearance/export?sessions=0')).status, 403, 'no token, no bundle');
    assert.strictEqual((await request(`/appearance/export?sessions=0&token=${encodeURIComponent(token)}`)).status, 403, 'a token in the URL is not accepted');
    const r = await request('/appearance/export?sessions=0', auth);
    assert.strictEqual(r.status, 200);
    assert.match(r.headers['content-type'], /^application\/json/);
    assert.strictEqual(r.headers['content-disposition'], undefined);
    bundleText = r.buf.toString('utf8');
    assert.strictEqual(JSON.parse(bundleText).assets.length, 14);
    stateA = (await request('/state')).json.appearance;
  } finally {
    await stopServer(child);
  }

  const tmpB = mkTmp('office-app-srv-ex-b-');
  child = await startServer(tmpB);
  try {
    const token = fs.readFileSync(path.join(tmpB, '.claude', '.office-page-token'), 'utf8').trim();
    const auth = { 'x-office-token': token };
    const huge = `{"bundle":"${'A'.repeat(33 * 1024 * 1024)}"}`;
    assert.strictEqual((await post('/appearance/import/check', huge, auth)).status, 413, '33 MB is over the import limit');
    assert.strictEqual((await post('/appearance/import/check', `{"bundle":${bundleText}}`, {})).status, 403, 'page token needed');
    const checked = await post('/appearance/import/check', `{"bundle":${bundleText}}`, auth);
    assert.strictEqual(checked.status, 200, JSON.stringify(checked.json));
    assert.strictEqual((await post('/appearance/import/check', `{"bundle":${bundleText}}`, auth)).status, 409);
    const done = await post('/appearance/import/commit', { importId: checked.json.importId, onConflict: 'keep', scope: 'all' }, auth);
    assert.strictEqual(done.status, 200, JSON.stringify(done.json));
    assert.strictEqual((await post('/appearance/import/commit', { importId: checked.json.importId, onConflict: 'keep', scope: 'all' }, auth)).status, 410);
    const stateB = (await request('/state')).json.appearance;
    for (const k of ['rooms', 'theme', 'characterSet', 'scheduler']) assert.deepStrictEqual(stateB[k], stateA[k], k);
    const set = (await request('/appearance/packs', auth)).json.packs.find(p => p.id === 'my-person');
    const img = await request(set.characters[0].urls.idle);
    assert.strictEqual(img.status, 200);
    assert.ok(img.buf.equals(fs.readFileSync(path.join(BUILTIN, 'femalePerson', 'idle.png'))));
  } finally {
    await stopServer(child);
  }
});

// ---------- multi-frame VFX (32 frames) and character sprite sheets (30-60 frames) ----------
test('sanitizeAnim: accepts 32-frame 8x4 VFX and 60-frame 10x6 character sheet with configurable fps, drops invalid fields', () => {
  const anim = appearance.sanitizeAnim({
    vfx: { cols: 8, rows: 4, frames: 32, fps: 30 },
    sprite: {
      cols: 10, rows: 6, frames: 60, fps: 20,
      clips: {
        idle: [0, 5],
        walk: { start: 6, end: 15 },
        attack: [16, 47],
        hit: [48, 51],
        ko: [52, 55],
        cheer: [56, 58, 59],
        back: 59,
        badClip: [0, 2],
        __proto__: [0, 1],
      },
    },
  });
  assert.deepStrictEqual(anim.vfx, { cols: 8, rows: 4, frames: 32, impactFrame: 12, fps: 30 });
  assert.strictEqual(anim.sprite.cols, 10);
  assert.strictEqual(anim.sprite.rows, 6);
  assert.strictEqual(anim.sprite.frames, 60);
  assert.strictEqual(anim.sprite.fps, 20);
  assert.deepStrictEqual(anim.sprite.clips.idle, [0, 1, 2, 3, 4, 5]);
  assert.strictEqual(anim.sprite.clips.walk.length, 10);
  assert.strictEqual(anim.sprite.clips.attack.length, 32);
  assert.deepStrictEqual(anim.sprite.clips.cheer, [56, 58, 59]);
  assert.deepStrictEqual(anim.sprite.clips.back, [59]);
  assert.strictEqual(anim.sprite.clips.badClip, undefined);

  // Default fps is 10 when omitted or out of range (1..60).
  const defFps = appearance.sanitizeAnim({
    vfx: { cols: 8, rows: 4, frames: 32, fps: 120 },
    sprite: { cols: 8, rows: 8, frames: 60, clips: { idle: [0, 3] } },
  });
  assert.strictEqual(defFps.vfx.fps, 10);
  assert.strictEqual(defFps.sprite.fps, 10);

  assert.strictEqual(appearance.sanitizeAnim({ vfx: { cols: 100, rows: 1 } }), null);
  assert.strictEqual(appearance.sanitizeAnim({ sprite: { cols: 8, rows: 8, frames: 65, clips: { idle: [0, 1] } } }), null);
  assert.strictEqual(appearance.sanitizeAnim({ sprite: { cols: 8, rows: 8, frames: 60, clips: { idle: [0, 60] } } }), null);
});

test('catalog & serve: user character with 60-frame sheet.png + 32-frame vfx.png + anim.json', async () => {
  const data = mkTmp('office-app-atlas-');
  const setDir = path.join(data, 'assets', 'characters', 'hd-pack');
  const heroDir = path.join(setDir, 'hero');
  const bossDir = path.join(setDir, 'boss');

  // Set-level manifest provides default 8x4 (32-frame @ 20fps) VFX + 10x6 (60-frame @ 20fps) character sheet layout.
  writeOld(path.join(setDir, 'manifest.json'), JSON.stringify({
    name: 'HD Pack',
    skills: { hero: 'Kamehameha', boss: 'Final Flash' },
    anim: {
      vfx: { cols: 8, rows: 4, frames: 32, impactFrame: 14, fps: 20 },
      sprite: { cols: 10, rows: 6, frames: 60, fps: 20, clips: { idle: [0, 5], walk: [6, 17], attack: [18, 49] } },
    },
  }));
  // hero inherits set-level anim and only needs idle.png + sheet.png + vfx.png
  writeOld(path.join(heroDir, 'idle.png'), makePng({ w: 96, h: 128 }));
  writeOld(path.join(heroDir, 'sheet.png'), makePng({ w: 1280, h: 960 }));
  writeOld(path.join(heroDir, 'vfx.png'), makePng({ w: 1024, h: 384 }));

  // boss overrides impactFrame, fps (30fps), skill and adds ko clip via per-character anim.json
  writeOld(path.join(bossDir, 'idle.png'), makePng({ w: 96, h: 128 }));
  writeOld(path.join(bossDir, 'sheet.png'), makePng({ w: 1280, h: 960 }));
  writeOld(path.join(bossDir, 'vfx.png'), makePng({ w: 1024, h: 384 }));
  writeOld(path.join(bossDir, 'anim.json'), JSON.stringify({
    skill: 'Hakai',
    vfx: { cols: 8, rows: 4, frames: 32, impactFrame: 20, fps: 30 },
    sprite: { cols: 10, rows: 6, frames: 60, fps: 30, clips: { ko: [54, 59] } },
  }));

  // Character in a separate set without anim.sprite still requires all 4 core poses even if sheet.png exists
  const rawSetDir = path.join(data, 'assets', 'characters', 'raw-pack');
  writeOld(path.join(rawSetDir, 'only-sheet', 'idle.png'), makePng({ w: 96, h: 128 }));
  writeOld(path.join(rawSetDir, 'only-sheet', 'sheet.png'), makePng({ w: 1280, h: 960 }));

  initModule(data);
  await appearance.rescan();

  const hd = appearance.getCatalog().find(e => e.id === 'hd-pack');
  assert.strictEqual(hd.valid, true);
  const hero = hd.characters.find(c => c.id === 'hero');
  assert.strictEqual(hero.valid, true);
  assert.strictEqual(hero.sheet.cols, 10);
  assert.strictEqual(hero.sheet.rows, 6);
  assert.strictEqual(hero.sheet.frames, 60);
  assert.strictEqual(hero.sheet.fps, 20);
  assert.strictEqual(hero.sheet.clips.attack.length, 32);
  assert.strictEqual(hero.skill, 'Kamehameha');
  assert.deepStrictEqual(hero.vfxMeta, { cols: 8, rows: 4, frames: 32, impactFrame: 14, fps: 20 });
  assert.match(hero.sheet.url, /^\/user-assets\/characters\/hd-pack\/hero\/sheet\.png\?v=/);
  assert.match(hero.vfx, /^\/user-assets\/characters\/hd-pack\/hero\/vfx\.png\?v=/);

  const boss = hd.characters.find(c => c.id === 'boss');
  assert.strictEqual(boss.valid, true);
  assert.strictEqual(boss.skill, 'Hakai');
  assert.strictEqual(boss.vfxMeta.impactFrame, 20);
  assert.strictEqual(boss.vfxMeta.fps, 30);
  assert.strictEqual(boss.sheet.fps, 30);
  assert.deepStrictEqual(boss.sheet.clips.ko, [54, 55, 56, 57, 58, 59]);
  assert.strictEqual(boss.sheet.clips.attack.length, 32, 'inherited clips are merged');

  const rawSet = appearance.getCatalog().find(e => e.id === 'raw-pack');
  assert.strictEqual(rawSet.characters[0].valid, false);
  assert.strictEqual(rawSet.characters[0].reason, 'missing-pose');

  // Atlas PNGs (>512px) serve with HTTP 200; anim.json is never served directly.
  assert.strictEqual((await callRoute('/user-assets/characters/hd-pack/hero/sheet.png')).status, 200);
  assert.strictEqual((await callRoute('/user-assets/characters/hd-pack/hero/vfx.png')).status, 200);
  assert.strictEqual((await callRoute('/user-assets/characters/hd-pack/boss/anim.json')).status, 404);
});
