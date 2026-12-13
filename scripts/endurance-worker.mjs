import { runWorker } from './worker-entry.mjs';
import { pathToFileURL } from 'node:url';
import { run } from './endurance.mjs';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runWorker(run, { limited: true });
}
