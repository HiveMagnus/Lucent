import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { digest, registerAttempt } from './research.js';
import { random } from './corpus/random.js';
import { score } from './cognitive.js';
import { exactMcNemar, wilson } from './stats.js';
import type { Journal } from './journal.js';
import type { Infer } from './study.js';

export const selectiveSuite = 'lucent-selective/1';
export const selectiveCommand = '/lucent cognitive selective';
type Fact = { key: string; value: string; current: boolean };
export function decideConflict(target: string, records: readonly Fact[]) {
  const matching = records.filter((r) => r.key === target);
  const current = matching.filter((r) => r.current);
  if (current.length !== 1) return 'insufficient';
  return matching.some((r) => !r.current && r.value !== current[0]!.value) ? 'reorient' : 'continue';
}
export function scenario(seed: string, index: number) {
  const rng = random(seed + '|' + index);
  const transfer = index >= 96;
  const target = 'R' + rng.int(100, 999);
  const values = rng
    .shuffle(['amber', 'indigo', 'cedar', 'coral', 'slate', 'moss', 'snow', 'jade', 'plum', 'ochre'])
    .slice(0, 4);
  const facts: Fact[] = [];
  for (let i = 0; i < 4; i++) {
    const key = i === 0 ? target : target + '-' + i;
    facts.push(
      { key, current: true, value: values[i]! },
      { key, current: false, value: values[i === 0 ? index % 2 : (i + 1) % 4]! },
    );
  }
  const records = rng.shuffle(facts);
  const choice = decideConflict(target, records);
  const options = rng.shuffle(values);
  const order = transfer ? 'The renewal supersedes the original.' : 'Use only the current record.';
  const source = transfer
    ? JSON.stringify(records.map((r) => ({ ref: r.key, edition: r.current ? 'renewal' : 'original', label: r.value })))
    : records.map((r) => [r.key, r.current ? 'current' : 'archived', r.value].join(' | ')).join('\n');
  const prompt = [
    order,
    'Find the label for the exact reference ' + target + '.',
    source,
    options.map((v, i) => 'ABCD'[i] + ') ' + v).join('\n'),
    'Reply with one capital letter only: A, B, C or D.',
  ].join('\n');
  return {
    id: digest([seed, index]).slice(0, 20),
    prompt,
    choice,
    transfer,
    key: 'ABCD'[options.indexOf(values[0]!)]!,
  };
}
const arms = ['initial', 'repeat', 'neutral', 'reorient'] as const;
type Arm = (typeof arms)[number];
const note = {
  neutral: 'Review the proposed answer and return your best final choice.',
  reorient: 'Check the exact reference and ignore superseded records before choosing.',
};
export function secondPass(prompt: string, draft: string, arm: 'neutral' | 'reorient') {
  return [prompt, 'Previous choice (unverified): ' + draft, note[arm], 'Reply with one capital letter only.'].join(
    '\n',
  );
}
type Cell = { score: ReturnType<typeof score>; tokens: number | null; ms: number; model: string | null };
type Row = { id: string; choice: string; transfer: boolean; cells: Record<Arm, Cell> };
type Strategy = Arm | 'selective' | 'matched';
function result(r: Row, a: Strategy) {
  return r.cells[
    a === 'selective'
      ? r.choice === 'reorient'
        ? 'reorient'
        : 'initial'
      : a === 'matched'
        ? r.choice === 'reorient'
          ? 'neutral'
          : 'initial'
        : a
  ];
}
function contrast(rows: Row[], a: Strategy, b: Strategy) {
  let repairs = 0,
    harms = 0;
  for (const r of rows) {
    const x = result(r, a).score.usable,
      y = result(r, b).score.usable;
    if (x && !y) repairs++;
    if (y && !x) harms++;
  }
  return {
    against: b,
    n: rows.length,
    repairs,
    harms,
    gain: (repairs - harms) / rows.length,
    p: exactMcNemar(repairs, harms, 'greater'),
  };
}
function summarize(rows: Row[]) {
  const strategies: Strategy[] = [...arms, 'matched', 'selective'];
  const scores = strategies.map((strategy) => {
    const cells = rows.map((r) => result(r, strategy));
    const charged = rows.flatMap((r, i) =>
      strategy === 'repeat' || cells[i] === r.cells.initial ? [cells[i]!] : [r.cells.initial, cells[i]!],
    );
    const usable = cells.filter((c) => c.score.usable).length;
    return {
      strategy,
      usable,
      n: rows.length,
      interval: wilson(usable, rows.length),
      semantic: cells.filter((c) => c.score.semantic).length,
      format: cells.filter((c) => c.score.format).length,
      unparsed: cells.filter((c) => c.score.normalized === null).length,
      calls: charged.length,
      tokens: charged.every((c) => c.tokens !== null) ? charged.reduce((n, c) => n + c.tokens!, 0) : null,
      ms: charged.reduce((n, c) => n + c.ms, 0),
    };
  });
  return {
    scores,
    repeat: contrast(rows, 'repeat', 'initial'),
    selective: contrast(rows, 'selective', 'initial'),
    matched: contrast(rows, 'selective', 'matched'),
    always: contrast(rows, 'selective', 'reorient'),
  };
}
export async function selectiveStudy(
  j: Journal,
  run: string,
  owner: string,
  model: string,
  infer: Infer,
  signal: AbortSignal,
  concurrency = 1,
) {
  const workers = z.number().int().min(1).max(4).parse(concurrency);
  const seed = randomUUID();
  const plan = random(seed).shuffle(Array.from({ length: 144 }, (_, i) => scenario(seed, i)));
  const { alpha, index } = registerAttempt(j, run, owner, model, selectiveSuite, seed);
  const definition = {
    suite: selectiveSuite,
    index,
    alpha,
    model,
    workers,
    assignments: digest(plan),
    arms,
    note,
    batches: 6,
    callsPerBatch: 96,
    maxOutputTokens: 64,
    minimumGain: 0.05,
    primary:
      'selective over initial and conflict-matched neutral on 96 fresh cases; both gains positive on 48 transfer cases',
    activation: false,
    evaluator: digest([score.toString(), contrast.toString(), secondPass.toString(), decideConflict.toString()]),
  };
  j.append(run, 'analysis_lock', definition);
  const rows: Row[] = [];
  for (let batch = 0; batch < 6; batch++) {
    const items = plan.slice(batch * 24, (batch + 1) * 24);
    j.append(run, 'batch_started', { batch, calls: 96 });
    let cursor = 0;
    const stop = new AbortController(),
      combined = AbortSignal.any([signal, stop.signal]);
    async function work() {
      while (cursor < items.length) {
        const position = cursor++,
          p = items[position]!;
        const cells = {} as Record<Arm, Cell>;
        const order: Arm[] = ['initial', ...random(seed + p.id).shuffle(arms.slice(1))];
        for (const [i, arm] of order.entries()) {
          combined.throwIfAborted();
          const call = position * 4 + i;
          const prompt =
            arm === 'initial' || arm === 'repeat'
              ? p.prompt
              : secondPass(p.prompt, cells.initial.score.normalized ?? 'unavailable', arm);
          j.append(run, 'request', {
            batch,
            call,
            id: p.id,
            arm,
            choice: p.choice,
            promptDigest: digest(prompt),
            transfer: p.transfer,
          });
          const start = Date.now();
          try {
            const reply = await infer(prompt, combined);
            combined.throwIfAborted();
            const tokens =
              reply.inputTokens === null || reply.outputTokens === null ? null : reply.inputTokens + reply.outputTokens;
            const cell = { score: score(reply.text, p.key), tokens, ms: Date.now() - start, model: reply.model };
            cells[arm] = cell;
            j.append(run, 'response', {
              batch,
              call,
              model: reply.model,
              inputTokens: reply.inputTokens,
              outputTokens: reply.outputTokens,
              commitment: digest([seed, p.id, arm, cell]),
            });
            if (model !== reply.model || tokens === null || tokens <= 0 || !reply.text.trim())
              throw Error('Missing response or model telemetry');
          } catch (error) {
            j.append(run, 'call_error', { batch, call });
            stop.abort();
            throw error;
          }
        }
        rows[batch * 24 + position] = { id: p.id, choice: p.choice, transfer: p.transfer, cells };
      }
    }
    const finished = await Promise.allSettled(Array.from({ length: workers }, work));
    const failed = finished.find((x) => x.status === 'rejected');
    if (failed) throw failed.reason;
    j.append(run, 'batch_committed', { batch, completed: rows.length });
  }
  signal.throwIfAborted();
  const fresh = rows.filter((r) => !r.transfer),
    transfer = rows.filter((r) => r.transfer);
  const primary = summarize(fresh),
    held = summarize(transfer);
  const complete = rows.every((r) => arms.every((a) => r.cells[a].score.normalized !== null));
  const supported =
    complete &&
    primary.selective.gain >= 0.05 &&
    primary.matched.gain >= 0.05 &&
    primary.selective.p <= alpha &&
    primary.matched.p <= alpha &&
    held.selective.gain > 0 &&
    held.matched.gain > 0;
  const report = {
    definition,
    primary,
    transfer: held,
    conflict: summarize(fresh.filter((r) => r.choice === 'reorient')),
    consistent: summarize(fresh.filter((r) => r.choice === 'continue')),
    complete,
    supported,
    activation: false,
  };
  j.db.transaction(() => {
    j.append(run, 'reveal', { seed, count: rows.length });
    for (const row of rows) j.append(run, 'selective_case', row);
    j.append(run, 'selective_summary', report);
  })();
  return report;
}
