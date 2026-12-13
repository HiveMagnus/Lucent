// One transport, deadline and private evidence writer. Study modules still own question order and scoring.
import { z } from 'zod';
import { readFileSync, openSync, writeSync, closeSync, fsyncSync } from 'node:fs';
import { request, measurement } from './budget.mjs';

export async function runWorker(
  run,
  { limited = false, args = process.argv.slice(2), env = process.env, send = fetch, timeout = 120000 } = {},
) {
  const [input, output, mode] = args;
  const url = new URL(z.url({ protocol: /^https?$/ }).parse(env.LUCENT_LAB_MODEL_URL));
  if (url.username || url.password || url.search || url.hash) throw Error('Invalid lab URL');
  url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
  const key = z.string().min(1).parse(env.LUCENT_LAB_API_KEY);
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(limited ? 2700000 : 1800000);
  async function ask(text, response_format) {
    const begin = performance.now();
    const reply = await send(url, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request(text, false), ...(limited ? { max_tokens: 128 } : {}), response_format }),
      signal: AbortSignal.any([controller.signal, deadline, AbortSignal.timeout(timeout)]),
    });
    if (!reply.ok) throw Error('Provider status ' + reply.status);
    const data = await reply.json();
    const call = measurement(data, text, false, Math.max(1, Math.round(performance.now() - begin)));
    if (limited && call.reasoned) throw Error('Wrong provider mode');
    return call;
  }
  const data = JSON.parse(readFileSync(input, 'utf8'));
  const fd = openSync(output, 'wx', 0o600);
  try {
    await run(
      data,
      ask,
      (row) => {
        controller.signal.throwIfAborted();
        writeSync(fd, JSON.stringify(row) + '\n');
        if (row.commit) fsyncSync(fd);
      },
      mode === 'typed',
    );
    fsyncSync(fd);
  } finally {
    controller.abort();
    closeSync(fd);
  }
}
