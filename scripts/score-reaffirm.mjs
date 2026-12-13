import { z } from 'zod';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { multiple, id, order, prompt } from './reaffirm.mjs';
import { digest } from '../dist/research.js';
import { model } from './budget.mjs';
import { norm } from './continuous.mjs';
import { exactMcNemar } from '../dist/stats.js';
const call = z
  .object({
    model: z.literal(model),
    input: z.int().positive(),
    output: z.int().positive().max(128),
    ms: z.int().positive(),
    prompt: z.string().length(64),
    answer: z.string().max(4096),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    finish_reason: z.enum(['stop', 'length']),
  })
  .strict();
const count = (a, f) => a.filter(f).length;
const sum = (a, f) => a.reduce((n, r) => n + f(r), 0);
function decode(c) {
  if (c.finish_reason !== 'stop') return null;
  try {
    return JSON.parse(c.answer);
  } catch {
    return null;
  }
}
export function score(input, labels, events) {
  const tasks = multiple.parse(input);
  const keys = z
    .array(z.object({ id, group: z.string(), change: z.boolean() }).strict())
    .length(tasks.length)
    .parse(labels);
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Receipt mismatch');
  const rows = z
    .array(z.object({ id, calls: z.record(z.string(), call) }).strict())
    .length(tasks.length)
    .parse(raw);
  for (const a of [tasks, keys, rows]) if (new Set(a.map((t) => t.id)).size !== a.length) throw Error('Duplicate id');
  const results = tasks.map((t) => {
    const k = keys.find((x) => x.id === t.id),
      c = rows.find((x) => x.id === t.id)?.calls;
    if (!k || !c || digest(Object.keys(c)) !== digest(order(t))) throw Error('Missing observations');
    for (const [m, x] of Object.entries(c)) if (x.prompt !== digest(prompt(t, m))) throw Error('Wrong prompt');
    const action = decode(c.focused),
      vote = decode(c.check);
    const check = vote === 'YES' ? true : vote === 'NO' ? false : null;
    let base = null;
    if (action?.action === 'UNDO') base = true;
    if (action?.action === 'KEEP') base = false;
    if (
      action?.action === 'SET' &&
      typeof action.value === 'string' &&
      norm(action.value) === norm(t.old) &&
      norm(t.turns[2].text).includes(norm(t.old))
    )
      base = true;
    const mark = (value, path) => ({
      ok: value === k.change,
      invalid: value === null,
      activated: value === true,
      path,
    });
    return {
      k,
      t,
      focused: mark(base, [c.focused]),
      check: mark(check, [c.check]),
      selective: base === true ? mark(check, [c.focused, c.check]) : mark(base, [c.focused]),
    };
  });
  const pairs = Object.values(Object.groupBy(results, (r) => r.k.group));
  for (const g of pairs) {
    const [a, b] = g;
    if (
      g.length !== 2 ||
      a.k.change === b.k.change ||
      a.t.field !== b.t.field ||
      a.t.current !== b.t.current ||
      a.t.old !== b.t.old ||
      a.t.turns[2].speaker !== b.t.turns[2].speaker
    )
      throw Error('Mismatched comparison');
  }
  const both = (p, m) => p.every((x) => x[m].ok);
  const policies = {};
  for (const m of ['focused', 'check', 'selective']) {
    const calls = results.flatMap((r) => r[m].path);
    const times = results.map((r) => sum(r[m].path, (c) => c.ms)).sort((a, b) => a - b);
    const wins = count(pairs, (p) => both(p, m) && !both(p, 'focused')),
      losses = count(pairs, (p) => !both(p, m) && both(p, 'focused'));
    policies[m] = {
      correct: count(results, (r) => r[m].ok),
      pairs: count(pairs, (g) => both(g, m)),
      falseReinstatements: count(results, (r) => !r.k.change && r[m].activated),
      restored: count(results, (r) => r.k.change && r[m].ok),
      invalid: count(results, (r) => r[m].invalid),
      wins,
      losses,
      p: exactMcNemar(wins, losses),
      tokens: sum(calls, (c) => c.input + c.output),
      calls: calls.length,
      totalMs: sum(calls, (c) => c.ms),
      p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    };
  }
  return { items: tasks.length, groups: pairs.length, policies };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (n) => readFileSync(join(process.argv[2], n), 'utf8');
  const input = JSON.parse(read('questions.json')),
    keys = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(input) !== lock.assignment || digest(keys) !== lock.labels) throw Error('Lock mismatch');
  console.log(
    JSON.stringify(
      score(
        input,
        keys,
        read('rows.jsonl')
          .trim()
          .split('\n')
          .map((x) => JSON.parse(x)),
      ),
      null,
      2,
    ),
  );
}
