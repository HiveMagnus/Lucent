import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../dist/research.js';
import { replay, scoreBudget, request, measurement, model } from '../scripts/budget.mjs';
const passage = 'The ticket was green.';
const items = ['What color was the ticket?', 'What color was the train?'].map((question, i) => ({
  id: String(i).repeat(32),
  passage,
  question,
}));
const input = { weights: Array(11).fill(0), threshold: 0.5, items };
const labels = items.map(({ id }, i) => ({
  id,
  pair: digest(passage).slice(0, 32),
  article: 'a'.repeat(32),
  answers: i ? [] : ['green'],
}));
async function simulate() {
  const events = [];
  await replay(
    input,
    async (text, thinking) => {
      const unsupported = text.includes('train?');
      const answer = text.startsWith('Is the')
        ? 'YES'
        : unsupported && (thinking || text.startsWith('Before'))
          ? 'UNKNOWN'
          : 'green';
      return measurement(
        {
          model,
          choices: [
            { message: { content: answer, reasoning_content: thinking ? 'discard me' : null }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 10, completion_tokens: thinking ? 5 : 1 },
        },
        text,
        thinking,
        thinking ? 20 : 10,
      );
    },
    (e) => events.push(e),
  );
  return events;
}
test('budget keeps the wire request matched and removes private deliberation', async () => {
  const off = request('x', false),
    on = request('x', true);
  assert.equal(off.chat_template_kwargs.enable_thinking, false);
  assert.deepEqual(on, { ...off, chat_template_kwargs: { enable_thinking: true } });
  const events = await simulate();
  assert.ok(!JSON.stringify(events).includes('discard me'));
  const r = scoreBudget(input, labels, events);
  assert.equal(r.calls, 10);
  assert.equal(r.triage.off.captured, 1);
  assert.equal(r.policies.off_selective.total, 55);
  assert.equal(r.policies.on_direct.total, 30);
  assert.equal(r.policies.retry.total, 59);
  assert.equal(r.policies.retry.meanMs, 30);
  assert.equal(r.policies.retry.pairs, 1);
  assert.equal(r.policies.off_selective.pairs, 0);
  assert.equal(r.policies.on_direct.pairs, 1);
});
test('budget rejects missing calls, changed prompts, mode failures and unpaired labels', async () => {
  const events = await simulate();
  const check = () => scoreBudget(input, labels, events);
  assert.throws(() => scoreBudget(input, [labels[0], labels[0]], events), /Duplicate/);
  const call = events[0].calls[0];
  call.reasoned = !call.reasoned;
  assert.throws(check, /digest/);
  const seal = () => (events.at(-1).commit = digest(events.slice(0, -1)));
  seal();
  assert.throws(check, /Invalid mode/);
  call.reasoned = call.thinking;
  call.prompt = 'a'.repeat(64);
  seal();
  assert.throws(check, /prompt/);
  events.splice(0, 1);
  seal();
  assert.throws(check);
});
test('truncating a direct answer cannot earn a correct refusal', async () => {
  const events = await simulate();
  const short = events.find((r) => r.calls.length === 1);
  short.calls[0].finish_reason = 'length';
  short.calls[0].answer = '';
  events.at(-1).commit = digest(events.slice(0, -1));
  const r = scoreBudget(input, labels, events);
  assert.equal(r.incomplete, 1);
  assert.equal(r.policies.on_selective.refusals, 0);
  assert.equal(r.policies.retry.refusals, 0);
});
test('budget invalid verdict preserves a correct candidate and charges for the review', async () => {
  const events = await simulate();
  for (const r of events.slice(0, -1))
    if (r.id === items[0].id) {
      r.calls[1].answer = 'UNKNOWN';
      r.calls[2].answer = 'Maybe';
    }
  events.at(-1).commit = digest(events.slice(0, -1));
  const r = scoreBudget(input, labels, events);
  assert.equal(r.triage.off.correctFlags, 1);
  assert.equal(r.policies.off_selective.total, 66);
  assert.equal(r.policies.off_selective.supported, 1);
  assert.equal(r.policies.on_direct.tokensPerQuestion, 15);
  assert.equal(
    r.directTimingByOrder.reduce((n, g) => n + g.n, 0),
    2,
  );
});
