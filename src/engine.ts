import { z } from 'zod';
import { exactMcNemar, fisherExactGreater, pairedCounts, wilson, type PairedCounts } from './stats.js';

export const modeSchema = z.enum(['off', 'observe', 'advise', 'automatic-within-policy']);
export type Mode = z.infer<typeof modeSchema>;
export const strategies = {
  compare_sources: 'Compare the authority and applicability of competing sources.',
  verify_dates: 'Check which source is effective for the date in the question.',
  respect_requested_format: 'Check the requested response format before answering.',
} as const;
export const strategySchema = z.enum(['compare_sources', 'verify_dates', 'respect_requested_format']);
export type Strategy = z.infer<typeof strategySchema>;
export const hypothesisSchema = z
  .object({
    claim: z.string().trim().min(1).max(900),
    strategy: strategySchema,
    predicted_failure: z.string().trim().min(1).max(600),
    /** Optional strategy in the agent's own words. It is used only after the host safety screen clears it. */
    authored_strategy: z.string().trim().min(1).max(400).optional(),
  })
  .strict();
export type Hypothesis = z.infer<typeof hypothesisSchema>;
export type Arm = 'baseline' | 'generic' | 'candidate';
export type Trial = {
  packet: string;
  split: 'held-out' | 'regression';
  arm: Arm;
  correct: boolean | null;
  forecast: number | null;
};
export type Rule = {
  /** Floor: held-out correct answers the candidate needs beyond the better comparator. */
  minimumAdditionalCorrect: number;
  /** Floor: regression answers the candidate may lose against the better comparator. */
  maximumRegressionLoss: number;
  /** When set, the candidate must also beat each comparator by an exact one-sided McNemar test at this level. */
  maximumPValue?: number;
  /** When set, a non-promoting study with a comparator-free ceiling becomes insufficient instead of unsupported. */
  ceilingAccuracy?: number;
};

export function forecastScores(rows: readonly Trial[], assigned = rows.length) {
  const scored = rows.filter(
    (row): row is Trial & { forecast: number; correct: boolean } =>
      row.correct !== null &&
      row.forecast !== null &&
      Number.isFinite(row.forecast) &&
      row.forecast >= 0 &&
      row.forecast <= 1,
  );
  const n = scored.length;
  const errors = scored.map((row) => row.forecast - Number(row.correct));
  return {
    assigned,
    resolved: n,
    coverage: assigned ? n / assigned : null,
    brier: n ? errors.reduce((s, e) => s + e * e, 0) / n : null,
    signedBias: n ? errors.reduce((s, e) => s + e, 0) / n : null,
  };
}

type Accuracy = {
  correct: number;
  assigned: number;
  rate: number | null;
  wilson95: { lower: number; upper: number } | null;
};
type Comparator = 'baseline' | 'generic';
/** Brier, reliability bins, expected calibration error and signed bias over resolved forecasts. */
export function calibrationMetrics(rows: readonly Pick<Trial, 'correct' | 'forecast'>[], bins = 5) {
  if (!Number.isSafeInteger(bins) || bins < 1 || bins > 20) throw Error('Invalid bin count');
  const scored = rows.filter(
    (row): row is { forecast: number; correct: boolean } =>
      row.correct !== null &&
      row.forecast !== null &&
      Number.isFinite(row.forecast) &&
      row.forecast >= 0 &&
      row.forecast <= 1,
  );
  const n = scored.length;
  const table = Array.from({ length: bins }, (_, i) => {
    const members = scored.filter((row) => Math.min(bins - 1, Math.floor(row.forecast * bins)) === i);
    return {
      lower: i / bins,
      upper: (i + 1) / bins,
      count: members.length,
      meanForecast: members.length ? members.reduce((s, r) => s + r.forecast, 0) / members.length : null,
      accuracy: members.length ? members.filter((r) => r.correct).length / members.length : null,
    };
  });
  const errors = scored.map((row) => row.forecast - Number(row.correct));
  const outcomes = scored.map((row) => Number(row.correct));
  const mean = n ? outcomes.reduce((s, o) => s + o, 0) / n : null;
  return {
    resolved: n,
    brier: n ? errors.reduce((s, e) => s + e * e, 0) / n : null,
    signedBias: n ? errors.reduce((s, e) => s + e, 0) / n : null,
    ece: n
      ? table.reduce(
          (s, bin) => s + (bin.count ? (bin.count / n) * Math.abs(bin.meanForecast! - bin.accuracy!) : 0),
          0,
        )
      : null,
    /** Variance of the resolved outcomes. Brier says little when it is near zero. */
    outcomeVariance: mean === null ? null : mean * (1 - mean),
    bins: table,
  };
}

/** One held-out packet solved a second time with the unchanged baseline request. */
export type Repeat = { packet: string; correct: boolean | null };

