// Kết nối nguồn: connector directory + per-channel config form (Jira, GitLab, Google Chat, Webhook).
// Credentials are write only: the page sends a token or client secret to the server, which never
// sends one back (only configured / where from / the base URL).
'use strict';

applyI18n(); // static page text first: everything below may overwrite parts of it

const CHANNELS = ['jira', 'gitlab', 'gchat', 'webhook'];
// Texts by resource key (public/locales/*.js); names are product names, the same in every language.
const S = 'AgentOffice.Sources.';
const META = {
  jira: { icon: '◆', name: 'Jira Server', title: `${S}Jira.Title`, desc: `${S}Jira.Desc`, intake: `${S}Jira.Intake`, url: 'https://jira.example.com' },
  gitlab: { icon: '⑂', name: 'GitLab', title: `${S}Gitlab.Title`, desc: `${S}Gitlab.Desc`, intake: `${S}Gitlab.Intake`, url: 'https://gitlab.example.com' },
  gchat: { icon: '✉', name: 'Google Chat', title: `${S}Gchat.Title`, desc: `${S}Gchat.Desc`, intake: `${S}Gchat.Intake` },
  webhook: { icon: '↯', name: 'Custom Webhook', title: null, desc: `${S}Webhook.Desc`, intake: `${S}Webhook.Intake` },
};
const FROM_KEY = { env: `${S}Cred.FromEnv`, office: `${S}Cred.FromOffice`, imported: `${S}Cred.FromImported` };
let loadedSpaces = null; // spaces.list result of this visit: [{ target, label, dm }]
const titleOf = m => (m.title ? t(m.title) : m.name);
const intervalText = sec => t(`${S}Interval.Every${sec}s`, null, t(`${S}Interval.EverySec`, { n: sec }));
const STATUS_KEY = { ok: `${S}Status.Ok`, error: `${S}Status.Error`, off: `${S}Status.Off`, running: `${S}Status.Running` };
const statusText = st => t(STATUS_KEY[st], null, st);

const $ = id => document.getElementById(id);
let config = null;
let owners = {};         // dept index -> coordinator name
let looks = null;        // /state appearance: room names (public/office-theme.js) and the theme
let current = null;      // channel shown in the form
let testResult = {};     // channel -> { ok, message, pingMs }
let formNote = '';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const pageToken = () => document.querySelector('meta[name="office-token"]')?.content || '';
const errText = d => (d.error === 'bad token' ? t('AgentOffice.Error.StalePage') : d.errorKey ? keyedText(d, 'error') : d.error);

async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': pageToken() }, body: JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errText(data) || r.statusText);
  return data;
}

// Module GETs (/sources/config) require the page token as well.
async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store', headers: { 'X-Office-Token': pageToken() } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errText(data) || r.statusText);
  return data;
}

function timeText(ms) {
  return ms ? new Date(ms).toLocaleTimeString(i18nLocale(), { hour12: false }) : '—';
}

function statusOf(ch) {
  const s = config.channels[ch].state;
  return s.running ? 'running' : s.status;
}

function hookUrl(name) {
  return `http://127.0.0.1:${location.port || 80}/hooks/${name}`;
}

function subLine(ch) {
  const c = config.channels[ch];
  if (!c.credentials.configured && ch !== 'webhook') return t(`${S}NotConfigured`);
  if (ch === 'jira') return `${c.jql.slice(0, 40)} · ${c.intervalSec}s`;
  if (ch === 'gitlab') {
    const ev = [c.mrAssigned && t(`${S}Gitlab.EvAssigned`), c.mrReview && t(`${S}Gitlab.EvReview`), c.pipelinesFailed && t(`${S}Gitlab.EvPipelines`)]
      .filter(Boolean).join(', ');
    return `${c.group} · ${ev || t(`${S}Gitlab.NoEvents`)}`;
  }
  if (ch === 'gchat') return t(`${S}Gchat.Sub`, { n: c.spaces.length, keywords: c.keywords.join(' ') || t(`${S}Gchat.AllMessages`), sec: c.intervalSec });
  return c.names.map(n => `/hooks/${n}`).join(', ') || t(`${S}Webhook.NoEndpoint`);
}

