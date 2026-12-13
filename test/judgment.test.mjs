import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../dist/research.js';
import { features, trainRisk, runJudgment, scoreJudgment, protocol } from '../dist/judgment.js';
const id = (s) => digest(s).slice(0, 32);
const tasks = [],
  keys = [];
for (let i = 0; i < 4; i++) {
  const passage = 'Aster runs a shop in Elm. It sells tea. Entry ' + i;
  for (const [question, answers] of [
    ['Who runs the shop?', ['Aster']],
    ['Which city never sold coffee? ', []],
  ]) {
    const t = { id: id([i, question]), question, passage };
    tasks.push(t);
    keys.push({ id: t.id, article: id('article'), pair: id(passage), answers });
  }
}
const packet = { items: tasks, weights: trainRisk(tasks, keys), threshold: 0.5 };
async function simulate(verdict) {
  const log = [];
  const infer = async (text) => {
    const data = JSON.parse(text.split('\n').at(-1));
    return {
      model: protocol.model,
      outputTokens: 2,
      inputTokens: 8,
      text: data.candidate ? verdict(data) : data.question.startsWith('Who') ? 'Aster' : 'Elm',
    };
  };
  await runJudgment(packet, protocol.model, infer, (kind, data) => log.push({ kind, data }), AbortSignal.timeout(2000));
  return { log, rows: log.filter((r) => r.kind === 'measurement').map((r) => r.data) };
}
test('predictions precede all calls, no answer key enters inference and budgets are paired', async () => {
  const { log, rows } = await simulate((d) => (d.candidate === 'Aster' ? 'YES' : 'NO'));
  for (const t of tasks) {
    const seq = log.filter((r) => r.data.id === t.id);
    assert.equal(seq[0].kind, 'prediction');
    assert.equal(seq.at(-1).kind, 'measurement');
  }
  const report = scoreJudgment(packet, keys, rows);
  assert.equal(report.arms[3].pairs, 4);
  assert.equal(report.arms[3].reviews, report.arms[2].reviews);
  assert.equal(report.arms[3].reviews, 4);
  assert.equal(report.arms[3].lostAnswers, 0);
  assert.equal(report.activation, false);
  assert.equal(report.supported, false);
  assert.throws(() => scoreJudgment(packet, keys, rows.slice(1)));
  await assert.rejects(
    runJudgment(
      { ...packet, items: tasks.map((t) => ({ ...t, answers: [] })) },
      protocol.model,
      async () => {},
      () => {},
      AbortSignal.timeout(2000),
    ),
  );
});
test('invalid verdicts never create an apparent repair and altered forecasts are rejected', async () => {
  const { rows } = await simulate(() => 'maybe');
  const report = scoreJudgment(packet, keys, rows);
  assert.equal(report.invalid, 8);
  assert.equal(report.arms[4].pairs, report.arms[1].pairs);
  rows[0].prediction = 0;
  assert.throws(() => scoreJudgment(packet, keys, rows));
});
test('absent words and negation are risk signals, not automatic refusals', () => {
  assert.ok(features('Who did not sell coffee?', tasks[0].passage)[1] > 0);
  assert.equal(features('Who did not sell coffee?', tasks[0].passage)[5], 1);
  assert.equal(features('Who sold coffee?', tasks[0].passage)[5], 0);
});

import { combine, runRelations, scoreRelations } from '../dist/relations.js';
import { firstLabel, runMeaning, scoreMeaning } from '../dist/meaning.js';
import { conflict, enrichment, scoreDisagreement } from '../dist/disagreement.js';

