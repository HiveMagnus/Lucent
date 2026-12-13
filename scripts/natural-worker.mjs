import { runWorker } from './worker-entry.mjs';
import { packet, order, prompt } from './natural-intent.mjs';

import { digest } from '../dist/research.js';
import { pathToFileURL } from 'node:url';
export async function run(input, ask, log, typed = false) {
  const tasks = packet.parse(input),
    rows = [],
    start = performance.now();
  async function worker() {
    while (tasks.length) {
      const t = tasks.pop(),
        calls = {};
      for (const role of order(t)) {
        const result = await ask(prompt(t, role), typed ? responseFormat(t, role) : undefined);
        calls[role] = result;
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
export function responseFormat(t, role) {
  const names = Object.keys(t.prior);
  return {
    type: 'json_schema',
    json_schema: {
      name: 'update',
      strict: true,
      schema: {
        type: 'object',
        properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])),
        required: role === 'delta' ? [] : names,
        additionalProperties: false,
      },
    },
  };
}
