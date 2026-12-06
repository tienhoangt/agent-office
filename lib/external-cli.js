// Recognises non-interactive calls of the gemini / agy CLIs inside a Bash or PowerShell command
// that Claude runs, so the office can show them as a robot character. Pure functions, no I/O.
//
// A command is split into simple commands (segments) on ; & | && || and newlines outside quotes
// and here-strings. In each segment, prefixes are stripped (env assignments, $x =, (, &, ., env,
// time, timeout N, call), wrappers are unwrapped (npx @google/gemini-cli, node gemini.js,
// Start-Process, cmd /c, pwsh -Command, bash -c; nested shells at most 2 levels), and the command
// word must then be gemini or agy itself: a mention anywhere else (git commit -m "gemini") is not a
// call. The call counts when it is non-interactive: a prompt flag, a positional prompt, or stdin from
// a pipe or a redirect. Interactive flags, info flags and subcommands are not calls.
'use strict';

const GEMINI_COMMAND_MAX = 100000;
const MAX_NESTING = 2;
const CLI_NAME = /^(agy|gemini)(?:\.exe|\.cmd|\.ps1|\.js)?$/i;

// Flags of gemini and agy (agy 1.5.16 `agy --help`) that take a value.
const VALUE_FLAGS = new Set(['-m', '--model', '-o', '--output-format', '--approval-mode', '-e', '--extensions',
  '--include-directories', '--allowed-tools', '--allowed-mcp-server-names', '-r', '--resume', '--conversation',
  '--add-dir', '--agent', '--effort', '--input-format', '--json-schema', '--log-file', '--mode', '--print-timeout',
  '--project', '--settings', '--proxy', '--telemetry-target', '--telemetry-otlp-endpoint']);
const PROMPT_FLAGS = new Set(['-p', '--prompt', '--print']);
const INTERACTIVE_FLAGS = new Set(['-i', '--prompt-interactive']);
const INFO_FLAGS = new Set(['-v', '--version', '-h', '--help']);
const SUBCOMMANDS = new Set(['mcp', 'extensions', 'extension', 'acp', 'agent', 'agents', 'changelog', 'help',
  'install', 'mic-serve', 'models', 'update', 'login', 'logout']);

const isHereString = (text, i) => text[i] === '@' && (text[i + 1] === "'" || text[i + 1] === '"')
  && /^\r?\n/.test(text.slice(i + 2, i + 4));

// Index just past the quoted text or here-string starting at i (or i + 1 when there is none).
function skipQuoted(text, i) {
  if (isHereString(text, i)) {
    const end = text.indexOf(`\n${text[i + 1]}@`, i + 2);
    return end < 0 ? text.length : end + 3;
  }
  if (text[i] === "'") {
    const end = text.indexOf("'", i + 1);
    return end < 0 ? text.length : end + 1;
  }
  if (text[i] === '"') {
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += (text[j] === '\\' || text[j] === '`') ? 2 : 1;
    return j + 1;
  }
  return i + 1;
}

