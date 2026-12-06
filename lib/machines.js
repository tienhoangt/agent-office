// Other machines whose Claude Code hooks feed this office (data/machines.json).
//
// Each machine has its own random 32-byte key. Its hook signs requests with that key exactly like a
// local hook signs with the hook token (lib/hook-auth.js), and sends X-Office-Machine: <id>; the
// server checks the signature with that machine's key and signs its answer with the same key. So
// the key is kept in clear on both sides (HMAC needs it), in files only the user can read, and it
// never travels: the page gets it once, as the content of a file to download, when the machine is
// added. A revoked machine is refused at once. The machine of an event always comes from the key
// that verified it, never from the payload.
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
// Loaded on first use: the hook (hooks/send-event.cjs) uses this file too and must start fast.
const labelError = (...args) => require('./labels').labelError(...args);

const ID_RE = /^[a-z0-9-]{1,32}$/;
const KEY_RE = /^[a-f0-9]{64}$/;
const NAME_MAX = 64;
const MACHINES_MAX = 50;
const KEY_FILE_KIND = 'agent-office-machine-key';
const KEY_FILE_NAME = 'office-machine-key';
const SEEN_SAVE_MS = 60000; // lastSeen reaches the disk at most this often

const validId = id => typeof id === 'string' && ID_RE.test(id) && id !== 'local';

// 100.64.0.0/10: the address range Tailscale gives its nodes (also carrier-grade NAT, which is why
// the hook only sends there when this machine has an interface in it).
function isTailnetIp(ip) {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m) return false;
  const [b, c, d] = m.slice(1).map(Number);
  return b >= 64 && b <= 127 && c <= 255 && d <= 255;
}

// An address on 127.0.0.0/8 (never reachable from another machine).
const isLoopbackIp = ip => /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(String(ip || ''))
  && String(ip).split('.').every(x => Number(x) <= 255);

// os.networkInterfaces() has an IPv4 address in the tailnet range (Tailscale is up).
function hasTailnetInterface(interfaces) {
  return Object.values(interfaces || {}).some(list => Array.isArray(list)
    && list.some(a => a && (a.family === 'IPv4' || a.family === 4) && isTailnetIp(a.address)));
}

// Display name: printable text, trimmed, at most NAME_MAX characters. Shown only as text.
function cleanName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NAME_MAX);
}

// Machine id from a display name: lower-case ASCII letters, digits and "-".
function slugOf(name) {
  const s = String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
  return s && s !== 'local' ? s : 'machine';
}

// The key file the page downloads and the other machine keeps as ~/.claude/.office-machine-key.
function keyFileText(id, key) {
  return `${JSON.stringify({ kind: KEY_FILE_KIND, machine: id, key })}\n`;
}

// { machine, key } of a key file, or null when it is not one.
function parseKeyFile(text) {
  let j;
  try { j = JSON.parse(String(text)); } catch { return null; }
  if (!j || j.kind !== KEY_FILE_KIND || !validId(j.machine) || typeof j.key !== 'string' || !KEY_RE.test(j.key)) return null;
  return { machine: j.machine, key: j.key };
}

// Windows: the file keeps only one entry, full control for the current user (no inherited ones).
function restrictAcl(file) {
  if (process.platform !== 'win32') return Promise.resolve();
  const user = process.env.USERDOMAIN && process.env.USERNAME ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : os.userInfo().username;
  return new Promise((resolve, reject) => {
    execFile('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], { windowsHide: true, timeout: 15000 }, err => {
      if (err) reject(new Error(`icacls failed: ${err.code || err.message}`)); else resolve();
    });
  });
}

