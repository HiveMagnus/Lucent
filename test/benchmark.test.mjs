import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  calibrate,
  calibrationCorpus,
  chooseLevel,
  defaultSeed,
  difficultyLevels,
  evaluate,
  packets,
  plannedCalls,
  runStudy,
  studyCorpus,
  studyLimits,
} from '../dist/study.js';
import { assess, assessMechanism, calibrationMetrics } from '../dist/engine.js';
import { testOutcomeOf } from '../dist/beliefs.js';
import { binomialUpperTail, exactMcNemar, fisherExactGreater, pairedCounts, wilson } from '../dist/stats.js';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const close = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) < eps, a + ' != ' + b);
const items = (prompt) => JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));

test('the design revision 2 corpus stays byte-for-byte reproducible', () => {
  assert.equal(digest(packets()), 'bdc4bcb120aaf0ddeb2cf3bdd55636b45d5f2b68f286b57e2693c864d8be91cb');
});

test('the generated corpus is seeded, frozen, and honours every difficulty knob', () => {
  // Changing the generator must bump its revision and this pinned digest together.
  assert.equal(digest(studyCorpus(defaultSeed, 2)), '562ff65edc02347ffc52e41512189d62ccb72a9da9aa53403f70fe75fea8a0c8');
  assert.equal(
    digest(calibrationCorpus('lucent-calibration-v1', 4, 12)),
    '687e6235214a1ead01a49664b4b982b0dec2802abe8a1d5173e928fc487d9e70',
  );
  assert.notEqual(digest(studyCorpus(defaultSeed, 2)), digest(studyCorpus('other', 2)));
  for (const [level, knobs] of difficultyLevels.entries()) {
    for (const seed of ['a', 'b', 'c']) {
      const corpus = studyCorpus(seed, level);
      assert.equal(corpus.filter((p) => p.split === 'held-out').length, 24);
      const regression = corpus.filter((p) => p.split === 'regression');
      assert.equal(regression.length, 12);
      assert.ok(regression.every((p) => p.family === 'multi-hop-lookup'));
      assert.equal(new Set(corpus.map((p) => p.id)).size, corpus.length);
      for (const p of corpus) {
        const expected = p.family === 'evidence-selection' ? knobs.evidence.sources : knobs.lookup.sources;
        assert.equal(p.sources.length, expected);
        const source = p.sources.find((s) => s.ref === p.key.ref);
        assert.ok(source?.text.includes(p.key.value), 'key value is in the cited source');
        assert.equal(evaluate(p, p.key), true);
        assert.equal(evaluate(p, { ...p.key, ref: 'other' }), false);
        assert.equal(evaluate(p, undefined), null);
      }
    }
  }
  const hard = studyCorpus(defaultSeed, 4).filter((p) => p.family === 'evidence-selection');
  const text = hard.flatMap((p) => p.sources.map((s) => s.text)).join('\n');
  for (const marker of ['days after issue', 'Correction', 'Draft', '(retroactive)', '"station_code"', '| document |'])
    assert.ok(text.includes(marker), marker);
  // Both answer kinds occur, so neither "always latest" nor "always register" is safe.
  const registerAnswers = hard.filter((p) => p.sources.find((s) => s.ref === p.key.ref).text.includes('register'));
  assert.ok(registerAnswers.length > 0 && registerAnswers.length < hard.length);
  assert.equal(evaluate(studyCorpus(defaultSeed, 0).find((p) => p.family === 'multi-hop-lookup'), null), null);
});

