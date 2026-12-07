// Antigravity (agy) lifecycle hook: translates Antigravity's camelCase hooks.json payload (stdin)
// into an AgentOffice event and forwards it over the signed hook channel (X-Office-Provider: agy).
//
// Security invariants (aligned with hooks/send-event.cjs):
// - Requests are HMAC-SHA256 signed with the hook token (or machine key for remote machines).
// - Only loopback or a verified Tailscale target is ever contacted.
// - Strictly observational: always prints "{}" and exits 0, never emits decision "allow" or "deny"
//   on PreToolUse so it can never auto-approve or block any tool execution.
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

let exited = false;
function quit(code = 0) {
  if (exited) return;
  exited = true;
  if (require.main === module) {
    process.stdout.write('{}\n', () => process.exit(code));
  }
}

if (require.main === module) setTimeout(() => quit(0), 3500).unref();

const str = (v, max = 4096) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);

// Maps Antigravity PascalCase/camelCase tool arguments onto the snake_case keys server.js reads.
function normalizeAgyToolArgs(toolName, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const out = {};
  const filePath = str(args.Path || args.path || args.file_path || args.TargetFile || args.AbsolutePath, 1024);
  if (filePath) out.file_path = filePath;
  const command = str(args.CommandLine || args.command, 4096);
  if (command) out.command = command;
  const query = str(args.query || args.Query, 1024);
  if (query) out.query = query;
  const pattern = str(args.pattern || args.Pattern, 1024);
  if (pattern) out.pattern = pattern;
  const desc = str(args.Description || args.description || args.toolSummary, 512);
  if (desc) out.description = desc;

  if (toolName === 'invoke_subagent') {
    const subType = str(args.TypeName || args.typeName, 64);
    const role = str(args.Role || args.role, 128);
    const model = str(args.Model || args.model, 60);
    if (subType) out.subagent_type = subType;
    if (role) out.description = role;
    if (model && model !== 'inherit') out.model = model;
    // Antigravity invoke_subagent always launches subagents asynchronously in the background.
    out.run_in_background = true;
  }
  return out;
}

// Translates one Antigravity hooks.json stdin object into an AgentOffice event object, or null.
function translateAgyPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ev = str(raw.hookEventName, 64);
  const convId = str(raw.conversationId, 128);
  if (!ev || !convId || !/^[\w.-]{1,128}$/.test(convId)) return null;

  const cwd = str(raw.cwd, 1024)
    || (Array.isArray(raw.workspacePaths) ? str(raw.workspacePaths[0], 1024) : undefined);
  const model = str(raw.modelName, 60);
  const base = {
    session_id: convId,
    ...(cwd ? { cwd } : {}),
    ...(model && model !== 'auto' ? { model } : {}),
  };

  if (ev === 'SessionStart') return { ...base, hook_event_name: 'SessionStart' };

  if (ev === 'PreInvocation') {
    const firstTurn = raw.invocationNum === undefined || raw.invocationNum <= 1;
    if (firstTurn) {
      const prompt = str(raw.lastUserInput, 500);
      return { ...base, hook_event_name: 'UserPromptSubmit', ...(prompt ? { prompt } : {}) };
    }
    return { ...base, hook_event_name: 'PreInvocation' };
  }

  if (ev === 'PostInvocation') return { ...base, hook_event_name: 'PostInvocation' };

  if (ev === 'PreToolUse' || ev === 'PostToolUse') {
    const tc = raw.toolCall && typeof raw.toolCall === 'object' ? raw.toolCall : {};
    const toolName = str(tc.name, 128) || 'unknown';
    const toolUseId = str(tc.id, 128);
    const failed = ev === 'PostToolUse' && typeof raw.error === 'string' && raw.error.length > 0;
    return {
      ...base,
      hook_event_name: failed ? 'PostToolUseFailure' : ev,
      tool_name: toolName,
      ...(toolUseId ? { tool_use_id: toolUseId } : {}),
      tool_input: normalizeAgyToolArgs(toolName, tc.args),
    };
  }

  if (ev === 'Stop') {
    return {
      ...base,
      hook_event_name: 'Stop',
      is_interrupt: raw.terminationReason === 'USER_CANCELED',
    };
  }

  return null;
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
    const payload = translateAgyPayload(raw);
    if (!payload) return quit(0);

    const body = JSON.stringify(payload);
    const { nonce, headers: sigHeaders } = auth.signedHeaders(token, body);
    const reqHeaders = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'X-Office-Provider': 'agy',
      'X-Office-Hook-T0': String(T0),
      ...(remote ? { 'X-Office-Machine': machine.machine } : {}),
      ...sigHeaders,
    };

    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname.replace(/\/+$/, '') || '/event',
      method: 'POST',
      timeout: TIMEOUT_MS,
      headers: reqHeaders,
    }, res => {
      const parts = [];
      let got = 0;
      res.on('data', c => { got += c.length; if (got <= RESPONSE_MAX) parts.push(c); });
      res.on('error', () => quit(0));
      res.on('end', () => {
        // Verify reply signature if 200 (defense-in-depth); observational hook always outputs {}.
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

module.exports = { translateAgyPayload, normalizeAgyToolArgs, targetKind };
