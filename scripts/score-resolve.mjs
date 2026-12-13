import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { model } from './budget.mjs';
import { prepare, mapped, score } from './score-ambiguity.mjs';
import { classify, clarified, render } from './resolve.mjs';
import { id } from './ambiguity.mjs';
const dir = process.argv[2];
const read = (f) => readFileSync(join(dir, f), 'utf8');
const events = (f) =>
  read(f)
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
const input = JSON.parse(read('questions.json')),
  keys = JSON.parse(read('keys.json')),
  lock = JSON.parse(read('lock.json'));
if (digest(input) !== lock.assignment || digest(keys) !== lock.labels) throw Error('Wrong assignment');
const study = prepare(input, keys, events('rows.jsonl')),
  follow = events('follow.jsonl');
score(study, follow);
const check = z
  .object({
    model: z.literal(model),
    ms: z.int().positive(),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    finish_reason: z.enum(['length', 'stop']),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    answer: z.string().max(16384),
    prompt: z.string().length(64),
  })
  .strict();
function verify(tasks, name, prompt) {
  const data = events(name + '.jsonl');
  const rows = data.slice(0, -1);
  if (digest(rows) !== data.at(-1)?.commit) throw Error('Incomplete run');
  const lookup = new Map(
    z
      .array(z.object({ id, check }).strict())
      .length(tasks.length)
      .parse(rows)
      .map((r) => [r.id, r.check]),
  );
  for (const t of tasks) if (lookup.get(t.id)?.prompt !== digest(prompt(t))) throw Error('Invalid prompt');
  return lookup;
}
const classifiers = verify(input, 'classify', classify);
const revised = verify(study.follow, 'clarified', clarified);
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[!"#$%&'()*+,./:;<=>?@\[\\\]^_`{|}~-]/g, '')
    .replace(/\b(a|an|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const valid = (c) => c.finish_reason === 'stop';
const triggered = (c) => valid(c) && /^ambiguous[.!]?$/i.test(c.answer.trim());
function extra(c, k) {
  if (!valid(c)) return false;
  const lines = c.answer.trim().split('\n');
  return lines.some((l, i) => lines.slice(i + 1).some((v) => mapped(l + '\n' + v, k).every(Boolean)));
}
const count = (a, f) => a.filter(f).length;
const policies = {};
for (const mode of ['reason', 'conditional']) {
  const cases = study.cases.map((r) => {
    const check = classifiers.get(r.t.id);
    const c = triggered(check) ? r.calls[mode] : r.calls.direct;
    return {
      ...r,
      calls: {
        ...r.calls,
        [mode]: { ...c, input: c.input + check.input, output: c.output + check.output, ms: c.ms + check.ms },
      },
    };
  });
  const rendered = study.cases.map((r) => ({
    ...r,
    calls: { ...r.calls, [mode]: { ...r.calls[mode], answer: render(r.calls[mode].answer) } },
  }));
  policies[mode] = {
    routed: score({ ...study, cases }, follow).policies[mode],
    rendered: score({ ...study, cases: rendered }, follow).policies[mode],
    bothIncludingExtras: count(study.cases, (r) => !r.k.clear && extra(r.calls[mode], r.k)),
    routedIncludingExtras: count(cases, (r) => !r.k.clear && extra(r.calls[mode], r.k)),
  };
}
const eligible = study.cases.filter((r) => r.valid);
let wins = 0,
  losses = 0;
const before = new Map(follow.slice(0, -1).map((r) => [r.id, r.calls.reply]));
const match = (c, a) => valid(c) && norm(c.answer) === norm(a);
const branches = eligible.map((r) =>
  study.follow
    .filter((t) => t.passage === r.t.passage)
    .map((t) => {
      const a = r.k.answers[r.k.cues.indexOf(t.reply)];
      const c = revised.get(t.id),
        old = before.get(t.id);
      if (match(c, a) && !match(old, a)) wins++;
      if (!match(c, a) && match(old, a)) losses++;
      return match(c, a);
    }),
);
const mean = (f) =>
  study.cases.reduce((s, r) => s + f(r.calls.ask), 0) / input.length +
  [...revised.values()].reduce((s, c) => s + f(c), 0) / (2 * input.length);
const all = [...classifiers.values(), ...revised.values()];
console.log(
  JSON.stringify(
    {
      calls: all.length,
      tokens: all.reduce((s, c) => s + c.input + c.output, 0),
      truncated: count(all, (c) => !valid(c)),
      classifier: {
        ambiguous: count(study.cases, (r) => !r.k.clear && triggered(classifiers.get(r.t.id))),
        falseAlarms: count(study.cases, (r) => r.k.clear && triggered(classifiers.get(r.t.id))),
        invalid: count(
          [...classifiers.values()],
          (c) => !valid(c) || !/^(ambiguous|clear)[.!]?$/i.test(c.answer.trim()),
        ),
      },
      policies,
      clarified: {
        branches: count(branches.flat(), Boolean),
        both: count(branches, (b) => b.length === 2 && b.every(Boolean)),
        wins,
        losses,
        tokens: mean((c) => c.input + c.output),
        meanMs: mean((c) => c.ms),
      },
    },
    null,
    2,
  ),
);
