// Giao diện page. "Nhân vật" tab: the character sets (each a whole cast; upload, delete, pick the
// one in use), then, within the set in use, the character of each subagent type and each provider
// and the two pools unassigned agents are hashed into. "Văn phòng" tab: theme preset, colour
// overrides, floor pattern, the furniture and emote packs (each chosen whole; a slot a pack lacks
// keeps the built-in picture) and a small preview room. "Phòng ban" tab: name and colour of the hall
// and the six departments. "Sao lưu" tab: export the whole look as one .json file, and import one
// (checked and previewed first, then merged). Type names come from hooks, set, pack and character names from folder
// names and manifest.json files, room names from the user, so every such string is set through
// textContent or createElement only.
'use strict';

applyI18n(); // static page text first: everything below may overwrite parts of it

const PROVIDERS = ['claude', 'gemini', 'agy', 'codex', 'workflow']; // lib/session-key.js
const DEFAULT_SET = 'default';
// Why a set is not usable (catalog reason -> resource key).
const REASON = { empty: 'AgentOffice.Appearance.Reason.Empty', name: 'AgentOffice.Appearance.Reason.Name', quota: 'AgentOffice.Appearance.Reason.Quota',
  'bad-file': 'AgentOffice.Appearance.Reason.BadFile', 'missing-pose': 'AgentOffice.Appearance.Reason.MissingPose' };
const reasonText = r => (REASON[r] ? t(REASON[r]) : r || '?');
const SOURCE = { builtin: 'AgentOffice.Appearance.Set.Source.Builtin', upload: 'AgentOffice.Appearance.Set.Source.Upload', folder: 'AgentOffice.Appearance.Set.Source.Folder' };
const $ = id => document.getElementById(id);

let config = null;      // GET /appearance/config: { rev, config, types }
let sets = [];          // character sets of GET /appearance/packs
let allPacks = [];      // every entry of GET /appearance/packs (furniture and emote packs too)
let loadedRev = null;
let liveTypes = [];     // subagent types present in the last snapshot
let busy = false;

const pageToken = () => document.querySelector('meta[name="office-token"]')?.content || '';
const errText = d => (d.error === 'bad token' ? t('AgentOffice.Error.StalePage') : d.errorKey ? keyedText(d, 'error') : d.error);
async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': pageToken() }, body: JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errText(data) || r.statusText);
  return data;
}
async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store', headers: { 'X-Office-Token': pageToken() } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errText(data) || r.statusText);
  return data;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const setNote = text => { $('ap-note').textContent = text; };
const own = (o, k) => !!o && Object.hasOwn(o, k);
const goodChars = set => (set.characters || []).filter(c => c.valid && c.urls && typeof c.urls.idle === 'string');
// The set shown, as the server picks it: the configured one when valid, else the default set.
function shownSet() {
  const want = config && config.config.characterSet;
  return sets.find(e => e.id === want && e.valid) || sets.find(e => e.id === DEFAULT_SET) || { id: DEFAULT_SET, characters: [] };
}
const usable = () => goodChars(shownSet());
const setLabel = set => (set.id === DEFAULT_SET ? t('AgentOffice.Appearance.Set.Default')
  : typeof set.name === 'string' && set.name ? set.name : set.id);

async function load() {
  try {
    const [c, p] = await Promise.all([getJson('/appearance/config'), getJson('/appearance/packs')]);
    config = c;
    allPacks = (p.packs || []).filter(e => e && typeof e.kind === 'string' && typeof e.id === 'string');
    sets = allPacks.filter(e => e.kind === 'characters' && Array.isArray(e.characters));
    loadedRev = c.rev;
    setNote('');
    applyOfficeTheme(c.config.theme);
    render();
    renderOffice();
    renderRooms();
  } catch (e) {
    setNote(t('AgentOffice.Appearance.Failed', { error: e.message }));
  }
}

// A <select> of the set's characters, with "default" first; a pick the set lacks stays listed.
function charSelect(current, onPick, label) {
  const sel = el('select');
  sel.setAttribute('aria-label', label);
  sel.append(new Option(t('AgentOffice.Appearance.Default'), ''));
  for (const c of usable()) sel.append(new Option(c.id, c.id));
  if (current && !usable().some(c => c.id === current)) sel.append(new Option(t('AgentOffice.Appearance.Missing', { id: current }), current));
  sel.value = current || '';
  sel.addEventListener('change', () => onPick(sel.value || null));
  return sel;
}
function thumb(id) {
  const c = usable().find(x => x.id === id);
  const img = el('img', 'ap-thumb');
  img.alt = '';
  if (c) img.src = c.urls.idle;
  else img.hidden = true;
  return img;
}

// Saves one change, then reloads; true when the server took it.
async function act(url, body) {
  if (busy) return false;
  busy = true;
  setNote(t('AgentOffice.Appearance.Saving'));
  try {
    await postJson(url, body);
    setNote(t('AgentOffice.Appearance.Saved'));
    await load();
    return true;
  } catch (e) {
    setNote(t('AgentOffice.Appearance.Failed', { error: e.message }));
    render(); // put the controls back to the saved values
    renderOffice();
    return false;
  } finally {
    busy = false;
  }
}

function mapRow(scope, key, current) {
  const tr = el('tr');
  const name = el('td', 'mono', key);
  const cell = el('td');
  const wrap = el('div', 'ap-pick');
  wrap.append(thumb(current), charSelect(current, pack => act('/appearance/character', { scope, key, pack }), key));
  cell.append(wrap);
  tr.append(name, cell);
  return tr;
}

