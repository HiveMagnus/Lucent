import { mkdirSync, copyFileSync, cpSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const [ember, output] = process.argv.slice(2);
if (!ember || !output) throw Error('Expected Emberfold source checkout and new private staging path');
const dir = resolve(output);
mkdirSync(dir, { mode: 0o700 });
for (const d of ['lucent', 'emberfold', 'node_modules']) mkdirSync(join(dir, d), { mode: 0o700 });
for (const name of [
  'preferences',
  'topic-review',
  'journal',
  'engine',
  'stats',
  'beliefs',
  'research',
  'continuity',
  'commitment',
  'decision-intent',
])
  copyFileSync('dist/' + name + '.js', join(dir, 'lucent', name + '.js'));
for (const name of ['revision-evidence', 'integrity', 'contracts'])
  copyFileSync(join(ember, 'packages/core/dist', name + '.js'), join(dir, 'emberfold', name + '.js'));
writeFileSync(
  join(dir, 'emberfold/index.js'),
  "export {sha256} from './integrity.js';export {selectRevisionEvidence,selectRevisionReview} from './revision-evidence.js';\n",
);
for (const file of ['managed.mjs','ardent.mjs', 'session.mjs', 'worker.mjs', 'plugin.yaml', '__init__.py'])
  copyFileSync('integrations/continuity/' + file, join(dir, file));
const version = JSON.parse(readFileSync('node_modules/zod/package.json')).version;
if (version !== JSON.parse(readFileSync('package.json')).dependencies.zod) throw Error('Unexpected dependency');
cpSync('node_modules/zod', join(dir, 'node_modules/zod'), { recursive: true, dereference: true });
copyFileSync('LICENSE', join(dir, 'LICENSE'));
copyFileSync(join(ember, 'LICENSE'), join(dir, 'emberfold/LICENSE'));
writeFileSync(
  join(dir, 'package.json'),
  JSON.stringify({ type: 'module', private: true, name: 'lucent-continuity', version: '0.2.1' }),
);
