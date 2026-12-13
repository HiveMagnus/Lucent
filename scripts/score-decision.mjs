import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { model } from './budget.mjs';
import { packet } from './decision-study.mjs';
import { commitmentPrompt } from '../dist/commitment.js';
const binary = process.argv[3] === 'binary';
import { decisionPrompt, disposition } from '../dist/decision-intent.js';
const read = (f) => readFileSync(join(process.argv[2], f), 'utf8');
const input = JSON.parse(read('questions.json')),
  labels = JSON.parse(read('keys.json')),
  lock = JSON.parse(read('lock.json'));
const rows = read('rows.jsonl')
  .trim()
  .split('\n')
  .map((x) => JSON.parse(x));
const seal = rows.pop();
if (digest(rows) !== seal.commit || digest(input) !== lock.assignment || digest(labels) !== lock.labels)
  throw Error('Lock mismatch');
const index = (a) => {
  const by = new Map(a.map((x) => [x.id, x]));
  if (by.size !== input.length || by.size !== a.length) throw Error('Missing or duplicate case');
  return by;
};
const keys = index(labels),
  results = index(rows);
index(input);
const scored = packet.parse(input).map((t) => {
  const k = keys.get(t.id);
  const c = z
    .object({
      model: z.literal(model),
      reasoned: z.literal(false),
      thinking: z.literal(false),
      ms: z.int().positive(),
      input: z.int().positive(),
      output: z.int().positive(),
      prompt: z.literal(digest((binary ? commitmentPrompt : decisionPrompt)(t.spec, t.spec.owner, t.statement))),
      answer: z.string(),
      finish_reason: z.string(),
    })
    .strict()
    .parse(results.get(t.id)?.call);
  let label = 'INVALID';
  try {
    if (c.finish_reason === 'stop')
      label = binary ? z.enum(['YES', 'NO']).parse(JSON.parse(c.answer)) : disposition.parse(JSON.parse(c.answer));
  } catch {}
  return {
    ...k,
    label,
    ok: binary ? label === (k.target === 'CONFIRM' ? 'YES' : 'NO') : label === disposition.parse(k.target),
    tokens: c.input + c.output,
    ms: c.ms,
  };
});
const count = (a, f) => a.filter(f).length;
const stats = (a) => ({
  n: a.length,
  correct: count(a, (x) => x.ok),
  tokens: a.reduce((n, r) => n + r.tokens, 0),
  ms: a.reduce((n, r) => n + r.ms, 0),
  outputs: Object.fromEntries(Object.entries(Object.groupBy(a, (x) => x.label)).map(([k, v]) => [k, v.length])),
});
const pairs = Object.values(
  Object.groupBy(
    scored.filter((x) => x.part === 'repeat'),
    (x) => x.group,
  ),
);
if (pairs.some((g) => g.length !== 2 || new Set(g.map((r) => r.target)).size !== 2)) throw Error('Malformed pair');
console.log(
  JSON.stringify(
    {
      overall: stats(scored),
      repeat: stats(pairs.flat()),
      pairs: count(pairs, (g) => g.every((x) => x.ok)),
      falseConfirm: count(scored, (x) => x.target !== 'CONFIRM' && x.label === (binary ? 'YES' : 'CONFIRM')),
      byTarget: Object.fromEntries(
        Object.entries(Object.groupBy(scored, (x) => x.target)).map(([k, v]) => [k, stats(v)]),
      ),
    },
    null,
    2,
  ),
);