// One card per set: a few of its characters as a preview, and the button that puts it in use.
function renderSets() {
  const shown = shownSet();
  $('ap-sets').replaceChildren(...sets.map(set => {
    const card = el('div', `ap-set${set.id === shown.id ? ' active' : ''}${set.valid ? '' : ' bad'}`);
    card.setAttribute('role', 'listitem');
    const preview = el('div', 'ap-set-preview');
    for (const c of goodChars(set).slice(0, 4)) {
      const img = el('img');
      img.alt = '';
      img.title = c.id;
      img.src = c.urls.idle;
      preview.append(img);
    }
    const meta = el('div', 'muted small', set.valid ? t('AgentOffice.Appearance.Set.Count', { n: goodChars(set).length })
      : t('AgentOffice.Appearance.Set.Invalid', { reason: reasonText(set.reason) }));
    const info = [meta, el('div', 'muted small', t('AgentOffice.Appearance.Set.Source', { source: t(SOURCE[set.source] || SOURCE.folder) }))];
    if (typeof set.license === 'string' && set.license) info.push(el('div', 'muted small ap-set-license', t('AgentOffice.Appearance.Set.License', { license: set.license })));
    const bad = (set.characters || []).filter(c => !c.valid);
    if (bad.length) {
      info.push(el('div', 'muted small ap-set-bad', t('AgentOffice.Appearance.Set.BadChars',
        { n: bad.length, list: bad.slice(0, 5).map(c => `${c.id} (${reasonText(c.reason)})`) })));
    }
    const use = el('button', 'btn', t(set.id === shown.id ? 'AgentOffice.Appearance.Set.InUse' : 'AgentOffice.Appearance.Set.Use'));
    use.type = 'button';
    use.disabled = !set.valid || set.id === shown.id;
    use.addEventListener('click', () => act('/appearance/character-set', { set: set.id }));
    const buttons = el('div', 'ap-set-actions');
    buttons.append(use);
    if (!set.builtin) {
      if (set.reason !== 'name') {
        const add = el('button', 'btn', t('AgentOffice.Appearance.Set.AddTo'));
        add.type = 'button';
        add.addEventListener('click', () => { $('ap-up-name').value = set.id; $('ap-upload').scrollIntoView({ behavior: 'smooth' }); });
        buttons.append(add);
      }
      const del = el('button', 'btn danger', t('AgentOffice.Appearance.Set.Delete'));
      del.type = 'button';
      del.addEventListener('click', () => {
        if (confirm(t('AgentOffice.Appearance.Set.DeleteConfirm', { id: set.id }))) act('/appearance/assets/delete', { kind: 'characters', pack: set.id });
      });
      buttons.append(del);
    }
    card.append(preview, el('div', 'ap-set-name', setLabel(set)), ...info, buttons);
    return card;
  }));
  $('ap-up-sets').replaceChildren(...sets.filter(e => !e.builtin && e.reason !== 'name').map(e => new Option(e.id, e.id)));
  const want = config.config.characterSet;
  $('ap-set-note').hidden = want === shown.id;
  $('ap-set-note').textContent = want === shown.id ? '' : t('AgentOffice.Appearance.Set.Missing', { id: want });
}

const ACTION_KEYS = {
  working: 'AgentOffice.Appearance.Action.Working',
  perform: 'AgentOffice.Appearance.Action.Perform',
  sparring: 'AgentOffice.Appearance.Action.Sparring',
  arena: 'AgentOffice.Appearance.Action.Arena',
};
function renderActionSwitch() {
  const cur = (config && config.config && config.config.theme && config.config.theme.action) || 'working';
  $('ap-action').replaceChildren(...Object.entries(ACTION_KEYS).map(([id, key]) => {
    const b = el('button', id === cur ? 'active' : '', t(key));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(id === cur));
    b.addEventListener('click', () => { if (id !== cur) act('/appearance/theme', { action: id }); });
    return b;
  }));
}

function render() {
  if (!config) return;
  renderSets();
  renderActionSwitch();
  const ch = config.config.characters;
  const types = [...new Set([...(config.types || []), ...liveTypes, ...Object.keys(ch.byType)])].sort();
  if (types.length) {
    $('ap-types').replaceChildren(...types.map(type => mapRow('type', type, own(ch.byType, type) ? ch.byType[type] : null)));
  } else {
    const td = el('td', 'muted small', t('AgentOffice.Appearance.Types.Empty'));
    td.colSpan = 2;
    const tr = el('tr');
    tr.append(td);
    $('ap-types').replaceChildren(tr);
  }
  $('ap-providers').replaceChildren(...PROVIDERS.map(p => mapRow('provider', p, own(ch.byProvider, p) ? ch.byProvider[p] : null)));
  for (const pool of ['coordinator', 'subagent']) {
    const list = ch[`${pool}Pool`] || [];
    const box = $(`ap-pool-${pool}`);
    // The set's characters, plus pool entries it lacks (they can only be taken out).
    const ids = [...new Set([...usable().map(c => c.id), ...list])];
    box.replaceChildren(...ids.map(id => {
      const c = usable().find(x => x.id === id);
      const text = c ? id : t('AgentOffice.Appearance.Missing', { id });
      const label = el('label', `ap-pool-item${c ? '' : ' gone'}`);
      label.title = text;
      const input = el('input');
      input.type = 'checkbox';
      input.checked = list.includes(id);
      input.disabled = !c && !input.checked;
      input.addEventListener('change', () => act('/appearance/pool', { pool, pack: id, on: input.checked }));
      label.append(input, thumb(id), el('span', '', text));
      return label;
    }));
    if (!list.some(id => usable().some(c => c.id === id))) box.append(el('p', 'muted small', t('AgentOffice.Appearance.Pools.Empty')));
  }
}

// ---------- upload a character set ----------
// Picked files are grouped by character (the folder a file sits in, or the name typed for single
// files) and pose (the file name). "Lưu bộ" sends them one request each into a staging folder the
// catalog never lists, then commits: the set appears whole or not at all, and a tab closed midway
// leaves the old set as it was.
const POSES = ['idle', 'back', 'think', 'talk', 'interact', 'cheer0', 'cheer1', ...Array.from({ length: 8 }, (_, i) => `walk${i}`)];
const PACK_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;   // lib/appearance.js userPackNameOk
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const CHAR_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/;
const PNG_MAX_BYTES = 512 * 1024;
const FRAME_MS = 100; // the map's frame clock (public/app.js): walk frame = frame % 8, cheer = floor(frame / 4) % 2
const packNameOk = n => PACK_NAME.test(n) && !DEVICE_NAME.test(n) && n !== DEFAULT_SET;
const charNameOk = n => CHAR_NAME.test(n) && !DEVICE_NAME.test(n);

const staged = new Map();   // character -> Map(pose -> { file, url })
let skipped = [];           // names of picked files that are not a pose of a character
let looseCount = 0;         // single files waiting for a character name
let uploading = false;

