import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { model } from './budget.mjs';
import { digest } from '../dist/research.js';
import { packet, order, permitted, start, initial, apply, prompt, norm, modes } from './continuous.mjs';
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const call = z
  .object({
    model: z.literal(model),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    ms: z.int().positive(),
    input: z.int().positive(),
    output: z.int().positive().max(128),
    finish_reason: z.enum(['stop', 'length']),
    answer: z.string().max(4096),
    prompt: hash,
  })
  .strict();
const id = z.string().regex(/^[0-9a-f]{32}$/);
const label = z
  .object({
    id,
    answers: z.array(z.object({ kind: z.string().min(1), state: z.record(z.string(), z.string().min(1)) }).strict()),
  })
  .strict();
const row = z.object({ id, i: z.int().nonnegative(), calls: z.record(z.string(), call) }).strict();
export function read(dir) {
  const load = (n) => readFileSync(join(dir, n), 'utf8');
  const input = JSON.parse(load('questions.json')),
    labels = JSON.parse(load('keys.json')),
    lock = JSON.parse(load('lock.json'));
  if (digest(labels) !== lock.labels) throw Error('Labels changed');
  if (digest(input) !== lock.assignment) {
    // The 48-turn assignment was hashed before Zod reordered the top-level keys.
    // Recreate both exact representations, refusing any additional or missing data.
    const original = packet.parse(input).map(({ id, owners, subject, turns }) => ({ id, owners, subject, turns }));
    if (digest(original) !== lock.assignment || digest(packet.parse(original)) !== digest(input))
      throw Error('Assignment changed');
  }
  return [
    input,
    labels,
    load('rows.jsonl')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s)),
  ];
}
const count = (a, f) => a.filter(f).length;
const sum = (a, f) => a.reduce((n, r) => n + f(r), 0);
const percentile = (a, p) => a[Math.ceil(a.length * p) - 1];
export function summarize(a) {
  const ms = a.map((x) => x.ms).sort((a, b) => a - b);
  const input = sum(a, (r) => r.input),
    output = sum(a, (r) => r.output);
  return {
    turns: a.length,
    correct: count(a, (r) => r.ok),
    accuracy: count(a, (r) => r.ok) / a.length,
    fieldsCorrect: sum(a, (r) => r.right),
    fields: sum(a, (r) => r.fields),
    changed: sum(a, (r) => r.changed),
    changedCorrect: sum(a, (r) => r.changedCorrect),
    lost: sum(a, (r) => r.lost),
    carries: sum(a, (r) => r.carries),
    persisted: sum(a, (r) => r.persisted),
    recovered: sum(a, (r) => r.recovered),
    open: sum(a, (r) => r.open),
    guessed: sum(a, (r) => r.guessed),
    unnecessary: sum(a, (r) => r.unnecessary),
    unauthorized: sum(a, (r) => r.unauthorized),
    invalid: count(a, (r) => !r.valid),
    blocked: sum(a, (r) => r.blocked),
    calls: sum(a, (r) => r.calls),
    input,
    output,
    tokens: input + output,
    totalMs: sum(a, (r) => r.ms),
    meanMs: sum(a, (r) => r.ms) / a.length,
    medianMs: percentile(ms, 0.5),
    p95Ms: percentile(ms, 0.95),
  };
}
export function mark(t, i, k, predicted, previous, prior, measurements, valid = true, blocked = 0) {
  const fields = Object.keys(k.state);
  const correct = (f) => valid && norm(predicted[f]) === norm(k.state[f]);
  const was = (f) => norm(previous[f]) === norm(prior[f]);
  const changed = (f) => norm(k.state[f]) !== norm(prior[f]);
  const same = (f) => !changed(f);
  return {
    id: t.id,
    i,
    kind: k.kind,
    valid,
    blocked,
    ok: fields.every(correct),
    right: count(fields, correct),
    fields: fields.length,
    changed: count(fields, changed),
    changedCorrect: count(fields, (f) => changed(f) && correct(f)),
    lost: count(fields, (f) => same(f) && was(f) && !correct(f)),
    carries: count(fields, (f) => same(f) && was(f)),
    persisted: count(fields, (f) => same(f) && !was(f) && !correct(f)),
    recovered: count(fields, (f) => same(f) && !was(f) && correct(f)),
    open: count(fields, (f) => k.state[f] === '?'),
    guessed: count(fields, (f) => k.state[f] === '?' && predicted[f] !== '?'),
    unnecessary: count(fields, (f) => k.state[f] !== '?' && predicted[f] === '?'),
    unauthorized: count(
      fields,
      (f) => t.owners[f] !== t.turns[i].speaker && norm(previous[f]) !== norm(predicted[f]) && !correct(f),
    ),
    calls: measurements.length,
    ms: sum(measurements, (c) => c.ms),
    input: sum(measurements, (c) => c.input),
    output: sum(measurements, (c) => c.output),
  };
}
export function aggregate(rows, step) {
  const byTask = Object.values(Object.groupBy(rows, (r) => r.id));
  const last = byTask.map((g) => g.at(-1));
  const grouped = Object.groupBy(rows, (r) => r.kind);
  const size = Math.max(...byTask.map((g) => g.length));
  return {
    all: summarize(rows),
    last: summarize(last),
    perfect: count(byTask, (g) => g.every((r) => r.ok)),
    byKind: Object.fromEntries(Object.entries(grouped).map(([k, a]) => [k, summarize(a)])),
    byConversation: byTask.map((a) => summarize(a)),
    blocks: Array.from({ length: Math.ceil(size / step) }, (_, j) =>
      summarize(rows.filter((x) => Math.floor(x.i / step) === j)),
    ),
    cumulative: Array.from({ length: size }, (_, j) => summarize(rows.filter((x) => x.i <= j))),
  };
}
export function verify(input, labels, events) {
  const tasks = packet.parse(input);
  const keys = z.array(label).length(tasks.length).parse(labels);
  const raw = events.slice(0, -1),
    seal = z.object({ commit: hash, elapsedMs: z.number().nonnegative() }).strict().parse(events.at(-1));
  if (digest(raw) !== seal.commit) throw Error('Incomplete receipts');
  const rows = z
    .array(row)
    .length(sum(tasks, (t) => t.turns.length))
    .parse(raw);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length || new Set(keys.map((k) => k.id)).size !== tasks.length)
    throw Error('Duplicate task');
  const out = [];
  for (const t of tasks) {
    const key = keys.find((k) => k.id === t.id);
    const sequence = rows.filter((r) => r.id === t.id);
    if (!key || sequence.length !== t.turns.length || key.answers.length !== sequence.length)
      throw Error('Mismatched sequence');
    const state = start(t);
    const marks = Object.fromEntries(modes.map((m) => [m, []]));
    for (const [i, r] of sequence.entries()) {
      const k = key.answers[i];
      const expected = order(t, i).filter((m) => m !== 'edits' || permitted(t, i));
      if (
        i !== r.i ||
        digest(expected) !== digest(Object.keys(r.calls)) ||
        digest(Object.keys(k.state).sort()) !== digest(Object.keys(t.owners).sort())
      )
        throw Error('Wrong turn or call order');
      for (const m of modes) {
        const c = r.calls[m];
        if (c && digest(prompt(t, i, m, state)) !== c.prompt)
          throw Error('Prompt does not match accumulated predictions');
        const previous = { ...state[m] },
          result = apply(t, i, m, state, c);
        marks[m].push(
          mark(
            t,
            i,
            k,
            state[m],
            previous,
            key.answers[i - 1]?.state ?? initial(t),
            c ? [c] : [],
            result.valid,
            result.blocked,
          ),
        );
      }
    }
    out.push({ t, key, sequence, marks });
  }
  return out;
}
export function score(input, labels, events) {
  const games = verify(input, labels, events);
  const policies = Object.fromEntries(
    modes.map((m) => [
      m,
      aggregate(
        games.flatMap((g) => g.marks[m]),
        6,
      ),
    ]),
  );
  return {
    conversations: games.length,
    calls: sum(Object.values(policies), (p) => p.all.calls),
    tokens: sum(Object.values(policies), (p) => p.all.tokens),
    policies,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(score(...read(process.argv[2])), null, 2));
