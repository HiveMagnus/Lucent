import { z } from 'zod';
import { digest } from '../dist/research.js';
import { measurement, request, model } from './budget.mjs';
import { readFileSync, openSync, writeSync, closeSync, fsyncSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const name = z.string().regex(/^[a-zA-Z][a-zA-Z_]{0,31}$/);
import { run } from './endurance.mjs';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, out] = process.argv.slice(2);
  const url = new URL(z.url({ protocol: /^https?$/ }).parse(process.env.LUCENT_LAB_MODEL_URL));
  if (url.username || url.password || url.hash || url.search) throw Error('Lab URL only');
  url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
  const key = z.string().min(1).parse(process.env.LUCENT_LAB_API_KEY);
  const deadline = AbortSignal.timeout(2700000);
  const ask = async (p, response_format) => {
    const begin = performance.now();
    const r = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request(p, false), max_tokens: 128, response_format }),
      signal: AbortSignal.any([deadline, AbortSignal.timeout(120000)]),
    });
    if (!r.ok) throw Error('Provider status ' + r.status);
    const data = await r.json();
    const c = measurement(data, p, false, Math.max(1, Math.round(performance.now() - begin)));
    if (c.model !== model || c.reasoned) throw Error('Wrong provider mode');
    return c;
  };
  const fd = openSync(out, 'wx', 0o600);
  try {
    await run(JSON.parse(readFileSync(file, 'utf8')), ask, (r) => {
      writeSync(fd, JSON.stringify(r) + '\n');
      if (r.commit) fsyncSync(fd);
    });
  } finally {
    closeSync(fd);
  }
}