// ---------- left column ----------
function renderDirectory() {
  $('dir-list').innerHTML = CHANNELS.map(ch => {
    const st = statusOf(ch);
    const dot = st === 'ok' ? 'green' : st === 'error' ? 'red' : st === 'running' ? 'blue' : 'gray';
    const n = config.channels[ch].state.newCount;
    return `<a class="src-item${ch === current ? ' active' : ''}" href="#${ch}" role="listitem">
      <span class="src-item-main">
        <span class="src-ico ${ch}" aria-hidden="true">${META[ch].icon}</span>
        <span class="src-item-text">
          <span class="src-item-name" style="display:block">${esc(META[ch].name)}</span>
          <span class="src-item-sub" style="display:block">${esc(subLine(ch))}</span>
        </span>
      </span>
      <span class="src-item-end">
        ${n ? `<span class="src-badge" title="${esc(t(`${S}NewBadge`))}">${n}</span>` : ''}
        <i class="dot ${dot}" title="${esc(statusText(st))}"></i>
      </span>
    </a>`;
  }).join('');
  const active = CHANNELS.filter(ch => config.channels[ch].state.status === 'ok').length;
  $('active-text').textContent = t(`${S}ActiveCount`, { n: active });
  $('active-pill').classList.toggle('ok', active > 0);
  const polls = ['jira', 'gitlab', 'gchat'].map(k => config.channels[k]);
  const enabled = polls.filter(c => c.enabled);
  const sec = Math.min(...(enabled.length ? enabled : polls).map(c => c.intervalSec));
  $('sched-label').textContent = t(`${S}SchedulerEvery`, { n: sec });
  const running = CHANNELS.some(ch => config.channels[ch].state.running);
  const last = Math.max(0, ...CHANNELS.map(ch => config.channels[ch].state.lastRun || 0));
  $('intake-state').textContent = running ? statusText('running')
    : CHANNELS.some(ch => config.channels[ch].enabled) ? t(`${S}LastRun`, { time: timeText(last || null) }) : t(`${S}NoChannelOn`);
  $('sync-btn').disabled = running || !enabled.length;
  if (current) $('intake-desc').textContent = t(META[current].intake);
}

// ---------- right column ----------
function routeOptions(selected) {
  const opts = [['queue', t(`${S}Route.Queue`)]];
  for (let d = 0; d < 6; d++) opts.push([`dept${d}`, t(`${S}Route.Room`, { room: officeRoomName(looks, `dept${d}`), owner: owners[d] || t(`${S}Route.EmptyRoom`) })]);
  return opts.map(([v, text]) => `<option value="${v}"${v === selected ? ' selected' : ''}>${esc(text)}</option>`).join('');
}

function intervalOptions(selected) {
  return config.intervals.map(s => `<option value="${s}"${s === selected ? ' selected' : ''}>${esc(intervalText(s))}</option>`).join('');
}

// Status lines of the credentials (refreshed with the config; the inputs are left alone).
function credStatusHtml(ch) {
  const c = config.channels[ch].credentials;
  const line = (ok, text) => `<div class="src-ro ${ok ? 'ok' : 'missing'}" title="${esc(text)}">${esc(text)}</div>`;
  if (ch === 'gchat') {
    const client = c.hasClient ? `${t(`${S}Cred.ClientSet`)}${c.from && FROM_KEY[c.from] ? ` · ${t(FROM_KEY[c.from])}` : ''}` : t(`${S}Cred.Missing`);
    const account = c.needsReauth ? t(`${S}Cred.NeedsReauth`)
      : c.signedIn ? t(c.ownerKnown ? `${S}Cred.SignedIn` : `${S}Cred.OwnerUnknown`) : t(`${S}Cred.NotSignedIn`);
    return `<div class="src-grid">
      <div class="src-field"><span class="label">${esc(t(`${S}Cred.Label`))}</span>${line(c.hasClient, client)}</div>
      <div class="src-field"><span class="label">${esc(t(`${S}Cred.Account`))}</span>${line(c.signedIn && !c.needsReauth, account)}</div>
    </div>`;
  }
  let text = c.configured ? t(FROM_KEY[c.from] || `${S}Cred.FromOffice`)
    : c.baseUrl && !c.hasToken ? t(`${S}Cred.NoToken`) : t(`${S}Cred.Missing`);
  if (c.problem) text += ` · ${c.problem}`;
  return `<div class="src-field"><span class="label">${esc(t(`${S}Cred.Label`))}</span>${line(c.configured, text)}
    ${c.from === 'env' ? `<span class="src-hint">${esc(t(`${S}Cred.EnvHint`))}</span>` : ''}</div>`;
}

