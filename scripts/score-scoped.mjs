import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { exactMcNemar } from '../dist/stats.js';
import { id, pair } from './intent.mjs';
import { model } from './budget.mjs';
import { context } from './prepare-scoped.mjs';
import { prompt, order } from './scoped-prompts.mjs';
import { prepare, revise } from './temporal.mjs';
import { scoped } from './scoped.mjs';
import { fromSummary, parseChoice } from './intent-diagnostics.mjs';
const kinds = ['older', 'latest', 'open', 'keep', 'accept'];
const key = z
  .object({
    id,
    group: z.string().length(64),
    kind: z.enum(kinds),
    form: z.enum(['field', 'ordinal', 'value']),
    service: z.string(),
    target: pair.nullable(),
  })
  .strict();
const call = z
  .object({
    model: z.literal(model),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    ms: z.int().positive(),
    prompt: z.string().length(64),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    finish_reason: z.enum(['stop', 'length']),
    answer: z.string().max(16384),
  })
  .strict();
const count = (rows, f) => rows.filter(f).length;
const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);
const unique = (a) => {
  const m = new Map(a.map((t) => [t.id, t]));
  if (m.size !== a.length) throw Error('Duplicate ID');
  return m;
};
export async function evaluateScope(dir, replay) {
  const read = (f) => readFileSync(join(dir, f), 'utf8');
  const load = (n) => JSON.parse(read(n + '.json'));
  const lock = load('lock'),
    { payload } = replay ?? (await context(dir));
  const { tasks, updates, chronology } = payload;
  if (
    (!replay && digest(payload) !== digest(load('payload'))) ||
    digest(tasks) !== lock.assignment ||
    digest(load('keys')) !== lock.labels
  )
    throw Error('Lock mismatch');
  const metadata = z
    .record(z.string(), z.object({ trace: z.string(), ms: z.number().nonnegative() }))
    .parse(replay?.metadata ?? load('metadata'));
  const labels = unique(z.array(key).length(tasks.length).parse(load('keys')));
  const data =
    replay?.data ??
    read('rows.jsonl')
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
  const raw = data.slice(0, -1);
  if (digest(raw) !== data.at(-1)?.commit) throw Error('Incomplete receipts');
  const rows = unique(
    z
      .array(z.object({ id, calls: z.record(z.string(), call) }).strict())
      .length(tasks.length)
      .parse(raw),
  );
  unique(tasks);
  const scored = [];
  for (const t of tasks) {
    const k = labels.get(t.id),
      c = rows.get(t.id)?.calls;
    const { log } = await (replay?.prepare ?? prepare)(t);
    if (!k || !c || digest(log) !== metadata[t.id]?.trace || digest(Object.keys(c)) !== digest(order(t)))
      throw Error('Wrong assignment');
    for (const [m, x] of Object.entries(c))
      if (x.prompt !== digest(prompt(t, m, updates[t.id], chronology[t.id]))) throw Error('Wrong prompt');
    const want = k.target === null ? 'ASK' : 'ABCD'[t.options.findIndex((o) => digest(o) === digest(k.target))];
    if (!want || (want === 'ASK') !== (k.kind === 'open') || new Set(t.options.map(digest)).size !== 4)
      throw Error('Wrong key');
    const guided = parseChoice(c.guided);
    const result = { k, t };
    for (const m of order(t)) {
      const x = c[m],
        s = x.finish_reason === 'stop' ? x.answer : '';
      const pick =
        m === 'guided'
          ? guided
          : m === 'state'
            ? fromSummary(t, x)
            : (m === 'scoped' ? scoped : revise)(t, log, s).pick;
      const path = !pick && m !== 'guided' ? [x, c.guided] : [x];
      const choice = pick || guided;
      result[m] = {
        ok: choice === want,
        invalid: !choice,
        fallback: path.length > 1,
        ask: choice === 'ASK',
        tokens: sum(path, (r) => r.input + r.output),
        ms: sum(path, (r) => r.ms) + (['operation', 'scoped'].includes(m) ? metadata[t.id].ms : 0),
      };
    }
    scored.push(result);
  }
  const groups = Object.values(Object.groupBy(scored, (x) => x.k.group));
  for (const g of groups)
    if (
      g.length !== kinds.length ||
      new Set(g.map((x) => x.k.kind)).size !== kinds.length ||
      g.some((x) => digest(x.t.turns.slice(0, -2)) !== digest(g[0].t.turns.slice(0, -2)))
    )
      throw Error('Broken group');
  const policies = {},
    comparisons = [];
  const pass = (g, m) => g.every((r) => r[m].ok);
  for (const m of ['guided', 'state', 'operation', 'scoped']) {
    const cases = scored.map((x) => x[m]),
      ms = cases.map((x) => x.ms).sort((a, b) => a - b);
    policies[m] = {
      correct: count(cases, (x) => x.ok),
      bothUndo: count(groups, (g) =>
        pass(
          g.filter((r) => ['older', 'latest'].includes(r.k.kind)),
          m,
        ),
      ),
      complete: count(groups, (g) => pass(g, m)),
      byKind: Object.fromEntries(kinds.map((k) => [k, count(scored, (x) => x.k.kind === k && x[m].ok)])),
      undoByForm: Object.fromEntries(
        ['field', 'value', 'ordinal'].map((k) => [
          k,
          count(scored, (x) => x.k.form === k && ['older', 'latest'].includes(x.k.kind) && x[m].ok),
        ]),
      ),
      unnecessary: count(scored, (x) => x.k.target && x[m].ask),
      invalid: count(cases, (x) => x.invalid),
      fallback: count(cases, (x) => x.fallback),
      tokens: sum(cases, (x) => x.tokens),
      tokensPerDecision: sum(cases, (x) => x.tokens) / cases.length,
      meanMs: sum(cases, (x) => x.ms) / cases.length,
      p95Ms: ms[Math.ceil(0.95 * ms.length) - 1],
    };
    if (m !== 'scoped') {
      const wins = count(groups, (g) => pass(g, 'scoped') && !pass(g, m)),
        losses = count(groups, (g) => !pass(g, 'scoped') && pass(g, m));
      comparisons.push({
        from: m,
        wins,
        losses,
        p: exactMcNemar(wins, losses),
        repairs: count(scored, (x) => !x[m].ok && x.scoped.ok),
        harms: count(scored, (x) => x[m].ok && !x.scoped.ok),
      });
    }
  }
  const all = raw.flatMap((x) => Object.values(x.calls));
  return {
    topics: groups.length,
    decisions: tasks.length,
    calls: all.length,
    tokens: sum(all, (x) => x.input + x.output),
    truncated: count(all, (x) => x.finish_reason !== 'stop'),
    policies,
    comparisons,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await evaluateScope(process.argv[2]), null, 2));
