import { collect } from './ambiguity.mjs';
import { readFileSync, openSync, writeSync, closeSync, fsyncSync } from 'node:fs';
import { z } from 'zod';
import { request, measurement } from './budget.mjs';
const [action, source, file] = process.argv.slice(2);
if (!file || !['initial', 'reply'].includes(action)) throw Error('Expected initial|reply packet receipts');
const url = new URL(z.url({ protocol: /^https?$/ }).parse(process.env.LUCENT_LAB_MODEL_URL));
if (url.username || url.password || url.search || url.hash) throw Error('Use the lab base URL only');
url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
const token = z.string().min(1).parse(process.env.LUCENT_LAB_API_KEY);
const deadline = AbortSignal.timeout(1800000);
const ask = async (text, thinking) => {
  const start = performance.now();
  const r = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(request(text, thinking)),
    signal: AbortSignal.any([deadline, AbortSignal.timeout(120000)]),
  });
  if (!r.ok) throw Error('Lab request failed with status ' + r.status);
  const body = await r.json();
  return measurement(body, text, thinking, Math.max(1, Math.round(performance.now() - start)));
};
const fd = openSync(file, 'wx', 0o600);
try {
  await collect(JSON.parse(readFileSync(source, 'utf8')), action === 'reply', ask, (row) =>
    writeSync(fd, JSON.stringify(row) + '\n'),
  );
  fsyncSync(fd);
} finally {
  closeSync(fd);
}
