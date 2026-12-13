import { z } from 'zod';
import { dependencyGraph, digest } from './research.js';

const observation = z.object({ seq: z.number().int().positive(), kind: z.string(), data: z.unknown() });
const trajectory = z.array(observation).max(2000);
export function diagnose(raw: unknown) {
  const events = trajectory.parse(raw);
  const graph = dependencyGraph(events);
  const signals: { kind: string; seq: number; basis: 'observed' | 'inferred' }[] = [];
  const seen = new Map<string, number>();
  let lastEvidence = 0;
  for (const e of events) {
    const data = z.record(z.string(), z.unknown()).safeParse(e.data).data ?? {};
    if (['call_error', 'model_failed', 'cognitive_regulation_denied'].includes(e.kind))
      signals.push({ kind: 'execution_failure', seq: e.seq, basis: 'observed' });
    if (e.kind === 'tool_result' || e.kind === 'observation') lastEvidence = e.seq;
    if (e.kind === 'request' || e.kind === 'model_prepared') {
      const key =
        typeof data.promptDigest === 'string'
          ? data.promptDigest
          : Array.isArray(data.messages)
            ? digest(data.messages)
            : null;
      if (key) {
        const prior = seen.get(key);
        if (prior)
          signals.push({
            kind: prior > lastEvidence ? 'repeated_input' : 'reconsideration_after_evidence',
            seq: e.seq,
            basis: 'inferred',
          });
        seen.set(key, e.seq);
      }
    }
    if (e.kind === 'discrepancy' && data.kind === 'high_confidence_error')
      signals.push({ kind: 'overconfidence', seq: e.seq, basis: 'observed' });
    if (e.kind === 'resolution' && data.correct === false && data.response !== null)
      signals.push({ kind: 'possible_integration_error', seq: e.seq, basis: 'inferred' });
  }
  return { graph, signals, observeOnly: true };
}

const sample = z.object({
  id: z.string(),
  scope: z.string(),
  cutoff: z.number().int(),
  outcomeSeq: z.number().int(),
  success: z.boolean(),
  prediction: z.number().min(0).max(1).nullable(),
  events: trajectory,
});
/** Only the frozen trajectory prefix enters the predictor. No access to the evaluation outcome. */
export function benchmark(raw: unknown) {
  const rows = z.array(sample).length(80).parse(raw);
  if (new Set(rows.map((r) => r.id)).size !== 80 || new Set(rows.map((r) => r.scope)).size !== 1)
    throw Error('Duplicate trajectory or mixed model/domain scope');
  const cases = rows.map((r) => {
    if (
      r.cutoff >= r.outcomeSeq ||
      r.events.some(
        (e) =>
          e.seq > r.cutoff || ['resolution', 'outcome', 'outcome_revision', 'decision', 'discrepancy'].includes(e.kind),
      )
    )
      throw Error('Outcome leakage');
    const { graph, signals } = diagnose(r.events);
    const flat = r.events.some((e) => ['call_error', 'model_failed'].includes(e.kind));
    const unsupported = r.events
      .filter((e) => e.kind === 'response' || e.kind === 'model_completed')
      .filter((e) => !graph.edges.some((edge) => edge.to === e.seq));
    return {
      ...r,
      flat,
      graph: flat || unsupported.length > 0 || signals.some((s) => s.kind === 'repeated_input'),
      unsupported: unsupported.length,
    };
  });
  const calibration = cases.slice(0, 40),
    test = cases.slice(40);
  const rate = (part: typeof cases) => (1 + part.filter((r) => r.success).length) / (2 + part.length);
  const score = (estimate: (r: (typeof cases)[number]) => number | null) => {
    const pairs = test.flatMap((r) => {
      const p = estimate(r);
      return p === null ? [] : [{ p, y: Number(r.success) }];
    });
    const positive = pairs.filter((r) => r.y),
      negative = pairs.filter((r) => !r.y);
    const comparisons = positive.flatMap((a) => negative.map((b) => (a.p > b.p ? 1 : a.p === b.p ? 0.5 : 0)));
    return {
      coverage: pairs.length / 40,
      brier: pairs.length ? pairs.reduce((sum, r) => sum + (r.p - r.y) ** 2, 0) / pairs.length : null,
      auc: comparisons.length ? comparisons.reduce<number>((s, v) => s + v, 0) / comparisons.length : null,
      falseAlerts: positive.filter((r) => r.p < 0.5).length,
    };
  };
  return {
    scope: rows[0]!.scope,
    split: digest(rows.map((r) => r.id)),
    base: score(() => rate(calibration)),
    self: score((r) => r.prediction),
    flat: score((r) => rate(calibration.filter((c) => c.flat === r.flat))),
    graph: score((r) => rate(calibration.filter((c) => c.graph === r.graph))),
    unsupported: test.reduce((s, r) => s + r.unsupported, 0),
    observeOnly: true,
  };
}
