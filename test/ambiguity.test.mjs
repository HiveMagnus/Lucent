import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../scripts/ambiguity.mjs';
import { prepare, score, mapped } from '../scripts/score-ambiguity.mjs';
import { digest } from '../dist/research.js';
import { model } from '../scripts/budget.mjs';
const tasks = ['Who runs that shop?', 'Who runs the bakery?'].map((question, i) => ({
  id: String(i).repeat(32),
  question,
  passage: 'Mary runs the bakery. Tom runs the bookstore.',
}));
const keys = tasks.map(({ id }, i) => ({
  id,
  group: 'a'.repeat(64),
  clear: !!i,
  chosen: 0,
  cues: ['bakery', 'bookstore'],
  answers: ['Mary', 'Tom'],
}));
async function simulate(input, follow = false, clarification = 'Did you mean the bakery or the bookstore?') {
  const events = [];
  await collect(
    input,
    follow,
    async (p, thinking) => {
      let answer = 'Mary';
      if (follow) answer = p.includes('"reply":"bookstore"') ? 'Tom' : 'Mary';
      else if (p.includes('that shop')) {
        if (p.includes('clarifying question')) answer = clarification;
        else if (thinking) answer = 'bookstore | Tom\nbakery | Mary';
      }
      return {
        model,
        thinking,
        reasoned: thinking,
        ms: 10,
        input: 20,
        output: 5,
        prompt: digest(p),
        finish_reason: 'stop',
        answer,
      };
    },
    (r) => events.push(r),
  );
  return events;
}
test('both reply paths tested but a user pays for one, clear controls need no second turn', async () => {
  const study = prepare(tasks, keys, await simulate(tasks));
  assert.deepEqual(
    study.follow.map((t) => t.reply),
    keys[0].cues,
  );
  const r = score(study, await simulate(study.follow, true));
  assert.equal(r.policies.direct.ambiguous, 0);
  assert.equal(r.policies.ask.ambiguous, 1);
  assert.equal(r.policies.ask.meanMs, 15);
  assert.equal(r.policies.ask.tokens, 37.5);
  assert.equal(r.policies.reason.groups, 1);
  assert.equal(r.pairedGroups.wins, 1);
  assert.equal(r.calls, 10);
});
test('generic clarifications and swapped associations earn no credit', async () => {
  const study = prepare(tasks, keys, await simulate(tasks, false, 'Which shop?'));
  assert.equal(study.follow.length, 0);
  assert.deepEqual(mapped('bakery | Tom\nbookstore | Mary', keys[0]), [false, false]);
  assert.deepEqual(mapped('bakery bookstore | Mary\nbakery bookstore | Tom', keys[0]), [false, false]);
  const r = score(study, await simulate([], true));
  assert.equal(r.ask.valid, 0);
  assert.equal(r.policies.ask.ambiguous, 0);
});
test('reject label leakage, corrupted requests and uncommitted responses', async () => {
  await assert.rejects(simulate(keys));
  const events = await simulate(tasks);
  events[0].calls.direct.prompt = '0'.repeat(64);
  assert.throws(() => prepare(tasks, keys, events), /commit/);
  events.at(-1).commit = digest(events.slice(0, -1));
  assert.throws(() => prepare(tasks, keys, events), /prompt/);
});
import { gate } from '../scripts/score-gate.mjs';
import { prompt } from '../scripts/budget.mjs';
test('premise fallback counts both requests only on explicit refusal', async () => {
  const study = prepare(tasks, keys, await simulate(tasks));
  const rows = tasks.map((t, i) => ({
    id: t.id,
    check: {
      model,
      thinking: true,
      reasoned: true,
      ms: 30,
      input: 10,
      output: 10,
      answer: i ? 'Mary' : 'UNKNOWN',
      finish_reason: 'stop',
      prompt: digest(prompt(t, 1)),
    },
  }));
  const r = gate(study, await simulate(study.follow, true), [...rows, { commit: digest(rows) }]);
  assert.equal(r.policies.premise_reason.groups, 1);
  assert.equal(r.policies.premise_reason.tokens, 32.5);
  assert.equal(r.policies.premise_reason.meanMs, 35);
  assert.equal(r.policies.premise_reason.triggered, 1);
  assert.equal(r.policies.premise_reason.unnecessary, 0);
});
import { classify, clarified, render } from '../scripts/resolve.mjs';
test('clarified extraction includes only the chosen cue and strips single label formatting', () => {
  const t = { ...tasks[0], clarification: 'Which shop?', reply: 'bakery' };
  assert.equal(clarified(t), prompt({ ...tasks[0], question: 'Who runs that shop? (I mean bakery.)' }, 0));
  assert.ok(!classify(t).includes('Which shop?'));
  assert.equal(render('bakery | Mary'), 'Mary');
  assert.equal(render('bakery | Mary\nbookstore | Tom'), 'bakery | Mary\nbookstore | Tom');
});
import { order, rewrite } from '../scripts/rewrite.mjs';
import { scoreRewrite } from '../scripts/score-rewrite.mjs';
test('matched rewrite scores both meanings and separates a contained span from a correct response', () => {
  const input = tasks.map((t, i) => ({
    ...t,
    question: tasks[0].question,
    clarification: 'bakery or bookstore?',
    reply: keys[0].cues[i],
  }));
  const labels = input.map(({ id }, i) => ({ id, group: keys[0].group, answer: keys[0].answers[i] }));
  const events = input.map((t, i) => ({
    id: t.id,
    calls: Object.fromEntries(
      order(t).map((m) => [
        m,
        {
          model,
          thinking: false,
          reasoned: false,
          ms: 10,
          input: 20,
          output: 5,
          finish_reason: 'stop',
          answer: (m === 'dialogue' ? 'Maybe ' : '') + labels[i].answer,
          prompt: digest(rewrite(t, m)),
        },
      ]),
    ),
  }));
  events.push({ commit: digest(events) });
  const r = scoreRewrite(input, labels, events);
  assert.equal(r.stats.dialogue.contains, 2);
  assert.equal(r.stats.dialogue.targetWithoutOther, 2);
  assert.equal(r.stats.dialogue.correct, 0);
  assert.equal(r.stats.compact.both, 1);
  assert.equal(r.comparisons[0].wins, 1);
  assert.equal(r.stats.history.tokens, 50);
  assert.throws(() => scoreRewrite(input, labels, events.slice(1)), /Receipt/);
});
