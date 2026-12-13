import { runWorker } from './worker-entry.mjs';
import { prompt, order, bundle } from './scoped-prompts.mjs';

import { digest } from '../dist/research.js';
import { pathToFileURL } from 'node:url';
export async function run(input, ask, log) {
  const { tasks, updates, transfer, chronology } = bundle.parse(input),
    rows = [],
    start = performance.now();
  async function worker() {
    while (tasks.length) {
      const t = tasks.pop(),
        calls = {};
      for (const role of order(t, transfer)) {
        calls[role] = await ask(prompt(t, role, updates[t.id], chronology[t.id]));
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
