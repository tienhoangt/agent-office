// Chi phí: cost and tokens of the last 30 days per day, project and model (lib/usage-analytics.js).
// Project names, paths and aliases are outside text: they only ever go into textContent, and the
// chart is built with createElementNS, never from an HTML or SVG string.
'use strict';

followOfficeTheme(); // the office theme (public/office-theme.js)
applyI18n(); // static page text first

const $ = id => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const pageToken = () => document.querySelector('meta[name="office-token"]')?.content || '';
const errText = d => (d.error === 'bad token' ? t('AgentOffice.Error.StalePage') : d.errorKey ? keyedText(d, 'error') : d.error);
const POLL_MS = 60000;
const POLL_RUNNING_MS = 3000;
const TOP_SERIES = 7;
// Categorical colors readable on the dark theme (Okabe-Ito order, blue lightened); "other" is gray.
const COLORS = ['#56B4E9', '#E69F00', '#009E73', '#F0E442', '#CC79A7', '#6FA8DC', '#D55E00'];
const OTHER_COLOR = '#94A3B8';
const CODEX_COLOR = '#C3C0FF';

let data = null;
let unit = 'usd';       // 'usd' | 'tokens'
let filter = null;      // project (encoded name) shown alone in the chart
let pollTimer = null;

async function reply(r) {
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errText(body) || r.statusText);
  return body;
}
const postJson = async (url, body) => reply(await fetch(url, { method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Office-Token': pageToken() }, body: JSON.stringify(body || {}) }));
const getJson = async url => reply(await fetch(url, { cache: 'no-store', headers: { 'X-Office-Token': pageToken() } }));

const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text !== undefined ? { textContent: text } : {});
function svg(tag, attrs, text) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = text;
  return n;
}

// ---------- number formats ----------
const usd = (v, digits = v >= 100 ? 0 : 2) => new Intl.NumberFormat(i18nLocale(), { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v || 0);
const tokens = v => new Intl.NumberFormat(i18nLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(v || 0);
const whole = v => new Intl.NumberFormat(i18nLocale()).format(v || 0);
const metric = () => (unit === 'usd' ? 'cost' : 'tokens');
const fmt = v => (unit === 'usd' ? usd(v) : tokens(v));
const dayLabel = date => { const [, m, d] = date.split('-'); return `${d}/${m}`; };
const projectName = p => p.alias || p.path || p.project;

// ---------- cards ----------
function renderCards() {
  const k = metric();
  for (const [id, c] of Object.entries(data.cards)) {
    $(`card-${id}`).textContent = fmt(c[k]);
    const box = $(`delta-${id}`);
    const prev = c.prev[k];
    box.classList.remove('up', 'down');
    if (!prev) { box.textContent = t('AgentOffice.Usage.Card.NoPrev'); continue; }
    const change = Math.round(((c[k] - prev) / prev) * 100);
    box.textContent = t('AgentOffice.Usage.Card.VsPrev', { change: `${change > 0 ? '+' : ''}${change}%` });
    if (change) box.classList.add(change > 0 ? 'up' : 'down');
  }
  $('codex-card').hidden = !data.codex;
  if (data.codex) $('card-codex').textContent = fmt(data.codex[k]);
}

// ---------- chart ----------
// Stack series: the selected project alone, else the largest projects, the rest as "other", and
// Codex (a daily total) on top.
function chartSeries() {
  const k = metric();
  const n = data.dates.length;
  if (filter) {
    const p = data.projects.find(x => x.project === filter);
    return p ? [{ name: projectName(p), color: COLORS[0], values: p.daily[k] }] : [];
  }
  const ranked = [...data.projects].sort((a, b) => b[k] - a[k]);
  const series = ranked.slice(0, TOP_SERIES).map((p, i) => ({ name: projectName(p), color: COLORS[i], values: p.daily[k] }));
  const rest = ranked.slice(TOP_SERIES);
  if (rest.length) {
    const values = new Array(n).fill(0);
    for (const p of rest) p.daily[k].forEach((v, i) => { values[i] += v; });
    series.push({ name: t('AgentOffice.Usage.Chart.Other', { n: rest.length }), color: OTHER_COLOR, values });
  }
  if (data.codex) series.push({ name: t('AgentOffice.Usage.Chart.Codex'), color: CODEX_COLOR, values: data.codex.daily[k] });
  return series.filter(s => s.values.some(v => v > 0));
}

// Upper bound of the y axis: 1, 2, 2.5 or 5 times a power of ten, at or above max.
function niceMax(max) {
  if (!(max > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= max);
}

function renderChart() {
  const series = chartSeries();
  const box = $('chart');
  const p = filter ? data.projects.find(x => x.project === filter) : null;
  $('chart-filter').textContent = p ? t('AgentOffice.Usage.Chart.Filtered', { name: projectName(p) }) : '';
  $('clear-filter').hidden = !filter;
  if (!series.length) {
    box.replaceChildren(el('p', 'muted small', t('AgentOffice.Usage.Chart.Empty')));
    $('legend').replaceChildren();
    return;
  }
  const W = 960, H = 280, L = 64, R = 12, T = 12, B = 28;
  const n = data.dates.length;
  const totals = data.dates.map((_, i) => series.reduce((s, x) => s + x.values[i], 0));
  const top = niceMax(Math.max(...totals));
  const y = v => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - R) / n;
  const barW = Math.max(2, slot * 0.7);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'us-svg',
    'aria-label': t('AgentOffice.Usage.Chart.Aria', { unit: t(unit === 'usd' ? 'AgentOffice.Usage.Unit.Usd' : 'AgentOffice.Usage.Unit.Tokens') }) });
  for (let i = 0; i <= 4; i++) {
    const v = (top * i) / 4;
    root.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'us-grid' }),
      svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'us-axis' }, unit === 'usd' ? usd(v, top >= 10 ? 0 : 2) : tokens(v)));
  }
  data.dates.forEach((date, i) => {
    const x = L + i * slot + (slot - barW) / 2;
    let base = 0;
    const g = svg('g');
    for (const s of series) {
      const v = s.values[i];
      if (!(v > 0)) continue;
      const rect = svg('rect', { x, y: y(base + v), width: barW, height: Math.max(0.5, y(base) - y(base + v)), fill: s.color });
      rect.append(svg('title', {}, `${dayLabel(date)} · ${s.name}: ${fmt(v)}`));
      g.append(rect);
      base += v;
    }
    const total = svg('title', {}, `${dayLabel(date)}: ${fmt(totals[i])}`);
    g.prepend(total);
    root.append(g);
    if ((n - 1 - i) % 5 === 0) root.append(svg('text', { x: x + barW / 2, y: H - 8, 'text-anchor': 'middle', class: 'us-axis' }, dayLabel(date)));
  });
  box.replaceChildren(root);
  $('legend').replaceChildren(...series.map(s => {
    const li = el('li');
    const sw = el('span', 'us-swatch');
    sw.style.background = s.color;
    li.append(sw, el('span', '', s.name));
    return li;
  }));
}

