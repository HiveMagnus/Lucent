import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packet, order, prompt, rules } from './natural-intent.mjs';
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
export function extract(prior, c, mode) {
  if (c.finish_reason !== 'stop') return null;
  try {
    const values = z
      .record(z.string(), z.string().min(1))
      .parse(JSON.parse(c.answer.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')));
    if (
      Object.keys(values).some((k) => !Object.hasOwn(prior, k)) ||
      (mode !== 'delta' && Object.keys(values).length !== 2)
    )
      return null;
    return { ...prior, ...values };
  } catch {
    return null;
  }
}
const count = (a, f) => a.filter(f).length;
export function score(input, labels, events) {
  const tasks = packet.parse(input),
    keys = z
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
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Digest mismatch');
  const rows = z
    .array(z.object({ id: z.string(), calls: z.record(z.string(), call) }).strict())
    .length(tasks.length)
    .parse(raw);
  const unique = (a) => {
    const m = new Map(a.map((x) => [x.id, x]));
    if (m.size !== a.length) throw Error('Duplicate');
    return m;
  };
  unique(tasks);
  const calls = unique(rows),
    byId = unique(keys);
  const modes = ['rules', 'history', 'compact', 'delta'];
  const results = tasks.map((t) => {
    const k = byId.get(t.id),
      c = calls.get(t.id)?.calls,
      fields = Object.keys(t.prior);
    if (!k || !c || fields.some((f) => !Object.hasOwn(k.answers, f)) || digest(order(t)) !== digest(Object.keys(c)))
      throw Error('Wrong assignment');
    const record = { double: k.changed.length === 2 };
    for (const mode of modes) {
      const item = c[mode];
      if (item && item.prompt !== digest(prompt(t, mode))) throw Error('Prompt mismatch');
      const value = mode === 'rules' ? rules(t) : extract(t.prior, item, mode);
      const ok = (f) => !!value && k.answers[f].some((a) => norm(a) === norm(value[f]));
      record[mode] = {
        ok: fields.every(ok),
        invalid: !value,
        changed: fields.filter((f) => k.changed.includes(f)).every(ok),
        retained: fields.filter((f) => !k.changed.includes(f)).every(ok),
        ms: item?.ms ?? 0,
        tokens: item ? item.input + item.output : 0,
      };
    }
    return record;
  });
  const stats = {};
  for (const m of modes) {
    const sum = (f) => results.reduce((n, r) => n + f(r[m]), 0);
    const times = results.map((r) => r[m].ms).sort((a, b) => a - b);
    stats[m] = {
      correct: count(results, (r) => r[m].ok),
      double: count(results, (r) => r.double && r[m].ok),
      retained: count(results, (r) => !r.double && r[m].retained),
      changed: count(results, (r) => r[m].changed),
      invalid: count(results, (r) => r[m].invalid),
      tokens: sum((r) => r.tokens),
      meanMs: sum((r) => r.ms) / results.length,
      medianMs: times[Math.ceil(0.5 * times.length) - 1],
      p95Ms: times[Math.ceil(0.95 * times.length) - 1],
    };
  }
  const comparisons = ['rules', 'history', 'compact'].map((m) => {
    const wins = count(results, (r) => r.delta.ok && !r[m].ok),
      losses = count(results, (r) => !r.delta.ok && r[m].ok);
    return { against: m, wins, losses, p: exactMcNemar(wins, losses) };
  });
  return {
    tasks: tasks.length,
    services: new Set(tasks.map((t) => t.service)).size,
    double: count(results, (r) => r.double),
    calls: tasks.length * 3,
    stats,
    comparisons,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (f) => readFileSync(join(process.argv[2], f), 'utf8');
  const tasks = JSON.parse(read('questions.json')),
    keys = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(tasks) !== lock.assignment || digest(keys) !== lock.labels) throw Error('Bad assignment');
  console.log(
    JSON.stringify(
      score(
        tasks,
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
