// Giao diện page, "Nhân vật" tab: the character set (a whole cast) in use, then, within that set,
// the character of each subagent type and each provider and the two pools unassigned agents are
// hashed into. Type names come from hooks, set and character names from folder names and
// manifest.json files, so every such string is set through textContent or createElement only.
'use strict';

applyI18n(); // static page text first: everything below may overwrite parts of it

const PROVIDERS = ['claude', 'gemini', 'agy', 'codex', 'workflow']; // lib/session-key.js
const DEFAULT_SET = 'default';
// Why a set is not usable (catalog reason -> resource key).
const REASON = { empty: 'AgentOffice.Appearance.Reason.Empty', name: 'AgentOffice.Appearance.Reason.Name', quota: 'AgentOffice.Appearance.Reason.Quota' };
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
      : t('AgentOffice.Appearance.Set.Invalid', { reason: REASON[set.reason] ? t(REASON[set.reason]) : set.reason || '?' }));
    if (set.license) meta.title = set.license;
    const btn = el('button', 'btn', t(set.id === shown.id ? 'AgentOffice.Appearance.Set.InUse' : 'AgentOffice.Appearance.Set.Use'));
    btn.type = 'button';
    btn.disabled = !set.valid || set.id === shown.id;
    btn.addEventListener('click', () => act('/appearance/character-set', { set: set.id }));
    card.append(preview, el('div', 'ap-set-name', setLabel(set)), meta, btn);
    return card;
  }));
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
