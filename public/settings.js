// Thiết lập: the first-run setup wizard (doctor, hooks, roots, time zone, sources, autostart, final
// check), the label language, browser notifications and a link to the appearance page.
// The server builds every command and path itself (lib/setup-routes.js): this page only sends
// choices (a plan hash it was shown, roots, a time zone, on/off).
'use strict';

followOfficeTheme(); // the office theme (public/office-theme.js)
applyI18n(); // static page text first: everything below may overwrite parts of it

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
const timeText = ms => new Date(ms).toLocaleTimeString(i18nLocale(), { hour12: false });

// ---------- wizard ----------
const STEPS = [
  { id: 'check', key: 'AgentOffice.Setup.Step.Check' },
  { id: 'hooks', key: 'AgentOffice.Setup.Step.Hooks' },
  { id: 'roots', key: 'AgentOffice.Setup.Step.Roots' },
  { id: 'timezone', key: 'AgentOffice.Setup.Step.Timezone' },
  { id: 'sources', key: 'AgentOffice.Setup.Step.Sources' },
  { id: 'autostart', key: 'AgentOffice.Setup.Step.Autostart' },
  { id: 'final', key: 'AgentOffice.Setup.Step.Final' },
];
let stepIndex = 0;
let report = null;       // last doctor report
let reportAge = null;    // ms timestamp of that report
let doctorBusy = false;
let config = null;       // GET /setup/config
let hookPlan = null;     // { plan, uninstall, providers: { claude, agy, gemini, codex } }
let hookProvider = 'claude';
let autostart = null;    // GET /setup/autostart
let approval = null;     // { code, scope, expiresAt }

const HOOK_PROVIDER_META = [
  { id: 'claude', label: 'AgentOffice.Setup.Hooks.ClaudeTitle', desc: 'AgentOffice.Setup.Hooks.Desc' },
  { id: 'agy', label: 'AgentOffice.Setup.Hooks.AgyTitle', desc: 'AgentOffice.Setup.Hooks.AgyDesc' },
  { id: 'gemini', label: 'AgentOffice.Setup.Hooks.GeminiTitle', desc: 'AgentOffice.Setup.Hooks.GeminiDesc' },
  { id: 'codex', label: 'AgentOffice.Setup.Hooks.CodexTitle', desc: 'AgentOffice.Setup.Hooks.CodexDesc' },
];

function note(text, isError) {
  const n = $('step-note');
  n.textContent = text || '';
  n.classList.toggle('error', !!isError);
}
const fail = e => note(e.message || String(e), true);

function renderSteps() {
  $('steps').innerHTML = STEPS.map((s, i) => `<li><button type="button" class="set-step-btn${i === stepIndex ? ' active' : ''}" data-step="${i}"
    ${i === stepIndex ? 'aria-current="step"' : ''}><span class="mono">${i + 1}</span> ${esc(t(s.key))}</button></li>`).join('');
  $('step-back').disabled = stepIndex === 0;
  $('step-next').textContent = t(stepIndex === STEPS.length - 1 ? 'AgentOffice.Setup.Nav.Done' : 'AgentOffice.Setup.Nav.Next');
  $('step-skip').hidden = stepIndex === STEPS.length - 1;
}

function go(i) {
  stepIndex = Math.max(0, Math.min(STEPS.length - 1, i));
  approval = null;
  note('');
  renderSteps();
  loadStep();
}

async function loadStep() {
  const id = STEPS[stepIndex].id;
  renderStep();
  try {
    if (id === 'check' && !report && !doctorBusy) await runDoctor();
    if (id === 'hooks') hookPlan = await postJson('/setup/hooks/plan');
    if (id === 'roots' || id === 'timezone') config = await getJson('/setup/config');
    if (id === 'autostart') { config = config || await getJson('/setup/config'); autostart = await getJson('/setup/autostart'); }
    if (id === 'final' && !doctorBusy) await runDoctor();
  } catch (e) { fail(e); }
  renderStep();
}

