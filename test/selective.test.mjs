import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { decideConflict, scenario, selectiveStudy } from '../dist/selective.js';

const row = (key, value, current) => ({ key, value, current });
const reply = (text) => ({ text, model: 'fixture', inputTokens: 21, outputTokens: 2 });
function store(t) {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  const journal = new Journal(db);
  journal.setMode('observe');
  return journal;
}
test('only conflict at the exact target triggers a proposed review', () => {
  const records = [row('A', 'red', true), row('A-1', 'green', false), row('A', 'red', false)];
  assert.equal(decideConflict('A', records), 'continue');
  assert.equal(decideConflict('B', records), 'insufficient');
  assert.equal(decideConflict('A', [...records, row('A', 'blue', false)]), 'reorient');
  assert.equal(decideConflict('A', [...records, row('A', 'blue', true)]), 'insufficient');
});
test('balanced allocation, unique synthetic problems and independently recovered keys', () => {
  const cases = Array.from({ length: 144 }, (_, i) => scenario('frozen', i));
  assert.equal(new Set(cases.map((p) => p.prompt)).size, 144);
  assert.equal(cases.filter((p) => p.choice === 'reorient').length, 72);
  for (const [i, p] of cases.entries()) {
    assert.deepEqual(p, scenario('frozen', i));
    const target = p.prompt.match(/reference (R\d+)/)[1];
    const label = p.transfer
      ? JSON.parse(p.prompt.split('\n')[2]).find((r) => r.ref === target && r.edition === 'renewal').label
      : p.prompt
          .split('\n')
          .find((l) => l.startsWith(target + ' | current | '))
          .split(' | ')[2];
    assert.ok(p.prompt.includes(p.key + ') ' + label + '\n'));
  }
});
test('one decision per case, paired repeat and neutral controls, no policy activation', async (t) => {
  const j = store(t),
    run = randomUUID();
  let calls = 0;
  const report = await selectiveStudy(
    j,
    run,
    'management',
    'fixture',
    async (prompt) => {
      calls++;
      if (prompt.includes('Previous choice')) assert.match(prompt, /Previous choice \(unverified\): A/);
      return reply('A');
    },
    AbortSignal.timeout(5000),
    4,
  );
  assert.equal(calls, 576);
  assert.equal(report.primary.repeat.repairs, 0);
  assert.equal(report.supported, false);
  assert.equal(report.primary.scores.find((r) => r.strategy === 'selective').calls, 144);
  assert.equal(report.primary.scores.find((r) => r.strategy === 'matched').calls, 144);
  assert.equal(j.state().active, null);
  assert.ok(j.lastEvent(run, 'analysis_lock').seq < j.lastEvent(run, 'reveal').seq);
  assert.ok(j.lastEvent(run, 'reveal').seq < j.lastEvent(run, 'selective_case').seq);
  const events = j.events(run, 0, 500);
  for (const r of events.filter((e) => e.kind === 'request' && e.data.arm === 'repeat')) {
    const first = events.find((e) => e.kind === 'request' && e.data.id === r.data.id && e.data.arm === 'initial');
    assert.equal(first.data.promptDigest, r.data.promptDigest);
  }
});
test('mismatched identity, budget interruption and missing metering prevent a decision', async (t) => {
  const j = store(t);
  for (const bad of [{ model: 'different' }, { inputTokens: null }, { text: '' }]) {
    const run = randomUUID();
    await assert.rejects(
      selectiveStudy(
        j,
        run,
        'management',
        'fixture',
        async () => ({ ...reply('A'), ...bad }),
        AbortSignal.timeout(5000),
      ),
    );
    assert.equal(j.lastEvent(run, 'selective_summary'), null);
  }
  const ac = new AbortController();
  const run = randomUUID();
  await assert.rejects(
    selectiveStudy(
      j,
      run,
      'management',
      'fixture',
      async () => {
        ac.abort();
        return reply('A');
      },
      ac.signal,
    ),
  );
  assert.equal(j.lastEvent(run, 'reveal'), null);
});

