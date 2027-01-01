import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Journal } from './journal.js';

export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function allocation(index: number) {
  z.number().int().positive().safe().parse(index);
  return 0.05 / index / (index + 1);
}
export function registerAttempt(j: Journal, run: string, owner: string, model: string, question: string, seed: string) {
  const family = digest([owner, model, question]);
  return j.db.transaction(() => {
    if (j.lastEvent(run, 'experiment_attempt')) throw Error('Duplicate experiment');
    const { n } = z
      .object({ n: z.number().int() })
      .parse(
        j.db
          .prepare(
            "SELECT count(*) n FROM lucent_events_v1 WHERE kind='experiment_attempt' AND json_extract(payload,'$.family')=?",
          )
          .get(family),
      );
    const index = n + 1;
    const receipt = {
      version: 1,
      family,
      question,
      index,
      alpha: allocation(index),
      seedCommitment: digest(seed),
      model,
      startingState: j.state(),
      stopping: 'one fixed sample, both comparisons must pass',
    };
    j.append(run, 'experiment_attempt', receipt);
    return receipt;
  })();
}
export const dimensions = [
  'accuracy',
  'intent',
  'confidenceBias',
  'contradictions',
  'repeatedFailures',
  'tokens',
  'latency',
  'extraCalls',
] as const;
export type Measures = Partial<Record<(typeof dimensions)[number], number>>;
export function drift(before: Measures, after: Measures) {
  return dimensions.map((metric) => {
    const a = before[metric],
      b = after[metric];
    const change = a === undefined || b === undefined ? null : b - a;
    const adverse =
      change === null
        ? null
        : metric === 'confidenceBias'
          ? Math.abs(b!) > Math.abs(a!)
          : ['accuracy', 'intent'].includes(metric)
            ? change < 0
            : change > 0;
    return { metric, before: a ?? null, after: b ?? null, change, adverse };
  });
}
type Event = { seq: number; kind: string; data: unknown };
export function dependencyGraph(events: Event[]) {
  const edges: { from: number; to: number; relation: string; basis: 'observed' | 'inferred' }[] = [];
  const last = new Map<string, number>();
  const nodes = events.map(({ seq, kind, data }) => {
    const row = z.record(z.string(), z.unknown()).safeParse(data).data ?? {};
    const link = (key: string, relation: string, basis: 'observed' | 'inferred' = 'observed') => {
      const from = last.get(key);
      if (from !== undefined && from < seq) edges.push({ from, to: seq, relation, basis });
    };
    if (typeof row.requestId === 'string') {
      const key = 'request:' + row.requestId;
      if (kind === 'model_prepared') last.set(key, seq);
      else link(key, 'request result');
    }
    if (typeof row.call === 'number') {
      const key = digest(['call', row.stage, row.batch, row.call]);
      if (kind === 'request') last.set(key, seq);
      else link(key, kind === 'workspace_result' ? 'score' : 'call result');
    }
    if (kind === 'analysis_lock') link('candidate_strategy', 'tested candidate');
    if (kind === 'resolution') link('analysis_lock', 'scored under');
    if (kind === 'decision') link('reveal', 'evaluated');
    if (kind === 'outcome' || kind === 'outcome_revision') link('self_prediction', 'predicted');
    if (kind === 'discrepancy') {
      const evidence = z.array(z.object({ seq: z.number().int().positive() })).safeParse(row.evidence);
      if (evidence.success)
        for (const ref of evidence.data)
          if (ref.seq < seq) edges.push({ from: ref.seq, to: seq, relation: 'monitor input', basis: 'observed' });
    }
    if (kind === 'campaign_decision') link('effectiveness', 'controller evaluated');
    if (kind === 'workspace_receipt') link('workspace', 'delivery', 'inferred');
    last.set(kind, seq);
    return {
      seq,
      kind,
      basis: kind === 'self_prediction' ? 'self-reported' : kind === 'discrepancy' ? 'inferred' : 'observed',
      available: data != null,
    };
  });
  return { nodes, edges };
}
export function episode(j: Journal, run: string, after = 0) {
  const events = j.events(run, after, 200);
  // Retain references across cursor boundaries without returning earlier payloads.
  const last = events.at(-1)?.seq;
  const prior =
    after && last
      ? z
          .array(z.object({ seq: z.number(), kind: z.string(), payload: z.string() }))
          .parse(
            j.db
              .prepare(
                "SELECT seq,kind,payload FROM lucent_events_v1 WHERE run=? AND seq<=? AND kind IN ('request','model_prepared','candidate_strategy','analysis_lock','reveal','workspace','self_prediction','effectiveness') ORDER BY seq DESC LIMIT 4096",
              )
              .all(run, after),
          )
          .reverse()
          .map(({ seq, kind, payload }) => ({ seq, kind, data: JSON.parse(payload) as unknown }))
      : [];
  const graph = dependencyGraph([...prior, ...events]);
  const edges = graph.edges.filter((e) => e.to > after);
  const linked = new Set(edges.map((e) => e.from));
  const page = events.map((e) => ({
    ...e,
    data: ['resolution', 'repeat_resolution', 'observation', 'response'].includes(e.kind) ? { digest: digest(e.data) } : e.data,
  }));
  return {
    schema: 'lucent-episode/1',
    run,
    events: page,
    graph: { nodes: graph.nodes.filter((n) => n.seq > after || linked.has(n.seq)), edges },
    next: events.length === 200 ? events.at(-1)!.seq : null,
  };
}
