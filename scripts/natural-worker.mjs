import { z } from 'zod';
import { packet, order, prompt } from './natural-intent.mjs';

import { digest } from '../dist/research.js';
import { request, measurement } from './budget.mjs';
import { readFileSync, openSync, writeSync, closeSync, fsyncSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export async function run(input, ask, log, typed = false) {
  const tasks = packet.parse(input),
    rows = [],
    start = performance.now();
  async function worker() {
    while (tasks.length) {
      const t = tasks.pop(),
        calls = {};
      for (const role of order(t)) {
        const result = await ask(prompt(t, role), typed ? responseFormat(t, role) : undefined);
        calls[role] = result;
      }
      const row = { id: t.id, calls };
      rows.push(row);
      log(row);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  log({ commit: digest(rows), elapsedMs: performance.now() - start });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, file, mode] = process.argv.slice(2);
  const url = new URL(z.url({ protocol: /^https?$/ }).parse(process.env.LUCENT_LAB_MODEL_URL));
  if (url.username || url.password || url.search || url.hash) throw Error('Invalid lab URL');
  url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
  const key = z.string().min(1).parse(process.env.LUCENT_LAB_API_KEY);
  const deadline = AbortSignal.timeout(1800000);
  async function ask(p, format) {
    const start = performance.now();
    const r = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request(p, false), response_format: format }),
      signal: AbortSignal.any([deadline, AbortSignal.timeout(120000)]),
    });
    if (!r.ok) throw Error('Provider status ' + r.status);
    const data = await r.json();
    return measurement(data, p, false, Math.max(1, Math.round(performance.now() - start)));
  }
  const fd = openSync(file, 'wx', 0o600);
  try {
    await run(
      JSON.parse(readFileSync(source, 'utf8')),
      ask,
      (r) => writeSync(fd, JSON.stringify(r) + '\n'),
      mode === 'typed',
    );
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function responseFormat(t, role) {
  const names = Object.keys(t.prior);
  return {
    type: 'json_schema',
    json_schema: {
      name: 'update',
      strict: true,
      schema: {
        type: 'object',
        properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])),
        required: role === 'delta' ? [] : names,
        additionalProperties: false,
      },
    },
  };
}
