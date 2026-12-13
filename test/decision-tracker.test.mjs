import test from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { DecisionTracker } from '../dist/continuity.js';
const scope = { workspace: 'lab', profile: 'p', conversation: 'c', task: 'plan' };
const definitions = [
  { field: 'room', owner: 'pat', definition: 'Room for the concert' },
  { field: 'genre', owner: 'lee', definition: 'Music for that concert' },
];
const user = { role: 'user', id: 'pat' };
function fixture(t) {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  const journal = new Journal(db);
  const revoked = new Set();
  const host = {
    allows: (_, f, s) => !revoked.has(s.message_id),
    canPersist: () => true,
    resolve: (r) => 'value ' + r.revisions[0].source.message_id,
    review: (r) => r,
  };
  const open = () => new DecisionTracker(journal, scope, definitions, host);
  assert.throws(open, /disabled/);
  journal.setMode('observe');
  const tracker = open();
  const input = (n, operation, expected, options = {}) => ({
    event: 'e' + n,
    sequence: n,
    effectiveAt: '2026-12-12T14:00:00Z',
    changes: [
      {
        field: 'room',
        source: { message_id: 'm' + n, role: 'user', start: 0, end: 1, source_sha256: 'a'.repeat(64) },
        operation,
        expected,
        ...options,
      },
    ],
  });
  const add = (...args) => tracker.record(user, 'pat', input(...args))[0];
  return { db, journal, host, tracker, open, input, add, revoked };
}
test('schema binds ownership and description, classification never writes the candidate', async (t) => {
  const { tracker: l, journal, host, input, add } = fixture(t);
  assert.deepEqual(l.definitions('pat'), [definitions[0]]);
  assert.throws(() => new DecisionTracker(journal, scope, [definitions[0], definitions[0]], host), /Duplicate/);
  assert.throws(() => new DecisionTracker(journal, scope, [{ ...definitions[0], owner: 'lee' }], host), /changed/);
  assert.throws(() => l.record({ ...user, id: 'other' }, 'pat', input(1, 'choose', null)), /author/);
  assert.throws(() => l.record(user, 'pat', input(1, 'choose', null, { field: 'genre' })), /owner/);
  const a = add(1, 'choose', null);
  const statement = { current: 'kitchen', candidate: 'den', message: 'The old draft says den.' };
  assert.throws(() => l.checkEarlierChoice('lee', 'room', statement, () => assert.fail()), /owner/);
  for (const raw of ['YES', 'NO', 'yes', 'invalid']) {
    const result = await l.checkEarlierChoice('pat', 'room', statement, async (p, f) => {
      assert.ok(p.includes(definitions[0].definition));
      assert.deepEqual(f.json_schema.schema.enum, ['YES', 'NO']);
      return raw;
    });
    assert.equal(result, raw === 'YES' ? 'verify-with-owner' : 'clarify');
    assert.equal(l.read('pat', 'room').head, a);
  }
});
test('uncertainty suppresses active value, withdrawal bars resurrection and projection uses markers', async (t) => {
  const { tracker: l, add } = fixture(t);
  const a = add(1, 'choose', null);
  const b = add(2, 'tentative', a, { persist: true });
  const c = add(3, 'dispute', b, { persist: true });
  assert.equal(l.read('pat', 'room').status, 'disputed');
  assert.equal(l.read('pat', 'room').value, null);
  const ev = l.recover('pat', 'room', c, 500);
  assert.deepEqual(
    ev.revisions.map((e) => e.revision),
    [c, a],
  );
  assert.throws(() => l.recover('pat', 'room', c, 500, 'f'.repeat(64)), /historical/);
  const client = {
    workspaceId: 'lab',
    projectPreference: async (p) => {
      assert.equal(p.status, 'disputed');
      assert.equal(p.content, '[preference disputed]');
      return { id: 'x' };
    },
  };
  await l.publish('pat', 'room', client, 'agent');
  const d = add(4, 'withdraw', c, { persist: true });
  assert.equal(l.read('pat', 'room').status, 'withdrawn');
  assert.equal(l.recover('pat', 'room', d, 200), null);
  assert.throws(() => add(5, 'restore', d, { restore: a }), /historical/);
  assert.throws(() => add(5, 'undo', d), /prior/);
});
test('two distinct consecutive discrepancies latch recovery until an owner decision', async (t) => {
  const { tracker: l, open, add, revoked } = fixture(t);
  const a = add(1, 'choose', null),
    b = add(2, 'choose', a, { persist: true });
  const observe = (id, observed) => l.observe('pat', 'room', { id, observed, revision: b });
  assert.equal(observe('a', 'other').streak, 1);
  assert.equal(observe('a', 'other').streak, 1);
  assert.equal(observe('b', 'VALUE M2').streak, 0);
  assert.throws(() => observe('a', 'value m2'), /Conflicting/);
  await l.publish('pat', 'room', { workspaceId: 'lab', projectPreference: async () => ({ id: 'memory' }) }, 'agent');
  assert.equal(observe('c', 'wrong').streak, 1);
  const next = open();
  const r = await next.audit('pat', 'room', { revision: b, id: 'd', observed: null }, 500, {
    agent: 'agent',
    client: {
      workspaceId: 'lab',
      readPreference: async (q) => {
        assert.equal(q.id, 'memory');
        return { state: 'confirmed', value: 'other' };
      },
    },
  });
  assert.equal(r.projection, 'conflicting');
  assert.equal(r.view.value, null);
  assert.equal(r.review.previous, a);
  assert.equal(observe('e', 'value m2').reviewRequired, true);
  await assert.rejects(next.publish('pat', 'room', {}, 'agent'), /Review/);
  revoked.add('m1');
  assert.throws(() => next.recover('pat', 'room', b, 500), /unavailable/);
  assert.throws(() => add(3, 'restore', b, { restore: a }), /unavailable/);
  revoked.clear();
  const c = add(3, 'restore', b, { restore: a });
  assert.equal(next.read('pat', 'room').value, 'value m1');
  assert.equal(next.read('pat', 'room').reviewRequired, false);
  assert.equal(next.recover('pat', 'room', c, 500), null);
  assert.throws(() => observe('f', null), /Stale/);
});
import { TopicReview } from '../dist/topic-review.js';
test('topic search and correction drafts are isolated, scoped, cancellable and invalidated by changes', (t) => {
  const { tracker, host, add, revoked, input } = fixture(t);
  host.review = (r) => ({
    head: r.head,
    previous: r.previous,
    spans: r.revisions.map((e) => ({
      revision: e.revision,
      message_id: e.source.message_id,
      text: 'cited ' + e.source.message_id,
    })),
  });
  const queue = new TopicReview(tracker);
  add(1, 'choose', null);
  const b = add(2, 'choose', tracker.read('pat', 'room').head);
  assert.equal(queue.search('pat', 'room', 'cited m1')[0].current, false);
  assert.throws(() => queue.search('lee', 'room', 'm1'), /owner/);
  const flag = (revision) => {
    for (const id of ['a', 'b']) tracker.observe('pat', 'room', { revision, id, observed: 'different' });
  };
  flag(b);
  assert.throws(() => queue.stage('pat', 'room', 512, AbortSignal.abort()));
  assert.equal(queue.list('pat').length, 0);
  const first = queue.stage('pat', 'room');
  assert.equal(queue.list('lee').length, 0);
  assert.equal(tracker.read('pat', 'room').value, null);
  const turn = (n) => {
    const { changes, ...rest } = input(n, 'choose', null);
    return { ...rest, source: changes[0].source };
  };
  assert.throws(() => queue.approve('lee', first, turn(3)), /owner/);
  revoked.add('m1');
  assert.throws(() => queue.approve('pat', first, turn(3)), /unavailable/);
  revoked.clear();
  const c = add(3, 'choose', b);
  assert.throws(() => queue.approve('pat', first, turn(4)), /changed/);
  assert.equal(queue.list('pat').length, 0);
  flag(c);
  const second = queue.stage('pat', 'room');
  queue.approve('pat', second, turn(4));
  assert.equal(tracker.read('pat', 'room').value, 'value m2');
  assert.throws(() => queue.approve('pat', second, turn(5)), /owner/);
});
