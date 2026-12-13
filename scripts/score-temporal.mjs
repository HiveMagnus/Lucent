import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { order, prompt, bundle } from './temporal-prompts.mjs';
import { prepare, revise } from './temporal.mjs';
import { fromSummary, parseChoice } from './intent-diagnostics.mjs';
import { score, readStudy } from './score-select.mjs';
import { order as priorOrder, prompt as priorPrompt } from './recall-design.mjs';
export async function evaluate(dir, priorDir) {
  const load = (f) => JSON.parse(readFileSync(join(dir, f + '.json'), 'utf8'));
  const [tasks, labels, events] = readStudy(dir);
  const { updates, transfer, tasks: sent } = bundle.parse(load('payload'));
  if (digest(sent) !== digest(tasks) || transfer === !!priorDir) throw Error('Study mismatch');
  const metadata = z
    .record(z.string(), z.object({ trace: z.string(), ms: z.number().nonnegative() }))
    .parse(load('metadata'));
  const traces = new Map();
  for (const t of tasks) {
    const { update, log } = await prepare(t);
    if (digest(update) !== digest(updates[t.id]) || digest(log) !== metadata[t.id]?.trace)
      throw Error('Unverified revision history');
    traces.set(t.id, log);
  }
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Invalid inference digest');
  let merged = raw;
  if (priorDir) {
    const [q, k, base] = readStudy(priorDir);
    const prior = JSON.parse(readFileSync(join(priorDir, 'packet.json')));
    if (digest(q) !== digest(tasks) || digest(k) !== digest(labels)) throw Error('Different controls');
    score(q, k, base, { order: priorOrder, prompt: (t, m) => priorPrompt(t, m, prior.recall) });
    const controls = new Map(base.slice(0, -1).map((r) => [r.id, r.calls]));
    merged = raw.map((r) => ({
      id: r.id,
      calls: { guided: controls.get(r.id).guided, state: controls.get(r.id).state, ...r.calls },
    }));
  }
  const actions = {},
    fallbacks = { operation: 0, compact: 0, carry: 0 };
  const report = score(tasks, labels, [...merged, { commit: digest(merged) }], {
    order: (t) => [...(transfer ? [] : ['guided', 'state']), ...order(t, transfer)],
    prompt: (t, m) => prompt(t, m, updates[t.id]),
    extend(t, c, decision) {
      const log = traces.get(t.id),
        ms = metadata[t.id].ms;
      const result = (m, pick, path) => {
        if (!pick) fallbacks[m]++;
        return pick ? decision(pick, path, ms) : decision(parseChoice(c.guided), [...path, c.guided], ms);
      };
      const raw = c.operation.finish_reason === 'stop' ? c.operation.answer : '';
      const op = revise(t, log, raw);
      const action = op.pick
        ? raw.trim().split('\n')[0].replace(/\*/g, '').trim().replace(/[.!]$/, '').toUpperCase()
        : 'INVALID';
      actions[action] = (actions[action] ?? 0) + 1;
      return {
        operation: result('operation', op.pick, [c.operation]),
        compact: result('compact', fromSummary(t, c.compact), [c.compact]),
        carry: result('carry', revise(t, log, 'KEEP').pick, []),
      };
    },
  });
  const calls = raw.flatMap((r) => Object.values(r.calls));
  return {
    ...report,
    transfer,
    newCalls: calls.length,
    newTokens: calls.reduce((s, c) => s + c.input + c.output, 0),
    actions,
    fallbacks,
    preparationMs: Object.values(metadata).reduce((n, x) => n + x.ms, 0) / tasks.length,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await evaluate(...process.argv.slice(2)), null, 2));
