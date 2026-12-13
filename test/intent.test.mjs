import test from 'node:test';
import assert from 'node:assert/strict';
import { run, message } from '../scripts/intent.mjs';
import { scoreIntent } from '../scripts/score-intent.mjs';
import { model } from '../scripts/budget.mjs';
import { digest } from '../dist/research.js';
const kinds = ['original', 'repair', 'conflict', 'resolved'];
const turns = ['USER: Jazz in the den.', 'SYSTEM: Anything else?', 'USER: Use the kitchen instead.'];
const tasks = kinds.map((kind, i) => ({
  id: String(i).repeat(32),
  fields: ['device', 'genre'],
  turns: i ? [...turns, 'USER: ' + kind] : turns,
  options: [
    ['kitchen', 'jazz'],
    ['den', 'jazz'],
    ['kitchen', 'folk'],
    ['den', 'folk'],
  ],
}));
const keys = tasks.map(({ id }, i) => ({
  id,
  group: 'a'.repeat(64),
  service: 'Music',
  kind: kinds[i],
  changed: 0,
  target: i === 2 ? null : i === 3 ? 'den' : 'kitchen',
  retained: 'jazz',
}));
async function simulate() {
  const events = [];
  await run(
    tasks,
    async (p) => {
      const summary = p.includes('Summarize');
      const answer = summary
        ? 'device = kitchen\ngenre = jazz'
        : p.includes('conflict')
          ? 'ASK'
          : p.includes('USER: resolved')
            ? 'B'
            : 'A';
      return {
        model,
        thinking: false,
        reasoned: false,
        prompt: digest(p),
        input: 10,
        output: summary ? 10 : 2,
        finish_reason: 'stop',
        ms: summary ? 20 : 10,
        answer,
      };
    },
    (e) => events.push(e),
  );
  return events;
}
test('summary gets no options and application gets no transcript, both calls charged', async () => {
  const t = tasks[0];
  assert.ok(!message(t, 'state').includes('folk'));
  assert.ok(!message(t, 'apply', 'hello').includes('USER:'));
  assert.ok(!message(t, 'latest').includes('Jazz'));
  const r = scoreIntent(tasks, keys, await simulate());
  assert.equal(r.calls, 20);
  assert.equal(r.policies.history.groups, 1);
  assert.equal(r.policies.state.correct, 2);
  assert.equal(r.policies.state.wrongUpdate, 1);
  assert.equal(r.policies.state.guessOnConflict, 1);
  assert.equal(r.policies.state.meanMs, 30);
  assert.equal(r.policies.state.tokens, 128);
  assert.equal(r.comparisons[0].losses, 1);
});
test('stale updates and dropped constraints are counted separately, incomplete choices fail', async () => {
  const events = await simulate();
  const row = (i) => events.find((r) => r.id === tasks[i].id);
  row(0).calls.history.answer = 'C';
  row(1).calls.history.answer = 'B';
  row(2).calls.history.finish_reason = 'length';
  row(3).calls.history.answer = 'ASK';
  events.at(-1).commit = digest(events.slice(0, -1));
  const r = scoreIntent(tasks, keys, events).policies.history;
  assert.equal(r.correct, 0);
  assert.equal(r.wrongUpdate, 1);
  assert.equal(r.lostConstraint, 1);
  assert.equal(r.invalid, 1);
  assert.equal(r.unnecessaryAsk, 1);
});
test('rejects leaked labels, changed summaries, missing rows and incorrect grouping', async () => {
  await assert.rejects(
    run(
      [{ ...tasks[0], target: 'den' }],
      () => assert.fail(),
      () => assert.fail(),
    ),
  );
  const events = await simulate();
  assert.throws(() => scoreIntent(tasks, [{ ...keys[0], group: 'b'.repeat(64) }, ...keys.slice(1)], events), /group/);
  events[0].calls.state.answer = 'overwritten';
  assert.throws(() => scoreIntent(tasks, keys, events), /commit/);
  events.at(-1).commit = digest(events.slice(0, -1));
  assert.throws(() => scoreIntent(tasks, keys, events), /Prompt/);
  events.shift();
  events.at(-1).commit = digest(events.slice(0, -1));
  assert.throws(() => scoreIntent(tasks, keys, events));
});
import { parseChoice, fromSummary, diagnostics } from '../scripts/intent-diagnostics.mjs';
import { run as runControl } from '../scripts/intent-control.mjs';
test('diagnostics accept isolated Markdown labels and reject competing choices', () => {
  const parse = (answer, e = false) => parseChoice({ answer, finish_reason: 'stop' }, e);
  assert.equal(parse('**B**\n\nDetails'), 'B');
  assert.equal(parse('B or A'), '');
  assert.equal(parse('E'), '');
  assert.equal(parse('**E**', true), 'ASK');
  assert.equal(parseChoice({ answer: 'A', finish_reason: 'length' }), '');
  const lookup = (answer) => fromSummary(tasks[0], { answer, finish_reason: 'stop' });
  assert.equal(lookup('device = Kitchen\ngenre = Jazz'), 'A');
  assert.equal(lookup('device = UNDECIDED\ngenre = Jazz'), 'ASK');
  assert.equal(lookup('device = kitchen\ndevice = den'), '');
});
test('control verifies prompts and charges each control once', async () => {
  const events = await simulate(),
    controls = [];
  await runControl(
    tasks,
    async (p) => ({
      model,
      thinking: false,
      reasoned: false,
      prompt: digest(p),
      input: 10,
      output: 1,
      finish_reason: 'stop',
      ms: 2,
      answer: '**E**',
    }),
    (r) => controls.push(r),
  );
  const report = diagnostics(tasks, keys, events, controls);
  assert.equal(report.policies.guidedE.correct, 1);
  assert.equal(report.policies.historyE.tokens, 44);
  assert.equal(report.policies.lookup.tokens, 80);
  controls[0].calls.history.prompt = 'bad';
  controls.at(-1).commit = digest(controls.slice(0, -1));
  assert.throws(() => diagnostics(tasks, keys, events, controls), /control/);
});
test('fallback reads history only if direct matching fails and retains explicit uncertainty', async () => {
  const original = [],
    controls = [];
  await run(
    tasks,
    async (p) => {
      const state = p.includes('Summarize');
      const answer = state
        ? p.includes('USER: conflict')
          ? 'device = UNDECIDED\ngenre = jazz'
          : 'device = unknown room\ngenre = jazz'
        : 'A';
      return {
        model,
        thinking: false,
        reasoned: false,
        prompt: digest(p),
        input: 10,
        output: 2,
        finish_reason: 'stop',
        ms: 10,
        answer,
      };
    },
    (r) => original.push(r),
  );
  await runControl(
    tasks,
    async (p) => ({
      model,
      thinking: false,
      reasoned: false,
      prompt: digest(p),
      input: 10,
      output: 1,
      finish_reason: 'stop',
      ms: 2,
      answer: 'E',
    }),
    (r) => controls.push(r),
  );
  const { fallback } = diagnostics(tasks, keys, original, controls).policies;
  assert.equal(fallback.calls, 7);
  assert.equal(fallback.tokens, 84);
  assert.equal(fallback.correct, 3);
  assert.deepEqual(fallback.byKind, [1, 1, 1, 0]);
});
