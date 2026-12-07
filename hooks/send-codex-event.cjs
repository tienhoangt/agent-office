// OpenAI Codex CLI lifecycle hook (~/.codex/hooks.json): forwards Codex hook JSON (stdin)
// to AgentOffice over the signed hook channel (X-Office-Provider: codex).
// Strictly observational: always prints "{}" and exits 0 (never blocks with exit 2 or decision).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const auth = require('../lib/hook-auth');
const machines = require('../lib/machines');

const TOKEN_FILE = path.join(os.homedir(), '.claude', '.office-hook-token');
const MACHINE_KEY_FILE = path.join(os.homedir(), '.claude', '.office-machine-key');
const TIMEOUT_MS = 2500;
const STDIN_MAX = 8 * 1024 * 1024;
const RESPONSE_MAX = 64 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const T0 = Math.round(performance.timeOrigin);

const ALLOWED_EVENTS = new Set([
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd',
]);

let exited = false;
function quit(code = 0) {
  if (exited) return;
  exited = true;
  if (require.main === module) process.stdout.write('{}\n', () => process.exit(code));
}

if (require.main === module) setTimeout(() => quit(0), 3500).unref();

const str = (v, max = 4096) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);

function normalizeCodexToolInput(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  const filePath = str(input.file_path || input.path, 1024);
  if (filePath) out.file_path = filePath;
  const command = str(input.command || input.cmd, 4096);
  if (command) out.command = command;
  const query = str(input.query, 1024);
  if (query) out.query = query;
  const pattern = str(input.pattern, 1024);
  if (pattern) out.pattern = pattern;
  const desc = str(input.description, 512);
  if (desc) out.description = desc;
  return out;
}

function translateCodexPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ev = str(raw.hook_event_name || raw.event, 64);
  const sid = str(raw.session_id || raw.thread_id, 128);
  if (!ev || !ALLOWED_EVENTS.has(ev) || !sid || !/^[\w.-]{1,128}$/.test(sid)) return null;

  const cwd = str(raw.cwd, 1024);
  const model = str(raw.model, 60);
  const agentId = str(raw.agent_id, 128);
  const agentType = str(raw.agent_type, 128);
  const failed = ev === 'PostToolUse' && Boolean(raw.error);
  const out = {
    hook_event_name: failed ? 'PostToolUseFailure' : ev,
    session_id: sid,
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    ...(agentId && /^[\w.-]{1,128}$/.test(agentId) ? { agent_id: agentId } : {}),
    ...(agentType ? { agent_type: agentType } : {}),
  };

  if (ev === 'UserPromptSubmit') {
    const prompt = str(raw.prompt, 500);
    if (prompt) out.prompt = prompt;
  } else if (ev === 'PreToolUse' || ev === 'PostToolUse') {
    out.tool_name = str(raw.tool_name, 128) || 'unknown';
    const toolUseId = str(raw.tool_use_id, 128);
    if (toolUseId) out.tool_use_id = toolUseId;
    out.tool_input = normalizeCodexToolInput(raw.tool_input);
  }
  return out;
}

function targetKind(target, remote, interfaces) {
  if (!target || target.protocol !== 'http:') return null;
  if (LOOPBACK.has(target.hostname)) return 'loopback';
  if (!remote || !machines.isTailnetIp(target.hostname)) return null;
  return machines.hasTailnetInterface(interfaces()) ? 'tailnet' : null;
}

function readMachineKey() {
  try { return machines.parseKeyFile(fs.readFileSync(MACHINE_KEY_FILE, 'utf8')); } catch { return null; }
}

function main() {
  let target;
  let token = '';
  const machine = readMachineKey();
  try {
    target = new URL(process.env.CLAUDE_OFFICE_URL || 'http://127.0.0.1:4317/event');
    token = machine ? machine.key : fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch { return quit(0); }
  const remote = !!machine;
  if (!/^[a-f0-9]{64}$/.test(token) || !targetKind(target, remote, os.networkInterfaces)) return quit(0);

  const chunks = [];
  let size = 0;
  let overflow = false;
  process.stdin.on('data', c => {
    if (overflow) return;
    size += c.length;
    if (size > STDIN_MAX) { overflow = true; chunks.length = 0; return; }
    chunks.push(c);
  });
  process.stdin.on('error', () => quit(0));
  process.stdin.on('end', () => {
    if (overflow) return quit(0);
    let raw;
    try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return quit(0); }
    const payload = translateCodexPayload(raw);
    if (!payload) return quit(0);

    const body = JSON.stringify(payload);
    const { nonce, headers: sigHeaders } = auth.signedHeaders(token, body);
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname.replace(/\/+$/, '') || '/event',
      method: 'POST',
      timeout: TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'X-Office-Provider': 'codex',
        'X-Office-Hook-T0': String(T0),
        ...(remote ? { 'X-Office-Machine': machine.machine } : {}),
        ...sigHeaders,
      },
    }, res => {
      const parts = [];
      let got = 0;
      res.on('data', c => { got += c.length; if (got <= RESPONSE_MAX) parts.push(c); });
      res.on('error', () => quit(0));
      res.on('end', () => {
        if (res.statusCode === 200 && got <= RESPONSE_MAX) {
          auth.replyValid(token, nonce, Buffer.concat(parts), res.headers['x-office-reply-auth']);
        }
        quit(0);
      });
    });
    req.on('timeout', () => { req.destroy(); quit(0); });
    req.on('error', () => quit(0));
    req.end(body);
  });
}

if (require.main === module) main();

module.exports = { translateCodexPayload, normalizeCodexToolInput, targetKind };