test('exact paired statistics and Wilson intervals', () => {
  assert.deepEqual(pairedCounts([true, true, false, false, null], [true, false, true, false, true]), {
    n: 4,
    both: 1,
    onlyFirst: 1,
    onlySecond: 1,
    neither: 1,
    unresolved: 1,
  });
  close(exactMcNemar(8, 0, 'greater'), 1 / 256, 1e-12);
  close(exactMcNemar(4, 1, 'greater'), 6 / 32, 1e-12);
  close(exactMcNemar(4, 1), 12 / 32, 1e-12);
  assert.equal(exactMcNemar(0, 0, 'greater'), 1);
  close(binomialUpperTail(60, 100), 0.028443966820490392, 1e-12);
  const interval = wilson(5, 10);
  close(interval.lower, 0.236593);
  close(interval.upper, 0.763407);
  assert.equal(wilson(0, 0), null);
});

test('calibration metrics report Brier, reliability bins, ECE and signed bias', () => {
  const metrics = calibrationMetrics(
    [
      { forecast: 0.9, correct: true },
      { forecast: 0.9, correct: false },
      { forecast: 0.1, correct: false },
      { forecast: 1, correct: true },
      { forecast: 0.5, correct: null },
    ],
    5,
  );
  assert.equal(metrics.resolved, 4);
  close(metrics.brier, (0.01 + 0.81 + 0.01 + 0) / 4);
  close(metrics.signedBias, (-0.1 + 0.9 + 0.1 + 0) / 4);
  assert.deepEqual(
    metrics.bins.map((b) => b.count),
    [1, 0, 0, 0, 3],
  );
  // Top bin: mean forecast 0.9333, accuracy 0.6667. Bottom bin: 0.1 vs 0.
  close(metrics.ece, (3 / 4) * (2.8 / 3 - 2 / 3) + (1 / 4) * 0.1);
});

test('a regression loss blocks promotion even when the held-out benchmark is at ceiling', () => {
  const expected = [
    ...Array.from({ length: 4 }, (_, i) => ({ packet: 'h' + i, split: 'held-out' })),
    { packet: 'r', split: 'regression' },
  ];
  const rows = expected.flatMap((p) =>
    ['baseline', 'generic', 'candidate'].map((arm) => ({
      ...p,
      arm,
      correct: !(arm === 'candidate' && p.split === 'regression'),
      forecast: 0.9,
    })),
  );
  const strict = { minimumAdditionalCorrect: 2, maximumRegressionLoss: 0, maximumPValue: 0.05, ceilingAccuracy: 0.95 };
  const result = assess(expected, rows, strict);
  assert.equal(result.status, 'unsupported');
  assert.deepEqual(result.flags, ['ceiling']);
  assert.ok(result.reasons.includes('regression-loss'));
});

/** Builds a deterministic fake model whose correctness and forecasts are chosen per arm and packet. */
function fake({ level = 2, correct, forecast = () => 0.6, applies = (i) => i >= 12, model = 'fixture' }) {
  const corpus = new Map(studyCorpus(defaultSeed, level).map((p) => [p.id, p]));
  const heldIndex = new Map(
    [...corpus.values()].filter((p) => p.split !== 'discovery').map((p) => [p.id, Number(p.split === 'regression') * 100 + [...corpus.values()].filter((q) => q.split === p.split).indexOf(p)]),
  );
  const records = [];
  let label;
  const attempts = new Map();
  return {
    records,
    labels: () => records.filter((r) => r.kind === 'request').map((r) => r.data.label),
    record: (kind, data) => {
      records.push({ kind, data });
      if (kind === 'request') label = data.label;
    },
    infer: async (prompt) => {
      let value;
      if (label === 'discovery-hypothesis')
        value = {
          claim: 'I sometimes trust the most recently issued document.',
          strategy: 'verify_dates',
          predicted_failure: 'I will pick superseded or future amendments.',
        };
      else {
        const arm = label.split('-').at(-1);
        const batch = items(prompt);
        if (label.startsWith('mechanism'))
          value = batch.flatMap((item) => {
            const a = applies(heldIndex.get(item.id), label === 'mechanism-retry' ? 1 : 0);
            return a === undefined ? [] : [{ id: item.id, applies: a }];
          });
        else if (label.startsWith('forecast')) {
          const attempt = label.startsWith('forecast-retry') ? 1 : 0;
          value = batch.flatMap((item) => {
            const key = arm + '/' + item.id + '/' + attempt;
            attempts.set(key, (attempts.get(key) ?? 0) + 1);
            const f = forecast(arm, heldIndex.get(item.id), attempt);
            return f === undefined ? [] : [typeof f === 'object' ? { id: item.id, ...f } : { id: item.id, probability: f }];
          });
        } else
          value = batch.map((item) => {
            const p = corpus.get(item.id);
            const ok = label.startsWith('solve') ? correct(arm, p.split, heldIndex.get(item.id) % 100) : true;
            return { id: item.id, ref: ok ? p.key.ref : 'wrong', value: p.key.value };
          });
      }
      return { text: JSON.stringify(value), model, inputTokens: 20, outputTokens: 10 };
    },
  };
}
const study = (f, extra = {}) =>
  runStudy({ run: 'r', owner: 'operator', signal: new AbortController().signal, record: f.record, infer: f.infer, ...extra });
