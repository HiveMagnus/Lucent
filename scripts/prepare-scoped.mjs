import { build } from './prepare-temporal.mjs';
import { prepare } from './temporal.mjs';
import { bundle } from './scoped-prompts.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
export async function context(dir) {
  const { payload, metadata } = await build(dir, true);
  const chronology = {};
  for (const t of payload.tasks) {
    const { log } = await prepare(t);
    chronology[t.id] = log.filter((e) => e.parent !== null).map((e) => e.field);
  }
  return { payload: bundle.parse({ ...payload, chronology }), metadata };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  for (const [k, v] of Object.entries(await context(dir)))
    writeFileSync(join(dir, k + '.json'), JSON.stringify(v), { flag: 'wx', mode: 0o600 });
}
