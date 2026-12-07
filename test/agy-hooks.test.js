'use strict';
// Antigravity (agy) lifecycle hook adapter (hooks/send-agy-event.cjs), hook-manifest agy config,
// agy-watch transcript.jsonl subagent tracking, and an end-to-end signed hook test on test port 4394.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { translateAgyPayload, normalizeAgyToolArgs } = require('../hooks/send-agy-event.cjs');
const { translateGeminiPayload } = require('../hooks/send-gemini-event.cjs');
const { translateCodexPayload } = require('../hooks/send-codex-event.cjs');
const manifest = require('../lib/hook-manifest');
const setup = require('../lib/setup');
const { createAgyWatcher, unquoteArg } = require('../lib/agy-watch');
const { createExternalSessions, normalizeSubagent } = require('../lib/external-session');

const ROOT = path.join(__dirname, '..');
const AGY_HOOK = path.join(ROOT, 'hooks', 'send-agy-event.cjs');
const GEMINI_HOOK = path.join(ROOT, 'hooks', 'send-gemini-event.cjs');
const CODEX_HOOK = path.join(ROOT, 'hooks', 'send-codex-event.cjs');
const CONV = '1111aaaa-2222-4333-8444-555566667777';
const SUB1 = 'aaaa1111-bbbb-4ccc-8ddd-eeeeffff0001';
const SUB2 = 'aaaa1111-bbbb-4ccc-8ddd-eeeeffff0002';

test('translateAgyPayload maps all 6 Antigravity hook events and tool arguments cleanly', () => {
  const ws = path.resolve('/work/repo');
  const common = { conversationId: CONV, cwd: ws, modelName: 'gemini-4-neon-high' };

  assert.deepStrictEqual(translateAgyPayload({ ...common, hookEventName: 'SessionStart' }), {
    session_id: CONV, cwd: ws, model: 'gemini-4-neon-high', hook_event_name: 'SessionStart',
  });

  const first = translateAgyPayload({ ...common, hookEventName: 'PreInvocation', invocationNum: 1, lastUserInput: 'Inspect code' });
  assert.strictEqual(first.hook_event_name, 'UserPromptSubmit');
  assert.strictEqual(first.prompt, 'Inspect code');

  const second = translateAgyPayload({ ...common, hookEventName: 'PreInvocation', invocationNum: 2, lastUserInput: 'Inspect code' });
  assert.strictEqual(second.hook_event_name, 'PreInvocation');
  assert.strictEqual(second.prompt, undefined);

  const preRead = translateAgyPayload({
    ...common, hookEventName: 'PreToolUse',
    toolCall: { id: 'tc-1', name: 'read_file', args: { Path: 'D:\\repo\\server.js' } },
  });
  assert.strictEqual(preRead.hook_event_name, 'PreToolUse');
  assert.strictEqual(preRead.tool_name, 'read_file');
  assert.strictEqual(preRead.tool_use_id, 'tc-1');
  assert.strictEqual(preRead.tool_input.file_path, 'D:\\repo\\server.js');

  const preSub = translateAgyPayload({
    ...common, hookEventName: 'PreToolUse',
    toolCall: {
      id: 'tc-sub', name: 'invoke_subagent',
      args: { TypeName: 'Explore', Role: 'Code Scout', Model: 'flash', Prompt: 'secret prompt' },
    },
  });
  assert.strictEqual(preSub.tool_name, 'invoke_subagent');
  assert.strictEqual(preSub.tool_input.subagent_type, 'Explore');
  assert.strictEqual(preSub.tool_input.description, 'Code Scout');
  assert.strictEqual(preSub.tool_input.model, 'flash');
  assert.strictEqual(preSub.tool_input.run_in_background, true);
  assert.strictEqual(preSub.tool_input.prompt, undefined, 'raw subagent prompt is never forwarded');

  const postFail = translateAgyPayload({
    ...common, hookEventName: 'PostToolUse', error: 'exit status 1',
    toolCall: { id: 'tc-cmd', name: 'run_command', args: { CommandLine: 'npm test' } },
  });
  assert.strictEqual(postFail.hook_event_name, 'PostToolUseFailure');
  assert.strictEqual(postFail.tool_input.command, 'npm test');

  const stopCancel = translateAgyPayload({ ...common, hookEventName: 'Stop', terminationReason: 'USER_CANCELED' });
  assert.strictEqual(stopCancel.hook_event_name, 'Stop');
  assert.strictEqual(stopCancel.is_interrupt, true);

  assert.strictEqual(translateAgyPayload({ hookEventName: 'SessionStart', conversationId: 'bad/id' }), null);
  assert.deepStrictEqual(normalizeAgyToolArgs('search_web', { query: 'antigravity hooks' }), { query: 'antigravity hooks' });
});