import { filteringStudy, prune, route } from '../dist/filtering.js';
test('filtering preserves unresolved records and controls have the same length', () => {
  const active = { from: 'a', to: 'b', state: 'current' };
  const expired = { from: 'a', to: 'c', state: 'expired' };
  assert.deepEqual(prune([active, expired], 'filter'), [active]);
  assert.deepEqual(prune([expired], 'filter'), [expired]);
  assert.equal(prune([expired, active, active], 'filter').length, 3);
  for (let i = 0; i < 144; i++) {
    const p = route('fixed', i);
    assert.equal(p.prompts.original, p.prompts.repeat);
    assert.equal(p.prompts.sham.length, p.prompts.filter.length);
    assert.ok(!p.prompts.filter.includes('expired |') && !p.prompts.filter.includes('[expired]'));
    assert.ok(p.prompts.sham.includes('expired'));
  }
});
test('576 calls across six batches compare filtering and matched removal without activation', async (t) => {
  const j = store(t),
    id = randomUUID();
  let calls = 0;
  const result = await filteringStudy(
    j,
    id,
    'management',
    'fixture',
    async () => {
      calls++;
      return reply('B');
    },
    AbortSignal.timeout(5000),
    3,
  );
  assert.equal(calls, 576);
  assert.equal(result.primary.scores[0].n, 96);
  assert.equal(result.transfer.scores[0].n, 48);
  assert.equal(result.supported, false);
  assert.equal(j.state().active, null);
  assert.equal(result.definition.alpha, 0.05 / 6);
});

import { digest } from '../dist/research.js';
import { random } from '../dist/corpus/random.js';
import { secondPass } from '../dist/selective.js';

test('all prompt hashes and sealed observations reconstruct from the revealed seed across journal pages', async (t) => {
  for (const [study, kind] of [
    [filteringStudy, 'filtering'],
    [selectiveStudy, 'selective'],
  ]) {
    const j = store(t),
      id = randomUUID();
    await study(j, id, 'management', 'fixture', async () => reply('D'), AbortSignal.timeout(10000), 4);
    const events = [];
    for (;;) {
      const page = j.events(id, events.at(-1)?.seq ?? 0, 200);
      events.push(...page);
      if (page.length < 200) break;
    }
    const { seed } = j.lastEvent(id, 'reveal').data;
    const plan = random(seed).shuffle(
      Array.from({ length: 144 }, (_, i) => (kind === 'filtering' ? route(seed, i) : scenario(seed, i))),
    );
    assert.equal(digest(plan), j.lastEvent(id, 'analysis_lock').data.assignments);
    const cases = new Map(events.filter((e) => e.kind === kind + '_case').map((e) => [e.data.id, e.data]));
    const responses = new Map(
      events.filter((e) => e.kind === 'response').map((e) => [[e.data.batch, e.data.call].join('/'), e.data]),
    );
    assert.equal(cases.size, 144);
    assert.equal(responses.size, 576);
    for (const { data } of events.filter((e) => e.kind === 'request')) {
      const p = plan.find((item) => item.id === data.id);
      const row = cases.get(data.id);
      const expected =
        kind === 'filtering'
          ? p.prompts[data.arm]
          : ['repeat', 'initial'].includes(data.arm)
            ? p.prompt
            : secondPass(p.prompt, row.cells.initial.score.normalized, data.arm);
      assert.equal(data.promptDigest, digest(expected));
      assert.equal(
        responses.get([data.batch, data.call].join('/')).commitment,
        digest([seed, data.id, data.arm, row.cells[data.arm]]),
      );
    }
  }
});

import { verifyRoutePrompt } from '../dist/filtering.js';
test('independent rendered-input control checks every route and rejects conflicting current links', () => {
  for (let i = 0; i < 144; i++) {
    const p = route('positive-control', i);
    for (const prompt of Object.values(p.prompts)) {
      const answer = verifyRoutePrompt(prompt);
      assert.equal(answer?.letter, p.key);
      assert.equal(answer?.path.length, p.transfer ? 4 : 3);
    }
  }
  const invalid = route('example', 0).prompts.original.replace('[expired]', '[current]');
  assert.equal(verifyRoutePrompt(invalid), null);
});
