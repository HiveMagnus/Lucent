import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { random } from './corpus/random.js';
import { score } from './cognitive.js';
import { allocation, digest, registerAttempt } from './research.js';
import { exactMcNemar, wilson } from './stats.js';
import type { Journal } from './journal.js';
import type { Infer } from './study.js';

const arms = ['original', 'repeat', 'sham', 'filter'] as const;
type Arm = (typeof arms)[number];
type Link = { from: string; to: string; state: 'current' | 'expired' | 'comment' };
export function prune(rows: readonly Link[], arm: Arm) {
  if (arm === 'original' || arm === 'repeat') return rows;
  const current = new Map<string, number>();
  for (const row of rows) if (row.state === 'current') current.set(row.from, (current.get(row.from) ?? 0) + 1);
  const drop = arm === 'filter' ? 'expired' : 'comment';
  return rows.filter((r) => r.state !== drop || current.get(r.from) !== 1);
}
export function route(seed: string, index: number) {
  const r = random(seed + '-' + index),
    transfer = index >= 96,
    rows: Link[] = [];
  const levels = transfer ? ['K', 'M', 'P', 'Z'] : ['K', 'M', 'Z'];
  const nodes = levels.map((prefix) => r.shuffle(Array.from({ length: 9 }, (_, i) => prefix + (1 + i))).slice(0, 4));
  const start = r.pick(nodes[0]!);
  for (let level = 1; level < levels.length; level++) {
    const next = r.shuffle(nodes[level]!);
    for (const [i, from] of nodes[level - 1]!.entries()) {
      const other = r.shuffle(next.filter((n) => n !== next[i]));
      rows.push(
        { from, to: next[i]!, state: 'current' },
        { from, to: other[0]!, state: 'expired' },
        { from, to: other[1]!, state: 'comment' },
      );
    }
  }
  const records = r.shuffle(rows);
  let end = start;
  for (let i = 1; i < levels.length; i++) end = records.find((l) => l.from === end && l.state === 'current')!.to;
  const answers = r.shuffle(nodes.at(-1)!);
  const prompt = (arm: Arm) => {
    const data = prune(records, arm).map(({ from, to, state }) =>
      transfer ? `${state} | ${to} from ${from}` : `${from} -> ${to} [${state}]`,
    );
    return [
      `Start at ${start}. Follow only current links until reaching a Z code. Expired links and comments are invalid.`,
      ...data,
      `Which Z code is reached from ${start}?`,
      answers.map((v, i) => 'ABCD'[i] + ') ' + v).join(' '),
      'Return only one capital letter A, B, C or D.',
    ].join('\n');
  };
  return {
    id: digest([seed, index]).slice(0, 16),
    transfer,
    records,
    key: 'ABCD'[answers.indexOf(end)]!,
    prompts: { original: prompt('original'), repeat: prompt('repeat'), sham: prompt('sham'), filter: prompt('filter') },
  };
}
type Cell = { answer: ReturnType<typeof score>; tokens: number; ms: number };
type Row = { id: string; transfer: boolean; cells: Record<Arm, Cell> };
function report(rows: Row[]) {
  const scores = arms.map((arm) => {
    const cells = rows.map((r) => r.cells[arm]);
    const usable = cells.filter((c) => c.answer.usable).length;
    return {
      strategy: arm,
      usable,
      n: cells.length,
      interval: wilson(usable, cells.length),
      semantic: cells.filter((c) => c.answer.semantic).length,
      format: cells.filter((c) => c.answer.format).length,
      unparsed: cells.filter((c) => !c.answer.normalized).length,
      calls: cells.length,
      tokens: cells.reduce((s, c) => s + c.tokens, 0),
    };
  });
  const compare = (a: Arm, b: Arm) => {
    let repairs = 0,
      harms = 0;
    for (const r of rows) {
      const first = r.cells[a].answer.usable,
        second = r.cells[b].answer.usable;
      if (first && !second) repairs++;
      if (!first && second) harms++;
    }
    return { repairs, harms, p: exactMcNemar(repairs, harms, 'greater'), gain: (repairs - harms) / rows.length };
  };
  return {
    scores,
    original: compare('filter', 'original'),
    sham: compare('filter', 'sham'),
    repeat: compare('repeat', 'original'),
  };
}
export async function filteringStudy(
  j: Journal,
  run: string,
  owner: string,
  model: string,
  infer: Infer,
  signal: AbortSignal,
  concurrency = 1,
) {
  const workers = z.number().int().min(1).max(4).parse(concurrency);
  const seed = randomUUID(),
    plan = random(seed).shuffle(Array.from({ length: 144 }, (_, index) => route(seed, index)));
  for (const problem of plan)
    for (const arm of arms)
      if (verifyRoutePrompt(problem.prompts[arm])?.letter !== problem.key) throw Error('Unverifiable rendered route');
  const attempt = registerAttempt(j, run, owner, model, 'expired-links', seed);
  // Reserve the first family allocation for the prior conflict-review investigation.
  const alpha = allocation(attempt.index + 1);
  const definition = {
    suite: 'lucent-filtering/1',
    model,
    alpha,
    workers,
    arms,
    assignments: digest(plan),
    ceiling: 576,
    batches: 6,
    evaluator: digest([report.toString(), score.toString()]),
    rule: '5 percentage points over original and equal-size sham, exact paired tests at allocated alpha, positive transfer against both; complete scores',
    activation: false,
  };
  j.append(run, 'analysis_lock', definition);
  const rows: Row[] = [];
  for (let batch = 0; batch < 6; batch++) {
    let cursor = 0;
    const stop = new AbortController(),
      combined = AbortSignal.any([signal, stop.signal]);
    const work = async () => {
      while (cursor < 24) {
        const i = 24 * batch + cursor++,
          p = plan[i]!;
        const cells = {} as Record<Arm, Cell>;
        for (const [k, arm] of random(seed + p.id)
          .shuffle(arms)
          .entries()) {
          combined.throwIfAborted();
          const call = i * 4 + k,
            prompt = p.prompts[arm];
          j.append(run, 'request', {
            id: p.id,
            batch,
            call,
            arm,
            transfer: p.transfer,
            promptDigest: digest(prompt),
            bytes: Buffer.byteLength(prompt),
          });
          const start = Date.now();
          try {
            const reply = await infer(prompt, combined);
            combined.throwIfAborted();
            if (reply.model !== model || !reply.inputTokens || !reply.outputTokens || !reply.text.trim())
              throw Error('Invalid measurement');
            const cell = {
              answer: score(reply.text, p.key),
              tokens: reply.inputTokens + reply.outputTokens,
              ms: Date.now() - start,
            };
            cells[arm] = cell;
            j.append(run, 'response', {
              batch,
              call,
              model: reply.model,
              inputTokens: reply.inputTokens,
              outputTokens: reply.outputTokens,
              commitment: digest([seed, p.id, arm, cell]),
            });
          } catch (e) {
            j.append(run, 'call_error', { batch, call });
            stop.abort();
            throw e;
          }
        }
        rows[i] = { id: p.id, transfer: p.transfer, cells };
      }
    };
    const failed = (await Promise.allSettled(Array.from({ length: workers }, work))).find(
      (r) => r.status === 'rejected',
    );
    if (failed) throw failed.reason;
    j.append(run, 'batch_committed', { batch, completed: rows.length });
  }
  signal.throwIfAborted();
  const primary = report(rows.filter((r) => !r.transfer)),
    transfer = report(rows.filter((r) => r.transfer));
  const complete = rows.every((r) => arms.every((a) => r.cells[a].answer.normalized !== null));
  const supported =
    complete &&
    [primary.original, primary.sham].every((p) => p.p <= alpha && p.gain >= 0.05) &&
    transfer.original.gain > 0 &&
    transfer.sham.gain > 0;
  const result = { definition, primary, transfer, complete, supported, activation: false };
  j.db.transaction(() => {
    j.append(run, 'reveal', { seed, count: rows.length });
    for (const row of rows) j.append(run, 'filtering_case', row);
    j.append(run, 'filtering_summary', result);
  })();
  return result;
}