test('hook-manifest generates valid Antigravity hooks.json config with flat and grouped events', () => {
  const cmd = manifest.agyHookCommand(ROOT);
  assert.ok(cmd.includes('hooks/send-agy-event.cjs'));
  const cfg = manifest.agyHooksConfig(cmd);
  assert.ok(cfg['agent-office']);
  assert.strictEqual(cfg['agent-office'].SessionStart[0].command, cmd);
  assert.strictEqual(cfg['agent-office'].PreToolUse, undefined, 'PreToolUse must not be registered (Antigravity denies empty {} decisions)');
  assert.strictEqual(cfg['agent-office'].PostToolUse[0].matcher, '*');
  assert.strictEqual(cfg['agent-office'].PostToolUse[0].hooks[0].command, cmd);
  assert.strictEqual(cfg['agent-office'].Stop[0].command, cmd);
});

test('external-session upsertSubagent creates, updates and completes subagents under external coordinators', () => {
  const agents = new Map();
  const logs = [];
  const office = createExternalSessions({
    agents, now: () => 1000,
    seatCoordinator: c => { c.dept = 0; c.room = 'dept0'; c.seat = -1; },
    createSubagent: (parent, opts) => {
      const id = `sub:${parent.sessionKey}:${opts.ref}`;
      const sub = {
        id, kind: 'subagent', parent: parent.id, sessionKey: parent.sessionKey, sessionId: parent.sessionId,
        type: opts.type, name: opts.type, model: opts.model, provider: opts.provider, status: 'working',
        activity: opts.description || '', mode: 'plan', tool: null,
      };
      agents.set(id, sub);
      return sub;
    },
    removeAgent: a => agents.delete(a.id),
    rebalanceDepartments: () => {},
    setStatus: (a, status, activity, mode) => { a.status = status; a.activity = typeof activity === 'string' ? activity : activity.text; a.mode = mode; },
    addLog: (a, text) => logs.push(text),
    broadcast: () => {},
    nameFor: () => null,
  });

  office.upsert({ provider: 'agy', sessionId: CONV, status: 'working' });
  const sub = office.upsertSubagent({
    provider: 'agy', sessionId: CONV, subagentId: SUB1, type: 'Explore', name: 'Server Scout',
    status: 'working', activity: 'read_file', mode: 'research', tool: 'read_file', model: 'gemini-4',
  });
  assert.ok(sub);
  assert.strictEqual(sub.id, `sub:agy@local:${CONV}:${SUB1}`);
  assert.strictEqual(sub.type, 'Explore');
  assert.strictEqual(sub.name, 'Server Scout');
  assert.strictEqual(sub.mode, 'research');

  office.upsertSubagent({ provider: 'agy', sessionId: CONV, subagentId: SUB1, status: 'done' });
  assert.strictEqual(agents.get(sub.id).status, 'done');

  // Unknown subagent arriving already done is ignored.
  assert.strictEqual(office.upsertSubagent({ provider: 'agy', sessionId: CONV, subagentId: SUB2, status: 'done' }), null);
  assert.throws(() => normalizeSubagent({ provider: 'claude', sessionId: CONV, subagentId: SUB1 }));
});