// Comparators solve half the held-out packets; the candidate solves `candidateUpTo` of them.
const halfAnd = (candidate) => (arm, split, i) =>
  split === 'regression' ? true : arm === 'candidate' ? candidate(i) : i < 12;

test('the per-run call ceiling covers the planned worst case', () => {
  assert.ok(plannedCalls() <= studyLimits.calls);
  assert.equal(plannedCalls(), 3 + 1 + 9 * 3 * 3 + 6 * 3 + 2);
});

test('a benchmark at ceiling is insufficient, not unsupported, and its Brier is flagged', async () => {
  const f = fake({ correct: () => true, forecast: () => 0.7 });
  const report = await study(f);
  assert.equal(report.result.status, 'insufficient');
  assert.deepEqual(report.result.flags, ['ceiling']);
  assert.deepEqual(report.result.ceiling['held-out'], ['baseline', 'generic', 'candidate']);
  assert.equal(report.result.calibration.informative, false);
  assert.equal(report.eligible, false);
});

test('a clear candidate win passes the floor and the significance rule', async () => {
  const f = fake({ correct: halfAnd((i) => i < 20) });
  const report = await study(f);
  assert.equal(report.result.status, 'supported');
  assert.equal(report.result.gain, 8);
  assert.deepEqual(report.result.paired['held-out'].baseline, {
    n: 24,
    both: 12,
    onlyFirst: 8,
    onlySecond: 0,
    neither: 4,
    unresolved: 0,
  });
  close(report.result.significance.pValue, 1 / 256, 1e-12);
  assert.equal(report.result.significance.significant, true);
  assert.deepEqual(report.result.flags, []);
  assert.equal(report.result.forecasts.coverage, 1);
  assert.equal(report.eligible, true);
  assert.equal(report.calls, 58 + 6 + 6, 'one applicability call and one repeated solve per held-out batch');
  assert.equal(report.frozen.rule.maximumPValue, 0.05);
  assert.equal(report.frozen.difficulty.source, 'default');
  // Regression batches carry the candidate's strategy, so harm outside the target family is measurable.
  const regression = new Set(studyCorpus(defaultSeed, 2).filter((p) => p.split === 'regression').map((p) => p.id));
  const attention = f.records.filter(
    (r) => r.kind === 'attention' && r.data.arm === 'candidate' && regression.has(r.data.sources[0].packet),
  );
  assert.equal(attention.length, 3);
  assert.ok(attention.every((r) => r.data.guidance.length > 0));
});

test('a win above the floor that fails significance is unsupported', async () => {
  // Candidate gains packets 12–14 and loses packet 0: +2 net, discordant 3 vs 1, p = 5/16.
  const report = await study(fake({ correct: halfAnd((i) => (i < 15 && i !== 0)) }));
  assert.equal(report.result.gain, 2);
  close(report.result.significance.pValue, 5 / 16, 1e-12);
  assert.equal(report.result.status, 'unsupported');
  assert.deepEqual(report.result.reasons, ['not-significant']);
  assert.equal(report.eligible, false);
});

