import { z } from 'zod';
import { digest } from './research.js';
import { random } from './corpus/random.js';

import { eligible, runJudgment, scoreJudgment, blindPacket, protocol as judgmentProtocol } from './judgment.js';
import type { Infer, RecordEvent } from './study.js';

export const protocol = {
  suite: 'lucent-disagreement/1',
  activation: false,
  model: judgmentProtocol.model,
  rule: 'For each literal answer, check premises independently. Request neutral adjudication only if the premise response is UNKNOWN. Retain baseline on invalid verdict. No answer key or review result used for selection.',
  primary:
    'Capture >=80% of full review repairs above literal containment on <=50% of eligible reviews with zero lost correct answers. One-sided exact enrichment p <= .025 against random selection with the same review count. At least five opportunities required. Distinguish signal quality from total inference cost.',
  secondary:
    'Report end-to-end token costs, full and selective pair correctness and article spread. No deployment claim.',
};
export function conflict(answer: string, premise: string, passage: string) {
  return eligible(answer, passage) && /^unknown[.!]?$/i.test(premise.trim());
}
export async function runDisagreement(
  input: unknown,
  model: string,
  infer: Infer,
  record: RecordEvent,
  signal: AbortSignal,
  workers = 4,
) {
  const tasks = blindPacket.parse(input).items;
  return runJudgment(
    input,
    model,
    infer,
    (kind, data) => {
      if (kind === 'analysis_lock') record(kind, { ...protocol, assignment: data.assignment, max: data.max });
      else if (kind === 'measurement')
        record(kind, {
          ...data,
          conflict: conflict(String(data.answer), String(data.premise), tasks.find((t) => t.id === data.id)!.passage),
        });
      else record(kind, data);
    },
    signal,
    workers,
  );
}
function logChoose(n: number, k: number) {
  if (k < 0 || k > n) return -Infinity;
  let sum = 0;
  for (let i = 1; i <= k; i++) sum += Math.log(n - i + 1) - Math.log(i);
  return sum;
}
export function enrichment(n: number, opportunities: number, selected: number, repaired: number) {
  let p = 0;
  for (let i = repaired; i <= Math.min(selected, opportunities); i++)
    p += Math.exp(logChoose(opportunities, i) + logChoose(n - opportunities, selected - i) - logChoose(n, selected));
  return Math.min(1, p);
}
export function scoreDisagreement(input: unknown, keys: unknown, raw: unknown) {
  const data = blindPacket.parse(input);
  const labels = z
    .array(z.object({ id: z.string(), answers: z.array(z.string()), article: z.string(), pair: z.string() }))
    .parse(keys);
  const rows = z.array(z.object({ conflict: z.boolean() }).passthrough()).parse(raw);
  const stripped = rows.map(({ conflict, ...rest }) => rest);
  const base = scoreJudgment(input, keys, stripped);
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[!"#$%&'()*+,./:;<=>?@\[\\\]^_`{|}~-]/g, '')
      .replace(/\b(?:a|an|the)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const parsed = z
    .array(
      z.object({
        id: z.string(),
        answer: z.string(),
        premise: z.string(),
        conflict: z.boolean(),
        review: z.string(),
        cost: z.array(z.number()),
      }),
    )
    .parse(rows);
  const candidates = parsed.filter((r) => r.review !== 'skip');
  const selected = candidates.filter((r) => r.conflict).length;
  const randomIds = new Set(
    random(digest(data))
      .shuffle(candidates.map((r) => r.id).sort())
      .slice(0, selected),
  );
  const cases = parsed.map((r) => {
    const q = data.items.find((t) => t.id === r.id)!,
      l = labels.find((t) => t.id === r.id)!;
    if (r.conflict !== conflict(r.answer, r.premise, q.passage)) throw Error('Invalid conflict decision');
    const known = l.answers.length > 0;
    const literal = known
      ? r.review !== 'skip' && normalize(r.answer) !== '' && l.answers.some((a) => normalize(a) === normalize(r.answer))
      : r.review === 'skip';
    const full = r.review === 'NO' ? !known : literal;
    return {
      r,
      l,
      known,
      literal,
      full,
      random: randomIds.has(r.id) ? full : literal,
      selective: r.conflict ? full : literal,
    };
  });
  const pairs = [...new Set(labels.map((k) => k.pair))].map((id) => cases.filter((c) => c.l.pair === id));
  const policies = (['literal', 'random', 'selective', 'full'] as const).map((arm) => {
    const repaired = cases.filter((t) => t[arm] && !t.literal);
    const spent = cases.reduce(
      (n, { r }) =>
        n +
        r.cost[0]! +
        (arm === 'selective' && r.review !== 'skip' ? r.cost[1]! : 0) +
        ((arm === 'selective' && r.conflict) || arm === 'full' || (arm === 'random' && randomIds.has(r.id))
          ? r.cost[2]!
          : 0),
      0,
    );
    return {
      arm,
      pairs: pairs.filter((p) => p.every((t) => t[arm])).length,
      repairs: repaired.length,
      articles: new Set(repaired.map((t) => t.l.article)).size,
      harms: cases.filter((t) => t.literal && !t[arm]).length,
      tokens: spent,
      answerable: cases.filter((t) => t.known && t[arm]).length,
      unanswerable: cases.filter((t) => !t.known && t[arm]).length,
    };
  });
  const opportunities = policies[3]!.repairs,
    actual = policies[2]!;
  const p = enrichment(candidates.length, opportunities, selected, actual.repairs);
  const supported =
    pairs.length === 105 &&
    opportunities >= 5 &&
    actual.repairs >= 0.8 * opportunities &&
    actual.harms === 0 &&
    selected <= 0.5 * candidates.length &&
    p <= 0.025;
  return {
    protocol,
    base: base.arms,
    invalid: base.invalid,
    policies,
    candidates: candidates.length,
    selected,
    p,
    supported,
    activation: false,
  };
}
