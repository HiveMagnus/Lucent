import { packet, replies } from './ambiguity.mjs';
import { request, measurement } from './budget.mjs';
import { digest } from '../dist/research.js';
import { z } from 'zod';
import { readFileSync, openSync, closeSync, writeSync, fsyncSync } from 'node:fs';
import { classify, clarified } from './resolve.mjs';
import { order, rewrite } from './rewrite.mjs';
const [source, file, stage] = process.argv.slice(2);
const follow = z.enum(['classify', 'clarified', 'rewrite']).parse(stage) !== 'classify';
const tasks = (follow ? replies : packet).parse(JSON.parse(readFileSync(source, 'utf8')));
const url = new URL(z.url({ protocol: /^https?$/ }).parse(process.env.LUCENT_LAB_MODEL_URL));
if (url.username || url.password || url.search || url.hash) throw Error('Invalid URL');
url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
const key = z.string().min(1).parse(process.env.LUCENT_LAB_API_KEY);
const fd = openSync(file, 'wx', 0o600),
  rows = [],
  start = performance.now(),
  deadline = AbortSignal.timeout(1800000);
const log = (r) => writeSync(fd, JSON.stringify(r) + '\n');
async function worker() {
  while (tasks.length) {
    const t = tasks.pop();
    const calls = {};
    for (const mode of stage === 'rewrite' ? order(t) : [stage]) {
      const p = stage === 'rewrite' ? rewrite(t, mode) : follow ? clarified(t) : classify(t);
      const begin = performance.now();
      const r = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(request(p, false)),
        signal: AbortSignal.any([deadline, AbortSignal.timeout(120000)]),
      });
      if (!r.ok) throw Error('Request failed ' + r.status);
      const data = await r.json();
      calls[mode] = measurement(data, p, false, Math.max(1, Math.round(performance.now() - begin)));
    }
    const row = stage === 'rewrite' ? { id: t.id, calls } : { id: t.id, check: calls[stage] };
    rows.push(row);
    log(row);
  }
}
try {
  await Promise.all(Array.from({ length: 4 }, worker));
  log({ commit: digest(rows), elapsedMs: performance.now() - start });
  fsyncSync(fd);
} finally {
  closeSync(fd);
}
