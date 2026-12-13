import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../dist/research.js';
import { model } from '../scripts/budget.mjs';
import { runPremise, text } from '../scripts/premise.mjs';
import { score } from '../scripts/score-premise.mjs';

const passage = 'Lara drew a tree.';
const tasks = ['Who drew a tree?', 'Who planted the tree?'].map((question, i) => ({
  question,
  passage,
  id: String(i).repeat(32),
}));
const keys = tasks.map(({ id }, i) => ({
  id,
  pair: digest(passage).slice(0, 32),
  article: 'b'.repeat(32),
  answers: i ? [] : ['Lara'],
}));
async function simulate(direct = 'Lara') {
  const events = [];
  await runPremise(
    tasks,
    async (p, thinking) => {
      const answer = p.startsWith('Answer')
        ? direct
        : p.startsWith('Before')
          ? thinking && !p.includes('planted')
            ? 'Lara'
            : 'UNKNOWN'
          : p.startsWith('Does')
            ? 'NO'
            : 'YES';
      return {
        model,
        ms: thinking ? 30 : 10,
        thinking,
        reasoned: thinking,
        finish_reason: 'stop',
        input: 10,
        output: thinking ? 10 : 1,
        answer,
        prompt: digest(p),
      };
    },
    (r) => events.push(r),
  );
  return events;
}
test('one shared candidate and two independent premise calls with exactly matched text', async () => {
  assert.equal(text(tasks[0], 'on', 'SECRET'), text(tasks[0], 'off'));
  assert.ok(!text(tasks[0], 'on', 'SECRET').includes('SECRET'));
  const r = score(tasks, keys, await simulate());
  assert.equal(r.calls, 10);
  assert.equal(r.flags.off.falseAlarms, 1);
  assert.equal(r.flags.on.precision, 1);
  assert.equal(r.paired.answerable.onlyOff, 1);
  assert.equal(r.policies.off_evidence.harms, 1);
  assert.equal(r.policies.on_evidence.repairs, 1);
  assert.equal(r.policies.on_evidence.pairs, 1);
  assert.equal(r.policies.on_evidence.total, 73);
  assert.equal(r.policies.on_evidence.meanMs, 45);
  assert.equal(r.policies.both_evidence.total, 95);
  assert.equal(r.policies.on_neutral.repairs, 0);
});
test('no candidates or unsupported spans do not trigger extra calls', async () => {
  const r = score(tasks, keys, await simulate('UNKNOWN'));
  assert.equal(r.calls, 2);
  assert.equal(r.candidates, 0);
  assert.equal(r.flags.on.precision, null);
  assert.equal(r.policies.off_evidence.total, 22);
});
test('incomplete checks never cause a rejection and receipt changes fail closed', async () => {
  const events = await simulate();
  const seal = () => (events.at(-1).commit = digest(events.slice(0, -1)));
  const c = events.find((r) => r.id === tasks[1].id).calls;
  c.on.finish_reason = 'length';
  c.evidence.finish_reason = 'length';
  assert.throws(() => score(tasks, keys, events), /digest/);
  seal();
  const r = score(tasks, keys, events);
  assert.equal(r.flags.on.flagged, 0);
  assert.equal(r.policies.off_evidence.repairs, 0);
  c.off.reasoned = true;
  seal();
  assert.throws(() => score(tasks, keys, events), /Mode/);
  c.off.reasoned = false;
  delete c.neutral;
  seal();
  assert.throws(() => score(tasks, keys, events), /sequence/);
});
test('worker rejects labels before requesting inference', async () => {
  await assert.rejects(
    runPremise(
      [{ ...tasks[0], answers: ['Lara'] }],
      () => assert.fail(),
      () => assert.fail(),
    ),
    /Unrecognized/,
  );
});
test('two-check decline requires two complete abstentions and charges only the selected path', async () => {
  const events = await simulate();
  const r = score(tasks, keys, events);
  assert.equal(r.policies.both_decline.pairs, 1);
  assert.equal(r.policies.both_decline.total, 84);
  assert.equal(r.policies.both_decline.repairs, 1);
  assert.equal(r.policies.both_decline.harms, 0);
  assert.equal(r.policies.off_decline.harms, 1);
  const c = events.find((e) => e.id === tasks[1].id).calls;
  c.off.finish_reason = 'length';
  events.at(-1).commit = digest(events.slice(0, -1));
  const next = score(tasks, keys, events);
  assert.equal(next.policies.both_decline.total, 64);
  assert.equal(next.policies.both_decline.repairs, 0);
});
