import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { choose } from '../dist/mechanism.js';
import { routingCase, routingStudy } from '../dist/routing.js';
import { digest } from '../dist/research.js';
function setup(t) {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  const j = new Journal(db);
  j.setMode('observe');
  return j;
}
test('solver receives the task without options, method or key', () => {
  for (let i = 0; i < 192; i++) {
    const p = routingCase('seed', i),
      d = choose(p.input);
    assert.equal(d.mechanism, p.method);
    if (d.mechanism !== 'model') assert.equal('ABCD'[p.choices.indexOf(d.value ?? 'unknown')], p.key);
    assert.equal(choose({ ...p.input, answerKey: p.key }).reason, 'invalid-input');
  }
});
test('ambiguous and unsupported inputs fail closed without leaking content', () => {
  const q = { kind: 'links', start: 'a', terminals: ['b'], records: [{ from: 'a', to: 'b', state: 'current' }] };
  assert.equal(choose(q).value, 'b');
  assert.equal(choose({ ...q, records: [] }).reason, 'missing-link');
  assert.equal(choose({ ...q, records: [...q.records, ...q.records] }).reason, 'conflicting-links');
  assert.equal(choose({ ...q, records: [{ from: 'a', to: 'a', state: 'current' }] }).reason, 'cycle');
  assert.equal(
    choose({ kind: 'calculation', initial: Number.MAX_SAFE_INTEGER, steps: [{ op: 'add', operand: 1 }] }).reason,
    'unsafe-integer',
  );
  assert.equal(
    choose({ kind: 'memory', key: 'foo', revision: 2, entries: [{ key: 'foo', revision: 3, value: 'bar' }] }).reason,
    'missing-memory',
  );
  assert.equal(choose({ kind: 'language', request: 'choose a tool' }).mechanism, 'model');
  assert.equal(choose(null).mechanism, 'abstain');
});
test('learn only from development, lock before fresh cases, account for both calls and keep the baseline', async (t) => {
  const j = setup(t),
    id = randomUUID();
  const r = await routingStudy(
    j,
    id,
    'management',
    'fixture',
    async () => ({ model: 'fixture', text: 'A', inputTokens: 12, outputTokens: 1 }),
    AbortSignal.timeout(5000),
    4,
  );
  const events = [];
  for (;;) {
    const page = j.events(id, events.at(-1)?.seq ?? 0, 500);
    events.push(...page);
    if (page.length < 500) break;
  }
  const all = (kind) => events.filter((e) => e.kind === kind);
  assert.equal(all('request').length, 384);
  assert.equal(all('routing_case').length, 192);
  assert.equal(r.primary.n, 96);
  assert.equal(r.transfer.n, 48);
  const locked = all('routing_lock')[0].seq;
  const seed = all('reveal')[0].data.seed;
  for (const e of all('routing_choice')) {
    assert.equal(e.seq < locked, e.data.batch === 0);
    assert.ok(e.seq < all('request').find((v) => v.data.id === e.data.id).seq);
  }
  for (const e of all('request')) {
    const { id, call, batch } = e.data;
    const r = all('routing_case').find((v) => v.data.id === id).data;
    const receipt = all('response').find((v) => v.data.call === call && v.data.batch === batch);
    assert.equal(receipt.data.commitment, digest([seed, id, call, r.answers[call % 2]]));
  }
  assert.equal(j.state().active, null);
  assert.equal(r.activation, false);
});
test('loss of telemetry prevents a routing report', async (t) => {
  const j = setup(t),
    id = randomUUID();
  await assert.rejects(
    routingStudy(
      j,
      id,
      'management',
      'fixture',
      async () => ({ model: 'other', text: 'A', inputTokens: 12, outputTokens: 1 }),
      AbortSignal.timeout(5000),
    ),
  );
  assert.equal(j.lastEvent(id, 'routing_summary'), null);
});
import { dispatch } from '../dist/mechanism.js';
test('dispatch calls the host only for language tasks, and never on cancellation', async () => {
  let calls = 0;
  const language = async () => {
    calls++;
    return 'model answer';
  };
  for (let i = 144; i < 192; i++) {
    const p = routingCase('scope', i);
    const result = await dispatch(p.input, language, AbortSignal.timeout(1000));
    assert.equal(result.mechanism, p.method);
    assert.equal(result.modelCalls, p.method === 'model' ? 1 : 0);
  }
  await assert.rejects(dispatch({ kind: 'language', request: 'Hello' }, language, AbortSignal.abort()));
  assert.equal(calls, 8);
});
