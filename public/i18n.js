// Display labels by resource key. Resource files (public/locales/<lang>.js) register a flat
// { "AgentOffice.Agent.Action.Bash": "Thực thi", ... } table; pages show t(key) instead of raw
// tool or state names. Language: ?lang=xx (remembered), else the last one used, else Vietnamese.
'use strict';

window.OFFICE_LOCALES = window.OFFICE_LOCALES || {};

const I18N_DEFAULT = 'vi';
const I18N_STORE = 'agentoffice.lang';
const i18nLang = (() => {
  const asked = new URLSearchParams(location.search).get('lang');
  try {
    if (asked) localStorage.setItem(I18N_STORE, asked);
    return asked || localStorage.getItem(I18N_STORE) || I18N_DEFAULT;
  } catch { return asked || I18N_DEFAULT; }
})();

// Text of key in the current language, then Vietnamese, then `fallback` (or the key itself).
// {name} placeholders are filled from vars. A var may itself be a server message { key, args, text }
// (translated the same way) or a list of such values (joined with ", ").
function t(key, vars, fallback) {
  const L = window.OFFICE_LOCALES;
  let text = key ? (L[i18nLang] && L[i18nLang][key]) ?? (L[I18N_DEFAULT] && L[I18N_DEFAULT][key]) : undefined;
  if (text === undefined) return fallback !== undefined && fallback !== null ? fallback : key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? i18nArg(vars[k]) : m));
  return text;
}
const i18nArg = v => (Array.isArray(v) ? v.map(i18nArg).join(', ')
  : v && typeof v === 'object' ? t(v.key, v.args, v.text !== undefined ? v.text : '') : String(v));

// Text of a field the server sends as plain text plus an optional resource key: keyedText(e) reads
// e.key/e.args/e.text (a log line); keyedText(a, 'activity') reads a.activityKey/a.activityArgs/a.activity.
function keyedText(obj, field) {
  if (!obj) return '';
  if (!field) return t(obj.key, obj.args, obj.text ?? '');
  return t(obj[`${field}Key`], obj[`${field}Args`], obj[field] ?? '');
}

// Locale for dates and times in the current language (a function: resource files load after this one).
const i18nLocale = () => t('AgentOffice.Language.Locale', null, 'vi-VN');

// Static page text: data-i18n (text), data-i18n-title / -placeholder / -aria-label / -alt, and
// data-i18n-quick (a chat suggestion's data-quick). Page scripts call it first thing, so what they
// write afterwards is never overwritten; DOMContentLoaded covers a page without its own call.
const I18N_ATTRS = { i18nTitle: 'title', i18nPlaceholder: 'placeholder', i18nAriaLabel: 'aria-label', i18nAlt: 'alt', i18nQuick: 'data-quick' };
let i18nApplied = false;
function applyI18n(root = document) {
  i18nApplied = true;
  document.documentElement.lang = i18nLang;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  const sel = Object.keys(I18N_ATTRS).map(k => `[data-${k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}]`).join(',');
  for (const el of root.querySelectorAll(sel)) {
    for (const [k, attr] of Object.entries(I18N_ATTRS)) if (el.dataset[k]) el.setAttribute(attr, t(el.dataset[k]));
  }
}

// Resource key of a tool call: AgentOffice.Agent.Action.<Tool>. MCP tools (mcp__server__tool)
// share one key; anything else keeps only letters and digits of its name.
function actionKey(tool) {
  const name = /^mcp__/i.test(tool) ? 'Mcp' : String(tool).replace(/[^A-Za-z0-9]/g, '');
  return `AgentOffice.Agent.Action.${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

// Short label of a tool call; a tool with no resource entry shows its own name.
const actionLabel = tool => t(actionKey(tool), null, /^mcp__/i.test(tool) ? t('AgentOffice.Agent.Action.Mcp') : tool);

// <select data-lang-picker>: lists the loaded resource files; picking one reloads the page in it.
document.addEventListener('DOMContentLoaded', () => {
  if (!i18nApplied) applyI18n();
  const names = L => (window.OFFICE_LOCALES[L] || {});
  for (const el of document.querySelectorAll('[data-lang-short]')) {
    el.textContent = names(i18nLang)['AgentOffice.Language.Short'] || i18nLang.toUpperCase();
  }
  for (const sel of document.querySelectorAll('select[data-lang-picker]')) {
    sel.replaceChildren(...Object.keys(window.OFFICE_LOCALES).map(code => {
      const opt = new Option(window.OFFICE_LOCALES[code]['AgentOffice.Language.Name'] || code, code);
      opt.selected = code === i18nLang;
      return opt;
    }));
    sel.addEventListener('change', () => {
      try { localStorage.setItem(I18N_STORE, sel.value); } catch { /* private mode: only this load */ }
      const url = new URL(location.href);
      url.searchParams.set('lang', sel.value);
      location.href = url.toString();
    });
  }
});
