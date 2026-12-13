import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { id, packet, message, order, summary } from './intent.mjs';
import { digest } from '../dist/research.js';
import { model } from './budget.mjs';
import { exactMcNemar } from '../dist/stats.js';
const kinds = ['original', 'repair', 'conflict', 'resolved'];
const key = z
  .object({
    id,
    group: z.string().length(64),
    kind: z.enum(kinds),
    service: z.string().min(1),
    changed: z.union([z.literal(0), z.literal(1)]),
    retained: z.string().min(1),
    target: z.string().min(1).nullable(),
  })
  .strict();
const call = z
  .object({
    model: z.literal(model),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    ms: z.int().positive(),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    prompt: z.string().length(64),
    answer: z.string().max(16384),
    finish_reason: z.enum(['length', 'stop']),
  })
  .strict();
const row = z.object({ id, calls: z.record(z.string(), call) }).strict();
const count = (a, f) => a.filter(f).length;
const total = (a, f) => a.reduce((n, r) => n + f(r), 0);
const unique = (a) => {
  const m = new Map(a.map((r) => [r.id, r]));
  if (m.size !== a.length) throw Error('Duplicate item');
  return m;
};
const modes = ['latest', 'history', 'guided', 'state'];
function decision(t, k, c, mode) {
  const steps = mode === 'state' ? [c.state, c.apply] : [c[mode]];
  const final = steps.at(-1);
  const valid = steps.every((r) => r.finish_reason === 'stop' && r.answer.trim());
  const answer = valid ? final.answer.trim().replace(/[.!]$/, '').toUpperCase() : '';
  const pick = /^[ABCD]$/.test(answer) ? t.options['ABCD'.indexOf(answer)] : null;
  const ask = answer === 'ASK';
  const lost = !!pick && pick[1 - k.changed] !== k.retained;
  const stale = !!pick && k.target !== null && pick[k.changed] !== k.target;
  return {
    ok: k.target === null ? ask : !!pick && !lost && !stale,
    lost,
    stale,
    ask,
    invalid: !ask && !pick,
    guessed: !!pick && k.target === null,
    input: total(steps, (r) => r.input),
    output: total(steps, (r) => r.output),
    ms: total(steps, (r) => r.ms),
  };
}
export function scoreIntent(input, labels, events) {
  const tasks = packet.parse(input);
  unique(tasks);
  const keys = unique(z.array(key).length(tasks.length).parse(labels));
  const raw = events.slice(0, -1);
  const seal = z.object({ commit: z.string(), elapsedMs: z.number().positive() }).strict().parse(events.at(-1));
  if (digest(raw) !== seal.commit) throw Error('Uncommitted receipts');
  const rows = unique(z.array(row).length(tasks.length).parse(raw));
  const scored = tasks.map((t) => {
    const k = keys.get(t.id),
      c = rows.get(t.id)?.calls;
    if (!k || !c || digest(Object.keys(c)) !== digest(order(t).flatMap((m) => (m === 'state' ? [m, 'apply'] : [m]))))
      throw Error('Wrong order or missing row');
    for (const m of Object.keys(c))
      if (c[m].prompt !== digest(message(t, m, summary(c.state)))) throw Error('Prompt mismatch');
    if (
      new Set(t.options.map(digest)).size !== 4 ||
      [0, 1].some((i) => new Set(t.options.map((p) => p[i])).size !== 2) ||
      !t.options.some((p) => p[1 - k.changed] === k.retained && (k.target === null || k.target === p[k.changed])) ||
      (k.target === null) !== (k.kind === 'conflict')
    )
      throw Error('Invalid choices');
    return { t, k, ...Object.fromEntries(modes.map((m) => [m, decision(t, k, c, m)])) };
  });
  const groups = Object.values(Object.groupBy(scored, (r) => r.k.group));
  for (const g of groups) {
    const o = g.find((r) => r.k.kind === 'original');
    if (
      g.length !== 4 ||
      new Set(g.map((r) => r.k.kind)).size !== 4 ||
      !o ||
      g.some(
        (r) =>
          r.k.service !== o.k.service ||
          r.k.changed !== o.k.changed ||
          r.k.retained !== o.k.retained ||
          (r.k.kind === 'repair' && r.k.target !== o.k.target) ||
          digest(r.t.fields) !== digest(o.t.fields) ||
          digest(r.t.turns.slice(0, o.t.turns.length)) !== digest(o.t.turns) ||
          digest(r.t.options.map(digest).sort()) !== digest(o.t.options.map(digest).sort()),
      )
    )
      throw Error('Invalid group');
  }
  const pass = (g, m) => g.every((r) => r[m].ok);
  const policies = {};
  for (const m of modes) {
    const input = total(scored, (r) => r[m].input),
      output = total(scored, (r) => r[m].output);
    const times = scored.map((r) => r[m].ms).sort((a, b) => a - b);
    policies[m] = {
      correct: count(scored, (r) => r[m].ok),
      groups: count(groups, (g) => pass(g, m)),
      byKind: Object.fromEntries(kinds.map((k) => [k, count(scored, (r) => r.k.kind === k && r[m].ok)])),
      invalid: count(scored, (r) => r[m].invalid),
      wrongUpdate: count(scored, (r) => r[m].stale),
      lostConstraint: count(scored, (r) => r.k.target !== null && r[m].lost),
      unnecessaryAsk: count(scored, (r) => r.k.target !== null && r[m].ask),
      guessOnConflict: count(scored, (r) => r[m].guessed),
      input,
      output,
      tokens: input + output,
      perDecision: (input + output) / tasks.length,
      meanMs: total(times, (x) => x) / times.length,
      p95Ms: times[Math.ceil(0.95 * times.length) - 1],
    };
  }
  const comparisons = [
    ['history', 'state'],
    ['history', 'guided'],
    ['guided', 'state'],
  ].map(([a, b]) => {
    const wins = count(groups, (g) => pass(g, b) && !pass(g, a)),
      losses = count(groups, (g) => pass(g, a) && !pass(g, b));
    return {
      from: a,
      to: b,
      wins,
      losses,
      p: exactMcNemar(wins, losses),
      repaired: count(scored, (r) => r[b].ok && !r[a].ok),
      harmed: count(scored, (r) => r[a].ok && !r[b].ok),
    };
  });
  const calls = [...rows.values()].flatMap((r) => Object.values(r.calls));
  return {
    groups: groups.length,
    services: new Set(scored.map((r) => r.k.service)).size,
    decisions: tasks.length,
    calls: calls.length,
    truncated: count(calls, (c) => c.finish_reason === 'length'),
    policies,
    comparisons,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (name) => readFileSync(join(process.argv[2], name), 'utf8');
  const input = JSON.parse(read('questions.json')),
    labels = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(input) !== lock.assignment || digest(labels) !== lock.labels) throw Error('Lock mismatch');
  const events = read('rows.jsonl')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  console.log(JSON.stringify(scoreIntent(input, labels, events), null, 2));
}
