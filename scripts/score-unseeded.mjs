import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packet, order, prompt, parsed } from './unseeded.mjs';
import { digest } from '../dist/research.js';
import { model } from './budget.mjs';
import { exactMcNemar } from '../dist/stats.js';
const call = z
  .object({
    model: z.literal(model),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    prompt: z.string(),
    answer: z.string(),
    finish_reason: z.enum(['stop', 'length']),
    input: z.int().positive(),
    output: z.int().positive(),
    ms: z.number().nonnegative(),
  })
  .strict();
const norm = (s) => s.toLowerCase().trim().replace(/\s+/g, ' ');
export function evaluate(input, labels, events) {
  const tasks = packet.parse(input);
  const keys = z
    .array(
      z
        .object({
          id: z.string(),
          answers: z.record(z.string(), z.array(z.string()).min(1)),
          changed: z.array(z.string()).min(1),
        })
        .strict(),
    )
    .length(tasks.length)
    .parse(labels);
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Bad digest');
  const rows = z
    .array(z.object({ id: z.string(), calls: z.record(z.string(), call) }).strict())
    .length(tasks.length)
    .parse(raw);
  const index = (a) => {
    const m = new Map(a.map((t) => [t.id, t]));
    if (m.size !== a.length) throw Error('Duplicate ID');
    return m;
  };
  index(tasks);
  const byId = index(rows),
    byKey = index(keys);
  const scored = tasks.map((t) => {
    const k = byKey.get(t.id),
      c = byId.get(t.id)?.calls;
    if (!k || !c || digest(Object.keys(c)) !== digest(order(t))) throw Error('Mismatched receipt');
    for (const [m, x] of Object.entries(c))
      if (x.prompt !== digest(prompt(t, m, c.prior))) throw Error('Prompt mismatch');
    const result = {};
    for (const [name, path] of Object.entries({
      direct: [c.direct],
      build: [c.prior],
      increment: [c.update],
      combined: [c.prior, c.update],
    })) {
      const values = parsed(t, path.at(-1));
      const matches = (f) => !!values && k.answers[f].some((a) => norm(values[f]) === norm(a));
      result[name] = {
        ms: path.reduce((s, x) => s + x.ms, 0),
        tokens: path.reduce((s, x) => s + x.input + x.output, 0),
        ok: t.fields.every(matches),
        retained: k.changed.length === 1 && t.fields.filter((f) => !k.changed.includes(f)).every(matches),
        double: k.changed.length === 2 && t.fields.every(matches),
        invalid: !values,
      };
    }
    return result;
  });
  const count = (f) => scored.filter(f).length;
  const stats = {};
  for (const name of Object.keys(scored[0])) {
    const times = scored.map((r) => r[name].ms).sort((a, b) => a - b);
    stats[name] = {
      tokens: scored.reduce((s, r) => s + r[name].tokens, 0),
      meanMs: times.reduce((s, x) => s + x, 0) / times.length,
      medianMs: times[Math.ceil(0.5 * times.length) - 1],
      p95Ms: times[Math.ceil(0.95 * times.length) - 1],
      invalid: count((r) => r[name].invalid),
    };
    if (name !== 'build')
      Object.assign(stats[name], {
        correct: count((r) => r[name].ok),
        double: count((r) => r[name].double),
        retained: count((r) => r[name].retained),
      });
  }
  const wins = count((r) => r.combined.ok && !r.direct.ok),
    losses = count((r) => !r.combined.ok && r.direct.ok);
  return { n: tasks.length, calls: tasks.length * 3, stats, wins, losses, p: exactMcNemar(wins, losses) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (f) => readFileSync(join(process.argv[2], f), 'utf8');
  const input = JSON.parse(read('questions.json')),
    lock = JSON.parse(read('lock.json')),
    keys = JSON.parse(readFileSync(process.argv[3], 'utf8'));
  if (digest(input) !== lock.assignment || digest(keys) !== lock.labels) throw Error('Lock mismatch');
  console.log(
    JSON.stringify(
      evaluate(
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
