import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import { model } from './budget.mjs';
import { packet, modes, requestFor, blank, parse } from './endurance.mjs';
import { read, summarize } from './score-continuous.mjs';
import { norm } from './continuous.mjs';
import { digest } from '../dist/research.js';
const hash = z.string().length(64);
const call = z
  .object({
    model: z.literal(model),
    input: z.int().positive(),
    output: z.int().positive().max(128),
    ms: z.int().positive(),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    answer: z.string().max(4096),
    finish_reason: z.enum(['stop', 'length']),
    prompt: hash,
  })
  .strict();
const id = z.string().length(32);
const row = z
  .object({
    id,
    i: z.int().nonnegative(),
    calls: z.record(hash, call),
    refs: z.object({ history: hash, rolling: hash, periodic: hash }).strict(),
  })
  .strict();
const key = z.object({ id, states: z.array(z.record(z.string(), z.array(z.string()).min(1))) }).strict();
const sum = (a, f) => a.reduce((s, r) => s + f(r), 0);
const count = (a, f) => a.filter(f).length;
export function replay(input, labels, events) {
  const tasks = packet.parse(input),
    keys = z.array(key).length(tasks.length).parse(labels);
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Incomplete receipts');
  const rows = z
    .array(row)
    .length(sum(tasks, (t) => Math.ceil(t.turns.length / 2)))
    .parse(raw);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length || new Set(keys.map((k) => k.id)).size !== tasks.length)
    throw Error('Duplicate conversation');
  const marks = Object.fromEntries(modes.map((m) => [m, []]));
  for (const t of tasks) {
    const g = rows.filter((r) => r.id === t.id),
      answers = keys.find((k) => k.id === t.id)?.states;
    if (!answers || answers.length !== g.length || g.length !== Math.ceil(t.turns.length / 2))
      throw Error('Wrong length');
    for (const m of modes) {
      const state = { [m]: blank(t) },
        spec = { owners: blank(t) };
      let prior = Object.fromEntries(t.fields.map((f) => [f, ['?']]));
      for (const [i, r] of g.entries()) {
        const expected = answers[i],
          ref = r.refs[m],
          c = r.calls[ref];
        if (
          r.i !== i ||
          !c ||
          c.prompt !== ref ||
          digest(requestFor(t, i, m, state)) !== ref ||
          Object.keys(r.calls).length !== new Set(Object.values(r.refs)).size ||
          digest(Object.keys(expected).sort()) !== digest([...t.fields].sort())
        )
          throw Error('Inconsistent trajectory');
        const previous = state[m],
          v = parse(spec, c);
        if (v) state[m] = v;
        const correct = (f) => !!v && expected[f].map(norm).includes(norm(v[f]));
        const before = (f) => prior[f].map(norm).includes(norm(previous[f]));
        const same = (f) => prior[f].some((a) => expected[f].map(norm).includes(norm(a)));
        const known = (f) => !expected[f].includes('?');
        marks[m].push({
          id: t.id,
          i,
          phase: Math.floor((3 * i) / g.length),
          last: i === g.length - 1,
          valid: !!v,
          ok: t.fields.every(correct),
          allKnown: t.fields.every(known),
          known: count(t.fields, known),
          rightKnown: count(t.fields, (f) => known(f) && correct(f)),
          unseenGuess: count(t.fields, (f) => !known(f) && !correct(f) && !!v),
          right: count(t.fields, correct),
          fields: 3,
          changed: count(t.fields, (f) => !same(f)),
          changedCorrect: count(t.fields, (f) => !same(f) && correct(f)),
          lost: count(t.fields, (f) => same(f) && before(f) && !correct(f)),
          carries: count(t.fields, (f) => same(f) && before(f)),
          persisted: count(t.fields, (f) => same(f) && !before(f) && !correct(f)),
          recovered: count(t.fields, (f) => same(f) && !before(f) && correct(f)),
          calls: 1,
          input: c.input,
          output: c.output,
          ms: c.ms,
        });
        prior = expected;
      }
    }
  }
  return {
    marks,
    calls: sum(rows, (r) => Object.keys(r.calls).length),
    tokens: sum(rows, (r) => sum(Object.values(r.calls), (c) => c.input + c.output)),
  };
}
function stats(a) {
  if (!a.length) return null;
  const { blocked, guessed, unauthorized, open, unnecessary, ...s } = summarize(a);
  return {
    ...s,
    rightKnown: sum(a, (r) => r.rightKnown),
    known: sum(a, (r) => r.known),
    unseenGuess: sum(a, (r) => r.unseenGuess),
  };
}
export function score(...args) {
  const { marks, calls, tokens } = replay(...args);
  const policies = {};
  for (const [m, a] of Object.entries(marks)) {
    const groups = Object.values(Object.groupBy(a, (r) => r.id));
    policies[m] = {
      all: stats(a),
      allKnown: stats(a.filter((r) => r.allKnown)),
      last: stats(a.filter((r) => r.last)),
      perfect: count(groups, (g) => g.every((r) => r.ok)),
      thirds: [0, 1, 2].map((i) => stats(a.filter((r) => r.phase === i))),
      perConversation: groups.map(stats),
      cumulative: Array.from({ length: Math.max(...groups.map((g) => g.length)) }, (_, i) =>
        stats(a.filter((r) => r.i <= i)),
      ),
    };
  }
  return { calls, tokens, policies };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(score(...read(process.argv[2])), null, 2));
