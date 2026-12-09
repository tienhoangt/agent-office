'use strict';
// The wuxia look that ships with the code: the kiemhiep colour preset, the stone floor, the built-in
// furniture pack (SVG under public/assets/furniture/kiemhiep) and the theme-bundle switch that sets
// the whole office look at once, plus export and import of a look that names the built-in pack.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const appearance = require('../lib/appearance');

const ROOT = path.join(__dirname, '..');
const PACK_DIR = path.join(ROOT, 'public', 'assets', 'furniture', 'kiemhiep');
const tmpRoots = [];
const mkTmp = prefix => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmpRoots.push(d); return d; };
test.after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

function initModule(dataDir) {
  const ctx = { DATA_DIR: dataDir, broadcast() {}, rehued: [], rehueDept(d) { this.rehued.push(d); } };
  appearance.init(ctx);
  return ctx;
}
const action = name => body => appearance.actions[name](body);
const setTheme = action('/appearance/theme');
const setRooms = action('/appearance/rooms');
const setBundle = action('/appearance/bundle');
const getConfig = () => appearance.gets['/appearance/config']();
const errKey = e => e && e.i18n && e.i18n.key;
const rejectsWith = (p, key, what) => assert.rejects(p, e => { assert.strictEqual(errKey(e), key, what); return true; });
const builtinPack = () => appearance.getCatalog().find(e => e.builtin && e.kind === 'furniture' && e.id === 'kiemhiep');

// A small valid PNG (the check reads chunks and CRCs, not pixels).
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
function makePng(w = 40, h = 28) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.alloc(h * (1 + w * 4)))), chunk('IEND')]);
}

test('the built-in furniture pack draws every slot as an SVG with the symbol\'s viewBox', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  for (const slot of appearance.FURNITURE_SLOTS) {
    const svg = fs.readFileSync(path.join(PACK_DIR, `${slot}.svg`), 'utf8');
    const symbol = new RegExp(`<symbol id="${slot}" viewBox="([^"]+)"`).exec(html);
    assert.ok(symbol, `index.html has the ${slot} symbol`);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="([^"]+)"/);
    assert.strictEqual(/viewBox="([^"]+)"/.exec(svg)[1], symbol[1], `${slot}: same viewBox as the symbol, so the layout holds`);
    assert.ok(!/<script|on[a-z]+=|href="(?!#)|<image|<foreignObject/i.test(svg), `${slot}: drawing only, nothing loaded or run`);
  }
});

test('catalog: the built-in pack is listed with versioned URLs; a user pack cannot take its name', async () => {
  const data = mkTmp('office-wuxia-cat-');
  initModule(data);
  // A folder dropped in under the built-in name is listed as a bad name and never served.
  const dropped = path.join(data, 'assets', 'furniture', 'kiemhiep');
  fs.mkdirSync(dropped, { recursive: true });
  fs.writeFileSync(path.join(dropped, 'desk-dev.png'), makePng());
  const old = (Date.now() - 60000) / 1000;
  fs.utimesSync(path.join(dropped, 'desk-dev.png'), old, old);
  await appearance.rescan();
  const pack = builtinPack();
  assert.ok(pack && pack.valid && pack.source === 'builtin');
  assert.deepStrictEqual(Object.keys(pack.urls).sort(), [...appearance.FURNITURE_SLOTS].sort());
  for (const [slot, url] of Object.entries(pack.urls)) assert.match(url, new RegExp(`^/assets/furniture/kiemhiep/${slot}\\.svg\\?v=\\d+-\\d+$`));
  const user = appearance.getCatalog().find(e => !e.builtin && e.kind === 'furniture' && e.id === 'kiemhiep');
  assert.deepStrictEqual([user.valid, user.reason], [false, 'name']);
  assert.ok(appearance.userPackOk('emotes', 'kiemhiep'), 'only the furniture name is taken');
  assert.ok(!appearance.userPackOk('furniture', 'kiemhiep'));
  await rejectsWith(appearance.actions['/appearance/assets/upload']({ kind: 'furniture', pack: 'kiemhiep', uploadId: 'up00000000000001',
    file: 'desk-dev.png', data: makePng().toString('base64') }), 'AgentOffice.Appearance.Error.BadName');
  // Delete only reaches the dropped folder; the built-in pack stays.
  await appearance.actions['/appearance/assets/delete']({ kind: 'furniture', pack: 'kiemhiep' });
  assert.ok(!fs.existsSync(dropped));
  assert.ok(builtinPack().valid);
  await rejectsWith(appearance.actions['/appearance/assets/delete']({ kind: 'furniture', pack: 'kiemhiep' }), 'AgentOffice.Appearance.Error.NotFound');
});