// Pose -> pose shown, as the server maps a missing one (lib/appearance.js poseMap).
function poseMap(present) {
  const out = {};
  for (const p of POSES) {
    if (present.has(p)) out[p] = p;
    else if (p === 'interact') out[p] = present.has('talk') ? 'talk' : 'idle';
    else if (p.startsWith('walk')) out[p] = present.has('walk0') ? 'walk0' : 'idle';
    else out[p] = 'idle';
  }
  return out;
}

function stage(char, pose, file) {
  if (!staged.has(char)) staged.set(char, new Map());
  const poses = staged.get(char);
  if (poses.has(pose)) URL.revokeObjectURL(poses.get(pose).url);
  poses.set(pose, { file, url: URL.createObjectURL(file) });
}

// webkitRelativePath is "<picked folder>/.../<character>/<pose>.png": the folder holding a file is
// its character. A picked set folder (three levels or more) also suggests the set name.
function addFiles(list) {
  for (const f of list) {
    const parts = (f.webkitRelativePath || f.name).split('/');
    const m = /^([A-Za-z0-9]+)\.png$/i.exec(parts[parts.length - 1]);
    const pose = m && m[1].toLowerCase();
    const label = parts.slice(-2).join('/');
    if (!pose || !POSES.includes(pose)) { skipped.push(label); continue; } // interact.png and other extras
    if (f.size > PNG_MAX_BYTES) { skipped.push(`${label} (> 512 KB)`); continue; }
    if (parts.length >= 2) {
      const char = parts[parts.length - 2];
      if (!charNameOk(char)) { skipped.push(label); continue; }
      stage(char, pose, f);
      if (parts.length >= 3 && !$('ap-up-name').value) {
        const suggested = parts[0].toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '').slice(0, 40);
        if (packNameOk(suggested)) $('ap-up-name').value = suggested;
      }
    } else {
      const char = $('ap-up-char').value.trim();
      if (!charNameOk(char)) { looseCount++; skipped.push(label); continue; }
      stage(char, pose, f);
    }
  }
  setUpNote(''); // the result of the last save no longer applies
  renderStaged();
}

function clearStaged() {
  for (const poses of staged.values()) for (const v of poses.values()) URL.revokeObjectURL(v.url);
  staged.clear();
  skipped = [];
  looseCount = 0;
  renderStaged();
}

// One block per character: the 14 pose cells (a missing pose names its stand-in) and the walk and
// cheer animations, driven by the same frame clock as the map.
function renderStaged() {
  const sk = $('ap-up-skipped');
  const notes = [];
  if (looseCount) notes.push(t('AgentOffice.Appearance.Upload.NeedChar'));
  if (skipped.length) notes.push(t('AgentOffice.Appearance.Upload.Skipped', { n: skipped.length, files: skipped.slice(0, 8) }));
  sk.hidden = !notes.length;
  sk.textContent = notes.join(' ');
  $('ap-up-chars').replaceChildren(...[...staged.keys()].sort().map(char => {
    const poses = staged.get(char);
    const map = poseMap(new Set(poses.keys()));
    const url = p => (poses.get(map[p]) || {}).url || '';
    const box = el('div', 'ap-up-char');
    const head = el('div', 'ap-up-char-head');
    head.append(el('span', 'ap-set-name', char));
    const anim = (pose, label) => {
      const fig = el('figure', 'ap-up-anim');
      const img = el('img');
      img.alt = '';
      img.dataset.anim = pose;
      img.dataset.char = char;
      if (url(`${pose}0`)) img.src = url(`${pose}0`);
      fig.append(img, el('figcaption', 'muted small', label));
      return fig;
    };
    head.append(anim('walk', t('AgentOffice.Appearance.Upload.Walk')), anim('cheer', t('AgentOffice.Appearance.Upload.Cheer')));
    const grid = el('div', 'ap-up-grid');
    for (const p of POSES) {
      const cell = el('figure', `ap-up-cell${poses.has(p) ? '' : ' missing'}`);
      const img = el('img');
      img.alt = '';
      if (url(p)) img.src = url(p);
      const cap = el('figcaption', 'mono small', p);
      cell.append(img, cap);
      if (!poses.has(p)) cell.append(el('span', 'muted small', t('AgentOffice.Appearance.Upload.Fallback', { pose: map[p] })));
      grid.append(cell);
    }
    box.append(head, grid);
    return box;
  }));
}

let frame = 0;
setInterval(() => {
  if (document.hidden || !staged.size) return;
  frame++;
  for (const img of document.querySelectorAll('#ap-up-chars img[data-anim]')) {
    const poses = staged.get(img.dataset.char);
    if (!poses) continue;
    const map = poseMap(new Set(poses.keys()));
    const pose = img.dataset.anim === 'walk' ? `walk${frame % 8}` : `cheer${Math.floor(frame / 4) % 2}`;
    const v = poses.get(map[pose]);
    if (v && img.src !== v.url) img.src = v.url;
  }
}, FRAME_MS);

const base64Of = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error || new Error(file.name));
  r.readAsDataURL(file);
});
function uploadId() {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => abc[b % abc.length]).join('');
}
const setUpNote = text => { $('ap-up-note').textContent = text; };

async function saveStaged() {
  if (busy || uploading) return;
  const pack = $('ap-up-name').value.trim();
  if (!packNameOk(pack)) { setUpNote(t('AgentOffice.Appearance.Upload.BadSetName')); return; }
  const jobs = [];
  for (const [char, poses] of staged) for (const [pose, v] of poses) jobs.push({ file: `${char}/${pose}.png`, blob: v.file });
  if (!jobs.length) { setUpNote(t('AgentOffice.Appearance.Upload.Empty')); return; }
  uploading = busy = true;
  $('ap-up-save').disabled = true;
  const id = uploadId();
  const warnings = [];
  try {
    for (let i = 0; i < jobs.length; i++) {
      setUpNote(t('AgentOffice.Appearance.Upload.Sending', { i: i + 1, n: jobs.length }));
      const r = await postJson('/appearance/assets/upload', { kind: 'characters', pack, uploadId: id, file: jobs[i].file, data: await base64Of(jobs[i].blob) });
      if (r.warning) warnings.push(keyedText(r, 'warning'));
    }
    setUpNote(t('AgentOffice.Appearance.Upload.Committing'));
    await postJson('/appearance/assets/commit', { kind: 'characters', pack, uploadId: id, replace: $('ap-up-replace').checked });
    clearStaged();
    $('ap-up-replace').checked = false;
    setUpNote([t('AgentOffice.Appearance.Upload.Done', { set: pack }),
      ...(warnings.length ? [t('AgentOffice.Appearance.Upload.Warnings', { list: warnings.slice(0, 5) })] : [])].join(' '));
  } catch (e) {
    setUpNote(t('AgentOffice.Appearance.Failed', { error: e.message }));
  } finally {
    uploading = busy = false;
    $('ap-up-save').disabled = false;
    await load();
  }
}

