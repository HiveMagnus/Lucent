import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../dist/research.js';
import { packet } from './intent.mjs';
import { readStudy, score } from './score-select.mjs';
import { fromSummary, parseChoice } from './intent-diagnostics.mjs';
import { recover } from './intent-recall.mjs';
import { bundle, order, prompt } from './recall-design.mjs';
const [action, dir] = process.argv.slice(2);
const load = (n) => JSON.parse(readFileSync(join(dir, n + '.json'), 'utf8'));
const save = (n, data) => writeFileSync(join(dir, n + '.json'), JSON.stringify(data), { flag: 'wx', mode: 0o600 });
const tasks = packet.parse(load('questions'));
const meta = {},
  recall = {};
for (const t of tasks) {
  const { turns, ...data } = await recover(t);
  meta[t.id] = data;
  recall[t.id] = turns;
}
const input = bundle.parse({ tasks, recall });
if (action === 'prepare') {
  save('packet', input);
  save('metadata', meta);
} else if (action === 'score') {
  if (digest(load('packet')) !== digest(input)) throw Error('Recall mismatch');
  const prior = load('metadata');
  let ms = 0,
    checkpoints = 0,
    sources = 0;
  for (const t of tasks) {
    const x = prior[t.id],
      y = meta[t.id];
    if (!Number.isFinite(x.ms) || x.ms < 0 || digest(x.ids) !== digest(y.ids) || x.checkpoint !== y.checkpoint)
      throw Error('Invalid checkpoint');
    ms += x.ms;
    checkpoints += Number(x.checkpoint);
    sources += x.ids.length;
  }
  const report = score(...readStudy(dir), {
    order,
    prompt: (t, m) => prompt(t, m, recall),
    extend(t, c, decision) {
      return Object.fromEntries(
        ['recent', 'recovered'].map((m) => {
          const pick = fromSummary(t, c[m]);
          return [
            m,
            decision(
              pick || parseChoice(c.guided),
              pick ? [c[m]] : [c[m], c.guided],
              m === 'recovered' ? prior[t.id].ms : 0,
            ),
          ];
        }),
      );
    },
  });
  console.log(JSON.stringify({ checkpoints, sources, prepMeanMs: ms / tasks.length, ...report }, null, 2));
} else throw Error('Expected prepare|score directory');
