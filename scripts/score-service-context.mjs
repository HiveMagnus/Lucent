import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { packet, active, order, servicePrompt } from './service-context.mjs';
import { blank, parse } from './endurance.mjs';
import { norm } from './continuous.mjs';
import { digest } from '../dist/research.js';
import { model } from './budget.mjs';
import { compare, runs } from './drift.mjs';
const key = z
  .object({
    id: z.string(),
    states: z.array(z.record(z.string(), z.array(z.string()).min(1))),
    split: z.enum(['development', 'transfer']),
  })
  .strict();
const call = z
  .object({
    input: z.int().positive(),
    output: z.int().positive().max(128),
    ms: z.int().positive(),
    model: z.literal(model),
    reasoned: z.literal(false),
    thinking: z.literal(false),
    answer: z.string().max(4096),
    finish_reason: z.enum(['stop', 'length']),
    prompt: z.string().length(64),
  })
  .strict();
const row = z.object({ id: z.string(), i: z.int().nonnegative(), calls: z.record(z.string(), call) }).strict();
const sum = (a, f) => a.reduce((s, r) => s + f(r), 0);
const count = (a, f) => a.filter(f).length;
const modes = ['history', 'plainRetain', 'definitions', 'retain', 'routed', 'routedRetain'];
function stats(a) {
  const times = a.map((r) => r.ms).sort((x, y) => x - y);
  const input = sum(a, (r) => r.input),
    output = sum(a, (r) => r.output);
  return {
    turns: a.length,
    correct: count(a, (r) => r.ok),
    accuracy: count(a, (r) => r.ok) / a.length,
    fields: 3 * a.length,
    fieldsCorrect: sum(a, (r) => r.fieldsCorrect),
    invalid: count(a, (r) => !r.valid),
    input,
    output,
    tokens: input + output,
    calls: count(a, (r) => r.calls),
    totalMs: sum(a, (r) => r.ms),
    meanMs: sum(a, (r) => r.ms) / a.length,
    medianMs: times[Math.ceil(0.5 * a.length) - 1],
    p95Ms: times[Math.ceil(0.95 * a.length) - 1],
  };
}
function splitReport(records) {
  const policies = {};
  for (const m of modes) {
    const a = records[m];
    if (!a.length) return null;
    const groups = Object.values(Object.groupBy(a, (r) => r.id));
    const filtered = (f) => (a.some(f) ? stats(a.filter(f)) : null);
    policies[m] = {
      all: stats(a),
      last: filtered((r) => r.last),
      allKnown: filtered((r) => r.known),
      perfect: count(groups, (g) => g.every((r) => r.ok)),
      streaks: groups.map(runs),
      cumulative: Array.from({ length: Math.max(...groups.map((g) => g.length)) }, (_, i) => filtered((r) => r.i <= i)),
    };
  }
  const comparisons = {};
  for (const m of modes.slice(1)) comparisons[m] = compare(records.history, records[m]);
  return { policies, comparisons };
}
export function score(input, labels, events) {
  const tasks = packet.parse(input),
    keys = z.array(key).length(tasks.length).parse(labels);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length || new Set(keys.map((t) => t.id)).size !== tasks.length)
    throw Error('Duplicate');
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Digest mismatch');
  const rows = z
    .array(row)
    .length(sum(tasks, (t) => t.routes.length))
    .parse(raw);
  const records = Object.fromEntries(
    ['development', 'transfer'].map((s) => [s, Object.fromEntries(modes.map((m) => [m, []]))]),
  );
  for (const t of tasks) {
    const k = keys.find((r) => r.id === t.id),
      sequence = rows.filter((r) => r.id === t.id);
    if (!k || sequence.length !== t.routes.length || sequence.length !== k.states.length)
      throw Error('Missing conversation');
    const states = Object.fromEntries(modes.map((m) => [m, blank(t)]));
    for (const [i, { calls, i: step }] of sequence.entries()) {
      if (
        step !== i ||
        digest(order(t, i)) !== digest(Object.keys(calls)) ||
        digest(Object.keys(k.states[i]).sort()) !== digest(t.fields.slice().sort())
      )
        throw Error('Bad turn');
      for (const [m, c] of Object.entries(calls))
        if (c.prompt !== digest(servicePrompt(t, i, m))) throw Error('Wrong prompt');
      for (const m of modes) {
        const routed = m.startsWith('routed');
        const persist = m === 'plainRetain' || m === 'retain' || m === 'routedRetain';
        const c = calls[m === 'plainRetain' ? 'history' : routed ? 'routed' : m === 'retain' ? 'definitions' : m];
        const fields = routed ? active(t, i) : t.fields;
        const v = c ? parse({ owners: Object.fromEntries(fields.map((f) => [f, 1])) }, c) : {};
        const s = states[m];
        if (v) for (const f of fields) if (!persist || v[f] !== '?') s[f] = v[f];
        const right = count(t.fields, (f) => !!v && k.states[i][f].map(norm).includes(norm(s[f])));
        records[k.split][m].push({
          id: t.id,
          i,
          ok: right === 3,
          valid: !!v,
          fieldsCorrect: right,
          known: t.fields.every((f) => !k.states[i][f].includes('?')),
          last: i === sequence.length - 1,
          input: c?.input ?? 0,
          output: c?.output ?? 0,
          ms: c?.ms ?? 0,
          calls: !!c,
        });
      }
    }
  }
  const calls = rows.flatMap((r) => Object.values(r.calls));
  return {
    calls: calls.length,
    tokens: sum(calls, (c) => c.input + c.output),
    development: splitReport(records.development),
    transfer: splitReport(records.transfer),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (f) => readFileSync(join(process.argv[2], f), 'utf8');
  const input = JSON.parse(read('payload.json')),
    labels = JSON.parse(read('labels.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(input) !== lock.assignment || digest(labels) !== lock.labels) throw Error('Changed input');
  console.log(
    JSON.stringify(
      score(
        input,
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
