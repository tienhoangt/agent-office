// Runs ccusage (https://github.com/ryoppippi/ccusage), which reads the same transcripts as the office
// and prices them. Two lanes use it:
// - live (server.js: today's cost, session costs, the 5-hour block): the global install, else
//   npx ccusage@latest when the report needs a newer one;
// - analytics (lib/usage-analytics.js: the 30-day report): only a ccusage of MIN_VERSION or newer,
//   run directly with node, never through npx or a shell (it needs the `claude`/`codex` subcommands).
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { msg, labelError } = require('./labels');

// ccusage before 20.1 reports each workflow run as its own session, so a coordinator's cost
// misses its workflow subagents. The session report therefore needs 20.1+: the global install
// when it is new enough (fast), else npx ccusage@latest (correct, over a minute per run).
// daily and blocks are not affected, so they always use the global install when there is one.
const MIN_VERSION = [20, 1, 0];
const MAX_BUFFER = 64 * 1024 * 1024;
const LIVE_TIMEOUT_MS = 300000;
const ANALYTICS_TIMEOUT_MS = 120000;

function isNewEnough(v, min = MIN_VERSION) {
  for (let i = 0; i < 3; i++) if ((v[i] || 0) !== min[i]) return (v[i] || 0) > min[i];
  return true;
}

// Version from the package.json next to the CLI (<pkg>/src/cli.js), as numbers; null if unreadable.
function versionOf(cli) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(cli), '..', 'package.json'), 'utf8'));
    const v = String(pkg.version).split('.').map(n => parseInt(n, 10));
    return v.length >= 2 && v.every(Number.isFinite) ? v : null;
  } catch { return null; }
}

// explicitCli(): CCUSAGE_CLI, else ccusageCli of the config ('' when unset); used whatever its
// version by the live lane. timezone(): IANA zone for date grouping. state: holds `warning`, the msg
// shown when the live lane falls back to npx (cleared by the caller on a config change).
function createCcusage({ explicitCli, timezone, state, appData = process.env.APPDATA }) {
  const cliPath = () => explicitCli()
    || path.join(appData || '', 'npm', 'node_modules', 'ccusage', 'src', 'cli.js');
  const version = () => versionOf(cliPath());

  // Live lane: [command, args, spawn options].
  function command(args, needsLatest) {
    const v = version();
    if (explicitCli() || (v && (!needsLatest || isNewEnough(v)))) {
      if (needsLatest) state.warning = null; // updated since the warning was raised
      return [process.execPath, [cliPath(), ...args], {}];
    }
    if (!state.warning) {
      state.warning = v
        ? msg('AgentOffice.Cost.CcusageOld', { version: v.join('.') })
        : msg('AgentOffice.Cost.CcusageMissing');
      console.error(state.warning.text);
    }
    return ['npx', ['-y', 'ccusage@latest', ...args], { shell: process.platform === 'win32' }];
  }

  function exec(cmd, argv, opts, timeout) {
    return new Promise((resolve, reject) => {
      execFile(cmd, argv, { ...opts, timeout, maxBuffer: MAX_BUFFER, windowsHide: true }, (err, stdout) => {
        if (err) return reject(err);
        try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
      });
    });
  }

  function run(args, needsLatest = false) {
    const [cmd, argv, opts] = command([...args, '--json', '--offline', '-z', timezone()], needsLatest);
    return exec(cmd, argv, opts, LIVE_TIMEOUT_MS);
  }

  // Analytics lane: refuses (a labelError with code 'ccusage-missing' / 'ccusage-old') rather than
  // fall back to npx. agent: 'claude' or 'codex'.
  function runAnalytics(agent, args, { timeoutMs = ANALYTICS_TIMEOUT_MS } = {}) {
    if (agent !== 'claude' && agent !== 'codex') return Promise.reject(new Error(`unknown ccusage agent: ${agent}`));
    const v = version();
    if (!v || !isNewEnough(v)) {
      const err = labelError('AgentOffice.Usage.CcusageRequired', { version: v ? v.join('.') : '-' });
      err.code = v ? 'ccusage-old' : 'ccusage-missing';
      return Promise.reject(err);
    }
    return exec(process.execPath, [cliPath(), agent, ...args, '--json', '--offline', '-z', timezone()], {}, timeoutMs);
  }

  return { command, run, runAnalytics, version, cliPath };
}

module.exports = { createCcusage, versionOf, isNewEnough, MIN_VERSION, ANALYTICS_TIMEOUT_MS };