// [{ text, op }]: the simple commands of a shell command and the separator before each
// ('' for the first). Line continuations (bash "\", PowerShell "`") are joined first.
function segmentsWithOps(command) {
  const text = command.replace(/(?:\\|`)\r?\n/g, ' ');
  const out = [];
  let start = 0;
  let op = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || isHereString(text, i)) { i = skipQuoted(text, i); continue; }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r') {
      // "& cmd" at the start of a segment is PowerShell's call operator, not a separator.
      if (ch === '&' && !text.slice(start, i).trim() && text[i + 1] !== '&') { i++; continue; }
      out.push({ text: text.slice(start, i), op });
      const double = (ch === '&' || ch === '|') && text[i + 1] === ch;
      op = double ? ch + ch : ch;
      i += double ? 2 : 1;
      start = i;
      continue;
    }
    i++;
  }
  out.push({ text: text.slice(start), op });
  return out.filter(s => s.text.trim());
}

const commandSegments = command => segmentsWithOps(command).map(s => s.text);

// Words of one simple command; quotes and here-strings stay inside their word.
function tokens(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (i >= text.length) break;
    const start = i;
    if (isHereString(text, i)) { i = skipQuoted(text, i); out.push(text.slice(start, i)); continue; }
    while (i < text.length && !/\s/.test(text[i])) i = (text[i] === '"' || text[i] === "'") ? skipQuoted(text, i) : i + 1;
    out.push(text.slice(start, i));
  }
  return out;
}

// The value of a quoted word: here-string body, "..." with \ escapes, '...' with '' escapes.
function unquote(word) {
  const v = String(word);
  if (/^@['"]\r?\n/.test(v)) return v.replace(/^@['"]\r?\n/, '').replace(/\r?\n['"]@$/, '');
  if (/^".*"$/s.test(v)) return v.slice(1, -1).replace(/\\(.)/g, '$1');
  if (/^'.*'$/s.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

// Surrounding quotes only (a Windows path keeps its backslashes).
const stripQuotes = w => (/^(["']).*\1$/s.test(w) ? w.slice(1, -1) : w);
const baseName = w => stripQuotes(w).split(/[\\/]/).pop().toLowerCase();
const isQuoted = w => /^["'@]/.test(w);

// Value of the first of `flags` in a segment's text (kept for callers that read one flag).
function cliArg(text, flags) {
  const m = text.match(new RegExp(`(?:^|\\s)(?:${flags})(?:\\s+|=)(@'\\r?\\n[\\s\\S]*?\\r?\\n'@|@"\\r?\\n[\\s\\S]*?\\r?\\n"@|"(?:[^"\\\\]|\\\\.)*"|'(?:[^']|'')*'|\\S+)`));
  return m ? unquote(m[1]) : null;
}

// Drops shell prefixes that come before the real command word. Returns the remaining words.
function stripPrefixes(words) {
  let t = words.slice();
  for (let guard = 0; guard < 20 && t.length; guard++) {
    const w = t[0];
    const lower = stripQuotes(w).toLowerCase();
    if (/^\(+/.test(w)) { t[0] = w.replace(/^\(+/, ''); if (!t[0]) t.shift(); continue; }
    if (w === '&' || w === '.') { t.shift(); continue; }
    if (/^\$[\w:]+$/.test(w) && (t[1] === '=' || t[1] === '+=')) { t = t.slice(2); continue; }
    if (/^\$[\w:]+\+?=$/.test(w)) { t.shift(); continue; }
    if (/^[A-Za-z_]\w*=/.test(w)) { t.shift(); continue; } // VAR=value
    if (lower === 'env' || lower === 'time' || lower === 'call') { t.shift(); continue; }
    if (lower === 'timeout' && /^\d+(?:\.\d+)?[smhd]?$/.test(t[1] || '')) { t = t.slice(2); continue; }
    break;
  }
  return t;
}

// Words after `flag` (a shell's -c / -Command) as one inner command.
function innerCommand(args, flagPattern) {
  const at = args.findIndex(a => flagPattern.test(a));
  if (at < 0 || at + 1 >= args.length) return null;
  const rest = args.slice(at + 1);
  return rest.length === 1 ? unquote(rest[0]) : rest.join(' ');
}

const START_PROCESS_PARAMS = /^-(?:Wait|NoNewWindow|PassThru|WindowStyle|WorkingDirectory|RedirectStandard\w+|Verb|UseNewEnvironment|LoadUserProfile|Credential)$/i;

// Start-Process [-FilePath] gemini -ArgumentList '-p','x'  or  -ArgumentList "-p x"
function startProcess(args) {
  let file = null;
  let list = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^-FilePath$/i.test(a)) { file = args[++i]; continue; }
    if (/^-(?:ArgumentList|Args)$/i.test(a)) {
      const value = [];
      while (i + 1 < args.length && !START_PROCESS_PARAMS.test(args[i + 1])) value.push(args[++i]);
      if (value.length === 1 && isQuoted(value[0]) && !/^'[^']*'\s*,/.test(value[0])) list = tokens(unquote(value[0]));
      else list = value.join(' ').split(',').map(s => s.trim()).filter(Boolean).map(s => (/^-/.test(unquote(s)) ? unquote(s) : s));
      continue;
    }
    if (START_PROCESS_PARAMS.test(a)) continue;
    if (!file && !a.startsWith('-')) file = a;
  }
  return file ? { file, args: list } : null;
}

// { kind, args } when the command word (after prefixes and wrappers) is gemini or agy, or
// { inner } for a nested shell command, or null.
function commandOf(words) {
  const t = stripPrefixes(words);
  if (!t.length) return null;
  const base = baseName(t[0]);
  const args = t.slice(1);
  const cli = base.match(CLI_NAME);
  if (cli) return { kind: cli[1].toLowerCase(), args };
  if (base === 'npx' || base === 'npx.cmd') {
    const at = args.findIndex(a => /^@google\/gemini-cli(?:@[\w.-]+)?$/.test(stripQuotes(a)));
    return at >= 0 ? { kind: 'gemini', args: args.slice(at + 1) } : null;
  }
  if (base === 'node' || base === 'node.exe') {
    return args.length && /^gemini(?:\.js)?$/.test(baseName(args[0])) ? { kind: 'gemini', args: args.slice(1) } : null;
  }
  if (base === 'start-process' || base === 'saps') {
    const sp = startProcess(args);
    const m = sp && baseName(sp.file).match(CLI_NAME);
    return m ? { kind: m[1].toLowerCase(), args: sp.args } : null;
  }
  if ((base === 'cmd' || base === 'cmd.exe') && /^\/[ck]$/i.test(args[0] || '')) {
    const rest = args.slice(1);
    return { inner: rest.length === 1 ? unquote(rest[0]) : rest.join(' ') };
  }
  if (/^(?:pwsh|powershell)(?:\.exe)?$/.test(base)) {
    const inner = innerCommand(args, /^-(?:c|Command)$/i);
    return inner ? { inner } : null;
  }
  if (/^(?:bash|sh)(?:\.exe)?$/.test(base)) {
    const inner = innerCommand(args, /^-c$/);
    return inner ? { inner } : null;
  }
  return null;
}

// Reads the CLI's arguments. { call } when it runs non-interactively, else { reason }.
function readArgs(kind, args, stdin) {
  let prompt = null;
  let promptFlag = false;
  let positional = null;
  let model = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '<' || /^0?<[^<]/.test(a)) { stdin = true; if (a === '<' || a === '0<') i++; continue; }
    if (/^\d?>>?/.test(a)) { if (/^\d?>>?$/.test(a)) i++; continue; } // output redirect and its target
    if (a.startsWith('-') && a.length > 1 && !isQuoted(a)) {
      const eq = a.indexOf('=');
      const name = (eq > 0 ? a.slice(0, eq) : a).toLowerCase();
      const inline = eq > 0 ? unquote(a.slice(eq + 1)) : null;
      if (INTERACTIVE_FLAGS.has(name)) return { reason: 'interactive' };
      if (INFO_FLAGS.has(name)) return { reason: 'info' };
      if (PROMPT_FLAGS.has(name)) {
        promptFlag = true;
        if (inline !== null) prompt = inline;
        else if (i + 1 < args.length && !/^-./.test(args[i + 1])) prompt = unquote(args[++i]);
        continue;
      }
      if (VALUE_FLAGS.has(name)) {
        const value = inline !== null ? inline : (i + 1 < args.length ? unquote(args[++i]) : null);
        if (name === '-m' || name === '--model') model = value;
        continue;
      }
      continue; // a switch
    }
    if (positional === null) {
      if (i === 0 && SUBCOMMANDS.has(stripQuotes(a).toLowerCase())) return { reason: 'subcommand' };
      positional = unquote(a);
    }
  }
  if (!promptFlag && positional === null && !stdin) return { reason: args.length ? 'no-prompt' : 'bare' };
  return { call: { kind, model, prompt: prompt !== null ? prompt : positional } };
}

