import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { resolveUndo } from './resolve-undo.mjs';
import { prepare } from './temporal.mjs';
import { parseChoice } from './intent-diagnostics.mjs';
import { evaluateScope } from './score-scoped.mjs';
import { model } from './budget.mjs';
const dir = process.argv[2];
await evaluateScope(dir);
const load = (name) => readFileSync(join(dir, name), 'utf8');
const json = (name) => JSON.parse(load(name + '.json'));
const events = (f) =>
  load(f)
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
const records = events('typed.jsonl'),
  raw = records.slice(0, -1),
  tasks = json('questions'),
  keys = json('keys'),
  metadata = json('metadata');
const old = new Map(
  events('rows.jsonl')
    .slice(0, -1)
    .map((r) => [r.id, r.calls]),
);
if (digest(raw) !== records.at(-1)?.commit || raw.length !== tasks.length) throw Error('Invalid receipts');
const calls = new Map(raw.map((r) => [r.id, r.calls.operation]));
const action = z.enum(['UNDO', 'SET', 'KEEP', 'ASK', 'FIRST', 'SECOND', 'ACCEPT']);
let correct = 0,
  fallback = 0,
  invalid = 0,
  repairs = 0,
  harms = 0,
  tokens = 0;
const times = [];
for (const t of tasks) {
  const k = keys.find((k) => k.id === t.id);
  const c = z
    .object({
      model: z.literal(model),
      input: z.int().positive(),
      output: z.int().positive(),
      ms: z.int().positive(),
      thinking: z.literal(false),
      reasoned: z.literal(false),
      answer: z.string(),
      finish_reason: z.enum(['stop', 'length']),
      prompt: z.literal(old.get(t.id).operation.prompt),
    })
    .parse(calls.get(t.id));
  const target = k.target === null ? 'ASK' : 'ABCD'[t.options.findIndex((o) => digest(o) === digest(k.target))];
  const { log } = await prepare(t);
  const prev = old.get(t.id);
  const control =
    resolveUndo(t, log, prev.operation.finish_reason === 'stop' ? prev.operation.answer : '').pick ||
    parseChoice(prev.guided);
  let response = '';
  try {
    if (c.finish_reason === 'stop') response = action.parse(JSON.parse(c.answer));
  } catch {}
  if (!response) invalid++;
  const pick = resolveUndo(t, log, response).pick;
  const hit = (pick || parseChoice(prev.guided)) === target;
  correct += Number(hit);
  repairs += Number(hit && control !== target);
  harms += Number(!hit && control === target);
  if (!pick) fallback++;
  tokens += c.input + c.output + (pick ? 0 : prev.guided.input + prev.guided.output);
  times.push(c.ms + metadata[t.id].ms + (pick ? 0 : prev.guided.ms));
}
times.sort((a, b) => a - b);
console.log(
  JSON.stringify(
    {
      correct,
      calls: calls.size,
      invalid,
      fallback,
      repairs,
      harms,
      tokens,
      meanMs: times.reduce((s, x) => s + x, 0) / times.length,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    },
    null,
    2,
  ),
);