function credentialsBlock(ch) {
  const c = config.channels[ch].credentials;
  const actions = extra => `<div class="src-cred-actions">
      <button class="btn" type="button" id="f-cred-clear">${esc(t(`${S}Cred.Clear`))}</button>${extra}</div>`;
  if (ch === 'gchat') {
    const login = c.needsReauth ? `${S}Cred.Relogin` : `${S}Cred.Login`;
    return `<div class="src-cred" id="f-cred">
      <div id="f-cred-status">${credStatusHtml(ch)}</div>
      <div class="src-grid">
        <div class="src-field"><label class="label" for="f-client-id">${esc(t(`${S}Cred.ClientId`))}</label>
          <input type="text" id="f-client-id" autocomplete="off" spellcheck="false" placeholder="…apps.googleusercontent.com"></div>
        <div class="src-field"><label class="label" for="f-client-secret">${esc(t(`${S}Cred.ClientSecret`))}</label>
          <input type="password" id="f-client-secret" autocomplete="new-password" spellcheck="false"${c.hasClient ? ` placeholder="${esc(t(`${S}Cred.TokenKeep`))}"` : ''}></div>
      </div>
      <div class="src-field"><label class="label" for="f-client-file">${esc(t(`${S}Cred.ClientFile`))}</label>
        <input type="file" id="f-client-file" accept=".json,application/json"></div>
      ${config.gchatRedirectUri ? `<span class="src-hint">${esc(t(`${S}Cred.RedirectUri`, { uri: config.gchatRedirectUri }))}</span>` : ''}
      ${actions(`<button class="btn" type="button" id="f-cred-save">${esc(t(`${S}Cred.SaveClient`))}</button>
        <button class="btn primary" type="button" id="f-login"${c.hasClient ? '' : ' disabled'}>${esc(t(login))}</button>`)}
    </div>`;
  }
  return `<div class="src-cred" id="f-cred">
    <div id="f-cred-status">${credStatusHtml(ch)}</div>
    <div class="src-grid">
      <div class="src-field"><label class="label" for="f-base-url">${esc(t(`${S}Cred.BaseUrl`))}</label>
        <input type="text" id="f-base-url" value="${esc(c.baseUrl || '')}" placeholder="${esc(META[ch].url)}" spellcheck="false" autocomplete="off"></div>
      <div class="src-field"><label class="label" for="f-token">${esc(t(`${S}Cred.Token`))}</label>
        <input type="password" id="f-token" autocomplete="new-password" spellcheck="false" placeholder="${esc(t(c.hasToken ? `${S}Cred.TokenKeep` : `${S}Cred.TokenNew`))}"></div>
    </div>
    <span class="src-hint">${esc(t(`${S}Cred.Hint`))}</span>
    ${actions(`<button class="btn" type="button" id="f-cred-save">${esc(t(`${S}Cred.Save`))}</button>`)}
  </div>`;
}

function storeWarning() {
  const st = config.store || {};
  if (st.readError) return `<div class="src-warn">${esc(t(`${S}Store.Unreadable`, { file: st.file || '', error: st.readError }))}</div>`;
  if (st.aclChecked && st.aclOk === false) return `<div class="src-warn">${esc(t(`${S}Store.AclWarning`, { file: st.file || '' }))}</div>`;
  return '';
}

