// Giao diện page, "Nhân vật" tab: the character sets (each a whole cast; upload, delete, pick the
// one in use), then, within the set in use, the character of each subagent type and each provider
// and the two pools unassigned agents are hashed into. Type names come from hooks, set and character names from folder names and
// manifest.json files, so every such string is set through textContent or createElement only.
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
    sets = (p.packs || []).filter(e => e && e.kind === 'characters' && typeof e.id === 'string' && Array.isArray(e.characters));
    loadedRev = c.rev;
    setNote('');
    render();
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

async function act(url, body) {
  if (busy) return;
  busy = true;
  setNote(t('AgentOffice.Appearance.Saving'));
  try {
    await postJson(url, body);
    setNote(t('AgentOffice.Appearance.Saved'));
    await load();
  } catch (e) {
    setNote(t('AgentOffice.Appearance.Failed', { error: e.message }));
    render(); // put the controls back to the saved values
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

function render() {
  if (!config) return;
  renderSets();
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
const POSES = ['idle', 'back', 'think', 'talk', 'cheer0', 'cheer1', ...Array.from({ length: 8 }, (_, i) => `walk${i}`)];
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

load();
connect();