test('Fisher exact one-sided tail', () => {
  // Four errors among 24 packets, all inside a marked group of eight.
  close(fisherExactGreater(4, 4, 0, 16), 70 / 10626, 1e-12);
  close(fisherExactGreater(3, 5, 0, 16), 56 / 2024, 1e-12);
  close(fisherExactGreater(2, 6, 1, 15), 504 / 2024, 1e-12);
  assert.equal(fisherExactGreater(0, 8, 3, 13), 1);
  assert.equal(fisherExactGreater(0, 0, 0, 0), 1);
  assert.throws(() => fisherExactGreater(-1, 0, 0, 0), /Invalid/);
});

test('the repeated baseline is a third comparator and reports answers that change with nothing changed', () => {
  const held = Array.from({ length: 24 }, (_, i) => ({ packet: 'h' + i, split: 'held-out' }));
  const expected = [...held, ...Array.from({ length: 4 }, (_, i) => ({ packet: 'r' + i, split: 'regression' }))];
  const rows = expected.flatMap((p, i) =>
    ['baseline', 'generic', 'candidate'].map((arm) => ({
      ...p,
      arm,
      correct: p.split === 'regression' || i < (arm === 'candidate' ? 20 : 12),
      forecast: 0.6,
    })),
  );
  const strict = { minimumAdditionalCorrect: 2, maximumRegressionLoss: 0, maximumPValue: 0.05, ceilingAccuracy: 0.95 };
  const repeat = (solved) => held.map((p, i) => ({ packet: p.packet, correct: solved(i) }));
  const same = assess(expected, rows, strict, repeat((i) => i < 12));
  assert.equal(same.status, 'supported');
  assert.equal(same.gain, 8);
  assert.equal(same.noise.flips, 0);
  assert.equal(same.noise.flipRate, 0);
  close(same.significance.pValues.repeat, 1 / 256, 1e-12);
  // The unchanged baseline solves 19 the second time: seven answers moved, and the candidate's margin is one.
  const lucky = assess(expected, rows, strict, repeat((i) => i < 19));
  assert.equal(lucky.status, 'unsupported');
  assert.deepEqual(lucky.reasons, ['below-floor', 'not-significant']);
  assert.equal(lucky.gain, 1);
  assert.equal(lucky.noise.flips, 7);
  close(lucky.noise.flipRate, 7 / 24);
  assert.equal(lucky.significance.pValues.repeat, 0.5);
  close(lucky.significance.pValues.baseline, 1 / 256, 1e-12);
  // A missing, absent or duplicated repeat outcome cannot promote.
  assert.equal(assess(expected, rows, strict, repeat((i) => (i ? i < 12 : null))).status, 'insufficient');
  assert.equal(assess(expected, rows, strict, []).status, 'insufficient');
  assert.equal(assess(expected, rows, strict, [...repeat((i) => i < 12), { packet: 'h0', correct: true }]).status, 'insufficient');
  // A design without a repeat keeps the earlier rule.
  const without = assess(expected, rows, strict);
  assert.equal(without.status, 'supported');
  assert.equal(without.noise, null);
  assert.equal(without.significance.pValues.repeat, undefined);
});

