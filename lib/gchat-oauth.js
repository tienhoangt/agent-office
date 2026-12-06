// Google sign-in for the Google Chat connector: OAuth 2.0 for a "Desktop app" client with a
// loopback redirect (http://127.0.0.1:<PORT>/oauth/gchat/callback), PKCE (S256) and a random state.
// - The consent and token URLs are fixed here. token_uri / auth_uri of a client JSON file are never
//   used, so a file cannot send the client secret or a refresh token anywhere else.
// - A state lives 10 minutes, is bound to the PKCE verifier and client of its sign-in, and is
//   deleted the first time a callback uses it, whatever the outcome.
// - The callback page is fixed HTML chosen by an internal code: nothing from the query is echoed.
// The HTTP call itself is injected (sources.js passes its read-only request helper).
'use strict';

const crypto = require('crypto');
const { msg } = require('./labels');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Read-only Chat scopes (spaces.list and spaces.findDirectMessage accept chat.spaces.readonly,
// messages.list accepts chat.messages.readonly) plus openid: the id_token's sub is the signed-in
// user's Chat id (users/<sub>), used for the "only my own messages" filter.
const SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
];
const STATE_TTL_MS = 10 * 60000;
const MAX_PENDING = 20;
const CALLBACK_PATH = '/oauth/gchat/callback';

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function pkcePair() {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) };
}

function challengeOf(verifier) {
  return b64url(crypto.createHash('sha256').update(verifier).digest());
}

function redirectUri(port) {
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('Cổng server không hợp lệ');
  return `http://127.0.0.1:${p}${CALLBACK_PATH}`;
}

// Pending sign-ins: state -> { verifier, clientId, redirectUri, expiresAt }.
function createFlow({ now = Date.now } = {}) {
  const pending = new Map();
  const prune = () => {
    for (const [k, v] of pending) if (v.expiresAt <= now()) pending.delete(k);
  };
  return {
    begin({ clientId, port }) {
      if (typeof clientId !== 'string' || !clientId) throw new Error('Chưa có client ID của Google');
      prune();
      while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
      const { verifier, challenge } = pkcePair();
      const state = b64url(crypto.randomBytes(24));
      const uri = redirectUri(port);
      pending.set(state, { verifier, clientId, redirectUri: uri, expiresAt: now() + STATE_TTL_MS });
      const qs = new URLSearchParams({
        client_id: clientId, redirect_uri: uri, response_type: 'code', scope: SCOPES.join(' '),
        state, code_challenge: challenge, code_challenge_method: 'S256',
        access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false',
      });
      return { url: `${AUTH_URL}?${qs}`, state, redirectUri: uri };
    },
    // One use: the entry is removed before it is checked, so a replayed state always fails.
    take(state) {
      if (typeof state !== 'string' || !state) return null;
      const entry = pending.get(state);
      pending.delete(state);
      prune();
      return entry && entry.expiresAt > now() ? entry : null;
    },
    size() { return pending.size; },
  };
}

// The Chat user id of the id_token returned straight from the token endpoint over TLS (OpenID
// Connect allows skipping the signature check for that case).
function ownerFromIdToken(idToken) {
  if (typeof idToken !== 'string') return '';
  const part = idToken.split('.')[1];
  if (!part) return '';
  try {
    const claims = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof claims.sub === 'string' && /^\d{1,40}$/.test(claims.sub) ? `users/${claims.sub}` : '';
  } catch { return ''; }
}

async function exchangeCode(request, { clientId, clientSecret, code, verifier, redirectUri: uri }) {
  const out = await request(TOKEN_URL, { method: 'POST', form: {
    client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier,
    grant_type: 'authorization_code', redirect_uri: uri } });
  if (!out || typeof out.access_token !== 'string') throw new Error('Google không trả access token');
  return {
    accessToken: out.access_token,
    expiresIn: Number(out.expires_in) || 3600,
    refreshToken: typeof out.refresh_token === 'string' ? out.refresh_token : '',
    owner: ownerFromIdToken(out.id_token),
  };
}

// Throws an error with reauth:true when Google answers invalid_grant (refresh token expired or
// revoked, e.g. after 7 days for an app left in "Testing").
async function refreshAccessToken(request, { clientId, clientSecret, refreshToken }) {
  let out;
  try {
    out = await request(TOKEN_URL, { method: 'POST', form: {
      client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' } });
  } catch (e) {
    if (e && e.oauthError === 'invalid_grant') {
      throw Object.assign(new Error('Đăng nhập Google đã hết hạn hoặc bị thu hồi: bấm "Đăng nhập lại Google" trên trang Kết nối nguồn'), { reauth: true });
    }
    throw e;
  }
  if (!out || typeof out.access_token !== 'string') throw new Error('Không làm mới được token Google Chat: bấm "Đăng nhập Google" trên trang Kết nối nguồn');
  return { accessToken: out.access_token, expiresIn: Number(out.expires_in) || 3600 };
}

// Fixed pages of the callback, by internal code. Texts come from the resource file; no value of
// the request appears in them.
const PAGES = {
  ok: [200, 'AgentOffice.Sources.OAuth.Done'],
  denied: [400, 'AgentOffice.Sources.OAuth.Denied'],
  state: [400, 'AgentOffice.Sources.OAuth.BadState'],
  failed: [502, 'AgentOffice.Sources.OAuth.Failed'],
};

const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function callbackPage(code) {
  const [status, key] = PAGES[code] || PAGES.failed;
  const title = escHtml(msg('AgentOffice.Sources.OAuth.Title').text);
  const text = escHtml(msg(key).text);
  const close = escHtml(msg('AgentOffice.Sources.OAuth.Close').text);
  return {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
    body: `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>${title}</title></head>`
      + `<body><h1>${title}</h1><p>${text}</p><p>${close}</p></body></html>`,
  };
}

module.exports = {
  AUTH_URL, TOKEN_URL, SCOPES, STATE_TTL_MS, CALLBACK_PATH,
  pkcePair, challengeOf, redirectUri, createFlow, ownerFromIdToken, exchangeCode, refreshAccessToken, callbackPage,
};