// Atomic write of a file only the user can read: a temp file with mode 0600 (and, on Windows, its
// ACL cut down to the user before it gets the real name; a rename keeps the ACL), then a rename.
async function writePrivate(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
    await restrictAcl(tmp);
    await fsp.rename(tmp, file);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

function cleanEntry(e) {
  if (!e || typeof e !== 'object' || !validId(e.id) || typeof e.key !== 'string' || !KEY_RE.test(e.key)) return null;
  const num = v => (Number.isFinite(v) && v > 0 ? v : null);
  return { id: e.id, name: cleanName(e.name) || e.id, key: e.key, createdAt: num(e.createdAt), lastSeen: num(e.lastSeen), revoked: e.revoked === true };
}

// The machine list. Reads the file once (startup); every change is written back atomically, and
// calls to save are run one after another.
function createMachineStore({ file, now = Date.now, write = writePrivate, log = console.error } = {}) {
  const machines = new Map();
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const e of Array.isArray(j && j.machines) ? j.machines : []) {
      const m = cleanEntry(e);
      if (m && !machines.has(m.id)) machines.set(m.id, m);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') log(`machines.json unreadable (${e.code || e.message}): no other machine is accepted until it is fixed`);
  }

  let chain = Promise.resolve();
  let seenTimer = null;
  let dirty = false;
  function save() {
    dirty = false;
    const text = `${JSON.stringify({ version: 1, machines: [...machines.values()] }, null, 2)}\n`;
    const run = chain.then(() => write(file, text));
    chain = run.catch(() => {});
    return run;
  }

  const publicOf = m => ({ id: m.id, name: m.name, createdAt: m.createdAt, lastSeen: m.lastSeen, revoked: m.revoked });

  return {
    // The key of a machine that may send events, else null.
    keyFor(id) {
      const m = validId(id) ? machines.get(id) : null;
      return m && !m.revoked ? m.key : null;
    },
    nameOf(id) {
      const m = machines.get(id);
      return m ? m.name : null;
    },
    list() { return [...machines.values()].map(publicOf); },
    // Adds a machine and returns it with the text of its key file (the only time the key leaves).
    async add(rawName) {
      const name = cleanName(rawName);
      if (!name) throw labelError('AgentOffice.Machines.Error.BadName', { n: NAME_MAX });
      if (machines.size >= MACHINES_MAX) throw labelError('AgentOffice.Machines.Error.TooMany', { n: MACHINES_MAX });
      // Ids are never reused, not even a revoked one's: an old key file can never match a new entry.
      const base = slugOf(name);
      let id = base;
      for (let i = 2; machines.has(id); i++) id = `${base}-${i}`;
      const m = { id, name, key: crypto.randomBytes(32).toString('hex'), createdAt: now(), lastSeen: null, revoked: false };
      machines.set(id, m);
      try { await save(); } catch (e) {
        machines.delete(id);
        log('machines.json write failed:', e.message);
        throw labelError('AgentOffice.Machines.Error.SaveFailed');
      }
      return { machine: publicOf(m), fileName: KEY_FILE_NAME, keyFile: keyFileText(m.id, m.key) };
    },
    // Takes effect at once (keyFor refuses it from now on), then reaches the disk.
    async revoke(id) {
      const m = validId(id) ? machines.get(id) : null;
      if (!m) throw labelError('AgentOffice.Machines.Error.NotFound');
      if (m.revoked) return publicOf(m);
      m.revoked = true;
      try { await save(); } catch (e) {
        log('machines.json write failed:', e.message);
        throw labelError('AgentOffice.Machines.Error.SaveFailed');
      }
      return publicOf(m);
    },
    // An accepted request from the machine: lastSeen, written in the background (a restart may
    // lose the last minute of it; it is only shown on the machines page).
    seen(id) {
      const m = machines.get(id);
      if (!m) return;
      m.lastSeen = now();
      dirty = true;
      if (seenTimer) return;
      seenTimer = setTimeout(() => {
        seenTimer = null;
        if (dirty) save().catch(e => log('machines.json write failed:', e.message));
      }, SEEN_SAVE_MS);
      seenTimer.unref();
    },
  };
}

// Page side: the machines page (machines.html) and the machine names in the live snapshot.
function createMachinesModule(store) {
  let ctx = null;
  const sessionsOf = id => (ctx ? ctx.coordinators().filter(c => c.machine === id).length : 0);
  return {
    name: 'machines',
    init(c) { ctx = c; },
    actions: {
      '/machines/add': async body => ({ body: await store.add(body.name) }),
      '/machines/revoke': async body => ({ body: { machine: await store.revoke(body.id) } }),
    },
    gets: {
      '/machines': () => ({ machines: store.list().map(m => ({ ...m, sessions: sessionsOf(m.id) })) }),
    },
    // Names only (the page labels agents with them); never a key.
    snapshot() { return { machines: store.list().map(m => ({ id: m.id, name: m.name, revoked: m.revoked })) }; },
  };
}

module.exports = {
  KEY_FILE_NAME, NAME_MAX,
  validId, isTailnetIp, isLoopbackIp, hasTailnetInterface, cleanName, slugOf, keyFileText, parseKeyFile,
  writePrivate, createMachineStore, createMachinesModule,
};
