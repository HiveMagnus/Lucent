import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { digest } from '../dist/research.js';
import { packet, initial, parse, permitted } from './continuous.mjs';
import { drive } from './continuity-ledger.mjs';
import { read, mark, aggregate } from './score-continuous.mjs';
import { model } from './budget.mjs';
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const receipt = z
  .object({
    model: z.literal(model),
    input: z.int().positive(),
    output: z.int().positive().max(128),
    answer: z.string().max(4096),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    finish_reason: z.enum(['stop', 'length']),
    prompt: hash,
    ms: z.int().positive(),
  })
  .strict();
const id = z.string().regex(/^[0-9a-f]{32}$/);
const label = z
  .object({ id, answers: z.array(z.object({ kind: z.string(), state: z.record(z.string(), z.string()) }).strict()) })
  .strict();
const row = z
  .object({
    id,
    i: z.int().nonnegative(),
    heads: hash,
    valid: z.record(z.string(), z.boolean()),
    blocked: z.record(z.string(), z.int().nonnegative()),
    calls: z.record(z.string(), receipt),
    local: z.number().nonnegative(),
  })
  .strict();
const modes = ['history', 'rolling', 'edits', 'ledger', 'field'];
export async function score(input, labels, events, adapter, onState) {
  const tasks = packet.parse(input),
    keys = z.array(label).length(tasks.length).parse(labels);
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Bad digest');
  const rows = z
    .array(row)
    .length(tasks.reduce((n, t) => n + t.turns.length, 0))
    .parse(raw);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length || new Set(keys.map((t) => t.id)).size !== tasks.length)
    throw Error('Duplicate id');
  const scores = Object.fromEntries(modes.map((m) => [m, []]));
  for (const t of tasks) {
    const sequence = rows.filter((r) => r.id === t.id),
      answers = keys.find((k) => k.id === t.id)?.answers;
    if (!answers || answers.length !== t.turns.length || sequence.length !== answers.length)
      throw Error('Wrong assignment');
    const prev = Object.fromEntries(modes.map((m) => [m, initial(t)]));
    const field = initial(t);
    await drive(
      t,
      adapter,
      async (p, _, m, i) => {
        const c = sequence[i]?.calls[m];
        if (!c || digest(p) !== c.prompt) throw Error('Prompt mismatch');
        return c;
      },
      (replay, states) => {
        const { i } = replay;
        const r = sequence[i];
        if (!isDeepStrictEqual({ ...replay, local: r.local }, r)) throw Error('Restored state does not match');
        const k = answers[i];
        onState?.(t, answers, r, structuredClone(states));
        if (digest(Object.keys(k.state).sort()) !== digest(Object.keys(t.owners).sort())) throw Error('Wrong field');
        const v = parse(t, r.calls.history);
        if (v) for (const f of Object.keys(field)) if (t.owners[f] === t.turns[i].speaker) field[f] = v[f];
        for (const m of modes) {
          const view = m === 'field' ? field : states[m];
          const c = m === 'field' ? (permitted(t, i) ? r.calls.history : null) : r.calls[m];
          const valid = m === 'field' ? !c || !!v : r.valid[m];
          const result = mark(
            t,
            i,
            k,
            view,
            prev[m],
            answers[i - 1]?.state ?? initial(t),
            c ? [c] : [],
            valid,
            r.blocked[m] ?? 0,
          );
          if (m === 'ledger') result.ms += r.local;
          scores[m].push(result);
          prev[m] = { ...view };
        }
      },
    );
  }
  const calls = rows.flatMap((r) => Object.values(r.calls));
  return {
    calls: calls.length,
    tokens: calls.reduce((n, c) => n + c.input + c.output, 0),
    reopens: tasks.length,
    localMs: rows.reduce((n, r) => n + r.local, 0),
    policies: Object.fromEntries(modes.map((m) => [m, aggregate(scores[m], 8)])),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const adapter = await import(pathToFileURL(resolve(process.argv[3])).href);
  console.log(JSON.stringify(await score(...read(process.argv[2]), adapter), null, 2));
}
