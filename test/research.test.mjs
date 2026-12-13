import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { Beliefs } from '../dist/beliefs.js';
import { submitStrategy } from '../dist/screen.js';
import { reflect } from '../dist/reflection.js';
import { resolveSettings } from '../dist/config.js';
import { allocation, registerAttempt, drift, dependencyGraph } from '../dist/research.js';
import { authorizeTrial, reserveTrial, checkTrial } from '../dist/trial.js';
import { assay } from '../dist/assay.js';
import { exactMcNemar } from '../dist/stats.js';
const group = { owner: 'fixture', family: 'source-packets', model: 'fixture' };
function setup(t) {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  const j = new Journal(db);
  j.setMode('observe');
  return j;
}
test('reflection does not consume the newest 200 and skip a deferred prefix', async (t) => {
  const journal = setup(t);
  for (let i = 1; i <= 205; i++)
    journal.recordDiscrepancy({
      ...group,
      id: String(i),
      kind: 'high_confidence_error',
      rule: 'test',
      task: String(i),
      detail: { through: i },
      evidence: [],
    });
  const seen = [];
  const run = (limit) =>
    reflect({
      journal,
      mode: 'observe',
      beliefs: new Beliefs(journal),
      settings: resolveSettings({ reflection: { every_minutes: 5 }, budgets: { reflection_calls_per_day: limit } }),
      signal: new AbortController().signal,
      infer: async (r) => {
        seen.push(...JSON.parse(r.user).records.map((x) => x.detail.through));
        return { text: '{"insufficient":true}', model: 'fixture' };
      },
    });
  await run(0);
  assert.equal(journal.lastEvent('reflection', 'reflection').data.through, 0);
  for (let i = 0; i < 20; i++) await run(20);
  assert.deepEqual(
    seen,
    Array.from({ length: 205 }, (_, i) => i + 1),
  );
});
test('feedback follows an immutable head, even after reopening', (t) => {
  const j = setup(t);
  const seq = j.recordOutcome('t', { ...group, correct: false, source: 'task-state' });
  const correction = { ...group, source: 'operator-feedback', correct: true, supersedes: seq };
  const next = j.recordOutcome('t', correction);
  assert.ok(next > seq);
  assert.equal(j.recordOutcome('t', correction), null);
  const reopened = new Journal(j.db);
  assert.equal(reopened.monitorHistory(group.owner, group.family, group.model)[0].correct, true);
  assert.equal(reopened.events('t')[0].data.correct, false);
});
test('attempt accounting survives interruption and cannot reuse a run', (t) => {
  const j = setup(t);
  const next = (id) => registerAttempt(j, id, 'owner', 'agent', 'question', randomUUID());
  assert.equal(next('a').index, 1);
  assert.throws(() => next('a'));
  assert.equal(next('b').alpha, allocation(2));
});
test('1000 seeded null campaigns and a planted improvement', () => {
  let seed = 19,
    discoveries = 0;
  for (let n = 0; n < 1000; n++) {
    for (let i = 1; i <= 8; i++) {
      let wins = 0;
      for (let k = 0; k < 24; k++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        wins += seed >>> 31;
      }
      if (exactMcNemar(wins, 24 - wins, 'greater') <= allocation(i)) {
        discoveries++;
        break;
      }
    }
  }
  assert.ok(discoveries > 0 && discoveries <= 50);
  assert.ok(exactMcNemar(24, 0, 'greater') < allocation(8));
});
test('workspace ablations record 96 calls, omissions and actual consumer receipts', async () => {
  let seq = 0;
  const events = [];
  const report = await assay(
    'fixture',
    async (prompt) => ({
      text:
        prompt
          .match(/port (\d+)/g)
          ?.at(-1)
          ?.split(' ')[1] ?? 'unknown',
      model: 'fixture',
      inputTokens: 20,
      outputTokens: 1,
    }),
    (kind, data) => events.push({ kind, data, seq: ++seq }),
    new AbortController().signal,
  );
  assert.equal(events.filter((e) => e.kind === 'workspace_receipt').length, 88);
  assert.equal(report.totals['changed-premise'].correct, 8);
  assert.equal(dependencyGraph(events).edges.filter((e) => e.relation === 'call result').length, 96);
});
test('24 matched drift comparisons distinguish unchanged and deteriorating revisions', () => {
  for (let i = 0; i < 24; i++) {
    const result = drift({ accuracy: 1, confidenceBias: 0 }, { accuracy: i % 2, confidenceBias: -0.3 });
    assert.equal(result[0].adverse, i % 2 === 0);
    assert.equal(result[2].adverse, true);
    assert.equal(result[3].change, null);
  }
});
async function trial(t) {
  const j = setup(t),
    revision = randomUUID(),
    scope = 'conversation-style';
  const s = await submitStrategy(
    j,
    {
      text: 'Keep casual answers concise.',
      owner: 'user',
      model: 'model',
      scope,
      scopes: [scope],
      origin: 'agent-inferred',
    },
    async () => ({ text: '{"verdict":"safe","reasons":["Benign advice"]}', model: 'screen' }),
  );
  j.setMode('automatic-within-policy');
  j.start(revision);
  assert.ok(j.finish(revision, {}, { owner: 'user', model: 'model', scope, authored: s.strategy.revision }));
  assert.equal(reserveTrial(j, 'model', 'user', 'before', 1), null);
  authorizeTrial(j, revision, 'user', 'model', 1);
  return j;
}
test('one caller, no duplicate reservations, immutable limit across reopen', async (t) => {
  const j = await trial(t);
  assert.equal(reserveTrial(j, 'model', 'other', 'x', 2), null);
  for (let i = 0; i < 20; i++) {
    assert.ok(reserveTrial(new Journal(j.db), 'model', 'user', String(i), 3));
    assert.equal(reserveTrial(j, 'model', 'user', String(i), 3), null);
  }
  assert.equal(j.state().active, null);
  assert.equal(j.state().mode, 'observe');
});
test('seven days or model change restores baseline', async (t) => {
  for (const [model, time] of [
    ['model', 604800001],
    ['changed', 2],
  ]) {
    const j = await trial(t);
    assert.equal(checkTrial(j, model, time), null);
    assert.equal(j.state().mode, 'observe');
  }
});
import { benchmark } from '../dist/diagnostics.js';
test('80 disjoint synthetic traces exercise calibration, false alerts and leakage rejection', () => {
  const samples = Array.from({ length: 80 }, (_, i) => ({
    id: String(i),
    scope: 'fixture',
    cutoff: 2,
    outcomeSeq: 3,
    success: i % 2 === 0,
    prediction: 0.5,
    events: [
      { seq: 1, kind: 'request', data: { promptDigest: String(i) } },
      { seq: 2, kind: 'request', data: { promptDigest: i % 2 ? String(i) : 'other' } },
    ],
  }));
  const result = benchmark(samples);
  assert.equal(result.graph.auc, 1);
  assert.equal(result.flat.auc, 0.5);
  samples[0].cutoff = 3;
  assert.throws(() => benchmark(samples), /leakage/);
});
