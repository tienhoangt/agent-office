// Opening a terminal window that runs claude on macOS and Linux (Windows: lib/claude-launch.js).
//
// Nothing goes through a shell the office builds from user data:
// - the terminal is started with spawn(argv, { shell: false });
// - inside it, a FIXED /bin/sh script gets the folder, prompt file, marker and claude's argv as
//   positional parameters, reads the prompt from the temp file (mode 0600), deletes it, and execs
//   claude in the session folder. The prompt itself is never on any command line the office makes.
// - macOS Terminal/iTerm only take a command line typed into the user's shell: every word of it is
//   single-quoted, and it still carries only paths, the session id and the marker.
'use strict';

const fs = require('fs');
const path = require('path');
const { labelError } = require('./labels');

const WINDOW_TITLE = 'Claude Office';
const LAUNCH_MARKER = /^[a-f0-9]{16,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// $1 folder, $2 prompt file ('' = none), $3 marker ('' = none), then claude's program and args.
// "--" keeps a prompt starting with "-" from being read as an option. printf x keeps the prompt's
// trailing newlines from being cut by $( ).
const SCRIPT = [
  'cd -- "$1" || exit 1',
  'f=$2; m=$3; shift 3',
  'if [ -n "$m" ]; then CLAUDE_OFFICE_MARKER=$m; export CLAUDE_OFFICE_MARKER; else unset CLAUDE_OFFICE_MARKER; fi',
  'if [ -n "$f" ]; then p=$(cat -- "$f" && printf x) || exit 1; rm -f -- "$f"; exec "$@" -- "${p%x}"; fi',
  'exec "$@"',
].join('\n');

// Linux terminals in the order they are tried after $TERMINAL, and how each runs a command.
const LINUX_ORDER = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'kitty', 'alacritty', 'xterm'];
const LINUX_STYLE = {
  'gnome-terminal': cmd => ['--title', WINDOW_TITLE, '--', ...cmd],
  konsole: cmd => ['-e', ...cmd],
  kitty: cmd => ['--title', WINDOW_TITLE, ...cmd],
  alacritty: cmd => ['--title', WINDOW_TITLE, '-e', ...cmd],
  xterm: cmd => ['-T', WINDOW_TITLE, '-e', ...cmd],
};
// x-terminal-emulator (Debian alternatives) and unknown terminals: "-e command args...".
const DEFAULT_STYLE = cmd => ['-e', ...cmd];
const MAC_APPS = { terminal: 'Terminal', iterm: 'iTerm', iterm2: 'iTerm' };

const plainPath = f => typeof f === 'string' && f.startsWith('/') && f.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(f);

function isExecutable(f) {
  try { return fs.statSync(f).isFile() && (fs.accessSync(f, fs.constants.X_OK), true); } catch { return false; }
}

// A program by name (searched on PATH) or by absolute path: its absolute path, or null.
function which(name, pathEnv = process.env.PATH || '') {
  if (typeof name !== 'string' || !name) return null;
  if (name.includes('/')) return plainPath(name) && isExecutable(name) ? name : null;
  for (const dir of String(pathEnv).split(':').filter(Boolean)) {
    const f = path.posix.join(dir, name);
    if (plainPath(f) && isExecutable(f)) return f;
  }
  return null;
}

// The argv run inside the terminal (no prompt text in it, only the prompt file's path).
function commandArgv({ dir, exe, args = [], resume, promptFile, marker }) {
  if (!plainPath(dir) || !plainPath(exe)) throw new Error('invalid launch path');
  if (promptFile && !plainPath(promptFile)) throw new Error('invalid prompt file');
  if (resume && !UUID.test(String(resume))) throw new Error('invalid session id');
  const m = typeof marker === 'string' && LAUNCH_MARKER.test(marker) ? marker : '';
  return ['/bin/sh', '-c', SCRIPT, 'claude-office', dir, promptFile || '', m, exe, ...args,
    ...(resume ? ['--resume', String(resume)] : [])];
}

// POSIX shell quoting: every word in single quotes.
const shQuote = s => `'${String(s).replace(/'/g, "'\\''")}'`;

