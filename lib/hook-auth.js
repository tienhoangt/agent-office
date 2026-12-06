// Mutual authentication between hooks/send-event.cjs and the office server, shared by both.
//
// The hook never sends the hook token itself. It signs each request:
//   X-Office-Hook-Auth = HMAC-SHA256(token, "req\n" + ts + "\n" + nonce + "\n" + sha256(body))
// and the server signs its answer to that request:
//   X-Office-Reply-Auth = HMAC-SHA256(token, "res\n" + nonce + "\n" + sha256(responseBody))
// The different "req"/"res" prefixes mean a listener cannot turn a captured request signature into a
// valid reply signature, and the nonce chosen by the hook ties the reply to that one request. A
// request is valid only once (nonce kept for its window), only near its ts, and never with a ts
// older than the server's start (so a request captured before a restart cannot be replayed).
'use strict';

const crypto = require('crypto');

const PROTO = '2';
const TS_SKEW_MS = 30000;       // |server now - ts| allowed
const NONCE_WINDOW_MS = 60000;  // a nonce cannot be used again within this window
const NONCE_MAX = 50000;        // nonces remembered at most (a flood is refused, not stored)
const NONCE_RE = /^[a-f0-9]{32}$/;
const TS_RE = /^\d{13}$/;
const SIG_RE = /^[a-f0-9]{64}$/;

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (token, text) => crypto.createHmac('sha256', token).update(text).digest('hex');

function signRequest(token, ts, nonce, body) {
  return hmac(token, `req\n${ts}\n${nonce}\n${sha256(body)}`);
}

function signReply(token, nonce, body) {
  return hmac(token, `res\n${nonce}\n${sha256(body)}`);
}

// Constant-time comparison of two hex signatures.
function sigEquals(given, expected) {
  if (typeof given !== 'string' || !SIG_RE.test(given) || !SIG_RE.test(expected)) return false;
  return crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'));
}

// Headers of a signed request (hook side, also used by tests and tools). Returns the nonce too:
// the reply is checked against it.
function signedHeaders(token, body, ts = Date.now()) {
  const nonce = crypto.randomBytes(16).toString('hex');
  return {
    nonce,
    headers: {
      'X-Office-Hook-Proto': PROTO,
      'X-Office-Hook-Ts': String(ts),
      'X-Office-Hook-Nonce': nonce,
      'X-Office-Hook-Auth': signRequest(token, ts, nonce, body),
    },
  };
}

function replyValid(token, nonce, body, header) {
  return sigEquals(header, signReply(token, nonce, body));
}

// Server side: remembers nonces and checks freshness. check() returns null when the request may go
// on, else a short reason; call it only after the signature was verified, so unsigned junk never
// fills the nonce store.
function createReplayGuard({ startedAt = Date.now(), now = Date.now, skewMs = TS_SKEW_MS, windowMs = NONCE_WINDOW_MS } = {}) {
  const seen = new Map(); // nonce -> forget after (ms)
  function prune(t) {
    for (const [n, until] of seen) if (until <= t) seen.delete(n);
  }
  function check(ts, nonce) {
    const t = now();
    if (!Number.isFinite(ts) || Math.abs(t - ts) > skewMs) return 'stale ts';
    if (ts < startedAt) return 'ts before server start';
    if (seen.size > 1000) prune(t);
    if (seen.has(nonce)) return 'nonce reused';
    if (seen.size >= NONCE_MAX) return 'too many requests';
    seen.set(nonce, t + windowMs);
    return null;
  }
  return { check, get size() { return seen.size; } };
}

// Reads and checks the auth headers of a request. Returns { ts, nonce, sig } or a reason string.
function parseAuthHeaders(headers) {
  if (String(headers['x-office-hook-proto'] || '') !== PROTO) return 'proto';
  const ts = String(headers['x-office-hook-ts'] || '');
  const nonce = String(headers['x-office-hook-nonce'] || '');
  const sig = String(headers['x-office-hook-auth'] || '');
  if (!TS_RE.test(ts) || !NONCE_RE.test(nonce) || !SIG_RE.test(sig)) return 'bad auth headers';
  return { ts: Number(ts), nonce, sig };
}

// A Claude Code inbox address the office may connect to: only a named pipe on this machine,
// \\.\pipe\<name> or \\.\pipe\LOCAL\<name> (what Claude Code binds on Windows), with a plain name.
// Anything else (\\host\pipe\..., a drive path, "..", "/") is refused: connecting to a remote pipe
// path would make Windows contact another machine and send NTLM credentials.
const PIPE_RE = /^\\\\\.\\pipe\\(?:LOCAL\\)?([A-Za-z0-9._-]{1,200})$/;
function isLocalPipe(p) {
  if (typeof p !== 'string') return false;
  const m = PIPE_RE.exec(p);
  return !!m && !/^\.+$/.test(m[1]);
}

// The per-session token Claude Code exports for its inbox; its exact format is not documented, so
// only a sane printable size and charset are required.
const MESSAGING_TOKEN_RE = /^[A-Za-z0-9._~+\/=-]{16,512}$/;
const isMessagingToken = t => typeof t === 'string' && MESSAGING_TOKEN_RE.test(t);

module.exports = {
  PROTO, TS_SKEW_MS, NONCE_WINDOW_MS,
  sha256, signRequest, signReply, sigEquals, signedHeaders, replyValid,
  createReplayGuard, parseAuthHeaders, isLocalPipe, isMessagingToken,
};
