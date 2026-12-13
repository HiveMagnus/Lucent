import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { assignments, score, learn, gate, problem, families, operations } from '../dist/cognitive.js';
import {
  current,
  command,
  campaign,
  campaignSummary,
  batchRows,
  promote,
  recoverCampaign,
  replaySource,
} from '../dist/campaign.js';
import { simulate, replay, select, classify } from '../dist/executive.js';
const model = 'fixture',
  owner = 'management';
const signal = AbortSignal.timeout(60000);
const infer = async () => ({ text: 'A', model, inputTokens: 10, outputTokens: 1 });
function setup(t) {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  const j = new Journal(db);
  j.setMode('observe');
  return j;
}
test('semantic, format, ambiguity, missing and harm are independent', () => {
  assert.deepEqual(score('**C**\nAn explanation', 'C'), {
    semantic: true,
    format: false,
    usable: false,
    normalized: 'C',
    classification: 'format',
  });
  assert.equal(score('A\nB', 'A').semantic, null);
  assert.equal(score('', 'B').classification, 'missing');
  assert.equal(score('C', 'B').classification, 'incorrect');
  assert.deepEqual(classify({ format: false, semantic: true }), ['format']);
  assert.deepEqual(classify({ semantic: false }), ['unknown']);
  assert.deepEqual(classify({ damaged: true, transitionWrong: true }), ['planning', 'excessive-deliberation']);
});
test('all stages reproduce assignments and use complete matched matrices', () => {
  const policy = { fixed: 'reactivate', adaptive: {} };
  for (const [stage, n] of Object.entries({ pilot: 384, development: 1152, confirmation: 960, transfer: 320 })) {
    const tasks = assignments(stage, 'seed', policy);
    assert.equal(tasks.length, n);
    assert.deepEqual(tasks, assignments(stage, 'seed', policy));
    assert.equal(new Set(tasks.map((t) => t.p.id + '-' + t.arm)).size, n);
    assert.ok(tasks.every((t) => new Set(t.p.choices).size === 4));
  }
});
test('pause after 96 calls, resume after restart without duplicate assignments', async (t) => {
  const j = setup(t),
    id = randomUUID();
  let calls = 0;
  const modelCall = async () => {
    if (++calls === 2) command(j, id, 'pause');
    return infer();
  };
  const start = await campaign(j, id, 'pilot', owner, model, 2, modelCall, signal);
  assert.equal(start.progress.status, 'paused');
  assert.equal(calls, 96);
  const reopened = new Journal(j.db);
  recoverCampaign(reopened);
  const done = await campaign(reopened, randomUUID(), 'resume', owner, model, 2, modelCall, signal);
  assert.equal(done.progress.status, 'completed');
  assert.equal(calls, 384);
  assert.equal(done.summaries.length, 1);
  assert.equal(
    j.events(id).some((e) => e.kind === 'campaign_definition'),
    false,
  );
  const rows = batchRows(j, id, 'pilot', 0);
  const p = replaySource(j, id, rows[0].id, model);
  const report = await replay(p, infer, () => {}, signal);
  assert.equal(report.stable, true);
  assert.equal(report.activation, false);
});
test('a full run records controls, rejects null results and retains baseline', async (t) => {
  const j = setup(t),
    id = randomUUID();
  const done = await campaign(j, id, 'full', owner, model, 3, infer, signal);
  assert.equal(done.progress.completed, 2432);
  assert.equal(done.decision.eligible, false);
  assert.equal(done.decision.pairedTests.length, 4);
  assert.equal(campaignSummary(j, id).controller.evidence.length, 8);
  j.setMode('automatic-within-policy');
  assert.throws(() => promote(j, id, owner, model, j.state().generation));
  assert.equal(j.state().active, null);
});
test('cancellation never promotes or resumes in-flight work', async (t) => {
  const j = setup(t),
    id = randomUUID();
  let called = false;
  await assert.rejects(
    campaign(
      j,
      id,
      'pilot',
      owner,
      model,
      1,
      async () => {
        if (!called) command(j, id, 'cancel');
        called = true;
        return infer();
      },
      signal,
    ),
  );
  assert.equal(current(j).status, 'cancelled');
  await assert.rejects(campaign(j, randomUUID(), 'resume', owner, model, 1, infer, signal));
});
test('matched histories learn different specialist preferences, no-action fallback and gate', () => {
  const policy = { fixed: 'reactivate', adaptive: {} };
  const dataset = (stage, preferred) =>
    assignments(stage, stage, policy).map(({ arm, p, op }) => ({
      id: p.id,
      family: p.family,
      arm,
      op,
      tokens: 10,
      model,
      ms: 3,
      score: score(arm === preferred ? 'A' : 'B', 'A'),
    }));
  for (const op of ['reactivate', 'reconsider']) {
    const result = learn(dataset('development', op));
    assert.equal(select('planning', result.policy, true, true).selected, op);
    assert.equal(select('planning', result.policy, false, true).selected, 'continue');
  }
  assert.ok(gate(dataset('confirmation', 'adaptive'), dataset('transfer', 'adaptive'), 0.025).eligible);
});
test('simulation separates state accuracy from final success', async () => {
  let count = 0;
  const result = await simulate(
    'fixture',
    async (p) => ({
      ...(await infer()),
      text: JSON.stringify({ predictions: Array(Number(p.match(/first (\d)/)[1])).fill(0), final: 0 }),
    }),
    () => count++,
    signal,
  );
  assert.equal(count, 85);
  assert.equal(result.conditions.find((c) => c.arm === 'three-step').predictions, 36);
});
import { episode } from '../dist/research.js';
import { compareAgents, specialists } from '../dist/individuality.js';
test('page two resolves the request from page one without conflating batch-local calls', (t) => {
  const j = setup(t);
  const id = randomUUID();
  const first = j.append(id, 'request', { stage: 'confirmation', batch: 1, call: 1 });
  j.append(id, 'request', { stage: 'development', batch: 1, call: 1 });
  for (let i = 2; i < 200; i++) j.append(id, 'observation', {});
  const end = j.append(id, 'response', { stage: 'confirmation', batch: 1, call: 1 });
  const next = episode(j, id).next;
  const page = episode(j, id, next);
  assert.deepEqual(
    page.graph.edges.map((e) => [e.from, e.to]),
    [[first, end]],
  );
  assert.equal(page.events.length, 1);
});
test('different matched training histories are compared on the same unseen cases', async () => {
  const development = assignments('development', 'training').map(({ arm, op, p }) => ({
    id: p.id,
    family: p.family,
    op,
    arm,
    tokens: 5,
    ms: 5,
    model,
    score: score(op === (p.family === 'planning' ? 'simulate' : 'reactivate') ? 'A' : 'B', 'A'),
  }));
  const e = specialists(development, 'transfer');
  assert.equal(e.profiles.evidence.exposures, e.profiles.planning.exposures);
  assert.notDeepEqual(e.profiles.evidence.policy, e.profiles.planning.policy);
  const result = await compareAgents(e, { evidence: infer, planning: infer, shared: infer }, () => {}, signal);
  assert.equal(result.comparable, true);
  assert.deepEqual(
    result.arms.map((r) => r.n),
    [32, 32, 32],
  );
});