function commonBlock(ch) {
  const c = config.channels[ch];
  const interval = ch === 'webhook' ? '' : `<div class="src-field"><label class="label" for="f-interval">${esc(t(`${S}Form.Interval`))}</label>
      <select id="f-interval">${intervalOptions(c.intervalSec)}</select></div>`;
  return `<label class="src-toggle"><input type="checkbox" id="f-enabled"${c.enabled ? ' checked' : ''}>
      ${esc(t(ch === 'webhook' ? `${S}Form.EnableWebhook` : `${S}Form.EnablePoll`))}</label>
    <div class="src-grid">
      ${interval}
      <div class="src-field"><label class="label" for="f-route">${esc(t(`${S}Form.Route`))}</label>
        <select id="f-route">${routeOptions(c.route)}</select></div>
    </div>`;
}

function channelFields(ch) {
  const c = config.channels[ch];
  if (ch === 'jira') {
    return `<div class="src-field"><label class="label" for="f-jql">${esc(t(`${S}Jira.Jql`))}</label>
      <input type="text" id="f-jql" value="${esc(c.jql)}" maxlength="1000" spellcheck="false">
      <span class="src-hint">${esc(t(`${S}Jira.Hint`, { n: c.maxResults }))}</span></div>`;
  }
  if (ch === 'gitlab') {
    const check = (id, on, text) => `<label class="src-check"><input type="checkbox" id="${id}"${on ? ' checked' : ''}><span>${esc(text)}</span></label>`;
    return `<div class="src-grid">
        <div class="src-field"><label class="label" for="f-group">${esc(t(`${S}Gitlab.Group`))}</label>
          <input type="text" id="f-group" value="${esc(c.group)}" spellcheck="false"></div>
        <div class="src-field"><label class="label" for="f-projects">${esc(t(`${S}Gitlab.Projects`))}</label>
          <input type="text" id="f-projects" value="${esc(c.projects.join(', '))}" placeholder="cs-tech/hrm_service, cs-tech/hrm_application" spellcheck="false">
          <span class="src-hint">${esc(t(`${S}Gitlab.ProjectsHint`))}</span></div>
      </div>
      <div class="src-field"><span class="label">${esc(t(`${S}Gitlab.Events`))}</span>
        <div class="src-checks">
          ${check('f-mr-assigned', c.mrAssigned, t(`${S}Gitlab.MrAssigned`))}
          ${check('f-mr-review', c.mrReview, t(`${S}Gitlab.MrReview`))}
          ${check('f-pipelines', c.pipelinesFailed, t(`${S}Gitlab.Pipelines`))}
        </div></div>`;
  }
  if (ch === 'gchat') {
    const first = c.spaces[0] || 'spaces/…';
    return `<div class="src-field"><span class="label">${esc(t(`${S}Gchat.Spaces`))}</span>
        <div class="src-spaces" id="f-spaces">${spacesHtml()}</div>
        <div class="src-cred-actions"><button class="btn" type="button" id="f-load-spaces"${c.credentials.configured ? '' : ' disabled'}>${esc(t(`${S}Gchat.LoadSpaces`))}</button></div></div>
      <div class="src-grid">
        <div class="src-field"><label class="label" for="f-keywords">${esc(t(`${S}Gchat.Keywords`))}</label>
          <input type="text" id="f-keywords" value="${esc(c.keywords.join(', '))}" placeholder="${esc(config.gchatMarker || '#claude')}" spellcheck="false">
          <span class="src-hint">${esc(t(`${S}Gchat.KeywordsHint`)).replace('{me}', '<code>@me</code>')}</span></div>
        <div class="src-field"><span class="label">${esc(t(`${S}Gchat.Sender`))}</span>
          <label class="src-check"><input type="checkbox" id="f-owner-only"${c.ownerOnly ? ' checked' : ''}><span>${esc(t(`${S}Gchat.OwnerOnly`))}</span></label>
          <span class="src-hint">${esc(t(`${S}Gchat.OwnerHint`))}</span></div>
      </div>
      <div class="src-code">${esc(t(`${S}Gchat.ReadEndpoint`, { endpoint: `GET /v1/${first}/messages` }))}</div>`;
  }
  const endpoints = c.names.length
    ? c.names.map(n => `<div class="src-endpoint"><div class="src-ro">${esc(hookUrl(n))}</div>
        <button class="btn" type="button" data-copy="${esc(hookUrl(n))}">${esc(t(`${S}Copy`))}</button></div>`).join('')
    : `<span class="src-hint">${esc(t(`${S}Webhook.None`))}</span>`;
  const sampleName = c.names[0] || 'ci-build';
  return `<div class="src-field"><label class="label" for="f-names">${esc(t(`${S}Webhook.Names`))}</label>
      <input type="text" id="f-names" value="${esc(c.names.join(', '))}" placeholder="ci-build, monitor" spellcheck="false">
      <span class="src-hint">${esc(t(`${S}Webhook.NamesHint`))}</span></div>
    <div class="src-field"><span class="label">${esc(t(`${S}Webhook.Url`))}</span><div class="src-endpoints">${endpoints}</div>
      <span class="src-hint">${esc(t(`${S}Webhook.UrlHint`))}</span></div>
    <pre class="src-sample">Invoke-RestMethod -Method Post -Uri ${esc(hookUrl(sampleName))} -ContentType 'application/json' \`
  -Body '{"id":"build-42","title":"Build master failed","url":"https://ci.example/42","priority":"high"}'</pre>`;
}