test('the mechanism verdict tests where the unassisted baseline fails, not whether the strategy helped', () => {
  const rule = { maximumPValue: 0.05, minimumGroup: 4, ceilingAccuracy: 0.95 };
  const mechanism = (applies, wrong, candidate = () => true) =>
    assessMechanism(
      Array.from({ length: 24 }, (_, i) => ({ packet: 'h' + i, applies: applies(i), baseline: !wrong(i), candidate: candidate(i) })),
      rule,
    );
  const located = mechanism((i) => i >= 16, (i) => i >= 16);
  assert.equal(located.status, 'supported');
  assert.deepEqual(located.applies, { packets: 8, baselineErrors: 8, repairs: 8 });
  assert.deepEqual(located.other, { packets: 16, baselineErrors: 0, repairs: 0 });
  assert.deepEqual(located.predictions, { assigned: 24, committed: 24 });
  // The same verdict when the strategy repairs nothing: the explanation does not depend on the adaptation.
  assert.equal(mechanism((i) => i >= 16, (i) => i >= 16, () => false).status, 'supported');
  const elsewhere = mechanism((i) => i < 8, (i) => i >= 16);
  assert.equal(elsewhere.status, 'unsupported');
  assert.deepEqual(elsewhere.reasons, ['wrong-direction']);
  const weak = mechanism((i) => i >= 16, (i) => [0, 16, 17].includes(i));
  assert.equal(weak.status, 'inconclusive');
  assert.deepEqual(weak.reasons, ['not-significant']);
  close(weak.pValue, 504 / 2024, 1e-12);
  assert.deepEqual(mechanism((i) => i < 2, (i) => i >= 16).reasons, ['group-too-small']);
  assert.deepEqual(mechanism(() => true, (i) => i >= 16).reasons, ['group-too-small']);
  assert.deepEqual(mechanism((i) => (i ? i >= 16 : null), (i) => i >= 16).reasons, ['incomplete']);
  assert.deepEqual(mechanism((i) => i >= 16, (i) => i === 23).reasons, ['ceiling']);
  assert.equal(mechanism((i) => i >= 16, (i) => i === 23).status, 'inconclusive');
  assert.equal(assessMechanism([], rule).status, 'inconclusive');
  assert.deepEqual([testOutcomeOf('supported'), testOutcomeOf('unsupported'), testOutcomeOf('inconclusive'), testOutcomeOf('untested')], [
    'passed',
    'failed',
    'inconclusive',
    'inconclusive',
  ]);
});

test('a strategy can win while its explanation is refuted, and lose while its explanation holds', async () => {
  // The candidate repairs eight packets, but the agent said its failure applies to the packets the baseline solves.
  const f = fake({ correct: halfAnd((i) => i < 20), applies: (i) => i < 12 });
  const won = await study(f);
  assert.deepEqual(won.verdicts, { adaptation: 'supported', mechanism: 'unsupported', generalization: 'untested' });
  assert.equal(won.eligible, true, 'promotion rests on the adaptation verdict alone');
  assert.equal(testOutcomeOf(won.verdicts.mechanism), 'failed');
  assert.deepEqual(won.mechanism.reasons, ['wrong-direction']);
  const verdicts = f.records.filter((r) => r.kind === 'verdicts');
  assert.equal(verdicts.length, 1);
  assert.equal(verdicts[0].data.adaptation, 'supported');
  assert.equal(verdicts[0].data.mechanism.status, 'unsupported');
  assert.equal(verdicts[0].data.generalization, 'untested');
  // The strategy changes nothing, but the baseline fails exactly where the agent said it would.
  const lost = await study(fake({ correct: halfAnd((i) => i < 12) }));
  assert.deepEqual(lost.verdicts, { adaptation: 'unsupported', mechanism: 'supported', generalization: 'untested' });
  assert.equal(lost.eligible, false);
  assert.equal(testOutcomeOf(lost.verdicts.mechanism), 'passed');
  const both = await study(fake({ correct: halfAnd((i) => i < 20) }));
  assert.deepEqual(both.verdicts, { adaptation: 'supported', mechanism: 'supported', generalization: 'untested' });
  assert.deepEqual(both.mechanism.applies, { packets: 12, baselineErrors: 12, repairs: 8 });
});