test('promotion requires a live generation and local evidence; rollback recovers the previous pointer', async (t) => {
  const j = setup(t),
    id = randomUUID();
  // Deterministic evaluator fixture with a planted intervention effect on every case.
  let tasks = [],
    cursor = 0;
  const fake = async () => {
    if (cursor === tasks.length) {
      const lock = j.lastEvent(id, 'analysis_lock').data;
      const seed = j.lastEvent('sealed:' + id, 'campaign_definition').data.seed;
      tasks = assignments(lock.stage, seed + '-' + lock.stage, lock.policy ?? undefined).slice(
        lock.batch * 96,
        lock.batch * 96 + 96,
      );
      cursor = 0;
    }
    const { p, arm } = tasks[cursor++];
    const good = arm === 'adaptive' || arm === 'reactivate';
    return { text: good ? p.correct : p.correct === 'A' ? 'B' : 'A', model, inputTokens: 10, outputTokens: 1 };
  };
  const result = await campaign(j, id, 'full', owner, model, 1, fake, signal);
  assert.equal(result.decision.eligible, true);
  j.setMode('automatic-within-policy');
  const generation = j.state().generation;
  assert.throws(() => promote(j, id, owner, 'changed', generation));
  assert.throws(() => promote(j, id, owner, model, generation - 1));
  const { revision } = promote(j, id, owner, model, generation);
  const restored = new Journal(j.db);
  assert.equal(restored.policy(restored.state().active).controller, id);
  restored.rollback(revision);
  assert.equal(j.state().active, null);
  assert.throws(() => promote(j, id, owner, model, j.state().generation));
});

import {interventionAudit} from '../dist/cognitive.js';
test('separates repeat variability from intervention outcomes',()=>{
 const rows=['baseline','adaptive'].flatMap(arm=>['a','b'].map(id=>({id,arm,op:id==='b'&&arm==='adaptive'?'reactivate':'continue',score:{usable:(arm==='adaptive')===(id==='b')}})));
 assert.deepEqual(interventionAudit(rows),[{changed:false,matched:1,repairs:0,harms:1},{changed:true,matched:1,repairs:1,harms:0}]);
});