// Selected spaces (from the config) plus the ones loaded from spaces.list on this visit.
// Checked boxes keep what the user ticked when the list is redrawn.
function spacesHtml() {
  const c = config.channels.gchat;
  const ticked = document.querySelector('.f-space')
    ? new Set([...document.querySelectorAll('.f-space:checked')].map(i => i.value)) : new Set(c.spaces);
  const all = new Map();
  for (const s of config.gchatSpaces) all.set(s.target, { label: s.label, dm: false });
  for (const s of loadedSpaces || []) all.set(s.target, { label: s.label || (all.get(s.target) || {}).label || '', dm: s.dm });
  if (!all.size) return `<span class="src-hint">${esc(t(`${S}Gchat.NoSpaces`))}</span>`;
  return [...all].map(([target, s]) => {
    const text = s.label || (s.dm ? t(`${S}Gchat.DirectMessage`, { id: target.replace(/^spaces\//, '') }) : target);
    return `<label class="src-check" title="${esc(target)}"><input type="checkbox" class="f-space" value="${esc(target)}" data-label="${esc(s.label)}"${ticked.has(target) ? ' checked' : ''}><span>${esc(text)}</span></label>`;
  }).join('');
}

function runInfo(ch) {
  const s = config.channels[ch].state;
  const parts = [];
  if (ch === 'webhook') parts.push(t(`${S}Run.LastReceived`, { time: timeText(s.lastRun) }));
  else parts.push(t(`${S}Run.LastScan`, { time: timeText(s.lastRun) }), t(`${S}Run.Found`, { n: s.lastFound }));
  parts.push(t(`${S}Run.Unseen`, { n: s.newCount }));
  if (s.nextDelaySec) parts.push(t(`${S}Run.Backoff`, { n: s.nextDelaySec }));
  if (!config.taskStore) parts.push(t(`${S}Run.NoBoard`));
  return `${esc(parts.join(' · '))}${s.error ? `<br><span class="err">${esc(s.error)}</span>` : ''}`;
}

function resultBlock(ch) {
  const r = testResult[ch];
  if (!r) return `<div class="src-result" id="f-result"><span>${esc(t(`${S}Test.None`))}</span><span></span></div>`;
  if (r.pending) return `<div class="src-result" id="f-result"><span>${esc(t(`${S}Test.Pending`))}</span><span></span></div>`;
  return `<div class="src-result ${r.ok ? 'ok' : 'fail'}" id="f-result"><span>${esc(r.message)}</span><span>${r.pingMs != null ? `Ping ${r.pingMs}ms` : ''}</span></div>`;
}

function renderStatusParts() {
  if (!current || !config) return;
  const st = statusOf(current);
  const badge = $('f-status');
  if (badge) {
    badge.className = `src-status ${st}`;
    badge.textContent = st === 'ok' ? t(current === 'webhook' ? `${S}Status.Listening` : `${S}Status.Connected`) : statusText(st);
  }
  const info = $('f-runinfo');
  if (info) info.innerHTML = runInfo(current);
  // Credential status (e.g. after the Google sign-in tab finished); typed values stay untouched.
  const cred = $('f-cred-status');
  if (cred && current !== 'webhook') {
    const html = credStatusHtml(current);
    if (cred.dataset.html !== html) { cred.innerHTML = html; cred.dataset.html = html; }
  }
  if (current === 'gchat') {
    const c = config.channels.gchat.credentials;
    const login = $('f-login');
    if (login) { login.disabled = !c.hasClient; login.textContent = t(c.needsReauth ? `${S}Cred.Relogin` : `${S}Cred.Login`); }
    const load = $('f-load-spaces');
    if (load) load.disabled = !c.configured;
  }
}

function renderForm() {
  const ch = current;
  const m = META[ch];
  const saveText = t(`${S}Form.Save`, { name: { jira: 'Jira', gitlab: 'GitLab', gchat: 'Google Chat', webhook: 'Webhook' }[ch] });
  const testText = t(ch === 'gchat' ? `${S}Form.TestGchat` : ch === 'webhook' ? `${S}Form.TestWebhook` : `${S}Form.Test`);
  $('form-card').setAttribute('aria-label', t(`${S}Form.Aria`, { name: m.name }));
  $('form-card').innerHTML = `
    <div class="src-form-head">
      <div class="src-form-title">
        <span class="src-ico big" aria-hidden="true">${m.icon}</span>
        <div><h2>${esc(titleOf(m))}</h2><p>${esc(t(m.desc))}</p></div>
      </div>
      <span class="src-status" id="f-status"></span>
    </div>
    <form class="src-fields" id="f-form" onsubmit="return false">
      ${ch === 'webhook' ? '' : storeWarning() + credentialsBlock(ch)}
      ${commonBlock(ch)}
      ${channelFields(ch)}
      <div class="src-runinfo" id="f-runinfo"></div>
      ${resultBlock(ch)}
      <div class="src-actions">
        <span class="src-note" id="f-note">${esc(formNote)}</span>
        <button class="btn" type="button" id="f-test">${esc(testText)}</button>
        <button class="btn primary" type="button" id="f-save">${esc(saveText)}</button>
      </div>
    </form>`;
  renderStatusParts();
  $('f-test').addEventListener('click', onTest);
  $('f-save').addEventListener('click', onSave);
  if ($('f-cred-save')) $('f-cred-save').addEventListener('click', onSaveCredentials);
  if ($('f-cred-clear')) $('f-cred-clear').addEventListener('click', onClearCredentials);
  if ($('f-login')) $('f-login').addEventListener('click', onLogin);
  if ($('f-load-spaces')) $('f-load-spaces').addEventListener('click', onLoadSpaces);
  for (const b of document.querySelectorAll('[data-copy]')) {
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = t(`${S}Copied`); }
      catch { b.textContent = t(`${S}CopyFailed`); }
      setTimeout(() => { b.textContent = t(`${S}Copy`); }, 1500);
    });
  }
}

function readForm() {
  const ch = current;
  const body = { channel: ch, enabled: $('f-enabled').checked, route: $('f-route').value };
  if (ch !== 'webhook') body.intervalSec = Number($('f-interval').value);
  if (ch === 'jira') body.jql = $('f-jql').value;
  if (ch === 'gitlab') {
    body.group = $('f-group').value.trim();
    body.projects = $('f-projects').value;
    body.mrAssigned = $('f-mr-assigned').checked;
    body.mrReview = $('f-mr-review').checked;
    body.pipelinesFailed = $('f-pipelines').checked;
  }
  if (ch === 'gchat') {
    const checked = [...document.querySelectorAll('.f-space:checked')];
    body.spaces = checked.map(i => i.value);
    body.spaceLabels = Object.fromEntries(checked.filter(i => i.dataset.label).map(i => [i.value, i.dataset.label]));
    body.keywords = $('f-keywords').value;
    body.ownerOnly = $('f-owner-only').checked;
  }
  if (ch === 'webhook') body.names = $('f-names').value;
  return body;
}

function setNote(text) {
  formNote = text;
  const n = $('f-note');
  if (n) n.textContent = text;
}

async function onTest() {
  const ch = current;
  const btn = $('f-test');
  btn.disabled = true;
  testResult[ch] = { pending: true };
  $('f-result').outerHTML = resultBlock(ch);
  try {
    // Unsaved base URL + token are tested as typed; the server only uses a new URL with its token.
    const body = readForm();
    if ($('f-base-url')) body.baseUrl = $('f-base-url').value.trim();
    if ($('f-token') && $('f-token').value.trim()) body.token = $('f-token').value.trim();
    testResult[ch] = await postJson('/sources/test', body);
  } catch (e) {
    testResult[ch] = { ok: false, message: `✕ ${e.message}`, pingMs: null };
  }
  if (current === ch) {
    $('f-result').outerHTML = resultBlock(ch);
    btn.disabled = false;
  }
}

async function onSave() {
  const ch = current;
  const btn = $('f-save');
  btn.disabled = true;
  try {
    const out = await postJson('/sources/save', readForm());
    config = out.config;
    formNote = t(`${S}Saved`);
    if (current === ch) renderForm();
    renderDirectory();
  } catch (e) {
    setNote(t('AgentOffice.Common.SaveFailed', { error: e.message }));
    btn.disabled = false;
  }
}

// ---------- credentials ----------
function readFileText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(r.error || new Error('read error'));
    r.readAsText(file);
  });
}

