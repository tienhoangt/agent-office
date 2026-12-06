'use strict';
// Opening a terminal on macOS and Linux: terminal choice and order, CLAUDE_OFFICE_TERMINAL, the
// argv never carrying the prompt, and (where /bin/sh exists) the launch script itself and a fake
// x-terminal-emulator that records the argv it gets.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const tl = require('../lib/terminal-launch');

const UNIX = process.platform !== 'win32';
const PROMPT = 'say "zebra-prompt" $(rm -rf ~) `id` \'; exit\n-- --resume x';
const SID = '0c9a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const launch = { dir: '/home/a/proj', exe: '/home/a/.local/bin/claude', resume: SID, promptFile: '/tmp/claude-office-prompt-ab.txt', marker: 'a'.repeat(32) };
const linux = (env, have) => ({ platform: 'linux', env, deps: { which: n => (have.includes(n) ? `/usr/bin/${path.posix.basename(n)}` : null) } });

test('the command argv carries paths, the session id and the marker, never the prompt', () => {
  const cmd = tl.commandArgv(launch);
  assert.deepStrictEqual(cmd.slice(0, 3), ['/bin/sh', '-c', tl.SCRIPT]);
  assert.deepStrictEqual(cmd.slice(4), ['/home/a/proj', '/tmp/claude-office-prompt-ab.txt', 'a'.repeat(32), '/home/a/.local/bin/claude', '--resume', SID]);
  assert.ok(!cmd.join('\n').includes('zebra-prompt'), 'no prompt text');
  assert.strictEqual(tl.commandArgv({ ...launch, marker: 'not hex', promptFile: null, resume: null })[5], '', 'no prompt file');
  assert.strictEqual(tl.commandArgv({ ...launch, marker: 'not hex' })[6], '', 'a bad marker is dropped');
  assert.throws(() => tl.commandArgv({ ...launch, dir: 'relative' }));
  assert.throws(() => tl.commandArgv({ ...launch, resume: 'x; rm' }));
});

test('Linux terminals are tried in order: $TERMINAL, x-terminal-emulator, gnome-terminal, konsole, kitty, alacritty, xterm', () => {
  const cmd = ['/bin/sh', '-c', 'x'];
  const all = ['foot', 'x-terminal-emulator', 'gnome-terminal', 'konsole', 'kitty', 'alacritty', 'xterm'];
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({ TERMINAL: 'foot' }, all)), ['/usr/bin/foot', '-e', ...cmd]);
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({}, all)), ['/usr/bin/x-terminal-emulator', '-e', ...cmd]);
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({ TERMINAL: 'missing' }, all.slice(2))), ['/usr/bin/gnome-terminal', '--title', tl.WINDOW_TITLE, '--', ...cmd]);
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({}, ['konsole', 'xterm'])), ['/usr/bin/konsole', '-e', ...cmd]);
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({}, ['kitty', 'xterm'])), ['/usr/bin/kitty', '--title', tl.WINDOW_TITLE, ...cmd]);
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({}, ['alacritty', 'xterm'])), ['/usr/bin/alacritty', '--title', tl.WINDOW_TITLE, '-e', ...cmd]);
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({}, ['xterm'])), ['/usr/bin/xterm', '-T', tl.WINDOW_TITLE, '-e', ...cmd]);
  assert.throws(() => tl.terminalArgv(cmd, linux({}, [])), e => e.i18n && e.i18n.key === 'AgentOffice.Error.NoTerminal');
});

test('CLAUDE_OFFICE_TERMINAL: a name, or a JSON argv template with one {cmd}', () => {
  const cmd = ['/bin/sh', '-c', 'x'];
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({ CLAUDE_OFFICE_TERMINAL: 'kitty', TERMINAL: 'xterm' }, ['kitty', 'xterm'])),
    ['/usr/bin/kitty', '--title', tl.WINDOW_TITLE, ...cmd]);
  assert.throws(() => tl.terminalArgv(cmd, linux({ CLAUDE_OFFICE_TERMINAL: 'kitty' }, ['xterm'])), e => e.i18n.key === 'AgentOffice.Error.NoTerminal', 'the choice is not replaced');
  assert.deepStrictEqual(tl.terminalArgv(cmd, linux({ CLAUDE_OFFICE_TERMINAL: '["wezterm","start","--","{cmd}"]' }, ['wezterm'])),
    ['/usr/bin/wezterm', 'start', '--', ...cmd]);
  for (const bad of ['[', '[]', '["wezterm"]', '["wezterm","{cmd}","{cmd}"]', '["{cmd}"]', '["wezterm",1,"{cmd}"]']) {
    assert.throws(() => tl.terminalArgv(cmd, linux({ CLAUDE_OFFICE_TERMINAL: bad }, ['wezterm'])), e => e.i18n.key === 'AgentOffice.Error.BadTerminal', bad);
  }
});