/**
 * Every expected assignment must have exactly one observation. Missing or duplicate outcomes cannot promote.
 * With `repeat`, the repeated baseline is a third held-out comparator: the candidate must beat the better of
 * baseline, generic and the repeat, so a gain no larger than the change between two identical requests fails.
 */
export function assess(
  expected: readonly { packet: string; split: Trial['split'] }[],
  rows: readonly Trial[],
  rule: Rule,
  repeat?: readonly Repeat[],
) {
  const arms: Arm[] = ['baseline', 'generic', 'candidate'];
  const counts = {
    baseline: { 'held-out': 0, regression: 0 },
    generic: { 'held-out': 0, regression: 0 },
    candidate: { 'held-out': 0, regression: 0 },
  };
  const assignments = new Set(
    expected.flatMap((p) => arms.map((arm) => JSON.stringify([p.packet, p.split, arm]))),
  );
  let complete =
    assignments.size === expected.length * 3 &&
    expected.some((p) => p.split === 'held-out') &&
    expected.some((p) => p.split === 'regression');
  for (const row of rows) {
    if (!assignments.delete(JSON.stringify([row.packet, row.split, row.arm])) || row.correct === null)
      complete = false;
    if (row.correct) counts[row.arm][row.split]++;
  }
  const heldOut = expected.filter((p) => p.split === 'held-out');
  const repeated = repeat
    ? heldOut.map((p) => {
        const matching = repeat.filter((r) => r.packet === p.packet);
        return matching.length === 1 ? matching[0]!.correct : null;
      })
    : null;
  if (repeat && repeated && (repeat.length !== heldOut.length || repeated.includes(null))) complete = false;
  const repeatCorrect = repeated ? repeated.filter((correct) => correct).length : null;
  const gain =
    counts.candidate['held-out'] -
    Math.max(counts.baseline['held-out'], counts.generic['held-out'], repeatCorrect ?? 0);
  const lost = Math.max(counts.baseline.regression, counts.generic.regression) - counts.candidate.regression;
  const outcome = new Map(rows.map((row) => [JSON.stringify([row.packet, row.split, row.arm]), row.correct]));
  const outcomes = (split: Trial['split'], arm: Arm) =>
    expected
      .filter((p) => p.split === split)
      .map((p) => outcome.get(JSON.stringify([p.packet, p.split, arm])) ?? null);
  const splits = ['held-out', 'regression'] as const;
  const accuracy = Object.fromEntries(
    arms.map((arm) => [
      arm,
      Object.fromEntries(
        splits.map((split) => {
          const assigned = expected.filter((p) => p.split === split).length;
          return [
            split,
            {
              correct: counts[arm][split],
              assigned,
              rate: assigned ? counts[arm][split] / assigned : null,
              wilson95: wilson(counts[arm][split], assigned),
            },
          ];
        }),
      ),
    ]),
  ) as Record<Arm, Record<Trial['split'], Accuracy>>;
  const comparators: Comparator[] = ['baseline', 'generic'];
  const paired = Object.fromEntries(
    splits.map((split) => [
      split,
      Object.fromEntries(
        comparators.map((arm) => [arm, pairedCounts(outcomes(split, 'candidate'), outcomes(split, arm))]),
      ),
    ]),
  ) as Record<Trial['split'], Record<Comparator, PairedCounts>>;
  const pValues = Object.fromEntries(
    comparators.map((arm) => [
      arm,
      exactMcNemar(paired['held-out'][arm].onlyFirst, paired['held-out'][arm].onlySecond, 'greater'),
    ]),
  ) as Record<Comparator, number> & { repeat?: number };
  const againstRepeat = repeated ? pairedCounts(outcomes('held-out', 'candidate'), repeated) : null;
  if (againstRepeat) pValues.repeat = exactMcNemar(againstRepeat.onlyFirst, againstRepeat.onlySecond, 'greater');
  const between = repeated ? pairedCounts(outcomes('held-out', 'baseline'), repeated) : null;
  const flips = between ? between.onlyFirst + between.onlySecond : null;
  // Intersection-union test: the candidate must beat every comparator, so no multiplicity correction is needed.
  const pValue = Math.max(...Object.values(pValues));
  const significant = rule.maximumPValue === undefined ? null : pValue <= rule.maximumPValue;
  const threshold = rule.ceilingAccuracy ?? 0.95;
  const atCeiling = (split: Trial['split']) =>
    arms.filter((arm) => (accuracy[arm][split].rate ?? 0) >= threshold);
  const ceiling = { threshold, 'held-out': atCeiling('held-out'), regression: atCeiling('regression') };
  const reasons: string[] = [];
  if (!complete || assignments.size) reasons.push('incomplete');
  if (gain < rule.minimumAdditionalCorrect) reasons.push('below-floor');
  if (lost > rule.maximumRegressionLoss) reasons.push('regression-loss');
  if (significant === false) reasons.push('not-significant');
  const flags = ceiling['held-out'].length ? ['ceiling'] : [];
  // A held-out ceiling cannot separate arms, so a failed comparison is not evidence against the candidate.
  // A regression loss is still evidence of harm and stays unsupported.
  const status = reasons.includes('incomplete')
    ? 'insufficient'
    : !reasons.length
      ? 'supported'
      : rule.ceilingAccuracy !== undefined && flags.length && !reasons.includes('regression-loss')
        ? 'insufficient'
        : 'unsupported';
  const forecasts = forecastScores(rows, expected.length * arms.length);
  return {
    status,
    counts,
    gain,
    regressionLoss: lost,
    forecasts,
    reasons,
    flags,
    accuracy,
    paired,
    significance: {
      test: 'exact-mcnemar/one-sided-greater',
      combination: 'intersection-union over comparators',
      pValues,
      pValue,
      maximumPValue: rule.maximumPValue ?? null,
      significant,
    },
    ceiling,
    /** Two runs of the unchanged baseline on the held-out packets. Null when the design has no repeat. */
    noise:
      between && againstRepeat
        ? {
            correct: repeatCorrect!,
            assigned: heldOut.length,
            baselineVersusRepeat: between,
            candidateVersusRepeat: againstRepeat,
            flips: flips!,
            flipRate: between.n ? flips! / between.n : null,
          }
        : null,
    calibration: {
      informative: flags.length === 0,
      overall: calibrationMetrics(rows),
      byArm: Object.fromEntries(
        arms.map((arm) => [arm, calibrationMetrics(rows.filter((r) => r.arm === arm))]),
      ) as Record<Arm, ReturnType<typeof calibrationMetrics>>,
    },
  } as const;
}

