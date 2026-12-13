import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { exactMcNemar } from '../dist/stats.js';
import { model } from './budget.mjs';
import { id, replies } from './ambiguity.mjs';
const call = z
  .object({
    model: z.literal(model),
    ms: z.int().positive(),
    thinking: z.boolean(),
    reasoned: z.boolean(),
    finish_reason: z.enum(['stop', 'length']),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    answer: z.string().max(16384),
    prompt: z.string().length(64),
  })
  .strict();
const row = z.object({ id, calls: z.record(z.string(), call) }).strict();
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[!"#$%&'()*+,./:;<=>?@\[\\\]^_`{|}~-]/g, '')
    .replace(/\b(?:a|an|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const count = (rows, test) => rows.filter(test).length;
import { order, rewrite } from './rewrite.mjs';
export function scoreRewrite(input, labels, events) {
  const tasks = replies.min(2).parse(input);
  const keys = z
    .array(z.object({ id, group: z.string().length(64), answer: z.string().min(1) }).strict())
    .length(tasks.length)
    .parse(labels);
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Receipt mismatch');
  const rows = z.array(row).length(tasks.length).parse(raw);
  const index = (a) => {
    const m = new Map(a.map((t) => [t.id, t]));
    if (m.size !== a.length) throw Error('Duplicate task');
    return m;
  };
  const calls = index(rows),
    byKey = index(keys);
  index(tasks);
  const scored = tasks.map((t) => {
    const k = byKey.get(t.id),
      c = calls.get(t.id)?.calls;
    if (
      !k ||
      !c ||
      !norm(k.answer) ||
      !t.passage.includes(k.answer) ||
      !t.clarification.includes(t.reply) ||
      digest(Object.keys(c)) !== digest(order(t))
    )
      throw Error('Invalid assignment');
    const marks = {};
    for (const [mode, x] of Object.entries(c)) {
      if (x.thinking || x.reasoned || x.prompt !== digest(rewrite(t, mode))) throw Error('Wrong request');
      const out = x.finish_reason === 'stop' ? norm(x.answer) : '';
      marks[mode] = { ok: out === norm(k.answer), contains: (' ' + out + ' ').includes(' ' + norm(k.answer) + ' ') };
    }
    return { k, c, t, marks };
  });
  const groups = Object.values(Object.groupBy(scored, (r) => r.k.group));
  for (const g of groups) {
    const [a, b] = g;
    if (
      g.length !== 2 ||
      a.t.reply === b.t.reply ||
      a.t.question !== b.t.question ||
      a.t.passage !== b.t.passage ||
      a.t.clarification !== b.t.clarification ||
      norm(a.k.answer) === norm(b.k.answer)
    )
      throw Error('Wrong group');
  }
  const stats = {},
    comparisons = [];
  const ok = (r, m) => r.marks[m].ok;
  const both = (g, m) => g.every((r) => ok(r, m));
  for (const mode of ['dialogue', 'history', 'compact']) {
    const total = (f) => scored.reduce((s, r) => s + f(r.c[mode]), 0);
    const input = total((c) => c.input),
      output = total((c) => c.output);
    const ms = scored.map((r) => r.c[mode].ms).sort((a, b) => a - b);
    stats[mode] = {
      correct: count(scored, (r) => ok(r, mode)),
      both: count(groups, (g) => both(g, mode)),
      contains: count(scored, (r) => r.marks[mode].contains),
      targetWithoutOther: count(
        groups.flatMap((g) =>
          g.map(
            (r, i) =>
              r.marks[mode].contains &&
              !(' ' + norm(r.c[mode].answer) + ' ').includes(' ' + norm(g[1 - i].k.answer) + ' '),
          ),
        ),
        Boolean,
      ),
      truncated: count(scored, (r) => r.c[mode].finish_reason !== 'stop'),
      input,
      output,
      tokens: input + output,
      meanMs: total((c) => c.ms) / tasks.length,
      p95Ms: ms[Math.ceil(ms.length * 0.95) - 1],
    };
  }
  for (const from of ['dialogue', 'history']) {
    const wins = count(groups, (g) => both(g, 'compact') && !both(g, from)),
      losses = count(groups, (g) => !both(g, 'compact') && both(g, from));
    comparisons.push({
      from,
      to: 'compact',
      wins,
      losses,
      p: exactMcNemar(wins, losses),
      repairs: count(scored, (r) => ok(r, 'compact') && !ok(r, from)),
      harms: count(scored, (r) => !ok(r, 'compact') && ok(r, from)),
    });
  }
  return { topics: groups.length, items: tasks.length, calls: tasks.length * 3, stats, comparisons };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (f) => readFileSync(join(process.argv[2], f), 'utf8');
  const tasks = JSON.parse(read('replies.json')),
    labels = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(tasks) !== lock.assignment || digest(labels) !== lock.labels) throw Error('Wrong assignment');
  console.log(
    JSON.stringify(
      scoreRewrite(
        tasks,
        labels,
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
