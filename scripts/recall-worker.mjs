import { runWorker } from './worker-entry.mjs';
import { prompt as choice, order as choiceOrder } from './recall-design.mjs';
import { bundle } from './recall-design.mjs';

import { digest } from '../dist/research.js';
import { pathToFileURL } from 'node:url';
export async function run(input, ask, log) {
  const { tasks, recall } = bundle.parse(input),
    rows = [],
    start = performance.now();
  async function worker() {
    while (tasks.length) {
      const t = tasks.pop(),
        calls = {};
      for (const role of choiceOrder(t)) {
        calls[role] = await ask(choice(t, role, recall));
      }
      const row = { id: t.id, calls };
      rows.push(row);
      log(row);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  log({ commit: digest(rows), elapsedMs: performance.now() - start });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runWorker(run);
}