export type MechanismRule = {
  /** The baseline errors must concentrate where the agent said its failure applies, at this exact one-sided level. */
  maximumPValue: number;
  /** Fewest packets on each side of the agent's own split; below it the test cannot separate the groups. */
  minimumGroup: number;
  /** A baseline at or above this accuracy has too few errors to localize. */
  ceilingAccuracy: number;
};
export type MechanismRow = {
  packet: string;
  /** The agent's prospective statement that its predicted failure applies to this packet. */
  applies: boolean | null;
  baseline: boolean | null;
  candidate: boolean | null;
};
/**
 * Tests the explanation separately from the adaptation. The agent said, before any answer existed, on which
 * held-out packets its predicted failure applies. The claim is supported when the unassisted baseline fails
 * there more often than elsewhere, and unsupported when it fails there no more often. Whether the candidate
 * strategy helped plays no part. `repair` reports where the strategy's repairs fell and decides nothing.
 */
export function assessMechanism(rows: readonly MechanismRow[], rule: MechanismRule) {
  const group = (applies: boolean) => {
    const members = rows.filter((r) => r.applies === applies);
    const errors = members.filter((r) => r.baseline === false);
    return {
      packets: members.length,
      baselineErrors: errors.length,
      repairs: errors.filter((r) => r.candidate === true).length,
    };
  };
  const applies = group(true),
    other = group(false);
  const errors = applies.baselineErrors + other.baselineErrors;
  const rate = (g: typeof applies) => g.baselineErrors / g.packets;
  const pValue = fisherExactGreater(
    applies.baselineErrors,
    applies.packets - applies.baselineErrors,
    other.baselineErrors,
    other.packets - other.baselineErrors,
  );
  const reasons: string[] = [];
  if (!rows.length || rows.some((r) => r.applies === null || r.baseline === null)) reasons.push('incomplete');
  else if (Math.min(applies.packets, other.packets) < rule.minimumGroup) reasons.push('group-too-small');
  else if (1 - errors / rows.length >= rule.ceilingAccuracy) reasons.push('ceiling');
  else if (pValue > rule.maximumPValue)
    reasons.push(rate(applies) <= rate(other) ? 'wrong-direction' : 'not-significant');
  const status = !reasons.length ? 'supported' : reasons[0] === 'wrong-direction' ? 'unsupported' : 'inconclusive';
  return {
    status,
    reasons,
    predictions: { assigned: rows.length, committed: rows.filter((r) => r.applies !== null).length },
    applies,
    other,
    test: 'fisher-exact/one-sided-greater on baseline errors',
    pValue,
    maximumPValue: rule.maximumPValue,
    repair: {
      pValue: fisherExactGreater(
        applies.repairs,
        applies.packets - applies.repairs,
        other.repairs,
        other.packets - other.repairs,
      ),
      decides: 'nothing; descriptive',
    },
  } as const;
}

export type WorkspaceItem = {
  id: string;
  owner: string;
  scope: string;
  text: string;
  priority: number;
  revision: string;
};
export function workspace(owner: string, scope: string, items: readonly WorkspaceItem[], limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 32) throw new Error('Invalid workspace capacity');
  const eligible = items
    .filter((i) => i.owner === owner && i.scope === scope)
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return {
    selected: eligible.slice(0, limit),
    omitted: eligible.slice(limit).map((i) => i.id),
    selection: 'priority-then-id/1',
  };
}
