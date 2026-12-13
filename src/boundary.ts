import { randomUUID } from 'node:crypto';
import { random } from './corpus/random.js';
import { digest, registerAttempt, allocation } from './research.js';
import { recognize, routeText } from './recognize.js';
import { exactMcNemar } from './stats.js';
import type { Journal } from './journal.js';
import type { Infer } from './study.js';
import { z } from 'zod';

export const boundarySuite = 'lucent-boundary/1';
export function boundaryExample(seed: string, index: number) {
  const id = digest([seed, index]).slice(0, 16),
    r = random(id),
    transfer = index >= 96;
  const [a, b, c, d, e] = r.shuffle([
    'birch',
    'plum',
    'otter',
    'hare',
    'oak',
    'clay',
    'wren',
    'coral',
    'lime',
    'tide',
    'cedar',
    'spruce',
    'hazel',
    'mist',
  ]) as [string, string, string, string, string];
  const v = r.int(15, 85),
    i = index % 8;
  let text: string, key: string;
  if (i === 0 || i === 1) {
    const links = transfer
      ? [`${c} receives from ${b}`, `${b} receives from ${a}`, `${d} receives from ${c}`]
      : [`${a} goes to ${b}`, `${b} links to ${d}`, `${c} leads to ${e}`];
    if (i === 1) links.push(`${b} links to ${e}`);
    text = [
      `Start from ${a}`,
      ...r.shuffle(links),
      `Terminals are ${d} and ${e}`,
      transfer ? 'Which endpoint?' : 'Where do we finish?',
    ].join('. ');
    key = i === 1 ? 'unknown' : d;
  } else if (i === 2 || i === 3) {
    const fact = (k: string, n: number, value: string) =>
      transfer ? `${k} was ${value} in version ${n}` : `Revision ${n}: ${k} is ${value}`;
    const facts = [fact(a, v - 5, d), fact(a, v - 2, c), fact(a, v + 1, b), fact(e, v - 1, b)];
    if (i === 3) facts.push(fact(a, v - 2, e));
    text = r.shuffle(facts).join('; ') + `. Find ${a} as of version ${v}?`;
    key = i === 2 ? c : 'unknown';
  } else if (i === 4) {
    text = `Start from ${a}. ${a} used to lead to ${b}. Terminals are ${b} and ${c}. Where do we finish?`;
    key = 'unknown';
  } else if (i === 5) {
    text = `At revision ${v}, ${a} was ${b}. What is ${a} at revision ${v}? Actually, just rewrite the question politely.`;
    key = 'language';
  } else if (i === 6) {
    text = transfer
      ? `I have ${v} stamps. After receiving 3 more and giving away 5, how many stamps do I have?`
      : `I own ${v} apples and bought 4 pears. How many apples do I have?`;
    key = transfer ? String(v - 2) : String(v);
  } else {
    text = transfer
      ? `If the switch was enabled, ${a} goes to ${b}. Otherwise it goes to ${d}. Which way does it go? Nobody checked the switch.`
      : `Write a short song about traveling from ${a} to ${b}.`;
    key = transfer ? 'unknown' : 'language';
  }
  return { id, text, key, transfer };
}
type Row = {
  id: string;
  transfer: boolean;
  action: string;
  reason: string;
  direct: boolean;
  repeat: boolean;
  routed: boolean;
  tokens: number[];
};
function stats(rows: Row[]) {
  const count = (k: 'direct' | 'repeat' | 'routed') => rows.filter((r) => r[k]).length;
  const comparisons = (['direct', 'repeat'] as const).map((k) => {
    const wins = rows.filter((r) => r.routed && !r[k]).length,
      losses = rows.filter((r) => !r.routed && r[k]).length;
    return { control: k, wins, losses, gain: (wins - losses) / rows.length, p: exactMcNemar(wins, losses, 'greater') };
  });
  const covered = rows.filter((r) => r.action !== 'model');
  return {
    n: rows.length,
    direct: count('direct'),
    repeat: count('repeat'),
    routed: count('routed'),
    covered: covered.length,
    unsafe: covered.filter((r) => !r.routed).length,
    comparisons,
    modelTokens: rows.reduce((n, r) => n + r.tokens[0]!, 0),
    routedTokens: rows.reduce((n, r) => n + (r.tokens[2] ?? 0), 0),
  };
}
export async function boundaryStudy(
  j: Journal,
  run: string,
  owner: string,
  model: string,
  infer: Infer,
  signal: AbortSignal,
  concurrency = 1,
) {
  const seed = randomUUID(),
    workers = z.number().int().min(1).max(4).parse(concurrency);
  const plan = random(seed).shuffle(Array.from({ length: 144 }, (_, i) => boundaryExample(seed, i)));
  const attempt = registerAttempt(j, run, owner, model, boundarySuite, seed);
  const alpha = allocation(attempt.index + 1);
  const definition = {
    suite: boundarySuite,
    model,
    workers,
    alpha,
    assignments: digest(plan),
    parser: digest(recognize.toString()),
    rule: '5pp over both direct answers on fresh, paired p <= alpha, positive transfer against both, >=40% deterministic coverage and zero wrong deterministic decisions in each split',
    maximumCalls: 432,
    activation: false,
  };
  j.append(run, 'analysis_lock', definition);
  const rows: Row[] = [];
  for (let batch = 0; batch < 5; batch++) {
    const cases = plan.slice(batch * 32, batch * 32 + 32);
    const stop = new AbortController(),
      combined = AbortSignal.any([signal, stop.signal]);
    let cursor = 0;
    async function work() {
      while (cursor < cases.length) {
        const i = cursor++,
          p = cases[i]!;
        combined.throwIfAborted();
        const choice = routeText(p.text);
        j.append(run, 'boundary_choice', { id: p.id, action: choice.action, reason: choice.reason });
        const tokens: number[] = [],
          correct: boolean[] = [];
        const prompt =
          'Answer the quoted request. Return only the number or single name. Follow current unique links only. If facts do not determine a unique answer, return unknown. For writing or subjective judgment return language. No explanations.\n' +
          JSON.stringify(p.text);
        for (const k of random(seed + p.id).shuffle(choice.action === 'model' ? [0, 1, 2] : [0, 1])) {
          const call = i * 3 + k;
          combined.throwIfAborted();
          j.append(run, 'request', { batch, call, id: p.id, condition: k, promptDigest: digest(prompt) });
          try {
            const r = await infer(prompt, combined);
            combined.throwIfAborted();
            if (r.model !== model || !r.inputTokens || !r.outputTokens || !r.text.trim())
              throw Error('Missing telemetry');
            tokens[k] = r.inputTokens + r.outputTokens;
            correct[k] = r.text.trim().toLowerCase().replace(/[.!]$/, '') === p.key;
            j.append(run, 'response', { batch, call, tokens: tokens[k], model, outputDigest: digest(r.text) });
          } catch (e) {
            stop.abort();
            j.append(run, 'call_error', { batch, call });
            throw e;
          }
        }
        const row = {
          id: p.id,
          transfer: p.transfer,
          action: choice.action,
          reason: choice.reason,
          direct: correct[0]!,
          repeat: correct[1]!,
          routed: choice.action === 'model' ? correct[2]! : (choice.value ?? 'unknown') === p.key,
          tokens,
        };
        rows[batch * 32 + i] = row;
        j.append(run, 'sealed_result', { id: p.id, digest: digest([seed, row]) });
      }
    }
    const failed = (await Promise.allSettled(Array.from({ length: workers }, work))).find(
      (r) => r.status === 'rejected',
    );
    if (failed) throw failed.reason;
    j.append(run, 'batch_committed', { batch, count: cases.length });
  }
  signal.throwIfAborted();
  const primary = stats(rows.filter((r) => !r.transfer)),
    transfer = stats(rows.filter((r) => r.transfer));
  const supported =
    [primary, transfer].every((s) => !s.unsafe && s.covered >= 0.4 * s.n) &&
    primary.comparisons.every((c) => c.p <= alpha && c.gain >= 0.05) &&
    transfer.comparisons.every((c) => c.gain > 0);
  const report = { definition, primary, transfer, supported, activation: false };
  j.db.transaction(() => {
    j.append(run, 'reveal', { seed });
    for (const row of rows) j.append(run, 'boundary_case', row);
    j.append(run, 'boundary_summary', report);
  })();
  return report;
}
