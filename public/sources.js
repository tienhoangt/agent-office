// Kết nối nguồn: connector directory + per-channel config form (Jira, GitLab, Google Chat, Webhook).
// Credentials never come to this page: the server only says whether the skill config exists.
'use strict';

applyI18n(); // static page text first: everything below may overwrite parts of it

const CHANNELS = ['jira', 'gitlab', 'gchat', 'webhook'];
// Texts by resource key (public/locales/*.js); names are product names, the same in every language.
const S = 'AgentOffice.Sources.';
const META = {
  jira: { icon: '◆', name: 'Jira Server', title: `${S}Jira.Title`, desc: `${S}Jira.Desc`, intake: `${S}Jira.Intake`, skill: 'jira' },
  gitlab: { icon: '⑂', name: 'GitLab', title: `${S}Gitlab.Title`, desc: `${S}Gitlab.Desc`, intake: `${S}Gitlab.Intake`, skill: 'gitlab' },
  gchat: { icon: '✉', name: 'Google Chat', title: `${S}Gchat.Title`, desc: `${S}Gchat.Desc`, intake: `${S}Gchat.Intake`, skill: 'google-chat' },
  webhook: { icon: '↯', name: 'Custom Webhook', title: null, desc: `${S}Webhook.Desc`, intake: `${S}Webhook.Intake`, skill: null },
};
const titleOf = m => (m.title ? t(m.title) : m.name);
const intervalText = sec => t(`${S}Interval.Every${sec}s`, null, t(`${S}Interval.EverySec`, { n: sec }));
const STATUS_KEY = { ok: `${S}Status.Ok`, error: `${S}Status.Error`, off: `${S}Status.Off`, running: `${S}Status.Running` };
const statusText = st => t(STATUS_KEY[st], null, st);

const $ = id => document.getElementById(id);
let config = null;
let owners = {};         // dept index -> coordinator name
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
  for (let d = 0; d < 6; d++) opts.push([`dept${d}`, t(`${S}Route.Room`, { room: `P${d + 1}`, owner: owners[d] || t(`${S}Route.EmptyRoom`) })]);
  return opts.map(([v, text]) => `<option value="${v}"${v === selected ? ' selected' : ''}>${esc(text)}</option>`).join('');
}

function intervalOptions(selected) {
  return config.intervals.map(s => `<option value="${s}"${s === selected ? ' selected' : ''}>${esc(intervalText(s))}</option>`).join('');
}

function credentialsBlock(ch) {
  const c = config.channels[ch].credentials;
  const skill = META[ch].skill;
  const cred = c.configured
    ? `<div class="src-ro ok">${esc(t(`${S}Cred.Configured`, { skill }))}</div>`
    : `<div class="src-ro missing">${esc(t(`${S}Cred.Missing`, { skill }))}</div>`;
  const second = ch === 'gchat'
    ? `<div class="src-field"><span class="label">${esc(t(`${S}Cred.Account`))}</span><div class="src-ro">${esc(t(`${S}Cred.OAuthUser`))}</div></div>`
    : `<div class="src-field"><span class="label">${ch === 'jira' ? 'Jira Base URL' : 'GitLab Instance URL'}</span><div class="src-ro" title="${esc(c.baseUrl || '')}">${esc(c.baseUrl || '—')}</div></div>`;
  return `<div class="src-grid">
    <div class="src-field"><span class="label">${esc(t(`${S}Cred.Label`))}</span>${cred}
      <span class="src-hint">${esc(t(`${S}Cred.Hint`))}</span></div>
    ${second}
  </div>`;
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
    const spaces = config.gchatSpaces.length
      ? config.gchatSpaces.map(s => `<label class="src-check" title="${esc(s.target)}"><input type="checkbox" class="f-space" value="${esc(s.target)}"${c.spaces.includes(s.target) ? ' checked' : ''}><span>${esc(s.label)}</span></label>`).join('')
      : `<span class="src-hint">${esc(t(`${S}Gchat.NoSpaces`))}</span>`;
    const first = c.spaces[0] || 'spaces/…';
    return `<div class="src-field"><span class="label">${esc(t(`${S}Gchat.Spaces`))}</span>
        <div class="src-spaces">${spaces}</div></div>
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
      ${ch === 'webhook' ? '' : credentialsBlock(ch)}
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
    body.spaces = [...document.querySelectorAll('.f-space:checked')].map(i => i.value);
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
    testResult[ch] = await postJson('/sources/test', readForm());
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

// ---------- data ----------
async function loadOwners() {
  try {
    const state = await getJson('/state');
    const next = {};
    for (const a of state.agents || []) if (a.kind === 'claude' && a.dept != null) next[a.dept] = a.name;
    const changed = JSON.stringify(next) !== JSON.stringify(owners);
    owners = next;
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
