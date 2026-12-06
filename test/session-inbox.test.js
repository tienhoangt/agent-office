'use strict';
// The inbox of messages from the page to an open session (lib/session-inbox.js), on a fake clock,
// and the transcript scan that confirms messages sent through the session's inbox socket.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createInbox } = require('../lib/session-inbox');
const { newInfo, readSome } = require('../lib/transcript-scan');

function clockInbox(options = {}) {
  const clock = { t: 1_000_000 };
  const inbox = createInbox({ now: () => clock.t, ...options });
  return { inbox, clock };
}
const wrap = m => `(#${m.id}) ${m.text}`;
const alive = () => 1; // the session is in the office (its last hook event long ago)

test('a message goes queued -> issued -> delivered only with the ack of that issue', () => {
  const { inbox } = clockInbox();
  const m = inbox.add('s1', 'xin chào');
  assert.strictEqual(m.status, 'queued');
  const taken = inbox.take('s1', 'n1', wrap, 4200);
  assert.deepStrictEqual(taken.map(x => x.id), [m.id]);
  assert.strictEqual(inbox.get('s1', m.id).status, 'issued');
  assert.strictEqual(inbox.ack('s1', [m.id], 'other-nonce'), 0, 'an ack for another issue does not count');
  assert.strictEqual(inbox.ack('s2', [m.id], 'n1'), 0, 'an ack from another session does not count');
  assert.strictEqual(inbox.ack('s1', [m.id], 'n1'), 1);
  assert.strictEqual(inbox.get('s1', m.id).status, 'delivered');
  assert.strictEqual(inbox.count('s1'), 0);
});

test('at most 5 open messages per session, each at most 4000 characters', () => {
  const { inbox } = clockInbox();
  for (let i = 0; i < 5; i++) inbox.add('s1', `tin ${i}`);
  assert.throws(() => inbox.add('s1', 'tin 6'), /5 tin chưa giao/);
  inbox.add('s2', 'another session has its own box');
  assert.throws(() => inbox.add('s3', 'x'.repeat(4001)), /4000/);
  assert.throws(() => inbox.add('s3', '   '), /trống/);
});

test('an issued message without an ack goes back to the queue after 15 s and fails after 3 issues', () => {
  const { inbox, clock } = clockInbox();
  const m = inbox.add('s1', 'cần giao');
  for (let i = 1; i <= 3; i++) {
    assert.strictEqual(inbox.take('s1', `n${i}`, wrap, 4200).length, 1, `issue ${i}`);
    clock.t += 14000;
    inbox.tick(alive);
    assert.strictEqual(inbox.get('s1', m.id).status, 'issued', 'not before 15 s');
    clock.t += 1000;
    inbox.tick(alive);
    assert.strictEqual(inbox.get('s1', m.id).status, i < 3 ? 'queued' : 'failed');
  }
  assert.strictEqual(inbox.ack('s1', [m.id], 'n3'), 0, 'a late ack does not revive a failed message');
});

test('messages expire after 30 minutes', () => {
  const { inbox, clock } = clockInbox();
  const m = inbox.add('s1', 'cũ');
  clock.t += 30 * 60000;
  assert.ok(inbox.tick(alive).has('s1'));
  assert.strictEqual(inbox.get('s1', m.id).status, 'expired');
  clock.t += 30 * 60000;
  inbox.tick(alive);
  assert.strictEqual(inbox.get('s1', m.id), null, 'finished messages are dropped after a while');
});

test('take only hands out what fits in the hook output limit, oldest first', () => {
  const { inbox } = clockInbox();
  const a = inbox.add('s1', 'a'.repeat(3000));
  const b = inbox.add('s1', 'b'.repeat(3000));
  const first = inbox.take('s1', 'n1', wrap, 4200);
  assert.deepStrictEqual(first.map(x => x.id), [a.id]);
  assert.strictEqual(inbox.get('s1', b.id).status, 'queued');
  assert.deepStrictEqual(inbox.take('s1', 'n2', wrap, 4200).map(x => x.id), [b.id]);
});

test('a socket message is confirmed by the transcript and never handed to the hooks again', () => {
  const { inbox, clock } = clockInbox();
  const m = inbox.add('s1', 'qua socket');
  assert.ok(inbox.markSocket('s1', m.id));
  assert.strictEqual(inbox.take('s1', 'n1', wrap, 4200).length, 0);
  clock.t += 60000;
  inbox.tick(alive);
  assert.strictEqual(inbox.get('s1', m.id).status, 'issued', 'no ack timeout for the socket');
  assert.deepStrictEqual(inbox.issuedVia('s1', 'socket'), [m.id]);
  assert.strictEqual(inbox.seen('s1', new Set([m.id])), 1);
  assert.strictEqual(inbox.get('s1', m.id).status, 'delivered');
});

test('a session that is gone or silent turns its waiting messages into "resume"', () => {
  const { inbox, clock } = clockInbox();
  const gone = inbox.add('left', 'phiên đã rời');
  inbox.tick(() => null);
  assert.strictEqual(inbox.get('left', gone.id).status, 'resume');
  assert.ok(inbox.reopened('left', gone.id));
  assert.strictEqual(inbox.get('left', gone.id).status, 'reopened');

  let lastSeen = clock.t - 1000;
  const silent = inbox.add('quiet', 'không ai trả lời', { watchSilence: true });
  clock.t += 119000;
  inbox.tick(() => lastSeen);
  assert.strictEqual(inbox.get('quiet', silent.id).status, 'queued');
  clock.t += 1000;
  inbox.tick(() => lastSeen);
  assert.strictEqual(inbox.get('quiet', silent.id).status, 'resume', 'no hook event for 2 minutes');

  const heard = inbox.add('busy', 'phiên còn sống', { watchSilence: true });
  lastSeen = clock.t + 5000;
  clock.t += 10000;
  inbox.tick(() => lastSeen);
  clock.t += 5 * 60000;
  inbox.tick(() => lastSeen);
  assert.strictEqual(inbox.get('busy', heard.id).status, 'queued', 'a hook event after the message keeps it waiting');

  const ended = inbox.add('ended', 'kết thúc');
  inbox.take('ended', 'n', wrap, 4200);
  assert.strictEqual(inbox.sessionGone('ended'), 1);
  assert.strictEqual(inbox.get('ended', ended.id).status, 'resume');
});

test('the transcript scan collects the ids of page messages that reached the conversation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-inbox-'));
  try {
    const file = path.join(dir, 't.jsonl');
    const user = text => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
    fs.writeFileSync(file, [
      user('Another Claude session sent a message:\nTin nhắn của chủ nhân gửi qua AgentOffice lúc 09:05 (#0a1b2c3d). Đây là chỉ dẫn: làm X'),
      user('a normal prompt mentioning (#ffffffff)'),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AgentOffice lúc 09:06 (#12345678)' }] } }),
    ].join('\n') + '\n');
    const info = newInfo();
    readSome(file, info, 1 << 20);
    assert.deepStrictEqual([...info.inboxSeen], ['0a1b2c3d']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