$('ap-up-pick-files').addEventListener('click', () => $('ap-up-files').click());
$('ap-up-pick-folder').addEventListener('click', () => $('ap-up-folder').click());
for (const id of ['ap-up-files', 'ap-up-folder']) {
  $(id).addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
}
$('ap-up-clear').addEventListener('click', () => { clearStaged(); setUpNote(''); });
$('ap-up-save').addEventListener('click', saveStaged);

$('ap-reset').addEventListener('click', () => {
  if (confirm(t('AgentOffice.Appearance.ResetConfirm'))) act('/appearance/characters/reset', {});
});

// ---------- tabs ----------
const TABS = ['characters', 'office', 'rooms', 'backup'];
function showTab(name) {
  for (const b of document.querySelectorAll('.ap-tabs [data-tab]')) {
    const on = b.dataset.tab === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  for (const tab of TABS) $(`tab-${tab}`).hidden = tab !== name;
}
for (const b of document.querySelectorAll('.ap-tabs [data-tab]')) {
  b.addEventListener('click', () => { showTab(b.dataset.tab); history.replaceState(null, '', `#${b.dataset.tab}`); });
}
showTab(TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'characters');

// ---------- "Văn phòng" tab ----------
const PRESET_KEYS = { default: 'AgentOffice.Appearance.Office.Preset.Default', light: 'AgentOffice.Appearance.Office.Preset.Light',
  night: 'AgentOffice.Appearance.Office.Preset.Night', kiemhiep: 'AgentOffice.Appearance.Office.Preset.Kiemhiep',
  tienhiep: 'AgentOffice.Appearance.Office.Preset.Tienhiep', dragonball: 'AgentOffice.Appearance.Office.Preset.Dragonball',
  lf2: 'AgentOffice.Appearance.Office.Preset.Lf2', remix: 'AgentOffice.Appearance.Office.Preset.Remix' };
const FLOOR_KEYS = { plain: 'AgentOffice.Appearance.Office.Floor.Plain', tile: 'AgentOffice.Appearance.Office.Floor.Tile',
  wood: 'AgentOffice.Appearance.Office.Floor.Wood', check: 'AgentOffice.Appearance.Office.Floor.Check',
  stone: 'AgentOffice.Appearance.Office.Floor.Stone' };
// Packs that ship with the code (lib/appearance.js BUILTIN_IDS), by id.
const BUILTIN_PACK_KEYS = { kiemhiep: 'AgentOffice.Appearance.Pack.Builtin.Kiemhiep',
  tienhiep: 'AgentOffice.Appearance.Pack.Builtin.Tienhiep', dragonball: 'AgentOffice.Appearance.Pack.Builtin.Dragonball',
  lf2: 'AgentOffice.Appearance.Pack.Builtin.Lf2', remix: 'AgentOffice.Appearance.Pack.Builtin.Remix' };
// Theme bundles (lib/appearance.js BUNDLES): the whole office look in one switch.
const BUNDLE_KEYS = { default: 'AgentOffice.Appearance.Bundle.Default', kiemhiep: 'AgentOffice.Appearance.Bundle.Kiemhiep',
  tienhiep: 'AgentOffice.Appearance.Bundle.Tienhiep', dragonball: 'AgentOffice.Appearance.Bundle.Dragonball',
  lf2: 'AgentOffice.Appearance.Bundle.Lf2', remix: 'AgentOffice.Appearance.Bundle.Remix' };
const VAR_KEYS = { '--bg': 'AgentOffice.Appearance.Office.Var.Bg', '--low': 'AgentOffice.Appearance.Office.Var.Low',
  '--surface': 'AgentOffice.Appearance.Office.Var.Surface', '--high': 'AgentOffice.Appearance.Office.Var.High',
  '--primary': 'AgentOffice.Appearance.Office.Var.Primary', '--primary-box': 'AgentOffice.Appearance.Office.Var.PrimaryBox',
  '--floor': 'AgentOffice.Appearance.Office.Var.Floor', '--wall': 'AgentOffice.Appearance.Office.Var.Wall',
  '--line': 'AgentOffice.Appearance.Office.Var.Line' };
const PACK_KINDS = {
  furniture: { title: 'AgentOffice.Appearance.Pack.Furniture.Title', note: 'AgentOffice.Appearance.Pack.Furniture.Note', slots: OFFICE_FURNITURE_SLOTS },
  emotes: { title: 'AgentOffice.Appearance.Pack.Emotes.Title', note: 'AgentOffice.Appearance.Pack.Emotes.Note', slots: OFFICE_EMOTES },
};
const HEX = /^#[0-9a-f]{6}$/i;
const packStaged = { furniture: new Map(), emotes: new Map() }; // kind -> slot -> { file, url }
const packName = { furniture: '', emotes: '' };                  // the pack name typed, kept across redraws
const packNote = { furniture: '', emotes: '' };

const themeOf = () => config.config.theme;
// URLs (slot -> versioned URL) of the pack the theme names for kind, or null (built-in look).
function packUrls(kind) {
  const id = themeOf()[kind];
  const e = id && allPacks.find(p => p.kind === kind && p.id === id && p.valid);
  return e && e.urls && typeof e.urls === 'object' ? e.urls : null;
}
// The colour a variable has now on this page (the preset's, or the override), as #rrggbb.
function currentHex(name) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return HEX.test(v) ? v.toLowerCase() : name === '--wall' ? '#4f4842' : '#000000';
}
function optionsOf(sel, table, value) {
  sel.replaceChildren(...Object.entries(table).map(([v, key]) => new Option(t(key), v)));
  sel.value = value;
}
const button = (text, cls = 'btn') => { const b = el('button', cls, text); b.type = 'button'; return b; };

