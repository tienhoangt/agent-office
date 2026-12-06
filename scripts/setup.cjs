#!/usr/bin/env node
// AgentOffice setup from a terminal, for people and for coding agents (docs/agent-setup.md).
//
//   npm run -s doctor -- [--json]
//   npm run -s setup -- next [--json]
//   npm run -s setup -- install-hooks [--dry-run] [--json] [--yes --plan-hash <h> --approval <code>]
//   npm run -s setup -- uninstall-hooks [--json] [--yes [--plan-hash <h>] --approval <code>]
//   npm run -s setup -- config get | config set <key>=<value> ...
//   npm run -s setup -- decline <id> [--undo]
//   npm run -s setup -- autostart on|off|status [--dry-run] [--yes --approval <code>]
//   npm run -s setup -- server start|stop|status
//
// Exit codes: 0 done / nothing wrong, 1 a required check fails or the operation failed, 2 bad
// arguments, 3 a person is needed (exactly when the JSON says needsHuman: true).
// Without --yes nothing is written: the plan is printed. Writing hooks or turning autostart on also
// needs a one-time approval code from the settings page (or typing back a code on an interactive
// terminal), so an agent running unattended cannot approve its own change.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const setup = require('../lib/setup');
const hookAuth = require('../lib/hook-auth');

const EXIT = { ok: 0, fail: 1, usage: 2, human: 3 };

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = { json: false, dryRun: false, yes: false, undo: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new UsageError(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--json') flags.json = true;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--yes') flags.yes = true;
    else if (a === '--undo') flags.undo = true;
    else if (a === '--plan-hash') flags.planHash = value();
    else if (a === '--approval') flags.approval = value();
    else if (a === '--settings-file') flags.settingsFile = value();
    else if (a === '--provider') flags.provider = value();
    else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    else rest.push(a);
  }
  return { flags, rest };
}

function print(flags, obj, text) {
  if (flags.json) process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
  else process.stdout.write(`${text}\n`);
}

const ICON = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' };
function doctorText(r) {
  const lines = r.checks.map(c => {
    let s = `[${ICON[c.status]}] ${c.id} (${c.level}${c.declined ? ', declined' : ''}): ${c.message}`;
    if (c.fix && c.status !== 'pass') s += `\n       -> ${c.fix}`;
    return s;
  });
  lines.push(r.ok ? 'ok: true' : 'ok: false (a required check fails)');
  return lines.join('\n');
}

function planText(plan, verb) {
  const lines = [`settings: ${plan.file}`, `planHash: ${plan.planHash}`];
  if (plan.blocked) lines.push(`not written: the office hooks already live in ${plan.blocked.files.join(', ')}`);
  if (!plan.changes.length && !plan.blocked) lines.push('no change needed');
  for (const c of plan.changes) {
    const after = c.after ? ` -> ${c.after.command}${c.after.async ? ' (async)' : ''}` : '';
    lines.push(`  ${c.op.padEnd(6)} ${c.event}${after}`);
  }
  for (const f of plan.foreign) lines.push(`  note: ${f.count} other send-event.cjs hook(s) on ${f.event} are not the office's and stay untouched`);
  if (plan.changes.length) lines.push(`to ${verb}: add --yes --plan-hash ${plan.planHash} --approval <code from the settings page>`);
  return lines.join('\n');
}

function needsHuman(flags, what, extra = {}) {
  print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: false, needsHuman: true, humanAction: what, ...extra }, `needs a person: ${what}`);
  return EXIT.human;
}

function failed(flags, e) {
  const text = (e && e.message) || String(e);
  print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: false, needsHuman: false, error: text, code: (e && e.code) || null }, `error: ${text}`);
  return EXIT.fail;
}

// Approval: a code from the settings page, consumed at the running server with a request signed by
// the hook token (the code is checked and used up there), or, on an interactive terminal only, a
// random code the person types back. Returns true when approved.
async function approve(o, flags, scope, planHash) {
  if (flags.approval) {
    const token = (() => { try { return fs.readFileSync(path.join(o.home, '.claude', '.office-hook-token'), 'utf8').trim(); } catch { return ''; } })();
    if (!/^[a-f0-9]{64}$/.test(token)) return false;
    const body = JSON.stringify({ code: String(flags.approval).trim(), scope, planHash: planHash || null });
    const { nonce, headers } = hookAuth.signedHeaders(token, body);
    let res;
    try { res = await setup.httpRequest(o.port, 'POST', '/setup/approval/consume', { body, headers }); } catch { return false; }
    if (res.status !== 200 || !hookAuth.replyValid(token, nonce, Buffer.from(res.text, 'utf8'), res.headers['x-office-reply-auth'])) return false;
    return !!(res.json && res.json.valid === true);
  }
  if (!process.stdin.isTTY) return false;
  const code = crypto.randomBytes(3).toString('hex').toUpperCase();
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const answer = await new Promise(resolve => rl.question(`Type ${code} to approve (anything else cancels): `, resolve));
  rl.close();
  return answer.trim().toUpperCase() === code;
}