// ---------- tables ----------
function renderProjects() {
  const body = $('projects').tBodies[0];
  if (!data.projects.length) {
    const tr = el('tr');
    const td = el('td', 'muted small', t('AgentOffice.Usage.Projects.Empty'));
    td.colSpan = 8;
    tr.append(td);
    body.replaceChildren(tr);
    return;
  }
  body.replaceChildren(...data.projects.map(p => {
    const tr = el('tr', `us-row${p.project === filter ? ' selected' : ''}`);
    tr.tabIndex = 0;
    tr.title = t('AgentOffice.Usage.Projects.FilterTitle');
    tr.setAttribute('aria-selected', String(p.project === filter));
    const name = el('td', 'us-name');
    name.append(el('div', '', projectName(p)));
    const sub = p.alias ? (p.path || p.project) : p.path ? p.project : '';
    if (sub) name.append(el('div', 'muted small mono', sub));
    const rename = el('button', 'btn us-small-btn', t('AgentOffice.Usage.Projects.Rename'));
    rename.type = 'button';
    rename.addEventListener('click', e => { e.stopPropagation(); setAlias(p); });
    const act = el('td');
    act.append(rename);
    tr.append(name,
      el('td', 'num', usd(p.cost)), el('td', 'num', whole(p.input)), el('td', 'num', whole(p.output)),
      el('td', 'num', whole(p.cacheCreate)), el('td', 'num', whole(p.cacheRead)), el('td', 'mono', p.topModel || '–'), act);
    const pick = () => { filter = filter === p.project ? null : p.project; render(); };
    tr.addEventListener('click', pick);
    tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    return tr;
  }));
}

