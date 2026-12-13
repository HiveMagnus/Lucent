import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
const dir = process.argv[2];
const load = (f) => import(pathToFileURL(resolve(dir, f)).href);
const { handle, selfTest } = await load('session.mjs');
const { default: factory } = await load('ardent.mjs');
assert.ok(selfTest().verified);
let s = { events: [], paused: false };
function send(text) {
  const turn = {
    id: createHash('sha256')
      .update(String(s.events.length) + text)
      .digest('hex'),
    text,
  };
  s = handle({ events: s.events, paused: s.paused, turn });
  return s.result;
}
send('decision define room = Listening room');
send('decision set room = den');
send('decision set genre = jazz');
send('decision set room = kitchen');
assert.deepEqual(
  send('decision history room').evidence.map((e) => e.text),
  ['den', 'kitchen'],
);
assert.equal(send('decision search room = den').matches[0].current, false);
assert.deepEqual(send('decision topics').topics, ['genre', 'room']);
send('decision check room = den');
send('decision check room = den');
const withheld = send('decision show room');
assert.equal(withheld.status, 'unresolved review');
assert.equal(withheld.pending, undefined);
assert.equal(withheld.evidence, undefined);
const review = send('decision review room');
assert.equal(review.evidence, undefined);
const candidate = review.pending[0];
assert.deepEqual(
  send('decision history room').evidence.map((e) => e.text),
  ['den', 'kitchen'],
);
assert.equal(send('decision show room').value, null);
assert.equal(send('decision approve room = ' + candidate.id).value, 'den');
assert.equal(send('decision dispute room').value, null);
assert.equal(send('decision withdraw room').value, null);
assert.equal(send('decision history room').evidence, undefined);
send('decision pause');
assert.equal(send('decision show genre').value, undefined);
send('decision resume');
assert.equal(send('decision show genre').value, 'jazz');
send('decision forget all');
assert.equal(s.events.length, 0);
const plugin = factory(),
  routes = {};
plugin.routes({ get: (name, fn) => (routes[name] = fn) });
const status = () => routes['/status']({ json: (r) => r });
for (const [i, context, caller, prompt] of [
  [1, 'direct', 'a', 'decision set room = den'],
  [2, 'direct', 'b', 'decision check room = kitchen'],
  [3, 'peer', 'a', 'decision check room = kitchen'],
  [4, 'direct', 'a', 'decision check room = kitchen'],
])
  plugin.completedDirectTask({}, { id: String(i), session_id: 'one', caller, prompt, context, state: 'completed' });
assert.equal(status().review, 0);
assert.equal(status().observed, 3);
assert.equal(status().replyChanges, false);
assert.ok(!JSON.stringify(status()).includes('kitchen'));
console.log('PASS: passive observer, speaker separation, private review, rejection, pause, withdrawals and forgetting');