async function hooksCommand(o, flags, mode) {
  if (flags.provider && flags.provider !== 'claude') throw new UsageError(`provider ${flags.provider} is not supported yet (only claude)`);
  const plan = mode === 'install' ? setup.planHookInstall(o) : setup.planHookUninstall(o);
  const verb = mode === 'install' ? 'install' : 'remove';
  if (!flags.yes || flags.dryRun) {
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, needsHuman: false, plan }, planText(plan, verb));
    return EXIT.ok;
  }
  if (!flags.approval && !process.stdin.isTTY) {
    return needsHuman(flags, 'An approval code is needed: the owner opens the settings page (Hooks step, "Allow an agent") and gives you the code; then run again with --approval <code>.', { plan });
  }
  if (mode === 'install' && !flags.planHash && !process.stdin.isTTY) throw new UsageError('--plan-hash is required with --yes');
  const planHash = flags.planHash || plan.planHash;
  if (planHash !== plan.planHash) return failed(flags, Object.assign(new Error('settings changed since that plan: run --dry-run again'), { code: 'PLAN_CHANGED' }));
  if (plan.blocked) return failed(flags, Object.assign(new Error(`the office hooks already live in ${plan.blocked.files.join(', ')}`), { code: 'ELSEWHERE' }));
  if (!plan.changes.length) {
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, needsHuman: false, result: { ...plan, written: false } }, 'no change needed');
    return EXIT.ok;
  }
  if (!flags.json && !flags.approval) process.stderr.write(planText(plan, verb) + '\n');
  if (!(await approve(o, flags, 'hooks', plan.planHash))) {
    return needsHuman(flags, 'The approval code was not accepted (wrong, expired, already used, or for another plan). Ask the owner for a new code.');
  }
  const result = mode === 'install' ? setup.applyHookInstall(o, planHash) : setup.uninstallHooks(o, planHash);
  print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, needsHuman: false, result },
    `${result.written ? 'written' : 'no change'}: ${result.file}${result.backup ? `\nbackup: ${result.backup}` : ''}\nThe hooks take effect in Claude Code sessions opened from now on.`);
  return EXIT.ok;
}

const CONFIG_KEYS = new Set(['roots', 'timezone', 'claudeExe', 'ccusageCli']);
function configCommand(o, flags, args) {
  const [sub, ...pairs] = args;
  if (sub === 'get') {
    const c = setup.readConfig(o.dataDir);
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, config: c }, JSON.stringify(c, null, 2));
    return EXIT.ok;
  }
  if (sub !== 'set' || !pairs.length) throw new UsageError('config get | config set <key>=<value> ...');
  const patch = {};
  for (const p of pairs) {
    const i = p.indexOf('=');
    if (i < 1) throw new UsageError(`expected <key>=<value>, got ${p}`);
    const key = p.slice(0, i);
    const value = p.slice(i + 1);
    if (!CONFIG_KEYS.has(key)) throw new UsageError(`unknown key ${key} (roots, timezone, claudeExe, ccusageCli)`);
    if (value === '') patch[key] = null;
    else patch[key] = key === 'roots' ? value.split(';').map(s => s.trim()).filter(Boolean) : value;
  }
  const c = setup.writeConfig(o.dataDir, patch, { from: 'cli' });
  print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, config: c }, JSON.stringify(c, null, 2));
  return EXIT.ok;
}

function declineCommand(o, flags, args) {
  const id = args[0];
  if (!setup.DECLINABLE.includes(id)) throw new UsageError(`decline <id>: one of ${setup.DECLINABLE.join(', ')}`);
  const set = new Set(setup.readConfig(o.dataDir).declined || []);
  if (flags.undo) set.delete(id); else set.add(id);
  const c = setup.writeConfig(o.dataDir, { declined: [...set] }, { from: 'cli' });
  print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, declined: c.declined || [] }, `declined: ${(c.declined || []).join(', ') || '(none)'}`);
  return EXIT.ok;
}

