// Claude Code hook: forwards the hook JSON (stdin) to the Claude Office server.
//
// Requests are signed with the hook token (lib/hook-auth.js); the token itself never leaves this
// process. The hook prints something for Claude Code only when the answer carries a valid reply
// signature for this request's nonce (so it really comes from the office), and then only one of
// three shapes, chosen by the event name read from this hook's own stdin (outputFor):
// - a soft stop asked from the page: {continue: false, stopReason};
// - Stop: {decision: "block", reason} with messages from the page;
// - PostToolUse / PostToolUseFailure: hookSpecificOutput.additionalContext with messages from the page.
// After the output is flushed, the hook acknowledges the messages it printed (POST /event/ack).
// SessionStart: once the server proved itself with a signed answer that asks for it, the hook sends
// the session's inbox address (CLAUDE_CODE_MESSAGING_SOCKET/TOKEN) in a second signed request.
// Gives up quickly and silently when the server is down or the token file is missing, so Claude is
// never blocked; a server refusing the signed request (an older server) is reported on stderr.
// Another machine (lib/machines.js): with ~/.claude/.office-machine-key the hook signs with that
// machine's key and sends X-Office-Machine. It then reaches the office only through a tunnel: an SSH
// forward (the target stays loopback) or Tailscale (a 100.64.0.0/10 target, used only while this
// machine has a Tailscale interface, never a plain LAN address or a host name). Nothing that only
// makes sense on the office's own machine is sent then: no pid, no launch marker, no inbox socket.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const auth = require('../lib/hook-auth');
const machines = require('../lib/machines');
const platformProcess = require('../lib/platform-process');

const TOKEN_FILE = path.join(os.homedir(), '.claude', '.office-hook-token'); // written by server.js
const MACHINE_KEY_FILE = path.join(os.homedir(), '.claude', '.office-machine-key'); // from the office's machines page
const TIMEOUT_MS = 3000;
const ACK_TIMEOUT_MS = 500;
const SEND_MAX = 900 * 1024;          // the server takes up to 1 MB
const STDIN_MAX = 64 * 1024 * 1024;   // larger payloads are not forwarded at all
const RESPONSE_MAX = 64 * 1024;
const KEEP = 4096;                    // head and tail kept of a long text field in a trimmed payload
const TEXT_MAX = 4200;                // messages from the page: one message of 4000 plus its header
const MARKER = /^[a-f0-9]{16,64}$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const OLD_SERVER = 'AgentOffice: server đang chạy bản cũ, hãy khởi động lại server';
const MACHINE_REFUSED = 'AgentOffice: office từ chối máy này (file khóa máy sai, đã bị thu hồi, hoặc đồng hồ máy lệch quá 30 giây)';

// When this hook process started (epoch ms): the server measures the round trip from it and orders
// the events of a session by it (async hooks can arrive late).
const T0 = Math.round(performance.timeOrigin);
const PID_WALK_MS = 2500;

const quit = (code = 0) => process.exit(code);
// Hard stop safety net (only when run as the hook: tests require this file for its helpers).
if (require.main === module) setTimeout(quit, 4000).unref();

// Only one of three shapes ever reaches Claude Code; everything else in the answer is dropped.
// event: the hook_event_name of this hook's own stdin payload, never a name the server sent.
function outputFor(event, hook) {
  if (!hook || typeof hook !== 'object') return null;
  if (hook.continue === false) {
    const reason = typeof hook.stopReason === 'string' && hook.stopReason ? hook.stopReason.slice(0, 200) : 'Dừng từ AgentOffice';
    return { continue: false, stopReason: reason };
  }
  const text = v => typeof v === 'string' && v && v.length <= TEXT_MAX;
  if (event === 'Stop' && hook.decision === 'block' && text(hook.reason)) return { decision: 'block', reason: hook.reason };
  if ((event === 'PostToolUse' || event === 'PostToolUseFailure') && hook.hookSpecificOutput
    && text(hook.hookSpecificOutput.additionalContext)) {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: hook.hookSpecificOutput.additionalContext } };
  }
  return null;
}