async function runDoctor() {
  doctorBusy = true;
  renderStep();
  try {
    const r = await getJson('/setup/doctor');
    report = r.report;
    reportAge = Date.now();
  } finally { doctorBusy = false; }
  renderStep();
}

const STATUS_KEY = { pass: 'AgentOffice.Setup.Status.Pass', warn: 'AgentOffice.Setup.Status.Warn', fail: 'AgentOffice.Setup.Status.Fail' };
const LEVEL_KEY = { required: 'AgentOffice.Setup.Level.Required', recommended: 'AgentOffice.Setup.Level.Recommended', optional: 'AgentOffice.Setup.Level.Optional' };

function checksHtml(r) {
  if (!r) return `<p class="muted">${esc(t('AgentOffice.Setup.Doctor.Never'))}</p>`;
  const rows = r.checks.map(c => `<li class="set-check ${esc(c.status)}">
      <span class="set-badge ${esc(c.status)}">${esc(t(STATUS_KEY[c.status]))}</span>
      <div><div><b class="mono">${esc(c.id)}</b> <span class="muted small">${esc(t(LEVEL_KEY[c.level]))}${c.declined ? ` · ${esc(t('AgentOffice.Setup.Declined'))}` : ''}</span></div>
      <div>${esc(keyedText(c, 'message'))}</div>
      ${c.fix && c.status !== 'pass' ? `<div class="muted small">→ ${esc(keyedText(c, 'fix'))}</div>` : ''}</div></li>`).join('');
  return `<p class="${r.ok ? 'ok' : 'error'}">${esc(t(r.ok ? 'AgentOffice.Setup.Doctor.Ok' : 'AgentOffice.Setup.Doctor.NotOk'))}
    ${reportAge ? `<span class="muted small">· ${esc(t('AgentOffice.Setup.Doctor.Age', { time: timeText(reportAge) }))}</span>` : ''}</p>
    <ul class="set-checks">${rows}</ul>`;
}

const doctorButton = () => `<button class="btn" type="button" data-act="doctor" ${doctorBusy ? 'disabled' : ''}>${esc(t(doctorBusy ? 'AgentOffice.Setup.Doctor.Running' : 'AgentOffice.Setup.Doctor.Run'))}</button>`;
const declinedHas = id => !!(config && config.declined.includes(id)) || !!(report && report.checks.some(c => c.id === id && c.declined));
const declineButton = id => `<button class="btn" type="button" data-act="decline" data-id="${id}" data-on="${declinedHas(id) ? '0' : '1'}">${esc(t(declinedHas(id) ? 'AgentOffice.Setup.Undecline' : 'AgentOffice.Setup.Decline'))}</button>`;
// Time zone picker: every IANA zone the browser knows, labelled with its current UTC offset and
// sorted by it. The selected zone is kept even if this browser does not list it.
function utcOffsetMinutes(tz, at) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(at).find(p => p.type === 'timeZoneName');
    const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part ? part.value : '');
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  } catch { return 0; }
}
function timezoneOptions(selected) {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* older browser: only the selected zone */ }
  if (!zones.includes('UTC')) zones.push('UTC');
  if (selected && !zones.includes(selected)) zones.push(selected);
  const at = new Date();
  const label = min => `UTC${min < 0 ? '-' : '+'}${String(Math.floor(Math.abs(min) / 60)).padStart(2, '0')}:${String(Math.abs(min) % 60).padStart(2, '0')}`;
  return zones.map(tz => ({ tz, min: utcOffsetMinutes(tz, at) }))
    .sort((a, b) => a.min - b.min || a.tz.localeCompare(b.tz))
    .map(z => `<option value="${esc(z.tz)}"${z.tz === selected ? ' selected' : ''}>(${label(z.min)}) ${esc(z.tz)}</option>`).join('');
}

const approvalButton = scope => `<button class="btn" type="button" data-act="approval" data-scope="${scope}">${esc(t('AgentOffice.Setup.Approval.Allow'))}</button>`;
const approvalHtml = scope => (approval && approval.scope === scope
  ? `<p class="set-code">${esc(t('AgentOffice.Setup.Approval.Code', { code: approval.code, time: timeText(approval.expiresAt) }))}</p>` : '');