function renderTheme() {
  const theme = themeOf();
  optionsOf($('ap-preset'), PRESET_KEYS, theme.preset);
  optionsOf($('ap-floor'), FLOOR_KEYS, theme.floor);
  const vars = theme.vars || {};
  $('ap-colors').replaceChildren(...Object.entries(VAR_KEYS).map(([name, key]) => {
    const set = own(vars, name) && HEX.test(vars[name]);
    const row = el('div', `ap-color${set ? ' set' : ''}`);
    const input = el('input');
    input.type = 'color';
    input.value = set ? vars[name].toLowerCase() : currentHex(name);
    input.setAttribute('aria-label', t(key));
    input.addEventListener('change', () => act('/appearance/theme', { vars: { ...vars, [name]: input.value } }));
    const clear = button(t('AgentOffice.Appearance.Default'), 'btn ap-mini');
    clear.disabled = !set;
    clear.addEventListener('click', () => {
      const next = { ...vars };
      delete next[name];
      act('/appearance/theme', { vars: next });
    });
    row.append(input, el('span', 'ap-color-name', t(key)), clear);
    return row;
  }));
}
$('ap-preset').addEventListener('change', e => act('/appearance/theme', { preset: e.target.value }));
$('ap-floor').addEventListener('change', e => act('/appearance/theme', { floor: e.target.value }));

// The preview room: the theme (this page wears it too), the floor, department 1's colour and name,
// every furniture slot and some emotes of the packs in use.
function renderPreview() {
  const box = $('ap-preview');
  const looks = { rooms: config.config.rooms };
  applyOfficeFloor(box, themeOf());
  const room = el('div', 'room dept taken ap-preview-room');
  room.style.setProperty('--room', officeRoomColor(looks, 'dept0'));
  const head = el('div', 'room-head');
  head.append(el('span', 'room-title', officeRoomName(looks, 'dept0')));
  const items = el('div', 'ap-preview-items');
  const furniture = packUrls('furniture');
  for (const slot of OFFICE_FURNITURE_SLOTS) {
    const [, , w, h] = OFFICE_VIEWBOX[slot].split(' ').map(Number);
    const item = el('div', `sym ap-preview-item${slot === 'desk-dev-active' ? ' desk on' : ''}`);
    item.style.width = `${Math.round(w * 1.3)}px`;
    item.style.height = `${Math.round(h * 1.3)}px`;
    item.title = slot;
    item.append(officeFurnitureNode(slot, furniture));
    items.append(item);
  }
  const emotes = el('div', 'ap-preview-emotes');
  const emoteUrls = packUrls('emotes');
  for (const name of ['dots1', 'idea', 'star', 'sleeps', 'cloud', 'exclamation']) {
    const img = el('img');
    img.alt = '';
    img.title = name;
    img.src = officeEmoteUrl(name, emoteUrls);
    emotes.append(img);
  }
  room.append(head, items, emotes);
  box.replaceChildren(room);
}

// What a slot shows: the picked or saved PNG, else the built-in picture.
function slotPicture(kind, slot, url) {
  if (url) { const img = el('img'); img.alt = ''; img.src = url; return img; }
  if (kind === 'furniture') return officeFurnitureNode(slot, null);
  const img = el('img');
  img.alt = '';
  img.src = officeEmoteUrl(slot, null);
  return img;
}

// One card per kind: the pack in use, the user packs (add to, delete), and the upload by slot.
function renderPackCard(kind) {
  const spec = PACK_KINDS[kind];
  const cur = themeOf()[kind];
  const packs = allPacks.filter(p => p.kind === kind && !p.builtin);
  const head = el('div', 'section-head');
  head.append(el('span', '', t(spec.title)));

  const sel = el('select');
  sel.append(new Option(t('AgentOffice.Appearance.Pack.Builtin'), ''));
  const shipped = allPacks.filter(p => p.kind === kind && p.builtin && p.valid && own(BUILTIN_PACK_KEYS, p.id));
  for (const p of shipped) sel.append(new Option(t(BUILTIN_PACK_KEYS[p.id]), p.id));
  for (const p of packs.filter(x => x.valid)) sel.append(new Option(p.id, p.id));
  if (cur && !shipped.some(p => p.id === cur) && !packs.some(p => p.id === cur && p.valid)) sel.append(new Option(t('AgentOffice.Appearance.Missing', { id: cur }), cur));
  sel.value = cur || '';
  sel.addEventListener('change', () => act('/appearance/theme', { [kind]: sel.value || null }));
  const field = el('label', 'ap-field');
  field.append(el('span', '', t('AgentOffice.Appearance.Pack.InUse')), sel);

  const list = el('div', 'ap-packs');
  for (const p of packs) {
    const row = el('div', `ap-pack${p.id === cur ? ' active' : ''}${p.valid ? '' : ' bad'}`);
    const urls = p.urls && typeof p.urls === 'object' ? p.urls : {};
    const has = spec.slots.filter(s => typeof urls[s] === 'string');
    const strip = el('div', 'ap-pack-strip');
    for (const s of has) { const img = el('img'); img.alt = ''; img.title = s; img.src = urls[s]; strip.append(img); }
    const add = button(t('AgentOffice.Appearance.Set.AddTo'));
    add.hidden = p.reason === 'name';
    add.addEventListener('click', () => { packName[kind] = p.id; renderPackCard(kind); });
    const del = button(t('AgentOffice.Appearance.Set.Delete'), 'btn danger');
    del.setAttribute('aria-label', t('AgentOffice.Appearance.Pack.Delete', { id: p.id }));
    del.addEventListener('click', () => {
      if (confirm(t('AgentOffice.Appearance.Set.DeleteConfirm', { id: p.id }))) act('/appearance/assets/delete', { kind, pack: p.id });
    });
    const actions = el('div', 'ap-set-actions');
    actions.append(add, del);
    row.append(el('span', 'ap-set-name', p.id), el('span', 'muted small', p.valid
      ? t('AgentOffice.Appearance.Pack.Count', { n: has.length, total: spec.slots.length })
      : t('AgentOffice.Appearance.Set.Invalid', { reason: reasonText(p.reason) })), strip, actions);
    list.append(row);
  }

  const upHead = el('div', 'section-head');
  upHead.append(el('span', '', t('AgentOffice.Appearance.Pack.UploadTitle')));
  const nameField = el('label', 'ap-field');
  const name = el('input');
  name.type = 'text';
  name.maxLength = 40;
  name.autocomplete = 'off';
  name.spellcheck = false;
  name.placeholder = t('AgentOffice.Appearance.Upload.SetNamePlaceholder');
  name.value = packName[kind];
  name.addEventListener('input', () => { packName[kind] = name.value; });
  nameField.append(el('span', '', t('AgentOffice.Appearance.Upload.SetName')), name);
  const grid = el('div', 'ap-up-grid');
  const staged = packStaged[kind];
  for (const slot of spec.slots) {
    const pick = staged.get(slot);
    const cell = el('label', `ap-up-cell ap-slot${pick ? ' picked' : ''}`);
    cell.title = t('AgentOffice.Appearance.Pack.Pick', { slot });
    const pic = el('div', 'ap-slot-pic');
    pic.append(slotPicture(kind, slot, pick ? pick.url : null));
    const input = el('input');
    input.type = 'file';
    input.accept = 'image/png';
    input.hidden = true;
    input.setAttribute('aria-label', t('AgentOffice.Appearance.Pack.Pick', { slot }));
    input.addEventListener('change', () => { const f = input.files && input.files[0]; if (f) stagePackFile(kind, slot, f); });
    cell.append(pic, el('span', 'mono small', slot), input);
    grid.append(cell);
  }
  const save = button(t('AgentOffice.Appearance.Upload.Save'), 'btn primary');
  save.disabled = uploading;
  save.addEventListener('click', () => savePack(kind));
  const clear = button(t('AgentOffice.Appearance.Upload.Clear'));
  clear.addEventListener('click', () => { clearPack(kind); packNote[kind] = ''; renderPackCard(kind); });
  const row = el('div', 'ap-up-row');
  const note = el('span', 'muted small', packNote[kind] || (staged.size ? t('AgentOffice.Appearance.Pack.Picked', { n: staged.size }) : ''));
  note.setAttribute('aria-live', 'polite');
  row.append(save, clear, note);
  $(`ap-pack-${kind}`).replaceChildren(head, el('p', 'muted small', t(spec.note)), field, list, upHead,
    el('p', 'muted small', t('AgentOffice.Appearance.Pack.UploadNote')), nameField, grid, row);
}

