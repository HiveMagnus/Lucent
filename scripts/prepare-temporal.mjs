import { pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../dist/research.js';
import { packet } from './intent.mjs';
import { prepare } from './temporal.mjs';
import { bundle } from './temporal-prompts.mjs';
export async function build(dir, transfer) {
  const tasks = packet.parse(JSON.parse(readFileSync(join(dir, 'questions.json'), 'utf8')));
  const updates = {},
    metadata = {};
  for (const t of tasks) {
    const { update, log, ms } = await prepare(t);
    updates[t.id] = update;
    metadata[t.id] = { trace: digest(log), ms };
  }
  return { payload: bundle.parse({ tasks, updates, transfer }), metadata };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, mode] = process.argv.slice(2);
  if (!['transfer', 'replay'].includes(mode)) throw Error('Expected directory and mode');
  const { payload, metadata } = await build(dir, mode === 'transfer');
  for (const [name, obj] of Object.entries({ payload, metadata }))
    writeFileSync(join(dir, name + '.json'), JSON.stringify(obj), { flag: 'wx', mode: 0o600 });
}
