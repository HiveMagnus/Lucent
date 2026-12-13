import { runWorker } from './worker-entry.mjs';
import { pathToFileURL } from 'node:url';
import { collect } from './continuity-transfer.mjs';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const evidence = await import(process.argv[4]);
  await runWorker((data, ask, log) => collect(data, evidence, ask, log), { limited: true });
}