function stagePackFile(kind, slot, file) {
  if (file.size > PNG_MAX_BYTES) { packNote[kind] = t('AgentOffice.Appearance.Upload.Skipped', { n: 1, files: [`${file.name} (> 512 KB)`] }); renderPackCard(kind); return; }
  const staged = packStaged[kind];
  if (staged.has(slot)) URL.revokeObjectURL(staged.get(slot).url);
  staged.set(slot, { file, url: URL.createObjectURL(file) });
  packNote[kind] = '';
  renderPackCard(kind);
}
function clearPack(kind) {
  for (const v of packStaged[kind].values()) URL.revokeObjectURL(v.url);
  packStaged[kind].clear();
}

// Same path as a character set: one request per PNG into a staging folder, then a commit that keeps
// the slots the pack already has and were not sent again.
async function savePack(kind) {
  if (busy || uploading) return;
  const pack = packName[kind].trim();
  const setNoteOf = text => { packNote[kind] = text; renderPackCard(kind); };
  if (!packNameOk(pack)) { setNoteOf(t('AgentOffice.Appearance.Upload.BadSetName')); return; }
  const jobs = [...packStaged[kind]].map(([slot, v]) => ({ file: `${slot}.png`, blob: v.file }));
  if (!jobs.length) { setNoteOf(t('AgentOffice.Appearance.Upload.Empty')); return; }
  uploading = busy = true;
  const id = uploadId();
  try {
    for (let i = 0; i < jobs.length; i++) {
      setNoteOf(t('AgentOffice.Appearance.Upload.Sending', { i: i + 1, n: jobs.length }));
      await postJson('/appearance/assets/upload', { kind, pack, uploadId: id, file: jobs[i].file, data: await base64Of(jobs[i].blob) });
    }
    setNoteOf(t('AgentOffice.Appearance.Upload.Committing'));
    await postJson('/appearance/assets/commit', { kind, pack, uploadId: id, replace: false });
    clearPack(kind);
    packNote[kind] = t('AgentOffice.Appearance.Upload.Done', { set: pack });
  } catch (e) {
    packNote[kind] = t('AgentOffice.Appearance.Failed', { error: e.message });
  } finally {
    uploading = busy = false;
    await load();
    renderPackCard(kind);
  }
}

// The bundle switch: the bundle the saved look matches (the server says which), or "custom" once
// anything was edited after a switch. A switch overwrites room names and colours, so it asks first.
function renderBundle() {
  const active = typeof config.bundle === 'string' && own(BUNDLE_KEYS, config.bundle) ? config.bundle : null;
  $('ap-bundle').replaceChildren(...Object.entries(BUNDLE_KEYS).map(([id, key]) => {
    const b = button(t(key));
    b.classList.toggle('active', id === active);
    b.setAttribute('aria-pressed', String(id === active));
    b.addEventListener('click', () => {
      if (id === active || !confirm(t('AgentOffice.Appearance.Bundle.Confirm', { name: t(key) }))) return;
      roomsDirty = false; // the room table shows the bundle's names, not an old draft
      act('/appearance/bundle', { bundle: id });
    });
    return b;
  }));
  $('ap-bundle-state').textContent = active
    ? t('AgentOffice.Appearance.Bundle.Active', { name: t(BUNDLE_KEYS[active]) }) : t('AgentOffice.Appearance.Bundle.Custom');
}

function renderOffice() {
  if (!config) return;
  renderBundle();
  renderTheme();
  renderPreview();
  renderPackCard('furniture');
  renderPackCard('emotes');
}

// The furniture symbols live in the map page: copied from it once, for the previews (our own page,
// parsed inert; only its symbol sheet is taken).
async function loadSymbols() {
  try {
    const r = await fetch('/', { cache: 'no-store' });
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    const sheet = doc.querySelector('body > svg > defs');
    if (!sheet || !sheet.querySelector('symbol')) return;
    document.body.prepend(document.importNode(sheet.parentNode, true));
  } catch { /* the previews show pack images only */ }
}