function renderModels() {
  const body = $('models').tBodies[0];
  if (!data.models.length) {
    const tr = el('tr');
    const td = el('td', 'muted small', t('AgentOffice.Usage.Projects.Empty'));
    td.colSpan = 5;
    tr.append(td);
    body.replaceChildren(tr);
    return;
  }
  body.replaceChildren(...data.models.map(m => {
    const tr = el('tr');
    tr.append(el('td', 'mono', m.model), el('td', 'num', usd(m.cost)), el('td', 'num', whole(m.input)),
      el('td', 'num', whole(m.output)), el('td', 'num', whole(m.tokens)));
    return tr;
  }));
}

// ---------- status ----------
function renderStatus() {
  const lines = [];
  if (data.error || data.errorKey) lines.push({ text: keyedText(data, 'error'), error: true });
  if (data.codexErrorKey || data.codexError) lines.push({ text: t('AgentOffice.Usage.Codex.Failed', { error: keyedText(data, 'codexError') }), error: true });
  if (data.running) lines.push({ text: t('AgentOffice.Usage.Running') });
  else if (data.fetchedAt) lines.push({ text: t('AgentOffice.Usage.UpdatedAt', { time: new Date(data.fetchedAt).toLocaleString(i18nLocale(), { hour12: false }) }) });
  else if (!lines.length) lines.push({ text: t('AgentOffice.Usage.NoData') });
  $('status').replaceChildren(...lines.map(l => el('div', l.error ? 'error' : '', l.text)));
  $('refresh').disabled = !!data.running;
  $('footnote').textContent = t('AgentOffice.Usage.Footnote', { tz: data.timezone || '', version: data.ccusageVersion || '-' });
}

function render() {
  if (!data) return;
  if (filter && !data.projects.some(p => p.project === filter)) filter = null;
  renderStatus();
  renderCards();
  renderChart();
  renderProjects();
  renderModels();
}

function note(text) {
  $('status').replaceChildren(el('div', 'error', text));
}

async function load() {
  clearTimeout(pollTimer);
  try {
    data = await getJson('/usage');
    render();
  } catch (e) {
    note(t('AgentOffice.Usage.LoadFailed', { error: e.message }));
  }
  pollTimer = setTimeout(load, data && data.running ? POLL_RUNNING_MS : POLL_MS);
}

async function setAlias(p) {
  const text = prompt(t('AgentOffice.Usage.Projects.RenamePrompt', { project: p.path || p.project }), p.alias || '');
  if (text === null) return;
  try {
    await postJson('/usage/alias', { project: p.project, alias: text });
    await load();
  } catch (e) { note(e.message); }
}

function setUnit(next) {
  unit = next;
  for (const [id, u] of [['unit-usd', 'usd'], ['unit-tokens', 'tokens']]) {
    $(id).classList.toggle('active', u === unit);
    $(id).setAttribute('aria-pressed', String(u === unit));
  }
  render();
}

$('unit-usd').addEventListener('click', () => setUnit('usd'));
$('unit-tokens').addEventListener('click', () => setUnit('tokens'));
$('clear-filter').addEventListener('click', () => { filter = null; render(); });
$('refresh').addEventListener('click', async () => {
  $('refresh').disabled = true; // until the report says the run ended
  try {
    await postJson('/usage/refresh');
  } catch (e) { note(e.message); }
  await load();
});

load();
