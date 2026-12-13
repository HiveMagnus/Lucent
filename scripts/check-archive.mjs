import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
const root = mkdtempSync(resolve('node_modules', '.archive-'));
try {
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', root]));
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const paths = new Set(pack.files.map((f) => f.path));
  for (const name of [
    'abstention',
    'blind',
    'disagreement',
    'judgment',
    'meaning',
    'relations',
    'replication',
    'review',
    'triage',
  ])
    for (const ext of ['js', 'd.ts']) assert.ok(!paths.has('dist/' + name + '.' + ext));
  execFileSync('tar', ['xzf', join(root, pack.filename), '-C', root]);
  const source = Object.keys(manifest.exports)
    .map((key) => 'await import(' + JSON.stringify(manifest.name + key.slice(1)) + ');')
    .join('\n');
  const check = join(root, 'package', 'check.mjs');
  writeFileSync(check, source);
  execFileSync(process.execPath, [check], { stdio: 'inherit' });
  console.log(
    JSON.stringify({
      packed: pack.size,
      unpacked: pack.unpackedSize,
      files: paths.size,
      exports: Object.keys(manifest.exports).length,
    }),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
