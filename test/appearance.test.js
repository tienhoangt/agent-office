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
  assert.deepStrictEqual(c.characters.coordinatorPool, ['malePerson', 'my-pack'], 'unknown-but-well-formed packs are kept');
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

test('sanitize: pack names reject Windows devices and built-ins in another case', () => {
  for (const bad of ['con', 'nul', 'com1', 'lpt9', 'aux', 'maleperson', 'ROBOT', 'Foo', '-x', 'a_b', '']) {
    assert.ok(!appearance.userPackNameOk(bad), bad);
  }
  for (const ok of ['my-pack', 'p1', 'console', 'auxiliary']) assert.ok(appearance.userPackNameOk(ok), ok);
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
test('catalog: dropped-in packs are checked like uploads; bad ones are listed but never served', async () => {
  const data = mkTmp('office-app-cat-');
  const chars = path.join(data, 'assets', 'characters');
  initModule(data);
  writePack(path.join(chars, 'good-pack'), ['idle', 'back', 'think', 'talk', 'walk0']);
  writeOld(path.join(chars, 'good-pack', 'manifest.json'), JSON.stringify({ name: 'Tốt', license: 'CC0' }));
  writePack(path.join(chars, 'fake-pack'));
  writeOld(path.join(chars, 'fake-pack', 'talk.png'), Buffer.from('not a png at all'));
  writePack(path.join(chars, 'big-pack'));
  writeOld(path.join(chars, 'big-pack', 'idle.png'), makePng({ w: 600, h: 600 }));
  writePack(path.join(chars, 'tail-pack'));
  writeOld(path.join(chars, 'tail-pack', 'idle.png'), makePng({ trailing: Buffer.from('junk') }));
  writePack(path.join(chars, 'zero-pack'));
  writeOld(path.join(chars, 'zero-pack', 'back.png'), Buffer.alloc(0));
  writePack(path.join(chars, 'short-pack'), ['idle', 'back', 'think']);
  writePack(path.join(chars, 'maleperson'));
  writePack(path.join(chars, '.staging-abc'));
  writePack(path.join(chars, 'fresh-pack'));
  fs.writeFileSync(path.join(chars, 'fresh-pack', 'idle.png'), makePng()); // still being copied
  writePack(path.join(data, 'assets', 'emotes', 'my-emotes'), ['idea', 'star']);

  await appearance.rescan();
  const byId = new Map(appearance.getCatalog().filter(e => !e.builtin).map(e => [`${e.kind}/${e.id}`, e]));
  const good = byId.get('characters/good-pack');
  assert.strictEqual(good.valid, true);
  assert.strictEqual(good.name, 'Tốt');
  assert.match(good.urls.idle, /^\/user-assets\/characters\/good-pack\/idle\.png\?v=\d+(\.\d+)?-\d+$/);
  assert.match(good.urls.walk4, /\/walk0\.png\?v=/);
  assert.match(good.urls.cheer0, /\/idle\.png\?v=/);
  for (const [id, reason] of [['fake-pack', 'bad-file'], ['big-pack', 'bad-file'], ['tail-pack', 'bad-file'],
    ['zero-pack', 'bad-file'], ['short-pack', 'missing-pose'], ['maleperson', 'name']]) {
    const e = byId.get(`characters/${id}`);
    assert.ok(e, id);
    assert.strictEqual(e.valid, false, id);
    assert.strictEqual(e.reason, reason, id);
  }
  assert.strictEqual(byId.get('characters/fake-pack').files.find(f => f.file === 'talk.png').reason, 'not-png');
  assert.strictEqual(byId.get('characters/big-pack').files.find(f => f.file === 'idle.png').reason, 'dimensions');
  assert.strictEqual(byId.get('characters/zero-pack').files.find(f => f.file === 'back.png').reason, 'empty');
  assert.ok(!byId.has('characters/.staging-abc'));
  assert.ok(!byId.has('characters/fresh-pack'), 'a pack still being copied waits for the next pass');
  assert.strictEqual(byId.get('emotes/my-emotes').valid, true);
  assert.ok(appearance.getCatalog().some(e => e.builtin && e.id === 'robot' && e.urls.idle === '/assets/characters/robot/idle.png'));

  const ok = await callRoute(good.urls.idle.split('?')[0]);
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.headers['Content-Type'], 'image/png');
  assert.strictEqual(ok.headers['Cache-Control'], 'public, max-age=31536000, immutable');
  assert.ok(!('ETag' in ok.headers));
  for (const p of ['/user-assets/characters/fake-pack/idle.png', '/user-assets/characters/big-pack/back.png',
    '/user-assets/characters/tail-pack/back.png', '/user-assets/characters/zero-pack/idle.png',
    '/user-assets/characters/maleperson/idle.png', '/user-assets/characters/malePerson/idle.png',
    '/user-assets/characters/good-pack/IDLE.png', '/user-assets/characters/good-pack/idle.svg',
    '/user-assets/characters/good-pack/../good-pack/idle.png', '/user-assets/characters/%2e%2e/good-pack/idle.png',
    '/user-assets/characters/good-pack/%2e%2e%2fidle.png', '/user-assets/characters/fresh-pack/idle.png',
    '/user-assets/sounds/good-pack/idle.png', '/user-assets/characters/good-pack/manifest.json']) {
    const r = await callRoute(p);
    assert.strictEqual(r.status, 404, p);
  }
  assert.strictEqual((await callRoute('/user-assets/characters/good-pack/idle.png', 'POST')).status, 405);
  assert.strictEqual(await callRoute('/state'), null, 'other paths are left to the server');

  // A file changed after the scan is not served until the next pass has checked it.
  writeOld(path.join(chars, 'good-pack', 'back.png'), makePng({ w: 64, h: 64 }));
  assert.strictEqual((await callRoute('/user-assets/characters/good-pack/back.png')).status, 404);
  const rev = appearance.getRev();
  await appearance.rescan();
  assert.ok(appearance.getRev() > rev, 'a changed catalog bumps rev');
  assert.strictEqual((await callRoute('/user-assets/characters/good-pack/back.png')).status, 200);
});

test('catalog: links and junctions out of data/assets are skipped', async () => {
  const data = mkTmp('office-app-link-');
  const outside = mkTmp('office-app-outside-');
  writePack(path.join(outside, 'loot'));
  initModule(data);
  const chars = path.join(data, 'assets', 'characters');
  fs.symlinkSync(path.join(outside, 'loot'), path.join(chars, 'evil-link'), 'junction');
  writePack(path.join(chars, 'mixed-pack'));
  let fileLink = true;
  try { fs.symlinkSync(path.join(outside, 'loot', 'idle.png'), path.join(chars, 'mixed-pack', 'walk0.png'), 'file'); } catch { fileLink = false; } // needs Developer Mode on Windows
  await appearance.rescan();
  const ids = appearance.getCatalog().filter(e => !e.builtin).map(e => e.id);
  assert.ok(!ids.includes('evil-link'));
  const mixed = appearance.getCatalog().find(e => e.id === 'mixed-pack');
  assert.strictEqual(mixed.valid, true);
  assert.ok(!mixed.files.some(f => f.file === 'walk0.png'), `file link listed (link created: ${fileLink})`);
  assert.strictEqual((await callRoute('/user-assets/characters/evil-link/idle.png')).status, 404);
  assert.strictEqual((await callRoute('/user-assets/characters/mixed-pack/walk0.png')).status, 404);
});

test('catalog: packs past the 50-pack quota are marked quota, in name order', async () => {
  const data = mkTmp('office-app-quota-');
  initModule(data);
  const png = makePng();
  for (let i = 0; i < 51; i++) writePack(path.join(data, 'assets', 'characters', `q-${String(i).padStart(2, '0')}`), undefined, png);
  await appearance.rescan();
  const user = appearance.getCatalog().filter(e => !e.builtin);
  assert.strictEqual(user.filter(e => e.valid).length, 50);
  const over = user.filter(e => !e.valid);
  assert.deepStrictEqual(over.map(e => [e.id, e.reason]), [['q-50', 'quota']]);
  assert.strictEqual((await callRoute('/user-assets/characters/q-50/idle.png')).status, 404);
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
  assert.deepStrictEqual(Object.keys(snap.appearance).sort(), ['assign', 'rev', 'rooms', 'theme']);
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

    // Copy a shipped pack as a user pack, as Explorer would (file times kept).
    const dest = path.join(tmp, 'data', 'assets', 'characters', 'test-pack');
    fs.cpSync(path.join(BUILTIN, 'robot'), dest, { recursive: true, preserveTimestamps: true });
    for (const f of fs.readdirSync(dest)) fs.utimesSync(path.join(dest, f), OLD, OLD);
    const start = Date.now();
    let pack = null;
    while (!pack && Date.now() - start < 12000) {
      const r = await request('/appearance/packs', auth);
      assert.strictEqual(r.status, 200);
      pack = r.json.packs.find(p => p.id === 'test-pack' && p.valid);
      if (!pack) await new Promise(r2 => setTimeout(r2, 500));
    }
    assert.ok(pack, 'test-pack listed as valid within the scan interval');
    assert.ok(pack.files.some(f => f.file === 'interact.png' && f.reason === 'name'), 'unknown file names are flagged');
    assert.strictEqual((await request('/user-assets/characters/test-pack/interact.png')).status, 404, 'and never served');
    const img = await request(pack.urls.idle);
    assert.strictEqual(img.status, 200);
    assert.strictEqual(img.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.strictEqual(img.headers['content-type'], 'image/png');
    assert.ok(img.buf.equals(fs.readFileSync(path.join(dest, 'idle.png'))));
    assert.strictEqual((await request('/user-assets/characters/test-pack/../../../server.js')).status, 404);
    const cfg = await request('/appearance/config', auth);
    assert.strictEqual(cfg.status, 200);
    assert.strictEqual(cfg.json.config.version, 1);
  } finally {
    child.kill();
    await new Promise(r => child.once('exit', r));
  }
});
