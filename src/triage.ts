import { z } from 'zod';
import { conflict, scoreDisagreement, runDisagreement } from './disagreement.js';
import { blindPacket } from './judgment.js';
import { exactMcNemar, wilson } from './stats.js';
import type { Infer, RecordEvent } from './study.js';

export const protocol = {
  suite: 'lucent-triage/1',
  activation: false,
  primary:
    'Among literal candidates, disagreement means the independent premise check abstains. Flag <=40% and capture >=65% of unsupported answers across >=20 unsupported candidates. Require >=2x the unsupported density of the full queue and article sign p<=0.01 versus random selection within article at matched counts.',
  secondary:
    'Report false alarms, false negatives, repairs actually realized by neutral review, answer losses, token costs and optimistic perfect-review ceiling. No new answers or automatic suppression.',
};
export function runTriage(
  input: unknown,
  model: string,
  infer: Infer,
  record: RecordEvent,
  signal: AbortSignal,
  workers = 4,
) {
  return runDisagreement(
    input,
    model,
    infer,
    (kind, data) =>
      record(
        kind,
        kind === 'analysis_lock' ? { ...protocol, model, assignment: data.assignment, max: data.max } : data,
      ),
    signal,
    workers,
  );
}
export function scoreTriage(input: unknown, labels: unknown, raw: unknown) {
  const verified = scoreDisagreement(input, labels, raw);
  const tasks = blindPacket.parse(input).items;
  const keys = z
    .array(z.object({ id: z.string(), answers: z.array(z.string()), article: z.string(), pair: z.string() }))
    .parse(labels);
  const rows = z
    .array(
      z.object({
        id: z.string(),
        answer: z.string(),
        premise: z.string(),
        review: z.string(),
        selected: z.boolean(),
        conflict: z.boolean(),
      }),
    )
    .parse(raw);
  const candidates = rows
    .filter((r) => r.review !== 'skip')
    .map((r) => {
      const k = keys.find((l) => l.id === r.id)!;
      const t = tasks.find((t) => t.id === r.id)!;
      return {
        ...r,
        article: k.article,
        unsupported: !k.answers.length,
        flag: conflict(r.answer, r.premise, t.passage),
      };
    });
  const articles = [...new Set(keys.map((k) => k.article))];
  if (
    articles.length !== 32 ||
    articles.some((a) => new Set(keys.filter((k) => k.article === a).map((k) => k.pair)).size !== 4)
  )
    throw Error('Incorrect allocation');
  const counts = (filter: (r: (typeof candidates)[number]) => boolean) => {
    const q = candidates.filter(filter);
    const n = q.length,
      unsupported = q.filter((r) => r.unsupported).length;
    return { n, unsupported, density: n ? unsupported / n : null, interval: wilson(unsupported, n) };
  };
  const all = counts(() => true),
    flagged = counts((r) => r.flag),
    unflagged = counts((r) => !r.flag),
    risk = counts((r) => r.selected);
  // Under matched random selection, the within-topic expectation is k*m/n.
  const deltas = articles.map((a) => {
    const set = candidates.filter((r) => r.article === a);
    const flags = set.filter((r) => r.flag);
    return (
      set.length * flags.filter((r) => r.unsupported).length - flags.length * set.filter((r) => r.unsupported).length
    );
  });
  const better = deltas.filter((x) => x > 0).length,
    worse = deltas.filter((x) => x < 0).length;
  const p = exactMcNemar(better, worse, 'greater');
  const capture = all.unsupported ? flagged.unsupported / all.unsupported : null;
  const share = all.n ? flagged.n / all.n : null;
  const lift = flagged.density !== null && all.density ? flagged.density / all.density : null;
  const supported =
    all.unsupported >= 20 &&
    share !== null &&
    share <= 0.4 &&
    capture !== null &&
    capture >= 0.65 &&
    lift !== null &&
    lift >= 2 &&
    p <= 0.01;
  return {
    protocol,
    activation: false,
    supported,
    all,
    flagged,
    unflagged,
    risk,
    share,
    capture,
    lift,
    better,
    worse,
    p,
    invalid: verified.invalid,
    policies: verified.policies,
  };
}