// A payload over SEND_MAX (a big Read / Write / Bash output) is trimmed instead of being refused by
// the server, so the event (and a pending soft stop) still gets through: the metadata stays and long
// text fields keep their head and tail (a background call's output-file line is near the start).
function fit(input) {
  if (Buffer.byteLength(input) <= SEND_MAX) return input;
  let p;
  try { p = JSON.parse(input); } catch { return null; }
  if (!p || typeof p !== 'object') return null;
  const trim = (v, depth = 0) => {
    if (typeof v === 'string') return v.length > 2 * KEEP ? `${v.slice(0, KEEP)}\n…\n${v.slice(-KEEP)}` : v;
    if (depth > 6 || !v || typeof v !== 'object') return typeof v === 'object' && v ? null : v;
    if (Array.isArray(v)) return v.slice(0, 50).map(x => trim(x, depth + 1));
    return Object.fromEntries(Object.entries(v).slice(0, 100).map(([k, x]) => [k, trim(x, depth + 1)]));
  };
  if ('tool_response' in p) p.tool_response = trim(p.tool_response);
  if ('tool_input' in p) p.tool_input = trim(p.tool_input);
  let out = JSON.stringify(p);
  if (Buffer.byteLength(out) <= SEND_MAX) return out;
  // Still too big: keep only what the office reads from the tool input.
  delete p.tool_response;
  const input0 = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
  p.tool_input = {};
  for (const k of ['command', 'description', 'subagent_type', 'name', 'model', 'file_path', 'run_in_background']) {
    const v = input0[k];
    if (typeof v === 'string') p.tool_input[k] = v.slice(0, KEEP);
    else if (typeof v === 'boolean') p.tool_input[k] = v;
  }
  out = JSON.stringify(p);
  return Buffer.byteLength(out) <= SEND_MAX ? out : null;
}

// Event name and session id of the payload: Claude Code writes them near the start; a payload
// that does not is parsed whole.
function payloadIds(body) {
  const head = body.slice(0, 8192);
  let event = (head.match(/"hook_event_name"\s*:\s*"([A-Za-z]{1,64})"/) || [])[1];
  let session = (head.match(/"session_id"\s*:\s*"([\w.-]{1,128})"/) || [])[1];
  if (!event || !session) {
    try {
      const p = JSON.parse(body);
      if (!event && typeof p.hook_event_name === 'string') event = p.hook_event_name;
      if (!session && typeof p.session_id === 'string' && /^[\w.-]{1,128}$/.test(p.session_id)) session = p.session_id;
    } catch { /* not JSON: the server refuses it anyway */ }
  }
  return { event: event || '', session: session || '' };
}

// The claude pid, found by walking up from this hook's parent while the chain is still alive
// (the server cannot do it later: once the hook exits, the chain is gone). Only on SessionStart,
// which is registered async (lib/hook-manifest.js), so Claude does not wait for this.
// lib/platform-process.js: CIM on Windows, /proc or ps on macOS and Linux.
function claudePidByWalk() {
  return platformProcess.findClaudePidSync(process.ppid, PID_WALK_MS);
}

// Where events may go: 'loopback' (this machine, or the near end of an SSH forward), 'tailnet' (a
// Tailscale address, only with a machine key and only while a Tailscale interface is up, so nothing
// goes out in clear to the ISP's carrier-grade NAT range), else null (dropped).
function targetKind(target, remote, interfaces) {
  if (!target || target.protocol !== 'http:') return null;
  if (LOOPBACK.has(target.hostname)) return 'loopback';
  if (!remote || !machines.isTailnetIp(target.hostname)) return null;
  return machines.hasTailnetInterface(interfaces()) ? 'tailnet' : null;
}

// One signed POST. done(err, { status, json }) where json is set only when the reply signature
// is valid for this request.
function post(target, token, pathname, body, extraHeaders, timeout, done) {
  const { nonce, headers } = auth.signedHeaders(token, body);
  let finished = false;
  const finish = (err, out) => { if (!finished) { finished = true; done(err, out, nonce); } };
  const req = http.request({
    hostname: target.hostname, port: target.port, path: pathname, method: 'POST', timeout,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...extraHeaders, ...headers },
  }, res => {
    const parts = [];
    let got = 0;
    res.on('data', c => { got += c.length; if (got <= RESPONSE_MAX) parts.push(c); });
    res.on('error', e => finish(e));
    res.on('end', () => {
      if (res.statusCode !== 200 || got > RESPONSE_MAX) return finish(null, { status: res.statusCode, json: null });
      const text = Buffer.concat(parts);
      if (!auth.replyValid(token, nonce, text, res.headers['x-office-reply-auth'])) return finish(null, { status: 200, json: null });
      let json = null;
      try { json = JSON.parse(text.toString('utf8')); } catch { /* signed but not JSON: nothing to act on */ }
      finish(null, { status: 200, json: json && typeof json === 'object' ? json : null });
    });
  });
  req.on('timeout', () => { req.destroy(); finish(new Error('timeout')); });
  req.on('error', e => finish(e)); // server not running: ignore silently
  req.end(body);
}