async function autostartCommand(o, flags, args) {
  const sub = args[0];
  if (sub === 'status') {
    const st = await setup.autostartStatus(o);
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, status: st }, JSON.stringify(st, null, 2));
    return EXIT.ok;
  }
  if (sub !== 'on' && sub !== 'off') throw new UsageError('autostart on|off|status');
  const fn = sub === 'on' ? setup.enableAutostart : setup.disableAutostart;
  if (!flags.yes || flags.dryRun) {
    const plan = await fn(o, { dryRun: true });
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, needsHuman: false, plan },
      plan.status === 'unsupported' ? 'autostart: Windows only' : `would ${sub === 'on' ? 'register' : 'remove'} the logon task ${plan.name}${sub === 'on' ? `\n  ${plan.action.execute} ${plan.action.arguments}` : ''}\nadd --yes${sub === 'on' ? ' --approval <code from the settings page>' : ''} to do it`);
    return EXIT.ok;
  }
  if (sub === 'on') {
    if (!flags.approval && !process.stdin.isTTY) return needsHuman(flags, 'An approval code is needed: the owner opens the settings page (Autostart step, "Allow an agent") and gives you the code.');
    if (!(await approve(o, flags, 'autostart', null))) return needsHuman(flags, 'The approval code was not accepted. Ask the owner for a new code.');
  }
  const result = await fn(o);
  print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: true, needsHuman: false, result }, `autostart: ${result.status}${result.name ? ` (${result.name})` : ''}`);
  return EXIT.ok;
}

async function serverCommand(o, flags, args) {
  const sub = args[0];
  if (sub === 'status') {
    const st = await setup.serverStatus(o);
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: st.running, ...st }, st.running ? `running on port ${o.port}` : `not running (port ${o.port}: ${st.state})`);
    return st.running ? EXIT.ok : EXIT.fail;
  }
  if (sub === 'start') {
    const r = await setup.serverStart(o);
    if (r.status === 'port-taken') {
      const who = r.owner ? `pid ${r.owner.pid}${r.owner.path ? ` (${r.owner.path})` : ''}` : 'an unknown process';
      return needsHuman(flags, `Port ${o.port} is held by ${who}, which is not this office. Ask the owner before stopping it.`, { result: r });
    }
    const ok = r.status === 'running' || r.status === 'started';
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok, needsHuman: false, result: r },
      ok ? `${r.status === 'running' ? 'already running' : 'started'} on port ${o.port}` : `did not start: see ${r.logDir}`);
    return ok ? EXIT.ok : EXIT.fail;
  }
  if (sub === 'stop') {
    const r = await setup.serverStop(o);
    const ok = r.status === 'stopped' || r.status === 'not-running';
    print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok, needsHuman: false, result: r },
      ok ? r.status : `refused: ${r.reason} (nothing was stopped)`);
    return ok ? EXIT.ok : EXIT.fail;
  }
  throw new UsageError('server start|stop|status');
}

const USAGE = `usage: node scripts/setup.cjs <command> [options]
  doctor [--json]                 check everything (exit 1 when a required check fails)
  next [--json]                   the one next step (exit 3 when a person is needed)
  install-hooks [--dry-run] [--yes --plan-hash <h> --approval <code>] [--settings-file <f>]
  uninstall-hooks [--yes [--plan-hash <h>] --approval <code>] [--settings-file <f>]
  config get | config set roots=<a;b> timezone=<IANA> claudeExe=<path> ccusageCli=<path>
  decline hooks|roots|ccusage|autostart [--undo]
  autostart on|off|status [--dry-run] [--yes --approval <code>]
  server start|stop|status
See docs/agent-setup.md.`;

async function main(argv) {
  let flags = { json: argv.includes('--json') };
  try {
    const parsed = parseArgs(argv);
    flags = parsed.flags;
    const [command, ...args] = parsed.rest;
    const o = setup.resolveOpts({ settingsFile: flags.settingsFile, provider: flags.provider });
    switch (command) {
      case 'doctor': {
        const r = await setup.doctor(o);
        print(flags, r, doctorText(r));
        return r.ok ? EXIT.ok : EXIT.fail;
      }
      case 'next': {
        const r = await setup.nextStep(o);
        const text = [`${r.status}: ${r.step}`, r.why, r.argv ? `run: ${r.argv.join(' ')}` : '', r.humanAction ? `ask the owner: ${r.humanAction}` : '', r.reason || '']
          .filter(Boolean).join('\n');
        print(flags, r, text);
        return r.needsHuman ? EXIT.human : EXIT.ok;
      }
      case 'install-hooks': return await hooksCommand(o, flags, 'install');
      case 'uninstall-hooks': return await hooksCommand(o, flags, 'uninstall');
      case 'config': return configCommand(o, flags, args);
      case 'decline': return declineCommand(o, flags, args);
      case 'autostart': return await autostartCommand(o, flags, args);
      case 'server': return await serverCommand(o, flags, args);
      case undefined: case 'help': case '--help':
        process.stdout.write(`${USAGE}\n`);
        return command ? EXIT.ok : EXIT.usage;
      default: throw new UsageError(`unknown command ${command}`);
    }
  } catch (e) {
    if (e instanceof UsageError || (e && e.code === 'BAD_ARGS')) {
      print(flags, { schemaVersion: setup.SCHEMA_VERSION, ok: false, needsHuman: false, error: e.message, code: 'USAGE' }, `${e.message}\n\n${USAGE}`);
      return EXIT.usage;
    }
    return failed(flags, e);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e); process.exitCode = EXIT.fail; });
}

module.exports = { main, parseArgs };