// After a credential change: new config, form redrawn (inputs emptied, the secret is gone from
// the page), directory updated.
function applyConfig(out, note) {
  config = out.config;
  formNote = note;
  renderForm();
  renderDirectory();
}

async function onSaveCredentials() {
  const ch = current;
  const btn = $('f-cred-save');
  btn.disabled = true;
  try {
    const body = { channel: ch };
    if (ch === 'gchat') {
      const file = $('f-client-file').files[0];
      if (file) {
        try { body.clientJson = await readFileText(file); } catch (e) { throw new Error(t(`${S}Cred.FileReadFailed`, { error: e.message })); }
      } else {
        body.clientId = $('f-client-id').value.trim();
        body.clientSecret = $('f-client-secret').value.trim();
      }
    } else {
      body.baseUrl = $('f-base-url').value.trim();
      const token = $('f-token').value.trim();
      if (token) body.token = token;
    }
    const out = await postJson('/sources/credentials', body);
    if (current === ch) applyConfig(out, t(`${S}Cred.Saved`));
  } catch (e) {
    setNote(t('AgentOffice.Common.SaveFailed', { error: e.message }));
    btn.disabled = false;
  }
}

async function onClearCredentials() {
  const ch = current;
  if (!confirm(t(`${S}Cred.ClearConfirm`, { name: META[ch].name }))) return;
  try {
    const out = await postJson('/sources/credentials', { channel: ch, clear: true });
    if (current === ch) applyConfig(out, t(`${S}Cred.Cleared`));
  } catch (e) {
    setNote(t('AgentOffice.Common.SaveFailed', { error: e.message }));
  }
}

