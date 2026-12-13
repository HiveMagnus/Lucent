import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, score } from '../scripts/score-natural.mjs';
import { run, responseFormat } from '../scripts/natural-worker.mjs';
import { digest } from '../dist/research.js';
import { model } from '../scripts/budget.mjs';
const t = {
  id: 'a'.repeat(32),
  service: 'Music',
  prior: { device: 'den', genre: 'jazz' },
  turns: ['USER: Play jazz in the den.', 'SYSTEM: Fine.', 'USER: Use the kitchen instead.'],
};
test('typed sparse changes keep other fields and full answers require both', async () => {
  const events = [];
  await run(
    [t],
    async (p, format) => {
      const answer = format.json_schema.schema.required.length
        ? '{"device":"kitchen","genre":"jazz"}'
        : '{"device":"kitchen"}';
      return {
        model,
        thinking: false,
        reasoned: false,
        input: 20,
        output: 6,
        answer,
        prompt: digest(p),
        finish_reason: 'stop',
        ms: 1,
      };
    },
    (e) => events.push(e),
    true,
  );
  const keys = [{ id: t.id, answers: { device: ['kitchen'], genre: ['jazz'] }, changed: ['device'] }];
  const r = score([t], keys, events);
  assert.equal(r.stats.delta.correct, 1);
  assert.equal(r.stats.rules.correct, 1);
  assert.equal(r.stats.history.tokens, 26);
  assert.equal(responseFormat(t, 'history').json_schema.schema.additionalProperties, false);
  events[0].calls.delta.answer = '{}';
  assert.throws(() => score([t], keys, events), /Digest/);
});
test('unknown fields and incomplete replies cannot update preferences', () => {
  for (const [answer, mode] of [
    ['{"device":"kitchen"}', 'compact'],
    ['{"location":"kitchen"}', 'delta'],
    ['extra prose', 'history'],
  ])
    assert.equal(extract(t.prior, { answer, finish_reason: 'stop' }, mode), null);
  assert.equal(extract(t.prior, { answer: '{}', finish_reason: 'length' }, 'delta'), null);
});
import { evaluate } from '../scripts/score-unseeded.mjs';
import { run as runUnseeded } from '../scripts/unseeded-worker.mjs';
test('unseeded run hides annotations, uses model prior, and charges both stages', async () => {
  const task = {
    id: t.id,
    service: t.service,
    turns: ['USER: Hello', 'SYSTEM: Hello', 'USER: Can we play music?', 'SYSTEM: Sure', ...t.turns],
    fields: Object.keys(t.prior),
  };
  const events = [];
  await runUnseeded(
    [task],
    async (p) => {
      const isPrior = !p.includes('kitchen');
      if (p.includes('prior')) assert.ok(p.includes('predicted'));
      return {
        model,
        prompt: digest(p),
        input: 10,
        output: 2,
        answer: JSON.stringify({ device: isPrior ? 'predicted' : 'kitchen', genre: 'jazz' }),
        finish_reason: 'stop',
        ms: 9,
        thinking: false,
        reasoned: false,
      };
    },
    (e) => events.push(e),
  );
  const result = evaluate(
    [task],
    [{ id: t.id, answers: { device: ['kitchen'], genre: ['jazz'] }, changed: ['device'] }],
    events,
  );
  assert.equal(result.stats.combined.tokens, 24);
  assert.equal(result.stats.combined.correct, 1);
  assert.equal(result.stats.combined.meanMs, 18);
  await assert.rejects(
    runUnseeded(
      [{ ...task, prior: t.prior }],
      () => assert.fail(),
      () => assert.fail(),
    ),
  );
});
