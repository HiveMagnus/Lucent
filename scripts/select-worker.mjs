import { runWorker } from './worker-entry.mjs';
import { prompt as choice, order as choiceOrder } from './select-intent.mjs';
import { packet } from './intent.mjs';

import { digest } from '../dist/research.js';
import { pathToFileURL } from 'node:url';
export async function run(input, ask, log) {
  const tasks = packet.parse(input),
    rows = [],
    start = performance.now();
  async function worker() {
    while (tasks.length) {
      const t = tasks.pop(),
        calls = {};
      for (const role of choiceOrder(t)) {
        calls[role] = await ask(choice(t, role));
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
