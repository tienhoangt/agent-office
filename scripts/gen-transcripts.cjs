#!/usr/bin/env node
// Writes synthetic Claude Code transcripts in the real on-disk format (bookkeeping lines first, cwd
// only from the first attachment/user line, thinking/tool_use/tool_result/system-reminder lines,
// ai-title and custom-title lines, subagent transcripts in <session>/subagents/) into a folder laid
// out like ~/.claude/projects, to test the session index and the transcript search at size.
//
//   node scripts/gen-transcripts.cjs <out-dir> [--mb 60] [--days 30] [--projects 5] [--seed 1]
//
// Deterministic for a given seed. Planted phrases (for tests):
//   "kỳ lân xanh"       in some assistant text turns
//   "a.b*(c)?[x]"       in some user text turns (regex characters)
//   "chỉ-trong-tool"    only in tool results, system reminders and subagent transcripts (never chat)
'use strict';

const fs = require('fs');
const path = require('path');

const WORDS = ('agent office phiên transcript chỉ mục tìm kiếm server worker hàng đợi sự kiện hook bản đồ phòng '
  + 'điều phối nhân viên báo cáo kiểm thử giao diện thư mục cấu hình dữ liệu lịch sử token chi phí build lint '
  + 'refactor function module request response stream buffer index search queue event review deploy release').split(' ');

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function uuid(r) {
  const h = () => Math.floor(r() * 16).toString(16);
  const part = n => Array.from({ length: n }, h).join('');
  return `${part(8)}-${part(4)}-4${part(3)}-a${part(3)}-${part(12)}`;
}

function sentence(r, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(WORDS[Math.floor(r() * WORDS.length)]);
  return out.join(' ');
}

// One session: returns its lines (strings).
function sessionLines(r, { sessionId, cwd, start, targetBytes, index }) {
  const lines = [];
  let t = start;
  let parent = null;
  let size = 0;
  const push = obj => { const s = JSON.stringify(obj); lines.push(s); size += s.length + 1; };
  const common = () => {
    const uuidv = uuid(r);
    const c = { parentUuid: parent, isSidechain: false, uuid: uuidv, timestamp: new Date(t).toISOString(), userType: 'external',
      entrypoint: 'cli', cwd, sessionId, version: '2.1.0', gitBranch: 'main' };
    parent = uuidv;
    t += 1000 + Math.floor(r() * 20000);
    return c;
  };
  push({ type: 'last-prompt', leafUuid: uuid(r), sessionId });
  push({ type: 'mode', mode: 'default', sessionId });
  push({ type: 'permission-mode', permissionMode: 'default', sessionId });
  push({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(t).toISOString(), sessionId, content: 'prompt' });
  const first = `Phiên ${index}: ${sentence(r, 12)}`;
  push({ ...common(), promptId: uuid(r), type: 'user', message: { role: 'user', content: first } });
  push({ ...common(), type: 'attachment', attachment: { type: 'environment', snapshot: { workingDirectory: cwd } } });
  let turn = 0;
  while (size < targetBytes) {
    turn++;
    const msgId = `msg_${uuid(r).replace(/-/g, '')}`;
    const usage = { input_tokens: 10, output_tokens: 200, cache_read_input_tokens: 20000 };
    const model = 'claude-opus-5-5';
    push({ ...common(), type: 'assistant', message: { model, id: msgId, type: 'message', role: 'assistant',
      content: [{ type: 'thinking', thinking: sentence(r, 120) }], usage } });
    const toolId = `toolu_${uuid(r).replace(/-/g, '')}`;
    push({ ...common(), type: 'assistant', message: { model, id: msgId, type: 'message', role: 'assistant',
      content: [{ type: 'tool_use', id: toolId, name: 'Read', input: { file_path: `${cwd}/src/file-${turn}.js` } }], usage } });
    const toolText = `${sentence(r, 900)}${r() < 0.3 ? ' chỉ-trong-tool kỳ lân xanh' : ''}`;
    push({ ...common(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: toolText }] },
      toolUseResult: { type: 'text', file: { content: toolText.slice(0, 2000) } } });
    if (r() < 0.2) {
      push({ ...common(), type: 'user', isMeta: false, message: { role: 'user', content: `<system-reminder>${sentence(r, 60)} chỉ-trong-tool</system-reminder>` } });
    }
    push({ ...common(), type: 'assistant', message: { model, id: msgId, type: 'message', role: 'assistant',
      content: [{ type: 'text', text: `${sentence(r, 80)}${r() < 0.05 ? ' Đã tìm thấy kỳ lân xanh trong log.' : ''}` }], usage } });
    push({ type: 'api-request-blob', sessionId, hash: uuid(r), message: { role: 'user', content: [{ type: 'text', text: sentence(r, 300) }] } });
    if (r() < 0.5) {
      const ask = `${sentence(r, 25)}${r() < 0.05 ? ' kiểm tra a.b*(c)?[x] giúp mình' : ''}`;
      push({ ...common(), promptId: uuid(r), type: 'user', message: { role: 'user', content: ask } });
    }
    if (turn === 3) push({ type: 'ai-title', aiTitle: `Tiêu đề AI ${index}`, sessionId });
  }
  if (index % 4 === 0) push({ type: 'custom-title', customTitle: `Phiên đặt tên ${index}`, sessionId });
  return { lines, end: t };
}