// The machine key file, or null when this machine is not set up as another machine.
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
  } catch { return quit(); }
  const remote = !!machine;
  // Requests only go to a local office server, or through a tunnel with a machine key.
  if (!/^[a-f0-9]{64}$/.test(token) || !targetKind(target, remote, os.networkInterfaces)) return quit();
  const base = target.pathname.replace(/\/+$/, '') || '/event';
  const machineHeader = remote ? { 'X-Office-Machine': machine.machine } : {};

  const chunks = [];
  let size = 0;
  let overflow = false;
  process.stdin.on('data', c => {
    if (overflow) return;
    size += c.length;
    if (size > STDIN_MAX) { overflow = true; chunks.length = 0; return; }
    chunks.push(c);
  });
  process.stdin.on('error', () => quit());
  process.stdin.on('end', () => (overflow ? quit() : send(Buffer.concat(chunks).toString('utf8'))));

  function send(input) {
    if (!input.trim()) return quit();
    const body = fit(input);
    if (!body) return quit();
    const { event, session } = payloadIds(body);
    const headers = { 'X-Office-Hook-T0': String(T0), ...machineHeader };
    // Set by the office when it opened this session (see openSession in server.js).
    const marker = process.env.CLAUDE_OFFICE_MARKER || '';
    if (!remote && MARKER.test(marker)) headers['X-Office-Marker'] = marker;
    // Lets the page stop or close this session: Claude Code passes its own pid as CLAUDE_PID; the
    // parent pid is a fallback for versions without it. The demo script turns both off. A pid of
    // another machine means nothing to the office: never sent from there.
    if (!remote && !process.env.CLAUDE_OFFICE_NO_PID) {
      headers['X-Office-Hook-Ppid'] = String(process.ppid);
      const pid = /^\d{1,10}$/.test(process.env.CLAUDE_PID || '') ? process.env.CLAUDE_PID
        : event === 'SessionStart' ? claudePidByWalk() : null;
      if (pid) headers['X-Office-Claude-Pid'] = pid;
    }
    post(target, token, base, body, headers, TIMEOUT_MS, (err, res, nonce) => {
      if (err || !res) return quit();
      if (res.status === 403) {
        // The server refused a correctly signed request: in practice a server older than this hook.
        process.stderr.write(`${remote ? MACHINE_REFUSED : OLD_SERVER}\n`);
        return quit(1);
      }
      const answer = res.json;
      if (!answer) return quit(); // not 200, or not signed by the office: act on nothing
      if (!remote && event === 'SessionStart' && answer.socket === true) return sendInbox(session, () => quit());
      const out = outputFor(event, answer.hook);
      if (!out) return quit();
      const ids = Array.isArray(answer.inboxIds) ? answer.inboxIds.filter(i => typeof i === 'string' && /^[a-f0-9]{8}$/.test(i)).slice(0, 20) : [];
      // Exit (or acknowledge) only once the output is flushed (a pipe write can be asynchronous).
      process.stdout.write(JSON.stringify(out), e => {
        if (e || !ids.length || !session || out.continue === false) return quit();
        const ack = JSON.stringify({ session_id: session, ids, nonce });
        post(target, token, `${base}/ack`, ack, machineHeader, ACK_TIMEOUT_MS, () => quit());
      });
    });

    // The session's inbox address, sent only after the server's signed answer asked for it.
    function sendInbox(sessionId, next) {
      const socket = process.env.CLAUDE_CODE_MESSAGING_SOCKET || '';
      const msgToken = process.env.CLAUDE_CODE_MESSAGING_TOKEN || '';
      if (process.env.CLAUDE_OFFICE_SOCKET === '0' || !sessionId || !platformProcess.isInboxAddress(socket) || !auth.isMessagingToken(msgToken)) return next();
      const data = JSON.stringify({ session_id: sessionId, socket, token: msgToken });
      post(target, token, `${base}/socket`, data, {}, TIMEOUT_MS, () => next());
    }
  }
}

if (require.main === module) main();

module.exports = { outputFor, payloadIds, targetKind };