test('agy-watch reads real Antigravity transcript.jsonl subagents without leaking prompts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sub-watch-'));
  const home = path.join(dir, 'agy');
  const mainLogDir = path.join(home, 'brain', CONV, '.system_generated', 'logs');
  const subLogDir = path.join(home, 'brain', SUB1, '.system_generated', 'logs');
  fs.mkdirSync(path.join(home, 'log'), { recursive: true });
  fs.mkdirSync(mainLogDir, { recursive: true });
  fs.mkdirSync(subLogDir, { recursive: true });

  const clock = { t: new Date(2026, 11, 7, 14, 0, 0).getTime() };
  const pad = n => String(n).padStart(2, '0');
  const d = new Date(clock.t);
  const cliLog = `cli-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.log`;
  const ws = path.join(dir, 'workspace');
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(home, 'log', cliLog),
    `I1207 14:00:00.000000 1 m.go:1] Initializing CLI store manager for workspace ${ws}\n`
    + `I1207 14:00:01.000000 1 m.go:1] Sending user message to conversation ${CONV} (items=1)\n`);

  const mainTranscript = path.join(mainLogDir, 'transcript.jsonl');
  const subTranscript = path.join(subLogDir, 'transcript.jsonl');
  const SECRET = 'TOP_SECRET_SUBAGENT_PROMPT_TEXT';

  fs.writeFileSync(mainTranscript, JSON.stringify({
    step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(clock.t).toISOString(),
    model: 'gemini-4-neon-high',
    tool_calls: [{ name: 'invoke_subagent', args: { TypeName: '"Explore"', Role: '"Server Core Scout"', Prompt: `"${SECRET}"` } }],
  }) + '\n' + JSON.stringify({
    step_index: 2, type: 'GENERIC', status: 'DONE', created_at: new Date(clock.t + 1000).toISOString(),
    content: `Created the following subagent:\n{\n  "conversationId":  "${SUB1}"\n}`,
  }) + '\n');

  const subCalls = [];
  const registered = [];
  const w = createAgyWatcher({
    home, stateFile: path.join(dir, 'data', 'agy-watch.json'),
    listProcesses: async () => [{ pid: 55, ppid: 1, created: clock.t, commandLine: 'agy.exe' }],
    upsert: () => {},
    remove: () => {},
    upsertSubagent: p => { subCalls.push(p); return p; },
    registerSubagentConv: (subId, prov, parentId) => registered.push({ subId, prov, parentId }),
    now: () => clock.t,
    options: { saveDelayMs: 0 },
  });

  await w.refreshProcesses();
  assert.strictEqual(unquoteArg('"Explore"'), 'Explore');
  assert.strictEqual(subCalls.length, 1);
  assert.strictEqual(subCalls[0].subagentId, SUB1);
  assert.strictEqual(subCalls[0].type, 'Explore');
  assert.strictEqual(subCalls[0].name, 'Server Core Scout');
  assert.strictEqual(subCalls[0].status, 'working');
  assert.strictEqual(registered.length, 1);
  assert.ok(!JSON.stringify(subCalls).includes(SECRET), 'prompt text must never leak');

  // Subagent runs read_file in its own transcript.
  clock.t += 2000;
  fs.writeFileSync(subTranscript, JSON.stringify({
    step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(clock.t).toISOString(),
    tool_calls: [{ name: 'read_file', args: { Path: '"server.js"' } }],
  }) + '\n');
  w.scan();
  assert.strictEqual(subCalls[subCalls.length - 1].tool, 'read_file');
  assert.strictEqual(subCalls[subCalls.length - 1].mode, 'research');

  // Main transcript receives subagent completion message.
  clock.t += 3000;
  fs.appendFileSync(mainTranscript, JSON.stringify({
    step_index: 3, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: new Date(clock.t).toISOString(),
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-07T07:00:05Z sender=${SUB1} content=done`,
  }) + '\n');
  w.scan();
  assert.strictEqual(subCalls[subCalls.length - 1].status, 'done');

  w.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- end-to-end real server test on test port 4394 ----------
const PORT = Number(process.env.OFFICE_TEST_PORT) || 4394;

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('running at')) resolve(child); });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => reject(new Error(`server exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15000).unref();
  });
}

