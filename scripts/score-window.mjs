import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../dist/research.js';
import { readStudy, score } from './score-select.mjs';
import { order, prompt, bundle } from './recall-design.mjs';
import { fromSummary, parseChoice } from './intent-diagnostics.mjs';
import { windowed } from './recall-window.mjs';
import { z } from 'zod';
const [action, dir] = process.argv.slice(2);
const read = (f) => readFileSync(join(dir, f), 'utf8');
const save = (f, d) => writeFileSync(join(dir, f), JSON.stringify(d), { mode: 0o600, flag: 'wx' });
const [tasks, keys, events] = readStudy(dir);
const original = bundle.parse(JSON.parse(read('packet.json')));
const recall = {},
  times = {};
for (const t of tasks) {
  const result = await windowed(t);
  recall[t.id] = result.turns;
  times[t.id] = result.ms;
}
if (action === 'prepare') {
  save('window.json', { tasks, recall });
  save('times.json', times);
} else if (action === 'score') {
  if (digest(JSON.parse(read('window.json'))) !== digest({ tasks, recall })) throw Error('Window changed');
  const prior = JSON.parse(read('metadata.json'));
  const overhead = z.record(z.string(), z.number().nonnegative()).parse(JSON.parse(read('times.json')));
  const data = read('window.jsonl')
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
  const raw = data.slice(0, -1);
  if (digest(raw) !== data.at(-1)?.commit || raw.length !== tasks.length) throw Error('Invalid window run');
  const byId = new Map(raw.map((x) => [x.id, x.calls.recovered]));
  const merged = events.slice(0, -1).map((r) => ({ id: r.id, calls: { ...r.calls, window: byId.get(r.id) } }));
  const report = score(tasks, keys, [...merged, { commit: digest(merged) }], {
    order: (t) => [...order(t), 'window'],
    prompt: (t, m) => (m === 'window' ? prompt(t, 'recovered', recall) : prompt(t, m, original.recall)),
    extend(t, c, decision) {
      const select = (m, ms) => {
        const pick = fromSummary(t, c[m]);
        return decision(pick || parseChoice(c.guided), pick ? [c[m]] : [c[m], c.guided], ms);
      };
      return { recovered: select('recovered', prior[t.id].ms), window: select('window', overhead[t.id]) };
    },
  });
  console.log(
    JSON.stringify(
      {
        extraCalls: raw.length,
        extraTokens: raw.reduce((n, r) => n + r.calls.recovered.input + r.calls.recovered.output, 0),
        window: report.policies.window,
        comparisons: report.comparisons.filter((x) => x.to === 'window'),
      },
      null,
      2,
    ),
  );
} else throw Error('Expected prepare|score directory');