/** Independent positive control. Reconstruct the path using only the rendered prompt. */
export function verifyRoutePrompt(prompt: string) {
  const lines = prompt.split('\n');
  const start = /^Start at (K[1-9])\./.exec(lines[0] ?? '')?.[1];
  const options = Array.from((lines.at(-2) ?? '').matchAll(/([A-D])\) (Z[1-9])\b/g));
  if (!start || options.length !== 4 || new Set(options.map((o) => o[2])).size !== 4) return null;
  const links = new Map<string, string>();
  for (const line of lines.slice(1, -3)) {
    const forward = /^([KMP][1-9]) -> ([MPZ][1-9]) \[current\]$/.exec(line);
    const reverse = /^current \| ([MPZ][1-9]) from ([KMP][1-9])$/.exec(line);
    const source = forward?.[1] ?? reverse?.[2],
      dest = forward?.[2] ?? reverse?.[1];
    if (!source || !dest) {
      if (/current/.test(line)) return null;
      continue;
    }
    if (links.has(source)) return null;
    links.set(source, dest);
  }
  const path = [start];
  while (path.length <= 3) {
    const next = links.get(path.at(-1)!);
    if (!next || path.includes(next)) return null;
    path.push(next);
    if (next.startsWith('Z')) {
      const letter = options.find((o) => o[2] === next)?.[1];
      return letter ? { letter, path } : null;
    }
  }
  return null;
}
