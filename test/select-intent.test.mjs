import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../dist/research.js';
import { model } from '../scripts/budget.mjs';
import { reconstruct } from '../scripts/select-intent.mjs';
import { run } from '../scripts/select-worker.mjs';
import { score } from '../scripts/score-select.mjs';
import { run as runRecall } from '../scripts/recall-worker.mjs';
import { recover } from '../scripts/intent-recall.mjs';
import { order, prompt } from '../scripts/recall-design.mjs';
const kinds = ['original', 'tentative', 'conflict', 'undo', 'reject', 'resolved'];
const turns = ['USER: Play jazz in the den.', 'SYSTEM: Is the kitchen better?', 'USER: The kitchen instead.'];
const tasks = kinds.map((kind, i) => ({
  id: String(i).repeat(32),
  fields: ['device', 'genre'],
  options: [
    ['kitchen', 'jazz'],
    ['den', 'jazz'],
    ['kitchen', 'folk'],
    ['den', 'folk'],
  ],
  turns: i ? [...turns, 'SYSTEM: Change anything?', 'USER: ' + kind] : turns,
}));
const keys = tasks.map((t, i) => ({
  id: t.id,
  group: 'e'.repeat(64),
  service: 'Music',
  changed: 0,
  retained: 'jazz',
  target: i === 1 || i === 2 ? null : i === 3 ? 'den' : 'kitchen',
  kind: kinds[i],
}));
async function ask(p) {
  const summary = p.includes('Summarize');
  const answer = summary ? (p.includes('reject') ? 'missing' : 'device = UNDECIDED\ngenre = jazz') : 'A';
  return {
    answer,
    model,
    thinking: false,
    reasoned: false,
    ms: 10,
    input: 10,
    output: 2,
    prompt: digest(p),
    finish_reason: 'stop',
  };
}
test('selection counts values as whole phrases and charges for fallback only when needed', async () => {
  assert.equal(reconstruct(tasks[0]), false);
  assert.equal(reconstruct({ ...tasks[0], turns: ['USER: garden'] }), true);
  assert.equal(reconstruct({ ...tasks[0], turns: ['USER: Kitchen or den?'] }), true);
  const events = [];
  await run(tasks, ask, (r) => events.push(r));
  const report = score(tasks, keys, events);
  assert.equal(report.policies.selective.calls, 7);
  assert.equal(report.policies.selective.correct, 4);
  assert.equal(report.policies.selective.askedOnOpen, 2);
  assert.equal(report.policies.selective.interruptions, 2);
  assert.equal(report.policies.state.correct, 3);
  assert.equal(report.policies.guided.premature, 2);
  assert.equal(report.policies.guided.stale, 1);
  events[0].calls.state.answer = 'modified';
  assert.throws(() => score(tasks, keys, events), /digest/);
});
test('Emberfold checkpoint recovers exact user evidence, excludes old suggestions and keeps the recent exchange', async () => {
  const t = {
    ...tasks[0],
    turns: [...turns, 'SYSTEM: Fine.', 'USER: Help format a note.', 'SYSTEM: Use a list.', 'USER: Back to my request.'],
  };
  const x = await recover(t);
  assert.equal(x.checkpoint, true);
  assert.deepEqual(x.ids, ['m0', 'm2']);
  assert.deepEqual(x.turns, [turns[0], turns[2], ...t.turns.slice(-3)]);
  assert.deepEqual((await recover(tasks[0])).turns, turns);
  await assert.rejects(recover({ ...t, turns: t.turns.slice(1) }), /exchange/);
});
test('an altered recall packet fails prompt verification even after recommitting receipts', async () => {
  const recall = {};
  for (const t of tasks) recall[t.id] = (await recover(t)).turns;
  const events = [];
  await runRecall({ tasks, recall }, ask, (r) => events.push(r));
  const design = { order, prompt: (t, m) => prompt(t, m, recall) };
  assert.equal(score(tasks, keys, events, design).calls, 24);
  events[0].calls.recovered.prompt = 'b'.repeat(64);
  events.at(-1).commit = digest(events.slice(0, -1));
  assert.throws(() => score(tasks, keys, events, design), /Prompt/);
  await assert.rejects(runRecall({ tasks, recall, keys }, ask, () => assert.fail()));
});
import { windowed } from '../scripts/recall-window.mjs';
test('recall window restores adjacent assistant turns once, preserving order and excluding unrelated exchanges', async () => {
  const t = {
    ...tasks[0],
    turns: [
      ...turns,
      'SYSTEM: Fine.',
      'USER: A separate topic.',
      'SYSTEM: Okay.',
      'USER: Help format a note.',
      'SYSTEM: Use a list.',
      'USER: Back to my request.',
    ],
  };
  const result = await windowed(t);
  assert.deepEqual(result.turns, [...turns, 'SYSTEM: Fine.', ...t.turns.slice(-3)]);
});