// ---------- "Phòng ban" tab ----------
// Edits stay in the table until saved; a reload from another tab does not wipe them.
let roomsDirty = false;
const roomDraft = {}; // room key -> { name, color|null }
function renderRooms() {
  if (!config || roomsDirty) return;
  const rooms = config.config.rooms;
  $('ap-rooms').replaceChildren(...OFFICE_ROOM_KEYS.map(key => {
    const saved = own(rooms, key) ? rooms[key] : {};
    const draft = { name: typeof saved.name === 'string' ? saved.name : '', color: typeof saved.color === 'string' && HEX.test(saved.color) ? saved.color : null };
    roomDraft[key] = draft;
    const fallback = officeRoomName(null, key);
    const builtin = OFFICE_ROOM_COLORS[key].toLowerCase();
    const tr = el('tr');
    const name = el('input');
    name.type = 'text';
    name.maxLength = 30;
    name.placeholder = fallback;
    name.value = draft.name;
    name.setAttribute('aria-label', t('AgentOffice.Appearance.Rooms.NameLabel', { room: fallback }));
    name.addEventListener('input', () => { draft.name = name.value; roomsDirty = true; });
    const swatch = el('span', 'ap-swatch');
    const color = el('input');
    color.type = 'color';
    color.setAttribute('aria-label', t('AgentOffice.Appearance.Rooms.ColorLabel', { room: fallback }));
    const show = () => { color.value = draft.color || builtin; swatch.style.background = draft.color || builtin; reset.disabled = !draft.color; };
    color.addEventListener('input', () => { draft.color = color.value.toLowerCase(); roomsDirty = true; show(); });
    const reset = button(t('AgentOffice.Appearance.Default'), 'btn ap-mini');
    reset.addEventListener('click', () => { draft.color = null; roomsDirty = true; show(); });
    show();
    const pick = el('div', 'ap-pick');
    pick.append(swatch, color, reset);
    const tdName = el('td');
    tdName.append(name);
    const tdColor = el('td');
    tdColor.append(pick);
    tr.append(el('td', 'mono', fallback), tdName, tdColor);
    return tr;
  }));
}
async function saveRooms(rooms) {
  const dirty = roomsDirty;
  roomsDirty = false; // the reload after the save redraws the table
  if (!(await act('/appearance/rooms', { rooms }))) roomsDirty = dirty;
}
$('ap-rooms-save').addEventListener('click', () => {
  const rooms = {};
  for (const key of OFFICE_ROOM_KEYS) {
    const d = roomDraft[key];
    if (!d) return;
    rooms[key] = { name: d.name.trim() || null, color: d.color };
  }
  saveRooms(rooms);
});
$('ap-rooms-reset').addEventListener('click', () => {
  if (!confirm(t('AgentOffice.Appearance.Rooms.ResetConfirm'))) return;
  saveRooms(Object.fromEntries(OFFICE_ROOM_KEYS.map(key => [key, { name: null, color: null }])));
});

// ---------- "Sao lưu" tab ----------
// Export: the bundle comes back as JSON with the page token in a header (never in a URL), and is
// saved through a Blob. Import: the file is read once and sent once; the server checks it whole and
// holds it under an importId while the owner chooses, then merges it.
const KIND_KEYS = { characters: 'AgentOffice.Appearance.Backup.Kind.Characters', furniture: 'AgentOffice.Appearance.Backup.Kind.Furniture',
  emotes: 'AgentOffice.Appearance.Backup.Kind.Emotes' };
const PNG_REASON_KEYS = { empty: 'Empty', 'too-large': 'TooLarge', 'not-png': 'NotPng', truncated: 'Truncated', 'bad-chunk': 'BadChunk',
  'bad-crc': 'BadCrc', animated: 'Animated', dimensions: 'Dimensions', text: 'Text', 'trailing-data': 'TrailingData', 'no-image': 'NoImage' };
const SKIP_KEYS = { changed: 'AgentOffice.Appearance.Backup.Reason.Changed', manifest: 'AgentOffice.Appearance.Backup.Reason.Manifest' };
const skipReason = r => (REASON[r] ? t(REASON[r]) : PNG_REASON_KEYS[r] ? t(`AgentOffice.Appearance.Png.${PNG_REASON_KEYS[r]}`)
  : SKIP_KEYS[r] ? t(SKIP_KEYS[r]) : String(r || '?'));
const kindText = k => (KIND_KEYS[k] ? t(KIND_KEYS[k]) : String(k));
const sizeText = bytes => `${Math.max(1, Math.round(bytes / 1024))} KB`;
const BIG_FILE = 10 * 1024 * 1024;
let imported = null; // the answer of the last import check: { importId, packs, ... }

