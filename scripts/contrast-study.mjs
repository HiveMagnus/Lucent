import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../dist/research.js';
import { bundle } from './scoped-prompts.mjs';
import { revised } from './contrast.mjs';
import { evaluateScope } from './score-scoped.mjs';
import { context } from './prepare-scoped.mjs';
import { z } from 'zod';
const [action, dir] = process.argv.slice(2);
const read = (name) => readFileSync(join(dir, name), 'utf8');
const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data), { flag: 'wx', mode: 0o600 });
const { payload } = await context(dir);
if (digest(payload) !== digest(JSON.parse(read('payload.json')))) throw Error('Incorrect base');
const input = { tasks: [], updates: {}, transfer: true, chronology: {} },
  meta = {};
for (const t of payload.tasks) {
  const { update, log, ms } = await revised(t);
  if (digest(payload.updates[t.id]) === digest(update)) continue;
  input.tasks.push(t);
  input.updates[t.id] = update;
  input.chronology[t.id] = log.filter((e) => e.parent !== null).map((e) => e.field);
  meta[t.id] = { trace: digest(log), ms };
}
if (action === 'prepare') {
  save('contrast.json', bundle.parse(input));
  save('contrast-meta.json', meta);
  console.log(input.tasks.length);
} else if (action === 'score') {
  if (digest(input) !== digest(JSON.parse(read('contrast.json')))) throw Error('Wrong corrections');
  const baseline = await evaluateScope(dir);
  const metadata = JSON.parse(read('metadata.json')),
    changed = JSON.parse(read('contrast-meta.json'));
  const parse = (f) =>
    read(f)
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
  const original = parse('rows.jsonl'),
    batch = parse('contrast.jsonl');
  if (digest(batch.slice(0, -1)) !== batch.at(-1)?.commit || batch.length !== input.tasks.length + 1)
    throw Error('Incomplete replay');
  const added = new Map(batch.slice(0, -1).map((r) => [r.id, r]));
  for (const t of input.tasks) {
    if (!added.has(t.id) || changed[t.id].trace !== meta[t.id].trace) throw Error('Wrong revision');
    z.number().nonnegative().parse(changed[t.id].ms);
    metadata[t.id] = changed[t.id];
    payload.updates[t.id] = input.updates[t.id];
    payload.chronology[t.id] = input.chronology[t.id];
  }
  const rows = original.slice(0, -1).map((r) => added.get(r.id) ?? r);
  const rerun = await evaluateScope(dir, {
    payload,
    metadata,
    data: [...rows, { commit: digest(rows) }],
    prepare: revised,
  });
  console.log(
    JSON.stringify(
      {
        replayed: added.size,
        newCalls: added.size * 4,
        newTokens: batch
          .slice(0, -1)
          .flatMap((r) => Object.values(r.calls))
          .reduce((s, c) => s + c.input + c.output, 0),
        before: baseline.policies.scoped,
        after: rerun.policies.scoped,
      },
      null,
      2,
    ),
  );
} else throw Error('Expected prepare|score directory');