// The tab is opened during the click (a tab opened after an await is often blocked), then sent
// to Google's consent page once the server has made the sign-in URL.
async function onLogin() {
  const tab = window.open('', '_blank');
  try {
    const out = await postJson('/sources/gchat-login', {});
    if (tab) {
      tab.opener = null;
      tab.location.href = out.url;
      setNote(t(`${S}Cred.LoginOpened`));
    } else {
      setNote('');
      const a = document.createElement('a');
      a.href = out.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = t(`${S}Cred.LoginBlocked`);
      $('f-note').appendChild(a);
    }
  } catch (e) {
    if (tab) tab.close();
    setNote(t('AgentOffice.Common.SaveFailed', { error: e.message }));
  }
}

async function onLoadSpaces() {
  const btn = $('f-load-spaces');
  btn.disabled = true;
  setNote(t(`${S}Gchat.LoadingSpaces`));
  try {
    const out = await postJson('/sources/gchat-spaces', {});
    loadedSpaces = out.spaces;
    if (current === 'gchat') {
      $('f-spaces').innerHTML = spacesHtml();
      setNote(t(`${S}Gchat.SpacesLoaded`, { n: out.spaces.length }));
    }
  } catch (e) {
    setNote(t(`${S}Gchat.LoadSpacesFailed`, { error: e.message }));
  }
  btn.disabled = false;
}

