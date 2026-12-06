'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { geminiCall, nearMissShape, commandShape } = require('../lib/external-cli');

// [command, kind, prompt, model?]
const POSITIVE = [
  // Forms the old parser already recognised.
  ['gemini -p "fix the bug"', 'gemini', 'fix the bug'],
  ['agy -p "review this"', 'agy', 'review this'],
  ['gemini --prompt="x y"', 'gemini', 'x y'],
  ['cd D:/repo && gemini -m gemini-3-pro -p "explain"', 'gemini', 'explain', 'gemini-3-pro'],
  ["& 'C:\\tools\\gemini.cmd' -p 'quoted ''inner'''", 'gemini', "quoted 'inner'"],
  ['GEMINI_API_KEY=abc gemini -p "x"', 'gemini', 'x'],
  ["$p = @'\nmulti\nline\n'@\ngemini -p $p", 'gemini', '$p'],
  // Prompt without -p.
  ['gemini "summarise README.md"', 'gemini', 'summarise README.md'],
  ['agy --model gemini-4 "do it"', 'agy', 'do it', 'gemini-4'],
  ['cat notes.md | gemini', 'gemini', null],
  ['Get-Content a.txt | agy -m x', 'agy', null, 'x'],
  ['gemini < prompt.txt', 'gemini', null],
  ['agy --print "one shot" --output-format json', 'agy', 'one shot'],
  // Prefixes.
  ['$out = gemini -p "x"', 'gemini', 'x'],
  ['$out += agy -p "y"', 'agy', 'y'],
  ['(gemini -p "z")', 'gemini', 'z'],
  ['. gemini -p "dot"', 'gemini', 'dot'],
  ['env FOO=1 gemini -p "e"', 'gemini', 'e'],
  ['timeout 300 gemini -p "t"', 'gemini', 't'],
  ['time agy -p "t2"', 'agy', 't2'],
  ['cmd /c gemini -p "c"', 'gemini', 'c'],
  ['cmd /c "agy -p c2"', 'agy', 'c2'],
  ['call gemini.cmd -p "k"', 'gemini', 'k'],
  // Wrappers.
  ['npx -y @google/gemini-cli -p "via npx"', 'gemini', 'via npx'],
  ['npx @google/gemini-cli@0.9.0 "versioned"', 'gemini', 'versioned'],
  ['node C:/Users/x/AppData/Roaming/npm/node_modules/@google/gemini-cli/gemini.js -p "n"', 'gemini', 'n'],
  ["Start-Process gemini -ArgumentList '-p','sp' -NoNewWindow -Wait", 'gemini', 'sp'],
  ['Start-Process -FilePath agy -ArgumentList "-p sp2" -Wait', 'agy', 'sp2'],
  // Nested shells.
  ['pwsh -NoProfile -Command "gemini -p nested"', 'gemini', 'nested'],
  ["bash -c 'agy -p inner'", 'agy', 'inner'],
  ['powershell -c "bash -c \'gemini -p deep\'"', 'gemini', 'deep'],
];

const NEGATIVE = [
  'gemini',                              // interactive session
  'git commit -m "gemini"',
  'echo gemini',
  'grep agy file.txt',
  'agy --version',
  'gemini --help',
  'C:/tools/gemini/run.exe -p x',        // path contains gemini, command is not it
  'gemini -i "x"',
  'gemini --prompt-interactive "x"',
  'strategy run',
  'npm run build --legacy',
  'agy mcp list',
  'gemini extensions install foo',
  'gemini -m gemini-3-pro',              // flags only, no prompt: interactive
  'agy models',
  'cat gemini.txt',
  'pwsh -c "pwsh -c \'bash -c \\"gemini -p too-deep\\"\'"', // more than 2 nesting levels
];

test(`recognises ${POSITIVE.length} non-interactive call forms`, () => {
  assert.ok(POSITIVE.length >= 20);
  for (const [cmd, kind, prompt, model] of POSITIVE) {
    const call = geminiCall(cmd);
    assert.ok(call, `not recognised: ${cmd}`);
    assert.strictEqual(call.kind, kind, cmd);
    assert.strictEqual(call.prompt, prompt, cmd);
    if (model !== undefined) assert.strictEqual(call.model, model, cmd);
  }
});

test(`ignores ${NEGATIVE.length} commands that are not calls`, () => {
  assert.ok(NEGATIVE.length >= 10);
  for (const cmd of NEGATIVE) assert.strictEqual(geminiCall(cmd), null, `wrongly recognised: ${cmd}`);
});

test('a prompt with regex characters and separators inside quotes stays one prompt', () => {
  const call = geminiCall('gemini -p "a; b | c && (d)" ; echo done');
  assert.strictEqual(call.prompt, 'a; b | c && (d)');
});

test('commandShape keeps no values', () => {
  const shape = commandShape('GEMINI_API_KEY=abc gemini fix the export for ACME');
  assert.strictEqual(shape, 'ENV= CMD:gemini WORD WORD WORD WORD WORD');
  for (const v of ['abc', 'fix', 'ACME']) assert.ok(!shape.includes(v), v);
  assert.strictEqual(commandShape('gemini --model=secret-model -y "the prompt"'), 'CMD:gemini --model= -y STR');
});

test('nearMissShape reports a gemini call with arguments that is not recognised', () => {
  assert.strictEqual(nearMissShape('gemini --yolo --sandbox'), 'CMD:gemini --yolo --sandbox');
  assert.strictEqual(nearMissShape('gemini -p "recognised"'), null);
  assert.strictEqual(nearMissShape('gemini'), null, 'a bare interactive call is intended, not a miss');
  assert.strictEqual(nearMissShape('gemini --version'), null);
  assert.strictEqual(nearMissShape('echo gemini'), null);
});
