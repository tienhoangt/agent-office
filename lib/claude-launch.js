// Which program starts claude, and the script the office runs in a new terminal window.
//
// Only an .exe is ever started. A claude.cmd (npm install) is never run through cmd.exe or
// PowerShell: cmd.exe would parse the prompt a second time (BatBadBut, CVE-2024-27980), and prompts
// can carry Jira/Chat text. Instead the shim is read to find what it starts inside the npm package:
// a native bin\claude.exe (current packages) is started directly, a cli.js (older packages) is
// started as <the office's own node.exe> cli.js.
'use strict';

const fs = require('fs');
const path = require('path');

const PACKAGE_DIR = path.join('node_modules', '@anthropic-ai', 'claude-code');
const SHIM_MAX = 64 * 1024;

const FIX_HINT = 'Cách sửa: cài bản claude.exe native (chạy "claude install"), hoặc đặt biến môi trường '
  + 'CLAUDE_OFFICE_CLAUDE_EXE trỏ tới claude.exe hay claude.cmd của bản npm, rồi khởi động lại AgentOffice.';

// An absolute path on a local drive with nothing a command line or script could read specially:
// no UNC/device prefix, no quotes, no control characters.
function plainLocalPath(f) {
  return typeof f === 'string' && path.isAbsolute(f) && !/^[\\/]{2}/.test(f) && !/['"\u0000-\u001f\u007f]/.test(f);
}

function isFile(f) {
  try { return fs.statSync(f).isFile(); } catch { return false; }
}

// What an npm claude.cmd starts: { exe, args } or null. The target must sit inside the shim folder's
// node_modules\@anthropic-ai\claude-code; anything else written in the shim is ignored.
function resolveCmdShim(shim, nodeExe) {
  if (!plainLocalPath(shim) || !/\.cmd$/i.test(shim) || !isFile(shim)) return null;
  const dir = path.dirname(shim);
  const pkg = path.join(dir, PACKAGE_DIR);
  let text = '';
  try {
    const fd = fs.openSync(shim, 'r');
    try {
      const buf = Buffer.alloc(SHIM_MAX);
      text = buf.subarray(0, fs.readSync(fd, buf, 0, SHIM_MAX, 0)).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  // npm writes the target as "%dp0%\<path>" (older shims: "%~dp0\<path>").
  const named = [...text.matchAll(/"%~?dp0%?\\([^"%\r\n]+)"/g)].map(m => m[1]);
  const candidates = [...named, path.join(PACKAGE_DIR, 'bin', 'claude.exe'), path.join(PACKAGE_DIR, 'cli.js')];
  for (const rel of candidates) {
    const full = path.resolve(dir, rel);
    if (!plainLocalPath(full) || !full.toLowerCase().startsWith(pkg.toLowerCase() + path.sep)) continue;
    if (!isFile(full)) continue;
    if (/\.exe$/i.test(full)) return { exe: full, args: [] };
    if (/\.(c|m)?js$/i.test(full)) {
      if (!plainLocalPath(nodeExe) || !/\.exe$/i.test(nodeExe) || !isFile(nodeExe)) return null;
      return { exe: nodeExe, args: [full] };
    }
  }
  return null;
}

// The program that runs claude: { exe, args } (args go before claude's own arguments).
// override: CLAUDE_OFFICE_CLAUDE_EXE (a claude.exe or an npm claude.cmd). Without it: the native
// install in ~/.local/bin, then claude.exe on PATH, then claude.cmd on PATH. Throws with a fix.
function resolveClaude({ override, homedir, pathEnv = '', nodeExe = process.execPath } = {}) {
  const dirs = String(pathEnv).split(path.delimiter).filter(Boolean).map(d => d.replace(/"/g, ''));
  const candidates = override ? [override] : [
    homedir ? path.join(homedir, '.local', 'bin', 'claude.exe') : null,
    ...dirs.map(d => path.join(d, 'claude.exe')),
    ...dirs.map(d => path.join(d, 'claude.cmd')),
  ].filter(Boolean);
  for (const f of candidates) {
    if (!plainLocalPath(f)) continue;
    if (/\.exe$/i.test(f) && isFile(f)) return { exe: f, args: [] };
    if (/\.cmd$/i.test(f)) {
      const r = resolveCmdShim(f, nodeExe);
      if (r) return r;
    }
  }
  const what = override ? `CLAUDE_OFFICE_CLAUDE_EXE (${override}) không phải claude.exe hay claude.cmd của bản npm dùng được`
    : 'Không tìm thấy claude.exe, và không giải được claude.cmd ra chương trình thật';
  throw new Error(`${what}. ${FIX_HINT}`);
}

const LAUNCH_MARKER = /^[a-f0-9]{16,64}$/;
const WINDOW_TITLE = 'Claude Office';

// The PowerShell script run in the new window. The prompt is not in it: the script reads it from
// promptFile, deletes the file, and escapes quotes itself (PowerShell 5.1 does not escape quotes in
// arguments it passes to a program; Windows argument rules: \" and doubled backslashes before a
// quote). "--" keeps a prompt starting with "-" from being read as an option.
function launchScript({ dir, exe, args = [], resume, promptFile, marker }) {
  const q = s => `'${String(s).replace(/'/g, "''")}'`;
  const lines = [
    typeof marker === 'string' && LAUNCH_MARKER.test(marker)
      ? `$env:CLAUDE_OFFICE_MARKER = ${q(marker)}`
      : 'Remove-Item Env:\\CLAUDE_OFFICE_MARKER -ErrorAction SilentlyContinue',
    `Set-Location -LiteralPath ${q(dir)}`,
  ];
  const argv = args.map(q);
  if (resume) argv.push('--resume', q(resume));
  if (promptFile) {
    lines.push(
      `$promptFile = ${q(promptFile)}`,
      '$prompt = Get-Content -LiteralPath $promptFile -Raw -Encoding UTF8 -ErrorAction Stop',
      'Remove-Item -LiteralPath $promptFile -Force -ErrorAction SilentlyContinue',
      '$prompt = $prompt -replace \'(\\\\*)"\', \'$1$1\\"\'',
      'if ($prompt -match \'\\s\') { $prompt = $prompt -replace \'(\\\\+)$\', \'$1$1\' }',
    );
    argv.push('--', '$prompt');
  }
  lines.push(`& ${q(exe)} ${argv.join(' ')}`.trimEnd());
  return lines.join('\n');
}

// The cmd.exe argument that opens the window: only the fixed title and the base64 script.
// cmd.exe's line is capped at 8191 characters, which the script stays well under.
function launchCommand(script, hasWt) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const ps = `powershell.exe -NoExit -NoProfile -EncodedCommand ${encoded}`;
  // Always "start": it shows the window even when the server runs hidden.
  const target = hasWt ? `"" wt.exe -w new --title "${WINDOW_TITLE}" ${ps}` : `"${WINDOW_TITLE}" ${ps}`;
  return `"start ${target}"`;
}

module.exports = { resolveClaude, resolveCmdShim, launchScript, launchCommand, plainLocalPath, LAUNCH_MARKER, WINDOW_TITLE, FIX_HINT };
