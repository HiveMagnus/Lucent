import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { prepare, score } from './score-ambiguity.mjs';
import { prompt, model } from './budget.mjs';
import { digest } from '../dist/research.js';
import { id, packet } from './ambiguity.mjs';

const check = z
  .object({
    model: z.literal(model),
    ms: z.int().positive(),
    thinking: z.literal(true),
    reasoned: z.literal(true),
    finish_reason: z.enum(['length', 'stop']),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    answer: z.string().max(16384),
    prompt: z.string().length(64),
  })
  .strict();
export function gate(study, follow, events) {
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Incomplete premise run');
  const rows = z.array(z.object({ id, check }).strict()).length(study.cases.length).parse(raw);
  const lookup = new Map(rows.map((r) => [r.id, r.check]));
  const policies = {};
  for (const first of ['premise', 'direct'])
    for (const mode of ['conditional', 'reason']) {
      let triggered = 0,
        unnecessary = 0;
      const cases = study.cases.map((r) => {
        const p = lookup.get(r.t.id);
        if (!p || p.prompt !== digest(prompt(r.t, 1))) throw Error('Wrong premise prompt');
        const c = first === 'premise' ? p : r.calls.direct;
        const retry = c.finish_reason === 'stop' && /^unknown[.!]?$/i.test(c.answer.trim());
        if (retry) {
          if (r.k.clear) unnecessary++;
          else triggered++;
        }
        const next = r.calls[mode];
        const final = retry
          ? { ...next, input: next.input + c.input, output: next.output + c.output, ms: next.ms + c.ms }
          : c;
        return { ...r, calls: { ...r.calls, [mode]: final } };
      });
      policies[first + '_' + mode] = { triggered, unnecessary, ...score({ ...study, cases }, follow).policies[mode] };
    }
  return {
    calls: rows.length,
    tokens: rows.reduce((n, r) => n + r.check.input + r.check.output, 0),
    truncated: rows.filter((r) => r.check.finish_reason === 'length').length,
    policies,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (f) => readFileSync(join(process.argv[2], f), 'utf8');
  const events = (f) =>
    read(f)
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
  const questions = JSON.parse(read('questions.json')),
    keys = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(questions) !== lock.assignment || digest(keys) !== lock.labels) throw Error('Wrong assignment');
  const study = prepare(packet.parse(questions), keys, events('rows.jsonl'));
  console.log(JSON.stringify(gate(study, events('follow.jsonl'), events('gate.jsonl')), null, 2));
}