const OP_KEY = { add: 'AgentOffice.Setup.Hooks.Op.Add', update: 'AgentOffice.Setup.Hooks.Op.Update', remove: 'AgentOffice.Setup.Hooks.Op.Remove' };
function changesHtml(plan) {
  if (!plan.changes.length) return `<p class="muted">${esc(t('AgentOffice.Setup.Hooks.NoChange'))}</p>`;
  return `<ul class="set-changes">${plan.changes.map(c => `<li><span class="set-badge ${c.op === 'remove' ? 'fail' : 'pass'}">${esc(t(OP_KEY[c.op]))}</span>
    <b class="mono">${esc(c.event)}</b>${(c.after || c.before) && (c.after || c.before).async ? ` <span class="muted small">async</span>` : ''}</li>`).join('')}</ul>`;
}

function renderStep() {
  const id = STEPS[stepIndex].id;
  const body = $('step-body');
  let html = '';
  if (id === 'check') {
    html = `<p class="muted small">${esc(t('AgentOffice.Setup.Doctor.Desc'))}</p>${doctorButton()}${checksHtml(report)}`;
  } else if (id === 'hooks') {
    if (!hookPlan) html = `<p class="muted">…</p>`;
    else {
      const providers = hookPlan.providers || { claude: { plan: hookPlan.plan, uninstall: hookPlan.uninstall }, ...(hookPlan.agy ? { agy: hookPlan.agy } : {}) };
      if (!providers[hookProvider]) hookProvider = 'claude';
      const tabsHtml = `<div class="set-provider-tabs" role="tablist" aria-label="${esc(t('AgentOffice.Setup.Hooks.SelectProvider'))}">
        ${HOOK_PROVIDER_META.filter(m => providers[m.id]).map(m => {
          const entry = providers[m.id];
          const installed = !entry.error && entry.plan && !entry.plan.changes.length && entry.uninstall && entry.uninstall.changes.length > 0;
          const active = m.id === hookProvider;
          return `<button type="button" role="tab" aria-selected="${active ? 'true' : 'false'}"
            class="set-provider-tab${active ? ' active' : ''}${installed ? ' installed' : ''}"
            data-act="hook-provider" data-provider="${m.id}">
            <span class="set-provider-dot" aria-hidden="true"></span>
            <span>${esc(t(m.label))}</span>
            ${installed ? `<span class="set-provider-tag">${esc(t('AgentOffice.Setup.Hooks.StatusInstalled'))}</span>` : ''}
          </button>`;
        }).join('')}
      </div>`;

      const meta = HOOK_PROVIDER_META.find(m => m.id === hookProvider) || HOOK_PROVIDER_META[0];
      const cur = providers[hookProvider];
      let panelHtml = '';
      if (cur.error) {
        panelHtml = `<div class="set-subcard">
          <h3>${esc(t(meta.label))}</h3>
          <p class="error">${esc(cur.error)}</p>
        </div>`;
      } else if (hookProvider === 'claude') {
        const p = cur.plan;
        const cmd = (p.changes.find(c => c.after) || {}).after;
        panelHtml = `<div class="set-subcard">
          <h3>${esc(t(meta.label))}</h3>
          <p class="muted small">${esc(t(meta.desc))}</p>
          <p class="mono small">${esc(t('AgentOffice.Setup.Hooks.File', { file: p.file }))}</p>
          ${cmd ? `<p class="mono small">${esc(t('AgentOffice.Setup.Hooks.Command', { command: cmd.command }))}</p>` : ''}
          ${p.blocked ? `<p class="error">${esc(t('AgentOffice.Setup.Hooks.Blocked', { files: p.blocked.files }))}</p>` : changesHtml(p)}
          ${(p.foreign || []).map(f => `<p class="muted small">${esc(t('AgentOffice.Setup.Hooks.Foreign', { count: f.count, event: f.event }))}</p>`).join('')}
          <div class="set-row">
            ${p.changes.length && !p.blocked ? `<button class="btn primary" type="button" data-act="hooks-apply">${esc(t('AgentOffice.Setup.Hooks.Install'))}</button>${approvalButton('hooks')}` : ''}
            ${declineButton('hooks')}
            ${cur.uninstall.changes.length ? `<button class="btn danger" type="button" data-act="hooks-uninstall">${esc(t('AgentOffice.Setup.Hooks.Uninstall'))}</button>` : ''}
          </div>${approvalHtml('hooks')}
          <p class="muted small">${esc(t('AgentOffice.Setup.Approval.Hint'))}</p>
        </div>`;
      } else {
        const p = cur.plan;
        const cmd = (p.changes.find(c => c.after) || {}).after;
        panelHtml = `<div class="set-subcard">
          <h3>${esc(t(meta.label))}</h3>
          <p class="muted small">${esc(t(meta.desc))}</p>
          <p class="mono small">${esc(t('AgentOffice.Setup.Hooks.File', { file: p.file }))}</p>
          ${cmd ? `<p class="mono small">${esc(t('AgentOffice.Setup.Hooks.Command', { command: cmd.command }))}</p>` : ''}
          ${changesHtml(p)}
          <div class="set-row">
            ${p.changes.length ? `<button class="btn primary" type="button" data-act="provider-hooks-apply" data-provider="${hookProvider}">${esc(t('AgentOffice.Setup.Hooks.Install'))}</button>` : ''}
            ${cur.uninstall.changes.length ? `<button class="btn danger" type="button" data-act="provider-hooks-uninstall" data-provider="${hookProvider}">${esc(t('AgentOffice.Setup.Hooks.Uninstall'))}</button>` : ''}
          </div>
        </div>`;
      }
      html = `<p class="muted small">${esc(t('AgentOffice.Setup.Hooks.PickerHint'))}</p>${tabsHtml}${panelHtml}`;
    }
  } else if (id === 'roots') {
    if (!config) html = `<p class="muted">…</p>`;
    else {
      html = `<p class="muted small">${esc(t('AgentOffice.Setup.Roots.Desc'))}</p>
        <div class="small">${esc(t('AgentOffice.Setup.Roots.Current'))}</div>
        <ul class="set-list mono small">${config.roots.length ? config.roots.map(r => `<li>${esc(r)}</li>`).join('') : `<li>${esc(t('AgentOffice.Setup.Roots.Empty'))}</li>`}</ul>
        ${config.rootsFromEnv ? `<p class="muted small">${esc(t('AgentOffice.Setup.Roots.FromEnv'))}</p>` : `
        <label class="set-field"><span>${esc(t('AgentOffice.Setup.Roots.Label'))}</span>
          <textarea id="roots-input" rows="4" class="mono" placeholder="${esc(t('AgentOffice.Setup.Roots.Placeholder'))}">${esc(config.configRoots.join('\n'))}</textarea></label>
        <div class="set-row"><button class="btn primary" type="button" data-act="roots-save">${esc(t('AgentOffice.Setup.Save'))}</button>${declineButton('roots')}</div>`}`;
    }
  } else if (id === 'timezone') {
    if (!config) html = `<p class="muted">…</p>`;
    else {
      html = `<p class="muted small">${esc(t('AgentOffice.Setup.Tz.Desc'))}</p>
        <p class="mono small">${esc(t('AgentOffice.Setup.Tz.Current', { tz: config.timezone || 'Asia/Bangkok' }))}</p>
        ${config.timezoneFromEnv ? `<p class="muted small">${esc(t('AgentOffice.Setup.Tz.FromEnv'))}</p>` : `
        <label class="set-field"><span>${esc(t('AgentOffice.Setup.Tz.Label'))}</span>
          <select id="tz-input" class="mono">${timezoneOptions(config.configTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Bangkok')}</select></label>
        <div class="set-row"><button class="btn primary" type="button" data-act="tz-save">${esc(t('AgentOffice.Setup.Save'))}</button></div>`}`;
    }
  } else if (id === 'sources') {
    html = `<p class="muted small">${esc(t('AgentOffice.Setup.Sources.Desc'))}</p>
      <a class="btn set-link" href="/sources.html">${esc(t('AgentOffice.Setup.Sources.Open'))}</a>`;
  } else if (id === 'autostart') {
    let state = '…';
    if (autostart) {
      state = !autostart.supported ? t('AgentOffice.Setup.Autostart.Unsupported')
        : autostart.error ? t('AgentOffice.Setup.Check.AutostartUnknown')
          : t(autostart.exists ? 'AgentOffice.Setup.Autostart.StateOn' : 'AgentOffice.Setup.Autostart.StateOff', { name: autostart.name });
    }
    const can = autostart && autostart.supported && !autostart.error;
    html = `<p class="muted small">${esc(t('AgentOffice.Setup.Autostart.Desc'))}</p>
      <p class="mono small">${esc(state)}</p>
      ${can ? `<div class="set-row">
        ${autostart.exists ? `<button class="btn" type="button" data-act="autostart" data-on="0">${esc(t('AgentOffice.Setup.Autostart.Disable'))}</button>`
          : `<button class="btn primary" type="button" data-act="autostart" data-on="1">${esc(t('AgentOffice.Setup.Autostart.Enable'))}</button>${approvalButton('autostart')}`}
        ${declineButton('autostart')}</div>${approvalHtml('autostart')}` : ''}`;
  } else if (id === 'final') {
    html = `<p class="muted small">${esc(t('AgentOffice.Setup.Final.Desc'))}</p>${doctorButton()}${checksHtml(report)}`;
  }
  body.innerHTML = html;
}

// ---------- wizard actions ----------
async function act(btn) {
  const a = btn.dataset.act;
  btn.disabled = true;
  note('');
  try {
    if (a === 'doctor') await runDoctor();
    else if (a === 'hooks-apply') {
      const p = hookPlan.plan;
      if (!confirm(t('AgentOffice.Setup.Hooks.ConfirmInstall', { file: p.file }))) return;
      const r = await postJson('/setup/hooks/apply', { planHash: p.planHash });
      note(t('AgentOffice.Setup.Hooks.Installed', { backup: r.result.backup || '—' }));
      hookPlan = await postJson('/setup/hooks/plan');
    } else if (a === 'hooks-uninstall') {
      const p = hookPlan.uninstall;
      if (!confirm(t('AgentOffice.Setup.Hooks.ConfirmUninstall', { file: p.file }))) return;
      await postJson('/setup/hooks/uninstall', { planHash: p.planHash });
      note(t('AgentOffice.Setup.Hooks.Removed'));
      hookPlan = await postJson('/setup/hooks/plan');
    } else if (a === 'hook-provider') {
      hookProvider = btn.dataset.provider || 'claude';
    } else if (a === 'provider-hooks-apply') {
      const prov = btn.dataset.provider;
      const cur = hookPlan && hookPlan.providers && hookPlan.providers[prov];
      const p = cur && cur.plan;
      if (!p || !confirm(t('AgentOffice.Setup.Hooks.ConfirmInstall', { file: p.file }))) return;
      const r = await postJson('/setup/provider-hooks/apply', { provider: prov, planHash: p.planHash });
      const meta = HOOK_PROVIDER_META.find(m => m.id === prov);
      note(t('AgentOffice.Setup.Hooks.ProviderInstalled', { provider: meta ? t(meta.label) : prov, backup: r.result.backup || '—' }));
      hookPlan = await postJson('/setup/hooks/plan');
    } else if (a === 'provider-hooks-uninstall') {
      const prov = btn.dataset.provider;
      const cur = hookPlan && hookPlan.providers && hookPlan.providers[prov];
      const p = cur && cur.uninstall;
      if (!p || !confirm(t('AgentOffice.Setup.Hooks.ConfirmUninstall', { file: p.file }))) return;
      await postJson('/setup/provider-hooks/uninstall', { provider: prov, planHash: p.planHash });
      const meta = HOOK_PROVIDER_META.find(m => m.id === prov);
      note(t('AgentOffice.Setup.Hooks.ProviderRemoved', { provider: meta ? t(meta.label) : prov }));
      hookPlan = await postJson('/setup/hooks/plan');
    } else if (a === 'approval') {
      approval = (await postJson('/setup/approval', { scope: btn.dataset.scope }));
    } else if (a === 'decline') {
      config = (await postJson('/setup/config', { decline: { id: btn.dataset.id, on: btn.dataset.on === '1' } })).config;
      if (report) for (const c of report.checks) if ((btn.dataset.id === 'hooks' && c.id === 'hook-roundtrip') || c.id === btn.dataset.id) c.declined = btn.dataset.on === '1' && c.status !== 'pass';
      note(t('AgentOffice.Setup.Saved'));
    } else if (a === 'roots-save') {
      const roots = $('roots-input').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      config = (await postJson('/setup/config', { roots: roots.length ? roots : null })).config;
      note(t('AgentOffice.Setup.Saved'));
    } else if (a === 'tz-save') {
      config = (await postJson('/setup/config', { timezone: $('tz-input').value.trim() || null })).config;
      note(t('AgentOffice.Setup.Saved'));
    } else if (a === 'autostart') {
      const r = await postJson('/setup/autostart', { on: btn.dataset.on === '1' });
      autostart = r.status;
      note(t('AgentOffice.Setup.Saved'));
    }
  } catch (e) { fail(e); } finally {
    btn.disabled = false;
    renderStep();
  }
}

$('step-body').addEventListener('click', e => {
  const btn = e.target.closest('button[data-act]');
  if (btn) act(btn);
});
$('steps').addEventListener('click', e => {
  const btn = e.target.closest('button[data-step]');
  if (btn) go(Number(btn.dataset.step));
});
$('step-back').addEventListener('click', () => go(stepIndex - 1));
$('step-skip').addEventListener('click', () => go(stepIndex + 1));
$('step-next').addEventListener('click', () => {
  if (stepIndex === STEPS.length - 1) location.href = '/';
  else go(stepIndex + 1);
});
$('skip-all').addEventListener('click', async () => {
  try { await postJson('/setup/config', { seen: true }); } catch { /* the map still opens */ }
  location.href = '/';
});

// ---------- notifications (same switch as the map: localStorage office.notify) ----------
const NOTIFY_KEY = 'office.notify';
const notifySupported = 'Notification' in window;
function notifyOn() {
  try { return notifySupported && localStorage.getItem(NOTIFY_KEY) === 'on' && Notification.permission === 'granted'; } catch { return false; }
}
function renderNotify() {
  const perm = notifySupported ? Notification.permission : 'unsupported';
  const key = perm === 'unsupported' ? 'AgentOffice.Notify.Unsupported' : perm === 'denied' ? 'AgentOffice.Notify.Blocked'
    : notifyOn() ? 'AgentOffice.Settings.Notify.On' : 'AgentOffice.Settings.Notify.Off';
  $('notify-state').textContent = t(key);
  const b = $('notify-btn');
  b.textContent = t(notifyOn() ? 'AgentOffice.Notify.Disable' : 'AgentOffice.Notify.Enable');
  b.disabled = perm === 'unsupported' || perm === 'denied';
}
$('notify-btn').addEventListener('click', async () => {
  if (!notifySupported) return;
  let on = false;
  if (!notifyOn()) on = (await Notification.requestPermission().catch(() => 'denied')) === 'granted';
  try { localStorage.setItem(NOTIFY_KEY, on ? 'on' : 'off'); } catch { /* storage disabled */ }
  renderNotify();
});

// ---------- start ----------
// Opening this page counts as having seen the setup: the map stops redirecting here.
postJson('/setup/config', { seen: true }).then(r => { config = r.config; }, () => {});
getJson('/setup/doctor?cached=1').then(r => {
  if (r.report && !report) { report = r.report; reportAge = Date.now() - (r.ageMs || 0); }
}, () => {}).finally(() => go(0));
renderNotify();