// The terminal argv ([program, ...args]) that runs cmd, for platform and env.
// CLAUDE_OFFICE_TERMINAL chooses: a terminal name or path (macOS: "terminal" or "iterm"), or a
// JSON argv template whose one "{cmd}" element is replaced by the command's words, e.g.
// ["wezterm","start","--","{cmd}"]. Throws a labelError when no terminal can be used.
// deps (tests): { which, exists }.
function terminalArgv(cmd, { platform = process.platform, env = process.env, deps = {} } = {}) {
  const find = deps.which || (n => which(n, env.PATH || ''));
  const exists = deps.exists || fs.existsSync;
  const choice = String(env.CLAUDE_OFFICE_TERMINAL || '').trim();

  if (choice.startsWith('[')) return fromTemplate(choice, cmd, find);

  if (platform === 'darwin') {
    const app = MAC_APPS[(choice || 'terminal').toLowerCase()];
    if (!app) throw labelError('AgentOffice.Error.BadTerminal');
    if (app === 'iTerm' && !exists('/Applications/iTerm.app')) throw labelError('AgentOffice.Error.NoTerminal');
    const line = `exec ${cmd.map(shQuote).join(' ')}`;
    const tell = app === 'iTerm'
      ? ['set w to (create window with default profile)', 'tell current session of w to write text (item 1 of argv)']
      : ['do script (item 1 of argv)'];
    const lines = ['on run argv', `tell application "${app}"`, 'activate', ...tell, 'end tell', 'end run'];
    return ['/usr/bin/osascript', ...lines.flatMap(l => ['-e', l]), line];
  }

  const names = choice ? [choice] : [env.TERMINAL, ...LINUX_ORDER].filter(Boolean);
  for (const name of names) {
    const exe = find(name);
    if (!exe) continue;
    const style = LINUX_STYLE[path.posix.basename(exe)] || DEFAULT_STYLE;
    return [exe, ...style(cmd)];
  }
  throw labelError('AgentOffice.Error.NoTerminal');
}

function fromTemplate(text, cmd, find) {
  let t;
  try { t = JSON.parse(text); } catch { throw labelError('AgentOffice.Error.BadTerminal'); }
  if (!Array.isArray(t) || !t.length || !t.every(x => typeof x === 'string' && x && !x.includes('\0'))
    || t.filter(x => x === '{cmd}').length !== 1 || t[0] === '{cmd}') {
    throw labelError('AgentOffice.Error.BadTerminal');
  }
  const exe = find(t[0]);
  if (!exe) throw labelError('AgentOffice.Error.NoTerminal');
  return [exe, ...t.slice(1).flatMap(x => (x === '{cmd}' ? cmd : [x]))];
}

// The program that runs claude on macOS/Linux: { exe, args }. CLAUDE_OFFICE_CLAUDE_EXE, else the
// native install (~/.local/bin/claude), else the old local install (~/.claude/local/claude), else
// claude on PATH (an npm install's claude is an executable script). Throws with a fix.
function resolveClaudeUnix({ override, homedir, pathEnv = '' } = {}) {
  const candidates = override ? [override] : [
    homedir && path.posix.join(homedir, '.local', 'bin', 'claude'),
    homedir && path.posix.join(homedir, '.claude', 'local', 'claude'),
    which('claude', pathEnv),
  ].filter(Boolean);
  for (const f of candidates) {
    if (plainPath(f) && isExecutable(f)) return { exe: f, args: [] };
  }
  const what = override ? `CLAUDE_OFFICE_CLAUDE_EXE (${override}) không phải chương trình chạy được`
    : 'Không tìm thấy claude (~/.local/bin/claude hoặc trên PATH)';
  throw new Error(`${what}. Cách sửa: cài Claude Code, hoặc đặt biến môi trường CLAUDE_OFFICE_CLAUDE_EXE trỏ tới claude, rồi khởi động lại AgentOffice.`);
}

module.exports = { SCRIPT, WINDOW_TITLE, LINUX_ORDER, commandArgv, terminalArgv, resolveClaudeUnix, which, shQuote };
