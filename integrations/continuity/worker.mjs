import { handle, selfTest } from './session.mjs';
import { readFileSync } from 'node:fs';
try {
  const result = process.argv.includes('--self-test') ? selfTest() : handle(JSON.parse(readFileSync(0, 'utf8')));
  process.stdout.write(JSON.stringify(result));
} catch {
  process.exitCode = 1;
}