function getJson(pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: pathname }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => resolve(JSON.parse(text)));
    }).on('error', reject);
  });
}

test('hooks/send-agy-event.cjs posts signed agy hooks to real server, creates coordinator and subagent, and outputs {}', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-agy-hook-'));
  const ws = path.join(tmp, 'my-app');
  fs.mkdirSync(ws);
  const env = {
    ...process.env,
    PORT: String(PORT),
    USERPROFILE: tmp,
    HOME: tmp,
    CLAUDE_OFFICE_DATA_DIR: path.join(tmp, 'data'),
    CLAUDE_OFFICE_PROJECTS_DIR: path.join(tmp, 'projects'),
    CLAUDE_OFFICE_ROOTS: tmp,
    CLAUDE_OFFICE_AGY_HOME: 'off',
    CLAUDE_OFFICE_URL: `http://127.0.0.1:${PORT}/event`,
  };
  const server = await startServer(env);
  const runHook = payload => {
    const r = spawnSync(process.execPath, [AGY_HOOK], {
      input: JSON.stringify(payload), env, encoding: 'utf8',
    });
    assert.strictEqual(r.status, 0, `hook exited ${r.status}: ${r.stderr}`);
    assert.deepStrictEqual(JSON.parse(r.stdout.trim()), {}, 'observational hook must always output {}');
  };

  try {
    runHook({ hookEventName: 'SessionStart', conversationId: CONV, cwd: ws, modelName: 'gemini-4-neon-high' });
    runHook({ hookEventName: 'PreInvocation', conversationId: CONV, cwd: ws, invocationNum: 1, lastUserInput: 'Check repo' });
    runHook({
      hookEventName: 'PreToolUse', conversationId: CONV, cwd: ws,
      toolCall: { id: 'inv-1', name: 'invoke_subagent', args: { TypeName: 'tester', Role: 'Test Runner', Prompt: 'run checks' } },
    });
    runHook({
      hookEventName: 'PostToolUse', conversationId: CONV, cwd: ws,
      toolCall: { id: 'inv-1', name: 'invoke_subagent', args: { TypeName: 'tester', Role: 'Test Runner' } },
    });

    const state = await getJson('/state');
    const coord = state.agents.find(a => a.id === `agy@local:${CONV}`);
    assert.ok(coord, 'agy hook coordinator appears in /state');
    assert.strictEqual(coord.provider, 'agy');
    assert.strictEqual(coord.name, 'my-app');
    assert.strictEqual(coord.model, 'gemini-4-neon-high');
    assert.strictEqual(coord.status, 'working');

    const sub = state.agents.find(a => a.kind === 'subagent' && a.parent === coord.id);
    assert.ok(sub, 'invoke_subagent creates a real background subagent under the agy coordinator');
    assert.strictEqual(sub.type, 'tester');
    assert.strictEqual(sub.status, 'working', 'background subagent stays working after PostToolUse');

    runHook({ hookEventName: 'Stop', conversationId: CONV, cwd: ws, terminationReason: 'NO_TOOL_CALL' });
    const afterStop = await getJson('/state');
    const coordAfter = afterStop.agents.find(a => a.id === `agy@local:${CONV}`);
    assert.strictEqual(coordAfter.status, 'done');

    // Setup routes: plan, apply, and uninstall Antigravity hooks safely via the page token.
    const pageToken = fs.readFileSync(path.join(tmp, '.claude', '.office-page-token'), 'utf8').trim();
    const postPage = (pathname, body = {}) => new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port: PORT, path: pathname, method: 'POST',
        headers: {
          Host: `127.0.0.1:${PORT}`, Origin: `http://127.0.0.1:${PORT}`,
          'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data),
          'X-Office-Token': pageToken,
        },
      }, res => {
        let text = '';
        res.on('data', c => { text += c; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(data);
    });

    const agyHooksPath = path.join(tmp, '.gemini', 'config', 'hooks.json');
    fs.mkdirSync(path.dirname(agyHooksPath), { recursive: true });
    fs.writeFileSync(agyHooksPath, JSON.stringify({ 'my-other-hook': { Stop: [{ type: 'command', command: 'echo hi' }] } }, null, 2));

    const planned = await postPage('/setup/hooks/plan');
    assert.strictEqual(planned.status, 200);
    assert.ok(planned.json.agy && planned.json.agy.plan);
    assert.strictEqual(planned.json.agy.plan.changes.length, 5);

    const applied = await postPage('/setup/agy-hooks/apply', { planHash: planned.json.agy.plan.planHash });
    assert.strictEqual(applied.status, 200);
    assert.strictEqual(applied.json.result.written, true);
    const writtenJson = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
    assert.ok(writtenJson['my-other-hook'], 'existing user hooks must be preserved');
    assert.strictEqual(writtenJson['agent-office'].PreToolUse, undefined);
    assert.ok(writtenJson['agent-office'] && writtenJson['agent-office'].PostToolUse[0].matcher === '*');

    const afterInstall = await postPage('/setup/hooks/plan');
    assert.strictEqual(afterInstall.json.agy.plan.changes.length, 0);
    assert.strictEqual(afterInstall.json.agy.uninstall.changes.length, 5);

    const removed = await postPage('/setup/agy-hooks/uninstall', { planHash: afterInstall.json.agy.uninstall.planHash });
    assert.strictEqual(removed.status, 200);
    const afterRemoveJson = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
    assert.ok(afterRemoveJson['my-other-hook'], 'existing user hooks stay after uninstall');
    assert.strictEqual(afterRemoveJson['agent-office'], undefined, 'agent-office hook removed cleanly');

    // Gemini CLI & Codex CLI hooks: plan, apply, verify existing settings/hooks preserved, and uninstall.
    assert.ok(planned.json.providers.claude && planned.json.providers.agy && planned.json.providers.gemini && planned.json.providers.codex);
    const geminiSettingsPath = path.join(tmp, '.gemini', 'settings.json');
    fs.writeFileSync(geminiSettingsPath, JSON.stringify({
      theme: 'Dark',
      hooks: { BeforeTool: [{ matcher: 'shell', hooks: [{ name: 'user-guard', type: 'command', command: 'echo guard' }] }] },
    }, null, 2));

    const planWithGemini = await postPage('/setup/hooks/plan');
    const gApply = await postPage('/setup/provider-hooks/apply', { provider: 'gemini', planHash: planWithGemini.json.providers.gemini.plan.planHash });
    assert.strictEqual(gApply.status, 200);
    const gJson = JSON.parse(fs.readFileSync(geminiSettingsPath, 'utf8'));
    assert.strictEqual(gJson.theme, 'Dark', 'non-hook Gemini settings preserved');
    assert.strictEqual(gJson.hooks.BeforeTool.length, 2, 'user hook group kept alongside office hook');

    const gPlanAfter = await postPage('/setup/hooks/plan');
    assert.strictEqual(gPlanAfter.json.providers.gemini.plan.changes.length, 0);
    const gRemove = await postPage('/setup/provider-hooks/uninstall', { provider: 'gemini', planHash: gPlanAfter.json.providers.gemini.uninstall.planHash });
    assert.strictEqual(gRemove.status, 200);
    const gAfterRemove = JSON.parse(fs.readFileSync(geminiSettingsPath, 'utf8'));
    assert.strictEqual(gAfterRemove.hooks.BeforeTool.length, 1, 'user hook remains after Gemini uninstall');

    const cPlan = await postPage('/setup/hooks/plan');
    const cApply = await postPage('/setup/provider-hooks/apply', { provider: 'codex', planHash: cPlan.json.providers.codex.plan.planHash });
    assert.strictEqual(cApply.status, 200);
    const codexHooksPath = path.join(tmp, '.codex', 'hooks.json');
    const cJson = JSON.parse(fs.readFileSync(codexHooksPath, 'utf8'));
    assert.ok(cJson.hooks && cJson.hooks.PreToolUse && cJson.hooks.SubagentStart);

    // Live signed Gemini & Codex hook invocations -> coordinators appear with their providers.
    const runScript = (script, payload) => {
      const r = spawnSync(process.execPath, [script], { input: JSON.stringify(payload), env, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, `${path.basename(script)} exited ${r.status}: ${r.stderr}`);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), {});
    };
    runScript(GEMINI_HOOK, { hook_event_name: 'BeforeAgent', session_id: 'gem-1', cwd: ws, model: 'gemini-2.5-pro', prompt: 'hi' });
    runScript(CODEX_HOOK, { hook_event_name: 'PreToolUse', session_id: 'cdx-1', cwd: ws, model: 'gpt-5-codex', tool_name: 'apply_patch', tool_input: { path: 'server.js' } });
    const multiState = await getJson('/state');
    assert.ok(multiState.agents.find(a => a.id === 'gemini@local:gem-1' && a.provider === 'gemini'));
    assert.ok(multiState.agents.find(a => a.id === 'codex@local:cdx-1' && a.provider === 'codex'));
  } finally {
    server.kill();
    await new Promise(r => server.once('exit', r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('translateGeminiPayload and translateCodexPayload normalize events cleanly', () => {
  const g1 = translateGeminiPayload({ hook_event_name: 'BeforeTool', session_id: 'g-1', tool_name: 'replace', tool_input: { path: 'a.js' } });
  assert.strictEqual(g1.hook_event_name, 'PreToolUse');
  assert.strictEqual(g1.tool_input.file_path, 'a.js');
  const g2 = translateGeminiPayload({ hook_event_name: 'AfterTool', session_id: 'g-1', tool_name: 'shell', error: 'fail' });
  assert.strictEqual(g2.hook_event_name, 'PostToolUseFailure');
  const g3 = translateGeminiPayload({ hook_event_name: 'AfterAgent', session_id: 'g-1' });
  assert.strictEqual(g3.hook_event_name, 'Stop');

  const c1 = translateCodexPayload({ hook_event_name: 'SubagentStart', session_id: 'c-1', agent_id: 'sub-9', agent_type: 'reviewer' });
  assert.strictEqual(c1.hook_event_name, 'SubagentStart');
  assert.strictEqual(c1.agent_id, 'sub-9');
  assert.strictEqual(c1.agent_type, 'reviewer');
  assert.strictEqual(translateCodexPayload({ hook_event_name: 'UnknownEvent', session_id: 'c-1' }), null);
});

test('setup planAgyHookInstall/applyAgyHookInstall/uninstallAgyHooks reject stale planHash and create backups', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-agy-setup-'));
  const file = path.join(tmp, '.gemini', 'config', 'hooks.json');
  const opts = { home: tmp, dataDir: path.join(tmp, 'data'), repoDir: ROOT, agyHooksFile: file };
  const p1 = setup.planAgyHookInstall(opts);
  assert.strictEqual(p1.changes.length, 5);
  assert.throws(() => setup.applyAgyHookInstall(opts, 'wrong-hash'), err => err.code === 'PLAN_CHANGED');
  const res1 = setup.applyAgyHookInstall(opts, p1.planHash);
  assert.strictEqual(res1.written, true);
  assert.strictEqual(setup.planAgyHookInstall(opts).changes.length, 0);
  const res2 = setup.uninstallAgyHooks(opts);
  assert.strictEqual(res2.written, true);
  assert.ok(res2.backup && fs.existsSync(res2.backup), 'backup file created before overwrite');
  assert.strictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).length, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
});
