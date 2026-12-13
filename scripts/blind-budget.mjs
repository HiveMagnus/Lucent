import { runPremise } from './premise.mjs';
import { readFileSync, openSync, writeSync, closeSync, fsyncSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { replay, scoreBudget, request, measurement } from './budget.mjs';

const [action, source, file] = process.argv.slice(2);
if (!source || !file || !['infer', 'premise', 'score'].includes(action))
  throw Error('Expected infer|premise <packet> <new receipts> or score <triage directory> <receipts>');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
if (action !== 'score') {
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
    await (action === 'premise' ? runPremise : replay)(read(source), ask, (event) =>
      writeSync(fd, JSON.stringify(event) + '\n'),
    );
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
} else {
  const load = (name) => read(join(source, name + '.json'));
  const lock = z.object({ assignment: z.string(), labels: z.string() }).parse(load('lock'));
  const input = load('questions'),
    labels = load('keys');
  if (digest(input) !== lock.assignment || digest(labels) !== lock.labels) throw Error('Triage lock mismatch');
  const events = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  console.log(JSON.stringify(scoreBudget(input, labels, events), null, 2));
}
