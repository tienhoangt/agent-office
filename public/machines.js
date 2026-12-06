// Máy khác: the machines whose Claude Code hooks feed this office (lib/machines.js). Adding a machine
// downloads its key file once (the server never shows that key again); revoking refuses it at once.
// Machine names are user text: they only ever go into textContent.
'use strict';

followOfficeTheme(); // the office theme (public/office-theme.js)
applyI18n(); // static page text first

const $ = id => document.getElementById(id);
const pageToken = () => document.querySelector('meta[name="office-token"]')?.content || '';
const errText = d => (d.error === 'bad token' ? t('AgentOffice.Error.StalePage') : d.errorKey ? keyedText(d, 'error') : d.error);

async function reply(r) {
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errText(data) || r.statusText);
  return data;
}
const postJson = async (url, body) => reply(await fetch(url, { method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Office-Token': pageToken() }, body: JSON.stringify(body || {}) }));
const getJson = async url => reply(await fetch(url, { cache: 'no-store', headers: { 'X-Office-Token': pageToken() } }));
const timeText = ms => new Date(ms).toLocaleString(i18nLocale(), { hour12: false });

function note(text, isError) {
  $('note').textContent = text || '';
  $('note').classList.toggle('error', !!isError);
}

const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text !== undefined ? { textContent: text } : {});

function render(list) {
  if (!list.length) { $('list').replaceChildren(el('li', 'muted small', t('AgentOffice.Machines.Empty'))); return; }
  $('list').replaceChildren(...list.map(m => {
    const li = el('li', 'set-check');
    li.append(el('span', `set-badge ${m.revoked ? 'fail' : 'pass'}`, t(m.revoked ? 'AgentOffice.Machines.Revoked' : 'AgentOffice.Machines.Active')));
    const body = el('div');
    body.style.flex = '1';
    const head = el('div');
    head.append(el('strong', '', m.name), ' ', el('span', 'muted small mono', t('AgentOffice.Machines.Id', { id: m.id })));
    body.append(head, el('div', 'muted small', [
      m.lastSeen ? t('AgentOffice.Machines.LastSeen', { time: timeText(m.lastSeen) }) : t('AgentOffice.Machines.NeverSeen'),
      t('AgentOffice.Machines.Sessions', { n: m.sessions || 0 }),
    ].join(' · ')));
    li.append(body);
    if (!m.revoked) {
      const b = el('button', 'btn', t('AgentOffice.Machines.Revoke'));
      b.type = 'button';
      b.addEventListener('click', () => revoke(m, b));
      li.append(b);
    }
    return li;
  }));
}

async function load() {
  try { render((await getJson('/machines')).machines || []); }
  catch (e) { note(t('AgentOffice.Machines.LoadFailed', { error: e.message }), true); }
}

// The key leaves the server once, as a file the browser saves; it is not kept on this page.
function download(fileName, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('add-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('add-btn').disabled = true;
  try {
    const r = await postJson('/machines/add', { name: $('add-name').value });
    download(r.fileName, r.keyFile);
    note(t('AgentOffice.Machines.Added', { name: r.machine.name, id: r.machine.id, file: r.fileName }));
    $('add-name').value = '';
    await load();
  } catch (err) {
    note(t('AgentOffice.Machines.ActionFailed', { error: err.message }), true);
  } finally {
    $('add-btn').disabled = false;
  }
});

async function revoke(m, button) {
  if (!confirm(t('AgentOffice.Machines.RevokeConfirm', { name: m.name }))) return;
  button.disabled = true;
  try {
    await postJson('/machines/revoke', { id: m.id });
    await load();
  } catch (err) {
    button.disabled = false;
    note(t('AgentOffice.Machines.ActionFailed', { error: err.message }), true);
  }
}

load();
setInterval(load, 15000);