test('theme: the kiemhiep preset, the stone floor and the built-in pack are accepted; unknown ones are not', async () => {
  const data = mkTmp('office-wuxia-theme-');
  initModule(data);
  await appearance.rescan();
  assert.ok(appearance.PRESETS.includes('kiemhiep'));
  assert.ok(appearance.FLOORS.includes('stone'));
  await setTheme({ preset: 'kiemhiep', floor: 'stone', furniture: 'kiemhiep' });
  const th = appearance.getConfig().theme;
  assert.deepStrictEqual([th.preset, th.floor, th.furniture], ['kiemhiep', 'stone', 'kiemhiep']);
  assert.strictEqual(appearance.snapshot().appearance.theme.furniture, 'kiemhiep');
  await rejectsWith(setTheme({ preset: 'wuxia' }), 'AgentOffice.Appearance.Error.BadTheme');
  await rejectsWith(setTheme({ floor: 'marble' }), 'AgentOffice.Appearance.Error.BadTheme');
  await rejectsWith(setTheme({ emotes: 'kiemhiep' }), 'AgentOffice.Appearance.Error.BadPack', 'there is no built-in emote pack of that name');
  const clean = appearance.sanitizeAppearance({ theme: { preset: 'kiemhiep', floor: 'stone', furniture: 'kiemhiep' } }, { strict: true });
  assert.deepStrictEqual([clean.theme.preset, clean.theme.floor, clean.theme.furniture], ['kiemhiep', 'stone', 'kiemhiep']);
  // The page lists the same presets and floors.
  const page = fs.readFileSync(path.join(ROOT, 'public', 'office-theme.js'), 'utf8');
  assert.match(page, /OFFICE_PRESETS = \['default', 'light', 'night', 'kiemhiep', 'tienhiep', 'dragonball', 'lf2', 'remix'\]/);
  assert.match(page, /OFFICE_FLOORS = \['plain', 'tile', 'wood', 'check', 'stone'\]/);
  const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
  assert.match(css, /:root\.theme-kiemhiep \{/);
  assert.match(css, /\.floor-stone \{/);
});

test('the kiemhiep preset sets every colour the light preset sets, and its text keeps 4.5:1 on every surface', () => {
  const css = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
  const block = name => {
    const m = new RegExp(`:root\\.theme-${name} \\{([^}]+)\\}`).exec(css);
    return Object.fromEntries([...m[1].matchAll(/(--[a-z-]+):\s*(#[0-9A-Fa-f]{6})/g)].map(x => [x[1], x[2]]));
  };
  const light = block('light');
  const lum = hex => {
    const n = parseInt(hex.slice(1), 16);
    const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const surfaces = ['--bg', '--lowest', '--low', '--surface', '--high', '--highest', '--hover', '--term-bg'];
  const texts = ['--text', '--muted', '--outline', '--primary', '--t-blue', '--t-orange', '--t-green', '--t-gray', '--t-red', '--t-violet', '--err-text', '--ok-text'];
  for (const name of appearance.BUILTIN_PACKS) {
    const theme = block(name);
    for (const k of Object.keys(light)) assert.ok(Object.hasOwn(theme, k), `${name} sets ${k}`);
    for (const t of texts) for (const s of surfaces) {
      assert.ok(ratio(theme[t], theme[s]) >= 4.5, `${name}: ${t} on ${s}: ${ratio(theme[t], theme[s]).toFixed(2)}`);
    }
    assert.ok(ratio(theme['--on-primary-box'], theme['--primary-box']) >= 4.5, `${name}: primary-box`);
    assert.ok(ratio(theme['--text'], theme['--wood']) >= 4.5, `${name}: hall stage label`);
  }
  const wuxia = block('kiemhiep');
  for (const id of Object.keys(appearance.BUNDLES)) {
    for (const r of Object.values(appearance.BUNDLES[id].rooms)) if (r.color) assert.ok(ratio(wuxia['--ink'], r.color) >= 4.5, `room title on ${r.color}`);
  }
});

test('bundle: switching to kiemhiep and back to default, both ways; characters and emotes are never touched', async () => {
  const data = mkTmp('office-wuxia-bundle-');
  const ctx = initModule(data);
  const emotePack = path.join(data, 'assets', 'emotes', 'faces');
  fs.mkdirSync(emotePack, { recursive: true });
  fs.writeFileSync(path.join(emotePack, 'idea.png'), makePng(24, 24));
  const old = (Date.now() - 60000) / 1000;
  fs.utimesSync(path.join(emotePack, 'idea.png'), old, old);
  await appearance.rescan();
  assert.strictEqual((await getConfig()).bundle, 'default', 'a fresh office wears the default bundle');

  await setTheme({ emotes: 'faces', vars: { '--bg': '#123456' } });
  await appearance.updateConfig(next => { next.characters.byType.tester = 'robot'; next.characters.coordinatorPool = ['robot']; });
  const characters = JSON.stringify(appearance.getConfig().characters);
  const characterSet = appearance.getConfig().characterSet;
  assert.strictEqual((await getConfig()).bundle, null, 'a colour override is a custom look');

  ctx.rehued.length = 0;
  const on = await setBundle({ bundle: 'kiemhiep' });
  assert.strictEqual(on.body.bundle, 'kiemhiep');
  let cfg = appearance.getConfig();
  assert.deepStrictEqual([cfg.theme.preset, cfg.theme.floor, cfg.theme.furniture], ['kiemhiep', 'stone', 'kiemhiep']);
  assert.deepStrictEqual(Object.keys(cfg.theme.vars), [], 'overrides are cleared so the preset shows');
  assert.strictEqual(cfg.theme.emotes, 'faces', 'the emote pack stays');
  assert.strictEqual(JSON.stringify(cfg.characters), characters, 'character picks stay');
  assert.strictEqual(cfg.characterSet, characterSet);
  assert.deepStrictEqual(Object.values(cfg.rooms).map(r => r.name), [
    'Đại sảnh', 'Thiếu Lâm', 'Võ Đang', 'Nga Mi', 'Cái Bang', 'Hoa Sơn', 'Côn Lôn',
    'Đường Môn', 'Ngũ Độc', 'Minh Giáo', 'Tiêu Dao',
  ]);
  assert.ok(Object.values(cfg.rooms).every(r => /^#[0-9a-f]{6}$/.test(r.color)));
  assert.deepStrictEqual(ctx.rehued, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 'every department takes its new hue');
  assert.strictEqual(appearance.roomName('dept1'), 'Võ Đang');
  assert.strictEqual((await getConfig()).bundle, 'kiemhiep');
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'appearance.json'), 'utf8'));
  assert.strictEqual(saved.theme.furniture, 'kiemhiep', 'written to disk');

  // Any edit after the switch makes the look custom; switching again restores the bundle.
  await setRooms({ rooms: { dept2: { name: 'Đường Môn' } } });
  assert.strictEqual((await getConfig()).bundle, null);
  await setBundle({ bundle: 'kiemhiep' });
  assert.strictEqual((await getConfig()).bundle, 'kiemhiep');
  await setTheme({ floor: 'wood' });
  assert.strictEqual((await getConfig()).bundle, null);

  ctx.rehued.length = 0;
  const off = await setBundle({ bundle: 'default' });
  assert.strictEqual(off.body.bundle, 'default');
  cfg = appearance.getConfig();
  assert.deepStrictEqual([cfg.theme.preset, cfg.theme.floor, cfg.theme.furniture], ['default', 'plain', null]);
  assert.ok(Object.values(cfg.rooms).every(r => r.name === null && r.color === null), 'default names and colours');
  assert.deepStrictEqual(ctx.rehued, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.strictEqual(appearance.roomName('dept1'), 'P2');
  assert.strictEqual(cfg.theme.emotes, 'faces');
  assert.strictEqual(JSON.stringify(cfg.characters), characters);
  assert.strictEqual((await getConfig()).bundle, 'default');

  for (const bad of [{}, { bundle: 'night' }, { bundle: '__proto__' }, { bundle: 'constructor' }, null]) {
    await rejectsWith(setBundle(bad), 'AgentOffice.Appearance.Error.BadBundle', JSON.stringify(bad));
  }
  assert.strictEqual((await getConfig()).bundle, 'default', 'a refused switch changes nothing');
});

test('bundleOf: only an exact match counts', () => {
  const fresh = appearance.defaults();
  assert.strictEqual(appearance.bundleOf(fresh), 'default');
  const wuxia = appearance.sanitizeAppearance({ theme: appearance.BUNDLES.kiemhiep.theme, rooms: appearance.BUNDLES.kiemhiep.rooms }, { strict: true });
  assert.strictEqual(appearance.bundleOf(wuxia), 'kiemhiep');
  wuxia.rooms.hall.color = '#d8c08f';
  assert.strictEqual(appearance.bundleOf(wuxia), null, 'one colour off');
  const named = appearance.defaults();
  named.rooms.dept0.name = 'P1';
  assert.strictEqual(appearance.bundleOf(named), null, 'a typed name, even the default text, is custom');
});

test('export and import: a look naming the built-in pack carries no files for it and resolves to it', async () => {
  const A = mkTmp('office-wuxia-ex-a-');
  initModule(A);
  await appearance.rescan();
  await setBundle({ bundle: 'kiemhiep' });
  const bundle = await appearance.gets['/appearance/export'](new URLSearchParams(''));
  assert.strictEqual(bundle.config.theme.furniture, 'kiemhiep');
  assert.deepStrictEqual(bundle.assets, [], 'the built-in pack is never exported');
  assert.deepStrictEqual(bundle.skipped, []);

  const B = mkTmp('office-wuxia-ex-b-');
  initModule(B);
  await appearance.rescan();
  const check = (await appearance.actions['/appearance/import/check']({ bundle: JSON.parse(JSON.stringify(bundle)) })).body;
  assert.deepStrictEqual(check.warnings, [], 'the built-in pack is not reported missing');
  assert.deepStrictEqual(check.configChanges, ['rooms', 'theme']);
  const done = (await appearance.actions['/appearance/import/commit']({ importId: check.importId, onConflict: 'keep', scope: 'all' })).body;
  assert.strictEqual(done.config, true);
  assert.strictEqual(appearance.getConfig().theme.furniture, 'kiemhiep');
  assert.strictEqual((await getConfig()).bundle, 'kiemhiep');
  assert.ok(!fs.existsSync(path.join(B, 'assets', 'furniture', 'kiemhiep')), 'nothing written under the built-in name');

  // A bundle that brings files under the built-in name is refused whole.
  const forged = JSON.parse(JSON.stringify(bundle));
  forged.assets.push({ kind: 'furniture', pack: 'kiemhiep', file: 'desk-dev.png', data: makePng().toString('base64') });
  await rejectsWith(appearance.actions['/appearance/import/check']({ bundle: forged }), 'AgentOffice.Appearance.Import.Error.Item');
  const manifestOnly = JSON.parse(JSON.stringify(bundle));
  manifestOnly.manifests = [{ kind: 'furniture', pack: 'kiemhiep', data: { name: 'x' } }];
  await rejectsWith(appearance.actions['/appearance/import/check']({ bundle: manifestOnly }), 'AgentOffice.Appearance.Import.Error.Item');
});

test('the appearance page offers the bundle switch and the built-in pack through resource keys', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'appearance.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public', 'appearance.js'), 'utf8');
  const settings = fs.readFileSync(path.join(ROOT, 'public', 'settings.html'), 'utf8');
  assert.match(html, /id="ap-bundle"/);
  assert.match(js, /act\('\/appearance\/bundle', \{ bundle: id \}\)/);
  assert.match(js, /confirm\(t\('AgentOffice\.Appearance\.Bundle\.Confirm'/);
  assert.match(settings, /href="\/appearance\.html#office" data-i18n="AgentOffice\.Settings\.Appearance\.Bundle"/);
  for (const loc of ['vi', 'en', 'kiemhiep']) {
    const text = fs.readFileSync(path.join(ROOT, 'public', 'locales', `${loc}.js`), 'utf8');
    for (const key of ['AgentOffice.Appearance.Office.Preset.Kiemhiep', 'AgentOffice.Appearance.Office.Floor.Stone',
      'AgentOffice.Appearance.Pack.Builtin.Kiemhiep', 'AgentOffice.Appearance.Bundle.Custom', 'AgentOffice.Appearance.Error.BadBundle']) {
      assert.ok(text.includes(`'${key}':`), `${loc}: ${key}`);
    }
  }
});

test('the built-in kiemhiep character set ships 15 valid characters and cannot be taken by a user pack', async () => {
  const data = mkTmp('office-wuxia-chars-');
  initModule(data);
  await appearance.rescan();
  const set = appearance.getCatalog().find(e => e.builtin && e.kind === 'characters' && e.id === 'kiemhiep');
  assert.ok(set && set.valid && set.source === 'builtin');
  assert.strictEqual(set.characters.length, 15);
  assert.ok(set.characters.every(c => c.valid && Object.keys(c.urls).length === appearance.POSES.length));
  const robot = set.characters.find(c => c.id === 'robot');
  assert.ok(robot, 'built-in kiemhiep set includes robot (Moc Nhan)');
  assert.match(robot.urls.idle, /^\/assets\/character-sets\/kiemhiep\/robot\/idle\.png\?v=\d+-\d+$/);
  assert.ok(!appearance.userPackOk('characters', 'kiemhiep'));
  await action('/appearance/character-set')({ set: 'kiemhiep' });
  assert.strictEqual(appearance.getConfig().characterSet, 'kiemhiep');
});

test('all 5 built-in theme packs ship valid character sets, VFX strips, furniture SVGs and bundles', async () => {
  const data = mkTmp('office-all-packs-');
  initModule(data);
  await appearance.rescan();
  const expectedCounts = { kiemhiep: 15, tienhiep: 10, dragonball: 10, lf2: 22, remix: 30 };
  let totalVfx = 0;
  for (const [id, count] of Object.entries(expectedCounts)) {
    const cset = appearance.getCatalog().find(e => e.builtin && e.kind === 'characters' && e.id === id);
    assert.ok(cset && cset.valid, `${id} character set valid`);
    assert.strictEqual(cset.characters.length, count, `${id} character count`);
    for (const ch of cset.characters) {
      assert.strictEqual(Object.keys(ch.urls).length, appearance.POSES.length, `${id}/${ch.id} poses`);
      if (ch.id !== 'robot') {
        assert.match(ch.vfx, new RegExp(`^/assets/character-sets/${id}/${ch.id}/vfx\\.png\\?v=\\d+-\\d+$`), `${id}/${ch.id} vfx`);
        totalVfx++;
      }
    }
    const fpack = appearance.getCatalog().find(e => e.builtin && e.kind === 'furniture' && e.id === id);
    assert.ok(fpack && fpack.valid, `${id} furniture pack valid`);
    assert.strictEqual(Object.keys(fpack.urls).length, appearance.FURNITURE_SLOTS.length, `${id} furniture slots`);
    const res = await setBundle({ bundle: id });
    assert.strictEqual(res.body.bundle, id, `${id} bundle switch`);
  }
  assert.strictEqual(totalVfx, 86, 'all 86 pack characters ship a VFX strip');
});