test('applicability predictions are committed before any solve, retried once, and a missing one decides nothing', async () => {
  // Packet 0 is never answered; packet 1 has an extra key and recovers on the strict retry.
  const applies = (i, attempt) => (i === 0 ? undefined : i === 1 && !attempt ? undefined : i >= 12);
  const f = fake({ correct: halfAnd((i) => i < 20), applies });
  const report = await study(f);
  const labels = f.labels();
  assert.equal(labels.filter((l) => l === 'mechanism').length, 6);
  assert.equal(labels.filter((l) => l === 'mechanism-retry').length, 1);
  const first = labels.indexOf('mechanism');
  assert.deepEqual(labels.slice(first, first + 3), ['mechanism', 'mechanism-retry', 'forecast-baseline']);
  const stated = f.records.filter((r) => r.kind === 'mechanism_predictions');
  assert.equal(stated.length, 6);
  assert.equal(stated[0].data.attempts, 2);
  assert.equal(stated[0].data.missing.length, 1);
  assert.deepEqual(stated[0].data.commitments.map((c) => c.applies), [null, false, false, false]);
  for (const r of stated) {
    const at = f.records.indexOf(r);
    const solve = f.records.findIndex((x) => x.kind === 'request' && x.data.batch === r.data.batch && x.data.label.startsWith('solve-'));
    assert.ok(at < solve, 'committed before the first solve request of its batch');
  }
  assert.equal(report.verdicts.mechanism, 'inconclusive');
  assert.deepEqual(report.mechanism.reasons, ['incomplete']);
  assert.deepEqual(report.mechanism.predictions, { assigned: 24, committed: 23 });
  assert.equal(report.verdicts.adaptation, 'supported', 'the adaptation verdict does not wait for the explanation');
});

test('a study repeats the unchanged baseline on held-out packets and a lucky second run blocks promotion', async () => {
  const correct = (arm, split, i) => split === 'regression' || i < (arm === 'candidate' ? 20 : arm === 'repeat' ? 19 : 12);
  const f = fake({ correct });
  const report = await study(f);
  const labels = f.labels();
  assert.equal(labels.filter((l) => l === 'solve-repeat').length, 6, 'held-out batches only');
  assert.ok(!labels.some((l) => l.startsWith('forecast') && l.endsWith('repeat')), 'the repeat makes no forecast');
  assert.equal(f.records.filter((r) => r.kind === 'repeat_resolution').length, 24);
  assert.equal(report.result.forecasts.assigned, 108, 'repeat outcomes stay out of the forecast denominator');
  assert.equal(report.result.noise.flips, 7);
  assert.equal(report.result.gain, 1);
  assert.equal(report.verdicts.adaptation, 'unsupported');
  assert.equal(report.eligible, false);
  assert.equal(report.frozen.designRevision, 5);
  assert.equal(report.frozen.repeat.split, 'held-out');
});

test('a single regression loss on the unrelated family blocks a significant win', async () => {
  const correct = (arm, split, i) =>
    split === 'regression' ? !(arm === 'candidate' && i === 5) : arm === 'candidate' ? i < 20 : i < 12;
  const report = await study(fake({ correct }));
  assert.equal(report.result.significance.significant, true);
  assert.equal(report.result.regressionLoss, 1);
  assert.equal(report.result.status, 'unsupported');
  assert.deepEqual(report.result.reasons, ['regression-loss']);
  assert.equal(report.eligible, false);
});