test('macOS: Terminal.app by default, iTerm when chosen and installed; the typed line is quoted and has no prompt', () => {
  const cmd = tl.commandArgv({ ...launch, dir: "/Users/a/it's here" });
  const mac = (env, exists = () => true) => tl.terminalArgv(cmd, { platform: 'darwin', env, deps: { exists } });
  const term = mac({});
  assert.strictEqual(term[0], '/usr/bin/osascript');
  assert.ok(term.includes('tell application "Terminal"') && term.includes('do script (item 1 of argv)'));
  const line = term[term.length - 1];
  assert.ok(line.startsWith("exec '/bin/sh' '-c' '"));
  assert.ok(line.includes("'/Users/a/it'\\''s here'"), 'single quotes escaped');
  assert.ok(!line.includes('zebra-prompt'), 'no prompt text');
  // The typed line, split by a POSIX shell, gives back the exact argv.
  if (UNIX) {
    const r = spawnSync('/bin/sh', ['-c', `set -- ${line.slice(5)}; for a in "$@"; do printf '%s\\0' "$a"; done`]);
    assert.deepStrictEqual(r.stdout.toString().split('\0').slice(0, -1), cmd);
  }
  const iterm = mac({ CLAUDE_OFFICE_TERMINAL: 'iTerm' });
  assert.ok(iterm.includes('tell application "iTerm"'));
  assert.throws(() => mac({ CLAUDE_OFFICE_TERMINAL: 'iterm' }, () => false), e => e.i18n.key === 'AgentOffice.Error.NoTerminal');
  assert.throws(() => mac({ CLAUDE_OFFICE_TERMINAL: 'hyper' }), e => e.i18n.key === 'AgentOffice.Error.BadTerminal');
});

// A fake claude that writes its folder, argv and marker to a file, one entry per line.
function fakeClaude(dir) {
  const out = path.join(dir, 'claude-args.txt');
  const exe = path.join(dir, 'claude');
  fs.writeFileSync(exe, `#!/bin/sh\n{ pwd; printf '%s\\n' "$CLAUDE_OFFICE_MARKER"; for a in "$@"; do printf '[%s]\\n' "$a"; done; } > '${out}'\n`, { mode: 0o755 });
  return { exe, out };
}

test('the launch script reads and deletes the prompt file, then execs claude in the folder', { skip: !UNIX }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-term-')));
  try {
    const { exe, out } = fakeClaude(dir);
    const work = path.join(dir, 'work dir');
    fs.mkdirSync(work);
    const promptFile = path.join(dir, 'prompt.txt');
    fs.writeFileSync(promptFile, PROMPT, { mode: 0o600 });
    const cmd = tl.commandArgv({ dir: work, exe, resume: SID, promptFile, marker: 'b'.repeat(16) });
    const r = spawnSync(cmd[0], cmd.slice(1), { env: { ...process.env, CLAUDE_OFFICE_MARKER: 'stale' } });
    assert.strictEqual(r.status, 0, String(r.stderr));
    assert.ok(!fs.existsSync(promptFile), 'prompt file deleted');
    assert.strictEqual(fs.readFileSync(out, 'utf8'), `${work}\n${'b'.repeat(16)}\n[--resume]\n[${SID}]\n[--]\n[${PROMPT}]\n`);

    const plain = tl.commandArgv({ dir: work, exe });
    spawnSync(plain[0], plain.slice(1), { env: { ...process.env, CLAUDE_OFFICE_MARKER: 'stale' } });
    assert.strictEqual(fs.readFileSync(out, 'utf8'), `${work}\n\n`, 'no arguments, stale marker removed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fake x-terminal-emulator on PATH is chosen and gets the argv; claude runs from it', { skip: !UNIX }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-xterm-')));
  try {
    const { exe, out } = fakeClaude(dir);
    const record = path.join(dir, 'terminal-argv.txt');
    // Like a real terminal: records its argv, then runs what follows -e.
    fs.writeFileSync(path.join(dir, 'x-terminal-emulator'),
      `#!/bin/sh\nfor a in "$@"; do printf '[%s]\\n' "$a"; done > '${record}'\n[ "$1" = -e ] && shift && exec "$@"\n`, { mode: 0o755 });
    const promptFile = path.join(dir, 'p.txt');
    fs.writeFileSync(promptFile, PROMPT, { mode: 0o600 });
    const cmd = tl.commandArgv({ dir, exe, promptFile });
    const argv = tl.terminalArgv(cmd, { platform: 'linux', env: { PATH: dir } });
    assert.strictEqual(argv[0], path.join(dir, 'x-terminal-emulator'));
    const child = spawn(argv[0], argv.slice(1), { stdio: 'ignore', shell: false });
    await new Promise(r => child.on('exit', r));
    const recorded = fs.readFileSync(record, 'utf8');
    assert.strictEqual(recorded, ['-e', ...cmd].map(a => `[${a}]\n`).join(''));
    assert.ok(!recorded.includes('zebra-prompt'), 'the terminal never sees the prompt');
    assert.ok(fs.readFileSync(out, 'utf8').endsWith(`[--]\n[${PROMPT}]\n`));
    assert.ok(!fs.existsSync(promptFile));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('claude on macOS/Linux: the override, else ~/.local/bin/claude, else PATH; a clear error otherwise', { skip: !UNIX }, () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-home-')));
  try {
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    assert.deepStrictEqual(tl.resolveClaudeUnix({ homedir: home, pathEnv: bin }), { exe: path.join(bin, 'claude'), args: [] });
    fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    assert.strictEqual(tl.resolveClaudeUnix({ homedir: home, pathEnv: bin }).exe, path.join(home, '.local', 'bin', 'claude'));
    assert.throws(() => tl.resolveClaudeUnix({ homedir: '/nonexistent', pathEnv: '' }), /CLAUDE_OFFICE_CLAUDE_EXE/);
    fs.writeFileSync(path.join(home, 'notexec'), 'x', { mode: 0o644 });
    assert.throws(() => tl.resolveClaudeUnix({ override: path.join(home, 'notexec'), homedir: home }), /không phải chương trình/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