// { kind, model, prompt, nearMiss } for one segment, or null when it does not run gemini/agy.
function analyze(text, piped, depth) {
  // A subshell or grouping "( ... )": the closing parenthesis is not part of the last argument.
  const body = /(?:^|\s)\(/.test(text) ? text.replace(/\)+\s*$/, '') : text;
  const cmd = commandOf(tokens(body));
  if (!cmd) return null;
  if (cmd.inner !== undefined) return depth < MAX_NESTING ? analyzeCommand(cmd.inner, depth + 1) : null;
  const r = readArgs(cmd.kind, cmd.args, piped);
  return r.call ? { call: r.call } : { kind: cmd.kind, reason: r.reason, text };
}

function analyzeCommand(command, depth = 0) {
  let miss = null;
  for (const seg of segmentsWithOps(command)) {
    const r = analyze(seg.text, seg.op === '|', depth);
    if (!r) continue;
    if (r.call) return r;
    if (!miss && r.reason === 'no-prompt') miss = r;
  }
  return miss;
}

// { kind: 'gemini' | 'agy', model, prompt } for a command that runs one of the CLIs non-interactively.
function geminiCall(command) {
  if (typeof command !== 'string' || !/agy|gemini/i.test(command)) return null;
  const r = analyzeCommand(command.slice(0, GEMINI_COMMAND_MAX));
  return r && r.call ? r.call : null;
}

// Shape of a word, with no value in it: flags keep their name, everything else becomes a type.
function wordShape(w, isCommand) {
  if (/^[A-Za-z_]\w*=/.test(w)) return 'ENV=';
  if (/^\$[\w:]+/.test(w)) return 'VAR';
  if (isQuoted(w)) return 'STR';
  if (/^-./.test(w)) {
    const name = w.split('=')[0].replace(/[^\w-]/g, '').slice(0, 30);
    return w.includes('=') ? `${name}=` : name;
  }
  if (isCommand) return `CMD:${baseName(w).replace(/[^\w.-]/g, '').slice(0, 30)}`;
  if (/^[=(&.|<>]+$/.test(w)) return w;
  return 'WORD';
}

function commandShape(text) {
  const words = tokens(text).slice(0, 40);
  const stripped = stripPrefixes(words);
  const at = words.length - stripped.length; // index of the command word
  return words.map((w, i) => wordShape(w, i === at)).join(' ');
}

// Shape of a gemini/agy call that has arguments yet was not recognised as non-interactive (a form
// the parser may be missing), or null. Never contains argument values.
function nearMissShape(command) {
  if (typeof command !== 'string' || !/agy|gemini/i.test(command)) return null;
  const r = analyzeCommand(command.slice(0, GEMINI_COMMAND_MAX));
  return r && !r.call ? commandShape(r.text) : null;
}

module.exports = { geminiCall, nearMissShape, commandShape, commandSegments, cliArg, GEMINI_COMMAND_MAX };