test('disagreement preserves the initial answer unless a valid review rejects it', async () => {
  const { rows } = await simulate((d) => (d.candidate === 'Elm' ? 'NO' : 'YES'));
  const marked = rows.map((row) => ({ ...row, conflict: conflict(row.answer, row.premise, tasks[0].passage) }));
  const report = scoreDisagreement(packet, keys, marked);
  assert.equal(report.selected, 0);
  assert.equal(report.policies[2].repairs, 0);
  assert.equal(report.policies[3].repairs, 4);
  assert.equal(report.supported, false);
  marked[0].conflict = true;
  assert.throws(() => scoreDisagreement(packet, keys, marked));
  assert.ok(conflict('Elm', 'UNKNOWN', 'Elm is a city.'));
  assert.ok(!conflict('UNKNOWN', 'UNKNOWN', 'Elm is a city.'));
  assert.ok(Math.abs(enrichment(10, 2, 2, 2) - 1 / 45) < 1e-10);
});
test('decomposition distinguishes uncertainty, contradiction and incompatible answers', () => {
  assert.equal(combine('yes', 'yes'), 'invalid');
  assert.equal(combine('no', 'no'), 'neutral');
  assert.equal(combine('no', 'yes'), 'contradiction');
  assert.equal(combine('yes', 'no'), 'entailment');
  assert.equal(combine('invalid', 'no'), 'invalid');
  assert.equal(firstLabel('**B**. More text'), 'B');
  assert.equal(firstLabel('Because this is unclear'), null);
});
for (const [run, score] of [
  [runRelations, scoreRelations],
  [runMeaning, scoreMeaning],
]) {
  test(run.name + ' keeps three claims together and detects changed input and labels', async () => {
    const labels = ['entailment', 'neutral', 'contradiction'];
    const cases = ['Someone is walking.', 'The walker is tired.', 'Nobody is walking.'].map((hypothesis) => ({
      id: id(hypothesis),
      premise: 'A hiker walks.',
      hypothesis,
    }));
    const keys = cases.map((t, i) => ({ id: t.id, group: id(t.premise), target: labels[i] }));
    const events = [];
    await run(
      cases,
      protocol.model,
      async () => ({
        model: protocol.model,
        inputTokens: 30,
        outputTokens: 2,
        text: run === runRelations ? 'neutral' : 'A',
      }),
      (kind, data) => events.push({ kind, data }),
      AbortSignal.timeout(1000),
    );
    const rows = events.filter((e) => e.kind === 'measurement').map((e) => e.data);
    assert.equal(score(cases, keys, rows).activation, false);
    assert.throws(() => score(cases, keys, rows.slice(1)));
    assert.throws(() =>
      score(
        cases,
        keys.map((k) => ({ ...k, target: 'neutral' })),
        rows,
      ),
    );
    assert.throws(() =>
      score(
        cases.map((t) => ({ ...t, hypothesis: 'Something else.' })),
        keys,
        rows,
      ),
    );
  });
}

import { scoreTriage } from '../dist/triage.js';
test('triage counts reference labels rather than substituting reviewer verdicts', async () => {
  const items = [],
    labels = [];
  for (let i = 0; i < 128; i++) {
    const passage = 'In village ' + i + ', Aster grows flowers.';
    for (const known of [true, false]) {
      const item = { id: id([i, known]), passage, question: known ? 'Who grows flowers?' : 'Who owns the flowers?' };
      items.push(item);
      labels.push({ id: item.id, article: id(Math.floor(i / 4)), pair: id(passage), answers: known ? ['Aster'] : [] });
    }
  }
  const input = { ...packet, items };
  const rows = [];
  const infer = async (s) => {
    const body = JSON.parse(s.split('\n').at(-1));
    const text = body.candidate
      ? 'YES'
      : s.startsWith('Before') && body.question.includes('owns')
        ? 'UNKNOWN'
        : 'Aster';
    return { model: protocol.model, inputTokens: 8, outputTokens: 2, text };
  };
  await runJudgment(
    input,
    protocol.model,
    infer,
    (k, d) => {
      if (k === 'measurement') rows.push({ ...d, conflict: d.premise === 'UNKNOWN' });
    },
    AbortSignal.timeout(5000),
  );
  const result = scoreTriage(input, labels, rows);
  assert.equal(result.flagged.unsupported, 128);
  assert.equal(result.unflagged.unsupported, 0);
  assert.equal(result.policies[2].repairs, 0);
  assert.equal(result.supported, false, 'review budget exceeded');
});