$('import-btn').addEventListener('click', async () => {
  if (!confirm(t(`${S}Import.Confirm`))) return;
  const btn = $('import-btn');
  btn.disabled = true;
  try {
    const out = await postJson('/sources/import-skill', {});
    const names = { jira: 'Jira', gitlab: 'GitLab', gchat: 'Google Chat' };
    const skipped = Object.keys(out.skipped || {}).map(k => names[k] || k);
    let note = out.imported.length
      ? t(`${S}Import.Done`, { channels: out.imported.map(k => names[k] || k), n: out.processed })
      : t(`${S}Import.Nothing`);
    if (skipped.length) note += ` ${t(`${S}Import.Skipped`, { channels: skipped })}`;
    applyConfig(out, note);
  } catch (e) {
    setNote(t(`${S}Import.Failed`, { error: e.message }));
  }
  btn.disabled = false;
});

// ---------- data ----------
async function loadOwners() {
  try {
    const state = await getJson('/state');
    const next = {};
    for (const a of state.agents || []) if (a.kind === 'claude' && a.dept != null) next[a.dept] = a.name;
    const nextLooks = state.appearance && typeof state.appearance === 'object' ? state.appearance : null;
    const changed = JSON.stringify(next) !== JSON.stringify(owners) || (nextLooks && nextLooks.rev) !== (looks && looks.rev);
    owners = next;
    if (nextLooks && (!looks || nextLooks.rev !== looks.rev)) applyOfficeTheme(nextLooks.theme);
    looks = nextLooks;
    // Refresh the route list without touching what the user is typing elsewhere.
    const sel = $('f-route');
    if (changed && sel) { const v = sel.value; sel.innerHTML = routeOptions(v); }
  } catch { /* server restarting: keep the old names */ }
}

async function loadConfig() {
  try {
    config = await getJson('/sources/config');
  } catch (e) {
    if (!config) $('form-card').innerHTML = `<div class="empty">${esc(t(`${S}LoadFailed`, { error: e.message }))}</div>`;
    return false;
  }
  return true;
}

function channelFromHash() {
  const h = location.hash.replace('#', '');
  return CHANNELS.includes(h) ? h : 'jira';
}

function showChannel() {
  const ch = channelFromHash();
  if (ch !== current) formNote = '';
  current = ch;
  renderDirectory();
  renderForm();
  // Opening a channel counts as viewing its new items.
  if (config.channels[ch].state.newCount) {
    postJson('/sources/seen', { channel: ch }).then(() => { config.channels[ch].state.newCount = 0; renderDirectory(); renderStatusParts(); }).catch(() => {});
  }
}

$('sync-btn').addEventListener('click', async () => {
  $('sync-btn').disabled = true;
  $('intake-state').textContent = statusText('running');
  try {
    const out = await postJson('/sources/sync', {});
    config = out.config;
    const made = out.results.reduce((s, r) => s + (r.created || 0), 0);
    const errs = out.results.filter(r => r.error).length;
    setNote(`${t(`${S}Sync.Done`, { n: out.results.length, made })}${errs ? t(`${S}Sync.Errors`, { n: errs }) : ''}.`);
  } catch (e) {
    setNote(t(`${S}Sync.Failed`, { error: e.message }));
  }
  renderDirectory();
  renderStatusParts();
});

window.addEventListener('hashchange', showChannel);

(async () => {
  await Promise.all([loadConfig(), loadOwners()]);
  if (!config) return;
  showChannel();
  setInterval(async () => {
    if (await loadConfig()) { renderDirectory(); renderStatusParts(); }
  }, 5000);
  setInterval(loadOwners, 15000);
})();
