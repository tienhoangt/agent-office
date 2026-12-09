// Office look shared by the pages: theme preset and colour overrides, room names and room colours,
// read from the snapshot's appearance key (lib/appearance.js sanitizes it; every value is checked
// again here). Colours only reach the page through style.setProperty / style.background and names
// only through textContent, never through an HTML or CSS string.
'use strict';

const OFFICE_PRESETS = ['default', 'light', 'night', 'kiemhiep', 'tienhiep', 'dragonball', 'lf2', 'remix'];
const OFFICE_FLOORS = ['plain', 'tile', 'wood', 'check', 'stone'];
const OFFICE_ACTIONS = ['working', 'perform', 'sparring', 'arena'];
const OFFICE_THEME_VARS = ['--bg', '--low', '--surface', '--high', '--primary', '--primary-box', '--floor', '--wall', '--line'];
const OFFICE_ROOM_KEYS = ['hall', 'dept0', 'dept1', 'dept2', 'dept3', 'dept4', 'dept5', 'dept6', 'dept7', 'dept8', 'dept9'];
// Built-in room colours (a room whose colour is null keeps its one).
const OFFICE_ROOM_COLORS = {
  hall: '#C4A484',
  dept0: '#B8CCE4', dept1: '#B7DFC7', dept2: '#D3BFE0', dept3: '#CBD2D6', dept4: '#D2C8C4',
  dept5: '#C9D9D3', dept6: '#DDD2B8', dept7: '#C4D6E4', dept8: '#DEC4D0', dept9: '#C8DEC4',
};
const OFFICE_HEX = /^#[0-9a-fA-F]{6}$/;

function officeRoomOf(appearance, key) {
  const rooms = appearance && appearance.rooms;
  const r = rooms && typeof rooms === 'object' && Object.hasOwn(rooms, key) ? rooms[key] : null;
  return r && typeof r === 'object' ? r : null;
}
// The name of a room key: the configured name, else "P<n>" for a department and the hall's text.
function officeRoomName(appearance, key) {
  const r = officeRoomOf(appearance, key);
  if (r && typeof r.name === 'string' && r.name) return r.name;
  const m = /^dept(\d+)$/.exec(key || '');
  return m ? `P${Number(m[1]) + 1}` : t('AgentOffice.Room.Hall');
}
// The colour of a room key: the configured #rrggbb, else the built-in one.
function officeRoomColor(appearance, key) {
  const r = officeRoomOf(appearance, key);
  if (r && typeof r.color === 'string' && OFFICE_HEX.test(r.color)) return r.color;
  return Object.hasOwn(OFFICE_ROOM_COLORS, key) ? OFFICE_ROOM_COLORS[key] : '#999999';
}

// The preset as a class on <html> (theme-light, theme-night, theme-kiemhiep, theme-tienhiep,
// theme-dragonball, theme-lf2, theme-remix; none for default) and each allowed
// colour override as an inline variable; an override no longer set is removed.
function applyOfficeTheme(theme) {
  if (typeof rememberOfficeTheme === 'function') rememberOfficeTheme(theme);
  const root = document.documentElement;
  const preset = theme && OFFICE_PRESETS.includes(theme.preset) ? theme.preset : 'default';
  for (const p of OFFICE_PRESETS) root.classList.toggle(`theme-${p}`, p === preset && p !== 'default');
  const vars = theme && theme.vars && typeof theme.vars === 'object' ? theme.vars : {};
  for (const k of OFFICE_THEME_VARS) {
    const v = Object.hasOwn(vars, k) && typeof vars[k] === 'string' && OFFICE_HEX.test(vars[k]) ? vars[k] : null;
    if (v) root.style.setProperty(k, v);
    else root.style.removeProperty(k);
  }
}
// Furniture slots and the viewBox of each one's SVG symbol (the symbols live in index.html).
const OFFICE_VIEWBOX = {
  'desk-coord': '0 0 56 44', 'desk-dev': '0 0 52 42', 'desk-dev-active': '0 0 52 42', 'chair-aud': '0 0 24 22',
  'prop-bookshelf': '0 0 40 28', 'prop-whiteboard': '0 0 40 28', 'prop-server': '0 0 36 28',
  'prop-plant': '0 0 28 28', 'prop-sofa': '0 0 64 28', 'prop-table': '0 0 40 24',
};
const OFFICE_FURNITURE_SLOTS = Object.keys(OFFICE_VIEWBOX);
const OFFICE_EMOTES = ['dots1', 'dots2', 'dots3', 'idea', 'star', 'sleeps', 'cloud', 'exclamation'];
const OFFICE_SVG_NS = 'http://www.w3.org/2000/svg';
const officeUrlOf = (urls, name) => (urls && typeof urls === 'object' && Object.hasOwn(urls, name) && typeof urls[name] === 'string' ? urls[name] : null);

// One furniture slot: the pack's PNG when urls (slot -> versioned URL of the pack in use) has it,
// else <svg viewBox><use href="#slot">. Sized by its box (CSS: .sym img / .sym svg).
function officeFurnitureNode(slot, urls) {
  const url = officeUrlOf(urls, slot);
  if (url) {
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = url;
    return img;
  }
  const svg = document.createElementNS(OFFICE_SVG_NS, 'svg');
  svg.setAttribute('viewBox', OFFICE_VIEWBOX[slot] || '0 0 40 28');
  const use = document.createElementNS(OFFICE_SVG_NS, 'use');
  use.setAttribute('href', `#${slot}`);
  svg.append(use);
  return svg;
}
// Always a URL that loads: the emote pack's image when urls has the name, else the built-in emote.
function officeEmoteUrl(name, urls) {
  const n = OFFICE_EMOTES.includes(name) ? name : 'exclamation';
  return officeUrlOf(urls, n) || `/assets/emotes/${n}.png`;
}

// The floor pattern class of the office map (floor-plain, floor-tile, floor-wood, floor-check, floor-stone).
function applyOfficeFloor(el, theme) {
  const floor = theme && OFFICE_FLOORS.includes(theme.floor) ? theme.floor : 'plain';
  for (const f of OFFICE_FLOORS) el.classList.toggle(`floor-${f}`, f === floor);
}

// Pages without a live snapshot (settings, usage, machines) read the theme on load and whenever the
// tab is shown again. The last theme seen on any page is kept in localStorage and applied first, so
// such a page does not flash the default look before the reply arrives.
const OFFICE_THEME_KEY = 'office.theme';
function rememberOfficeTheme(theme) {
  try { localStorage.setItem(OFFICE_THEME_KEY, JSON.stringify(theme || null)); } catch { /* storage off */ }
}
function followOfficeTheme() {
  try { applyOfficeTheme(JSON.parse(localStorage.getItem(OFFICE_THEME_KEY) || 'null')); } catch { /* bad entry */ }
  const token = document.querySelector('meta[name="office-token"]')?.content || '';
  const load = () => fetch('/appearance/config', { cache: 'no-store', headers: { 'X-Office-Token': token } })
    .then(r => (r.ok ? r.json() : null))
    .then(j => { const th = j && j.config && j.config.theme; if (th) { applyOfficeTheme(th); rememberOfficeTheme(th); } })
    .catch(() => { /* offline: keep the remembered look */ });
  load();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
}