// cwdBase: folder the sessions claim to run in (<cwdBase>\synthetic-<n>; the folders are not created).
function generate(outDir, { mb = 60, days = 30, projects = 5, seed = 1, now = Date.now(), cwdBase = 'D:\\Project\\git' } = {}) {
  const r = rng(seed);
  const total = mb * 1024 * 1024;
  const perSession = 2 * 1024 * 1024;
  const sessions = Math.max(1, Math.ceil(total / perSession));
  const written = [];
  for (let i = 0; i < sessions; i++) {
    const proj = i % projects;
    const cwd = path.win32.join(cwdBase, `synthetic-${proj}`);
    const dir = path.join(outDir, `D--Project-git-synthetic-${proj}`);
    fs.mkdirSync(dir, { recursive: true });
    const sessionId = uuid(r);
    const start = now - Math.floor(r() * days * 86400000) - 3600000;
    const { lines } = sessionLines(r, { sessionId, cwd, start, targetBytes: Math.min(perSession, total / sessions), index: i });
    const file = path.join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    // Every 5th session gets a subagent transcript that the index and the search must leave out.
    if (i % 5 === 0) {
      const sub = path.join(dir, sessionId, 'subagents');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), JSON.stringify({ type: 'user', isSidechain: true, sessionId,
        timestamp: new Date(start).toISOString(), cwd, message: { role: 'user', content: 'chỉ-trong-tool kỳ lân xanh' } }) + '\n');
    }
    written.push({ sessionId, file, cwd });
  }
  return written;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const out = args.find(a => !a.startsWith('--'));
  if (!out) {
    console.error('usage: node scripts/gen-transcripts.cjs <out-dir> [--mb 60] [--days 30] [--projects 5] [--seed 1]');
    process.exit(2);
  }
  const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? Number(args[i + 1]) : undefined; };
  const options = {};
  for (const k of ['mb', 'days', 'projects', 'seed']) {
    const v = opt(k);
    if (v !== undefined) {
      if (!(v > 0)) { console.error(`--${k} must be a positive number`); process.exit(2); }
      options[k] = v;
    }
  }
  const files = generate(path.resolve(out), options);
  const bytes = files.reduce((n, f) => n + fs.statSync(f.file).size, 0);
  console.log(`${files.length} transcripts, ${(bytes / 1048576).toFixed(1)} MB in ${path.resolve(out)}`);
}

module.exports = { generate };
