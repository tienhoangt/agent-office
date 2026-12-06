// Display text the server sends to the page, as a resource key plus arguments, with the Vietnamese
// text alongside. The Vietnamese text comes from the same resource file the page uses
// (public/locales/vi.js), so a page in Vietnamese shows exactly what the server wrote, and a page in
// another language translates the key and fills in the same arguments. Old pages and other
// consumers (the task board's log classifier, logs on disk) keep reading the plain text.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const VI_FILE = path.join(__dirname, '..', 'public', 'locales', 'vi.js');

function loadVietnamese() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(VI_FILE, 'utf8'), ctx, { filename: VI_FILE });
  const table = ctx.window.OFFICE_LOCALES && ctx.window.OFFICE_LOCALES.vi;
  if (!table || typeof table !== 'object') throw new Error(`${VI_FILE} does not define OFFICE_LOCALES.vi`);
  return table;
}

const VI = loadVietnamese();

const KEY = /^AgentOffice\.[A-Za-z0-9.]{1,100}$/;
const isMsg = v => !!v && typeof v === 'object' && typeof v.key === 'string' && typeof v.text === 'string';

const argText = v => (isMsg(v) ? v.text : Array.isArray(v) ? v.map(argText).join(', ') : String(v));

// {name} placeholders filled from args; an unknown placeholder stays as written. An argument that is
// itself a msg (a room name, say) contributes its text; a list is joined with ", ".
function fill(template, args) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => {
    const v = args ? args[k] : undefined;
    return v === undefined || v === null ? m : argText(v);
  });
}

// One argument value: user content (prompt excerpts, file names, ids) as a string, a number, a
// nested msg (for a translatable part such as a room name; one level deep), or a short list of those.
// Nothing else of the caller's data reaches the snapshot or the saved task log.
function cleanArg(v, nested) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') return v.slice(0, 500);
  if (typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    const list = v.slice(0, 10).map(x => (Array.isArray(x) ? undefined : cleanArg(x, nested))).filter(x => x !== undefined);
    return list;
  }
  if (nested && v && typeof v === 'object' && typeof v.key === 'string' && KEY.test(v.key)) {
    const inner = cleanArgs(v.args, false);
    return { key: v.key, ...(inner ? { args: inner } : {}), text: typeof v.text === 'string' ? v.text.slice(0, 500) : fill(VI[v.key] ?? v.key, inner) };
  }
  return undefined;
}

function cleanArgs(args, nested = true) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(args).slice(0, 20)) {
    if (!/^\w{1,40}$/.test(k)) continue;
    const c = cleanArg(v, nested);
    if (c !== undefined) out[k] = c;
  }
  return out;
}

// msg('AgentOffice.Log.SessionStarted') -> { key, args, text }. text is the Vietnamese wording.
// A key missing from vi.js falls back to the key itself (test/i18n.test.js keeps them in sync).
function msg(key, args) {
  const clean = cleanArgs(args);
  return { key, args: clean, text: fill(VI[key] !== undefined ? VI[key] : key, clean) };
}

// Room name argument: the hall is translated, a department is "P<n>" in every language.
const roomArg = dept => (dept === null || dept === undefined ? msg('AgentOffice.Room.Hall') : `P${dept + 1}`);

// { key, args } of a stored entry (saved task log), validated; {} when it has none or a bad one.
function keyFields(e) {
  if (!e || typeof e.key !== 'string' || !KEY.test(e.key)) return {};
  const args = cleanArgs(e.args);
  return args ? { key: e.key, args } : { key: e.key };
}

// An Error whose message is the Vietnamese text and whose i18n field is the msg: the HTTP layer sends
// both (error + errorKey/errorArgs), so the page can show the error in its own language.
function labelError(key, args) {
  const m = msg(key, args);
  return Object.assign(new Error(m.text), { i18n: m });
}

// The msg of an error (a labelError, or plain text as AgentOffice.Error.Raw with its message).
const errorMsg = e => (e && isMsg(e.i18n) ? e.i18n : msg('AgentOffice.Error.Raw', { error: String((e && e.message) || e) }));

// Fields { [name]: text, [name]Key: key, [name]Args: args } for a snapshot or reply; plain text and
// null pass through as the text alone.
function keyed(name, m) {
  if (!isMsg(m)) return { [name]: m === undefined ? null : m };
  return { [name]: m.text, [`${name}Key`]: m.key, ...(m.args ? { [`${name}Args`]: m.args } : {}) };
}

module.exports = { msg, isMsg, fill, roomArg, keyFields, labelError, errorMsg, keyed, VI };