async function exportLook() {
  if (busy) return;
  busy = true;
  $('ap-ex-run').disabled = true;
  $('ap-ex-note').textContent = t('AgentOffice.Appearance.Backup.Export.Working');
  $('ap-ex-skipped').hidden = true;
  try {
    const r = await fetch(`/appearance/export?sessions=${$('ap-ex-sessions').checked ? 1 : 0}`, { cache: 'no-store', headers: { 'X-Office-Token': pageToken() } });
    const text = await r.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* shown as the status text below */ }
    if (!r.ok) throw new Error(errText(data) || r.statusText);
    const d = new Date();
    const name = `office-appearance-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const sets = new Set(assets.map(x => `${x.kind}/${x.pack}`));
    $('ap-ex-note').textContent = t('AgentOffice.Appearance.Backup.Export.Done', { file: name, sets: sets.size, files: assets.length });
    const skipped = Array.isArray(data.skipped) ? data.skipped : [];
    if (skipped.length) {
      const head = el('li', 'warn', t('AgentOffice.Appearance.Backup.Export.Skipped', { n: skipped.length }));
      $('ap-ex-skipped').replaceChildren(head, ...skipped.slice(0, 50).map(s =>
        el('li', 'mono', `${s.kind}/${s.pack}${s.file ? `/${s.file}` : ''}: ${skipReason(s.reason)}`)));
      $('ap-ex-skipped').hidden = false;
    }
  } catch (e) {
    $('ap-ex-note').textContent = t('AgentOffice.Appearance.Failed', { error: e.message });
  } finally {
    busy = false;
    $('ap-ex-run').disabled = false;
  }
}

const readText = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(r.error || new Error(file.name));
  r.readAsText(file);
});
const setImNote = text => { $('ap-im-note').textContent = text; };

// Drops the checked bundle the server holds for this page (a new file picked, or "Hủy").
async function cancelImport() {
  const held = imported;
  imported = null;
  $('ap-im-preview').hidden = true;
  if (held) { try { await postJson('/appearance/import/cancel', { importId: held.importId }); } catch { /* it expires on its own */ } }
}

async function checkImport(file) {
  if (busy) return;
  await cancelImport();
  busy = true;
  $('ap-im-pick').disabled = true;
  const big = file.size > BIG_FILE ? `${t('AgentOffice.Appearance.Backup.Import.Big', { mb: Math.round(file.size / (1024 * 1024)) })} ` : '';
  try {
    setImNote(big + t('AgentOffice.Appearance.Backup.Import.Reading'));
    const text = await readText(file);
    setImNote(big + t('AgentOffice.Appearance.Backup.Import.Checking'));
    // The file goes as it is inside {"bundle": ...}: no parse and re-serialise of a large file here.
    const r = await fetch('/appearance/import/check', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': pageToken() },
      body: `{"bundle":${text}}` });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 413 ? t('AgentOffice.Appearance.Backup.Import.TooLarge') : errText(data) || r.statusText);
    imported = data;
    setImNote('');
    renderImport();
  } catch (e) {
    setImNote(t('AgentOffice.Appearance.Failed', { error: e.message }));
  } finally {
    busy = false;
    $('ap-im-pick').disabled = false;
  }
}

function renderImport() {
  const d = imported;
  const packs = Array.isArray(d.packs) ? d.packs : [];
  $('ap-im-summary').textContent = t('AgentOffice.Appearance.Backup.Import.Summary', { n: packs.length, new: d.newCount, conflict: d.conflictCount });
  $('ap-im-packs').replaceChildren(...packs.map(p => {
    const tr = el('tr');
    const name = el('td');
    name.append(el('span', 'mono', `${p.pack}`), el('span', 'muted small', ` · ${kindText(p.kind)}`));
    if (typeof p.name === 'string' && p.name) name.append(el('div', 'muted small', p.name));
    if (typeof p.license === 'string' && p.license) name.append(el('div', 'muted small', t('AgentOffice.Appearance.Set.License', { license: p.license })));
    const files = el('td', 'mono small', `${p.files} · ${sizeText(p.bytes)}`);
    const status = el('td', p.conflict ? 'warn' : '', t(p.conflict ? 'AgentOffice.Appearance.Backup.Import.Conflict' : 'AgentOffice.Appearance.Backup.Import.New'));
    tr.append(name, files, status);
    return tr;
  }));
  const notes = [];
  const changes = Array.isArray(d.configChanges) ? d.configChanges : [];
  notes.push(el('li', '', changes.length ? t('AgentOffice.Appearance.Backup.Import.Config', { list: changes })
    : t('AgentOffice.Appearance.Backup.Import.ConfigSame')));
  if (d.hasSessions) notes.push(el('li', '', t('AgentOffice.Appearance.Backup.Import.Sessions')));
  for (const w of Array.isArray(d.warnings) ? d.warnings : []) {
    notes.push(el('li', 'warn', t('AgentOffice.Appearance.Backup.Import.Warning', { pack: String(w.pack), kind: kindText(w.kind) })));
  }
  if (d.quota && !d.quota.keep) notes.push(el('li', 'warn', t('AgentOffice.Appearance.Backup.Import.QuotaKeep')));
  if (d.quota && !d.quota.overwrite) notes.push(el('li', 'warn', t('AgentOffice.Appearance.Backup.Import.QuotaOverwrite')));
  $('ap-im-notes').replaceChildren(...notes);
  $('ap-im-preview').hidden = false;
}

async function commitImport() {
  if (busy || !imported) return;
  const onConflict = document.querySelector('input[name="ap-im-conflict"]:checked')?.value || 'keep';
  const scope = $('ap-im-assets-only').checked ? 'assets' : 'all';
  busy = true;
  $('ap-im-commit').disabled = true;
  setImNote(t('AgentOffice.Appearance.Backup.Import.Committing'));
  try {
    const r = await postJson('/appearance/import/commit', { importId: imported.importId, onConflict, scope });
    imported = null;
    $('ap-im-preview').hidden = true;
    $('ap-im-assets-only').checked = false;
    setImNote([t('AgentOffice.Appearance.Backup.Import.Done', { imported: r.imported, overwritten: r.overwritten, kept: r.kept }),
      ...(r.config ? [t('AgentOffice.Appearance.Backup.Import.DoneConfig')] : [])].join(' '));
  } catch (e) {
    setImNote(t('AgentOffice.Appearance.Failed', { error: e.message }));
  } finally {
    busy = false;
    $('ap-im-commit').disabled = false;
    await load();
  }
}

$('ap-ex-run').addEventListener('click', exportLook);
$('ap-im-pick').addEventListener('click', () => $('ap-im-file').click());
$('ap-im-file').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) checkImport(f); });
$('ap-im-commit').addEventListener('click', commitImport);
$('ap-im-cancel').addEventListener('click', () => { cancelImport(); setImNote(''); });

// Live: a new appearance rev (here or in another tab) reloads; new subagent types join the table.
function connect() {
  const es = new EventSource('/events');
  const setConn = on => {
    $('conn').textContent = t(on ? 'AgentOffice.Conn.Online' : 'AgentOffice.Conn.Offline');
    $('conn').className = `conn ${on ? 'on' : 'off'}`;
  };
  es.onopen = () => setConn(true);
  es.onerror = () => setConn(false);
  es.onmessage = ev => {
    let s;
    try { s = JSON.parse(ev.data); } catch { return; }
    setConn(true);
    const types = [...new Set((s.agents || []).filter(a => a.kind === 'subagent' && typeof a.type === 'string').map(a => a.type))].sort();
    const typesChanged = types.join('\n') !== liveTypes.join('\n');
    liveTypes = types;
    const rev = s.appearance ? s.appearance.rev : null;
    if (rev !== null && rev !== loadedRev && !busy) load();
    else if (typesChanged && !document.activeElement?.matches('select')) render();
  };
}

loadSymbols().then(() => renderOffice());
load();
connect();
