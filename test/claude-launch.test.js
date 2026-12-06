'use strict';
// Which program starts claude (an npm claude.cmd is resolved, never run) and the terminal launch
// script: a prompt full of cmd.exe and PowerShell metacharacters reaches claude's argv unchanged,
// and the cmd.exe line holds only the fixed title and base64.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const launch = require('../lib/claude-launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-launch-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// The shim npm writes today (read from a real install of @anthropic-ai/claude-code 2.1.337) and the
// older one that started cli.js with node.
const SHIM_EXE = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n'
  + '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n';
const SHIM_JS = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n'
  + 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n'
  + 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';

// A fake npm prefix folder: claude.cmd plus the files of the package.
function npmTree(name, shim, files) {
  const dir = path.join(tmp, name);
  const pkg = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'claude.cmd'), shim);
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(pkg, rel), text);
  return { dir, pkg, cmd: path.join(dir, 'claude.cmd') };
}

test('a current npm claude.cmd resolves to the package\'s own claude.exe', () => {
  const t = npmTree('exe', SHIM_EXE, { 'bin/claude.exe': 'MZ' });
  assert.deepStrictEqual(launch.resolveCmdShim(t.cmd, process.execPath), { exe: path.join(t.pkg, 'bin', 'claude.exe'), args: [] });
  assert.deepStrictEqual(launch.resolveClaude({ override: '', homedir: path.join(tmp, 'nohome'), pathEnv: t.dir }),
    { exe: path.join(t.pkg, 'bin', 'claude.exe'), args: [] }, 'found on PATH');
});

// The office's node must be a node.exe for this: Windows only (macOS/Linux use lib/terminal-launch.js).
test('an older npm claude.cmd resolves to node.exe + cli.js', { skip: process.platform !== 'win32' }, () => {
  const t = npmTree('js', SHIM_JS, { 'cli.js': '' });
  assert.deepStrictEqual(launch.resolveClaude({ override: t.cmd, nodeExe: process.execPath }),
    { exe: process.execPath, args: [path.join(t.pkg, 'cli.js')] });
});

test('a shim pointing outside the package, or with nothing to start, does not resolve; the error says how to fix it', () => {
  const evil = npmTree('evil', SHIM_EXE.replace('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', '..\\evil.exe'), {});
  fs.writeFileSync(path.join(tmp, 'evil.exe'), 'MZ');
  assert.strictEqual(launch.resolveCmdShim(evil.cmd, process.execPath), null);
  const empty = npmTree('empty', SHIM_EXE, {});
  assert.strictEqual(launch.resolveCmdShim(empty.cmd, process.execPath), null);
  assert.throws(() => launch.resolveClaude({ override: empty.cmd }), e => /Cách sửa/.test(e.message) && /CLAUDE_OFFICE_CLAUDE_EXE/.test(e.message) && /claude install/.test(e.message));
  assert.throws(() => launch.resolveClaude({ override: '', homedir: path.join(tmp, 'nohome'), pathEnv: path.join(tmp, 'nothing') }), /Không tìm thấy claude\.exe.*Cách sửa/);
  assert.strictEqual(launch.resolveCmdShim('\\\\server\\share\\claude.cmd', process.execPath), null, 'no UNC path');
  const quoted = path.join(tmp, 'a"b', 'claude.cmd');
  assert.strictEqual(launch.resolveCmdShim(quoted, process.execPath), null, 'no quotes in the path');
  assert.throws(() => launch.resolveClaude({ override: path.join(tmp, 'x.bat') }), /Cách sửa/, 'a .bat is never used');
});

const PROMPT = 'a "b" %PATH% & echo pwned | x < y > z ^ ! !USERNAME! $env:USERNAME `whoami` \'q\' \\"tail\\ '
  + 'dòng hai\nC:\\path with space\\ "%&|<>^!';

function runScript(script) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 60000 },
      (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout)));
  });
}

test('the prompt reaches node + cli.js argv unchanged, read from the prompt file', { skip: process.platform !== 'win32' }, async () => {
  const out = path.join(tmp, 'argv.json');
  const t = npmTree('argv', SHIM_JS, {
    'cli.js': `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));`,
  });
  const program = launch.resolveClaude({ override: t.cmd, nodeExe: process.execPath });
  const promptFile = path.join(tmp, 'prompt.txt');
  fs.writeFileSync(promptFile, PROMPT, 'utf8');
  const script = launch.launchScript({ dir: tmp, exe: program.exe, args: program.args, resume: '0f0e0d0c-0b0a-4908-8706-050403020100', promptFile });
  await runScript(script);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(out, 'utf8')), ['--resume', '0f0e0d0c-0b0a-4908-8706-050403020100', '--', PROMPT]);
  assert.ok(!fs.existsSync(promptFile), 'the prompt file is deleted once read');

  // The cmd.exe line opening the window: fixed title and base64 only, nothing of the prompt or cli.js.
  for (const hasWt of [true, false]) {
    const line = launch.launchCommand(script, hasWt);
    assert.match(line, /^"start (?:"" wt\.exe -w new --title "Claude Office" |"Claude Office" )powershell\.exe -NoExit -NoProfile -EncodedCommand [A-Za-z0-9+/=]+"$/);
    for (const part of ['%', '&', '|', '<', '>', '^', '!', 'cli.js', 'node_modules']) {
      assert.ok(!line.replace(/^"start (?:"" wt\.exe -w new --title "Claude Office" |"Claude Office" )/, '').includes(part), part);
    }
  }
});

test('no prompt: no prompt file lines; a launch marker is set only when it is hex', () => {
  const s = launch.launchScript({ dir: 'C:\\x', exe: 'C:\\c\\claude.exe', marker: 'abcdef0123456789' });
  assert.match(s, /\$env:CLAUDE_OFFICE_MARKER = 'abcdef0123456789'/);
  assert.ok(!s.includes('$prompt'));
  assert.match(s, /& 'C:\\c\\claude\.exe'$/);
  const bad = launch.launchScript({ dir: 'C:\\x', exe: 'C:\\c\\claude.exe', marker: "x'; calc" });
  assert.match(bad, /Remove-Item Env:\\CLAUDE_OFFICE_MARKER/);
});
