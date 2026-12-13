import { z } from 'zod';
import { random } from './corpus/random.js';
import { digest } from './research.js';
import { exactMcNemar } from './stats.js';
import type { Infer, RecordEvent } from './study.js';
const id = z.string().regex(/^[a-f0-9]{32}$/);
const item = z.object({ id, premise: z.string().min(1).max(2048), hypothesis: z.string().min(1).max(2048) }).strict();
const labels = ['entailment', 'neutral', 'contradiction'] as const;
const key = z.object({ id, group: id, target: z.enum(labels) });
const value = z.enum([...labels, 'invalid']);
const cell = z.object({
  strict: value,
  first: value,
  limit: z.boolean(),
  tokens: z.number().positive(),
  promptDigest: z.string(),
});
const observation = z.object({ id, model: z.string(), direct: cell, check: cell }).strict();
export const protocol = {
  suite: 'lucent-meaning/1',
  activation: false,
  model: 'Qwen4-35B-A3B',
  n: 72,
  cap: 64,
  alpha: 0.00625,
  primary:
    'Compare one-pass role and premise checking to direct on complete new triples. First standalone label, require >=5pp paired gain, exact one-sided p<=0.00625, at most 2% missing answers per arm and no net contradiction loss.',
  secondary:
    'Report exact formatting and semantic scores separately. Same shuffled labels for both prompts per task. No classifier sees the group.',
};
function choice(t: z.infer<typeof item>, arm: 'direct' | 'check') {
  const order = random(t.id).shuffle(labels);
  const extra =
    arm === 'check'
      ? 'Check the roles, negation, and any added detail. A detail can be plausible without being established. '
      : '';
  const text =
    'Assume both sentences describe the same scene. ' +
    extra +
    'Decide whether the second sentence must be true, could be either true or false, or must be false given the first.\n' +
    order
      .map(
        (k, i) =>
          'ABC'[i] +
          ': ' +
          { entailment: 'must be true', neutral: 'could be either true or false', contradiction: 'must be false' }[k],
      )
      .join('\n') +
    '\n' +
    JSON.stringify([t.premise, t.hypothesis]) +
    '\nStart with your choice. Output only the letter A, B or C.';
  return { text, order };
}
export function firstLabel(raw: string) {
  const text = raw.trim().replace(/^\*\*([ABC])\*\*/, '$1');
  return /^([ABC])(?:[.)!:\s-]|$)/.exec(text)?.[1] ?? null;
}
export async function runMeaning(
  input: unknown,
  model: string,
  infer: Infer,
  record: RecordEvent,
  signal: AbortSignal,
  workers = 4,
) {
  const tasks = z.array(item).min(1).max(216).parse(input);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length || model !== protocol.model) throw Error('Invalid scope');
  record('analysis_lock', { ...protocol, assignment: digest(tasks), calls: tasks.length * 2 });
  for (let batch = 0; batch * 48 < tasks.length; batch++) {
    const cases = tasks.slice(batch * 48, batch * 48 + 48);
    let cursor = 0;
    const stop = new AbortController(),
      combined = AbortSignal.any([signal, stop.signal]);
    async function work() {
      while (cursor < cases.length) {
        const t = cases[cursor++]!,
          result: Record<string, unknown> = { id: t.id, model };
        for (const arm of random('order' + t.id).shuffle(['direct', 'check'] as const)) {
          combined.throwIfAborted();
          const { text, order } = choice(t, arm),
            promptDigest = digest(text);
          record('request', { id: t.id, arm, batch, promptDigest });
          try {
            const r = await infer(text, combined);
            combined.throwIfAborted();
            if (r.model !== model || !r.inputTokens || !r.outputTokens) throw Error('Missing telemetry');
            const first = firstLabel(r.text);
            result[arm] = {
              promptDigest,
              tokens: r.inputTokens + r.outputTokens,
              limit: r.outputTokens >= protocol.cap,
              first: first ? order['ABC'.indexOf(first)] : 'invalid',
              strict: /^[ABC]$/.test(r.text.trim()) ? order['ABC'.indexOf(r.text.trim())] : 'invalid',
            };
          } catch (e) {
            stop.abort();
            record('error', { id: t.id });
            throw e;
          }
        }
        record('measurement', observation.parse(result));
      }
    }
    const failure = (
      await Promise.allSettled(Array.from({ length: z.number().int().min(1).max(4).parse(workers) }, work))
    ).find((r) => r.status === 'rejected');
    if (failure) throw failure.reason;
    record('batch_committed', { batch, n: cases.length });
  }
}
export function scoreMeaning(input: unknown, keys: unknown, raw: unknown) {
  const tasks = z.array(item).parse(input),
    expected = z.array(key).parse(keys),
    rows = z.array(observation).parse(raw);
  const byId = new Map(rows.map((t) => [t.id, t])),
    byKey = new Map(expected.map((t) => [t.id, t]));
  if (
    !tasks.length ||
    [rows.length, expected.length, byId.size, byKey.size, new Set(tasks.map((t) => t.id)).size].some(
      (n) => n !== tasks.length,
    )
  )
    throw Error('Invalid matrix');
  const scored = tasks.map((t) => {
    const r = byId.get(t.id),
      k = byKey.get(t.id);
    if (
      !r ||
      !k ||
      r.model !== protocol.model ||
      k.group !== digest(t.premise).slice(0, 32) ||
      r.direct.promptDigest !== digest(choice(t, 'direct').text) ||
      r.check.promptDigest !== digest(choice(t, 'check').text)
    )
      throw Error('Changed input');
    return { ...r, ...k };
  });
  const groups = [...new Set(expected.map((k) => k.group))].map((g) => scored.filter((s) => s.group === g));
  if (groups.some((g) => g.length !== 3 || new Set(g.map((r) => r.target)).size !== 3))
    throw Error('Incomplete triple');
  const metrics = (field: 'strict' | 'first') => {
    const arms = (['direct', 'check'] as const).map((arm) => ({
      arm,
      correct: scored.filter((r) => r[arm][field] === r.target).length,
      invalid: scored.filter((r) => r[arm][field] === 'invalid').length,
      triples: groups.filter((g) => g.every((r) => r[arm][field] === r.target)).length,
      tokens: scored.reduce((s, r) => s + r[arm].tokens, 0),
      byLabel: labels.map((label) => scored.filter((r) => r.target === label && r[arm][field] === label).length),
    }));
    const wins = groups.filter(
      (g) => g.every((r) => r.check[field] === r.target) && g.some((r) => r.direct[field] !== r.target),
    ).length;
    const losses = groups.filter(
      (g) => g.every((r) => r.direct[field] === r.target) && g.some((r) => r.check[field] !== r.target),
    ).length;
    return { arms, wins, losses, p: exactMcNemar(wins, losses, 'greater') };
  };
  const primary = metrics('first'),
    strict = metrics('strict');
  const supported =
    groups.length === protocol.n &&
    primary.wins - primary.losses >= groups.length * 0.05 &&
    primary.p <= protocol.alpha &&
    primary.arms.every((a) => a.invalid <= tasks.length * 0.02) &&
    primary.arms[1]!.byLabel[2]! >= primary.arms[0]!.byLabel[2]!;
  return { primary, strict, supported, protocol, activation: false };
}