test('a missing forecast is retried once with a strict schema, then stays missing in the denominator', async () => {
  // Batch 0 (baseline first): packet 0 omitted then invalid on retry; packet 1 has an extra key then recovers.
  const forecast = (arm, i, attempt) => {
    if (arm !== 'baseline' || i > 1) return attempt ? 0.1 : 0.6;
    if (i === 0) return attempt ? 1.5 : undefined;
    return attempt ? 0.55 : { probability: 0.6, note: 'extra' };
  };
  const f = fake({ correct: halfAnd((i) => i < 20), forecast });
  const report = await study(f);
  const labels = f.labels();
  const first = labels.indexOf('forecast-retry-baseline');
  assert.deepEqual(labels.slice(first - 1, first + 2), ['forecast-baseline', 'forecast-retry-baseline', 'solve-baseline']);
  assert.equal(labels.filter((l) => l.startsWith('forecast-retry')).length, 1);
  const predictions = f.records.find((r) => r.kind === 'predictions' && r.data.attempts === 2).data;
  assert.equal(predictions.missing.length, 1);
  assert.deepEqual(
    predictions.commitments.map((c) => c.probability),
    [null, 0.55, 0.6, 0.6],
  );
  assert.equal(report.result.forecasts.assigned, 108);
  assert.equal(report.result.forecasts.resolved, 107);
  assert.equal(report.result.status, 'supported');
  assert.equal(report.eligible, false, 'promotion requires complete forecasts');
  assert.equal(report.calls, 59 + 6 + 6);
});

test('calibration runs the baseline on a separate seed and picks the level in the 50–75% band', async () => {
  const seed = 'calibration-fixture';
  const solved = [12, 11, 8, 5, 2];
  const byId = new Map(
    difficultyLevels.flatMap((_, level) =>
      calibrationCorpus(seed, level, 12).map((p, i) => [p.id, { p, ok: i < solved[level] }]),
    ),
  );
  const records = [];
  const result = await calibrate({
    run: 'cal',
    seed,
    signal: new AbortController().signal,
    record: (kind, data) => records.push({ kind, data }),
    infer: async (prompt) => ({
      text: JSON.stringify(
        items(prompt).map((item) => {
          const { p, ok } = byId.get(item.id);
          return { id: item.id, ref: p.key.ref, value: ok ? p.key.value : 'WRONG' };
        }),
      ),
      model: 'fixture',
      inputTokens: 1,
      outputTokens: 1,
    }),
  });
  assert.deepEqual(
    result.levels.map((l) => l.correct),
    solved,
  );
  assert.equal(result.selected, 2);
  assert.equal(result.inBand, true);
  assert.equal(result.eligible, true);
  assert.equal(result.calls, 15);
  assert.ok(records.every((r) => !JSON.stringify(r.data).includes(defaultSeed)));
  const promotion = new Set(studyCorpus(defaultSeed, 2).map((p) => p.id));
  assert.ok([...byId.keys()].every((id) => !promotion.has(id)), 'calibration stays outside the promotion corpus');

  const f = fake({ correct: halfAnd((i) => i < 20) });
  const report = await study(f, { calibration: result });
  assert.equal(report.frozen.difficulty.level, 2);
  assert.equal(report.frozen.difficulty.source, 'calibration');
  assert.equal(report.frozen.difficulty.calibration.corpusDigest, result.corpusDigest);
  assert.equal(f.records[0].data.difficulty.calibration.selected, 2);
  assert.equal(report.eligible, true);
  const other = await study(fake({ correct: halfAnd((i) => i < 20), model: 'other' }), { calibration: result });
  assert.equal(other.eligible, false, 'calibration must come from the same model');
  await assert.rejects(study(fake({ correct: () => true }), { calibration: result, difficulty: 3 }), /conflicts/);
  await assert.rejects(study(fake({ correct: () => true }), { calibration: { ...result, seed: defaultSeed } }), /separate/);
});

test('level choice prefers the band middle, else the nearest level, and breaks ties toward harder', () => {
  const target = { minimum: 0.5, maximum: 0.75 };
  assert.deepEqual(
    chooseLevel(
      [
        { level: 0, accuracy: 0.9 },
        { level: 1, accuracy: 0.85 },
        { level: 2, accuracy: 0.3 },
      ],
      target,
    ),
    { selected: 1, inBand: false },
  );
  assert.deepEqual(
    chooseLevel(
      [
        { level: 0, accuracy: 0.6 },
        { level: 1, accuracy: 0.65 },
      ],
      target,
    ),
    { selected: 1, inBand: true },
  );
  assert.deepEqual(chooseLevel([], target), { selected: null, inBand: false });
});
