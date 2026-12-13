import { runTriage } from '../dist/triage.js';
import { runMeaning } from '../dist/meaning.js';
import { runDisagreement } from '../dist/disagreement.js';
import { runRelations } from '../dist/relations.js';
import { runJudgment } from '../dist/judgment.js';
// Run in an isolated profile environment containing only the question file and the model credential.
import { readFileSync, openSync, writeSync, closeSync, fsyncSync } from 'node:fs';
import { initProfile, loadConfig, LlamaCppBackend } from '@hivemagnus/ardent/plugin-sdk';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { runBlind } from '../dist/blind.js';
import { runPairs } from '../dist/abstention.js';
import { runReview } from '../dist/review.js';
import { runReplication } from '../dist/replication.js';
import { digest } from '../dist/research.js';
const [name, input, output] = process.argv.slice(2);
const suite = z
  .enum(['first', 'pairs', 'retest', 'review', 'judgment', 'relations', 'disagreement', 'meaning', 'triage'])
  .parse(name);
const run = {
  first: runBlind,
  pairs: runPairs,
  retest: runReplication,
  review: runReview,
  judgment: runJudgment,
  relations: runRelations,
  disagreement: runDisagreement,
  meaning: runMeaning,
  triage: runTriage,
}[suite];
const model = 'Qwen4-35B-A3B';
const url = z.url({ protocol: /^https?$/ }).parse(process.env.LUCENT_LAB_MODEL_URL);
const tasks = JSON.parse(readFileSync(input, 'utf8'));
const records = [];
const path = await mkdtemp(join(tmpdir(), 'lucent-blind-'));
try {
  await initProfile(path, { profile: 'lab' });
  const { config } = await loadConfig(path);
  const backend = new LlamaCppBackend(
    {
      ...config.providers.llamacpp,
      model,
      base_url: url,
      thinking: false,
      max_output_tokens: suite === 'retest' ? 192 : suite === 'relations' ? 16 : suite === 'meaning' ? 64 : 96,
      api_key_env: 'LUCENT_LAB_API_KEY',
    },
    process.env,
  );
  const infer = async (text, signal) => {
    const r = await backend.complete([{ role: 'user', content: text }], [], signal, false, undefined, undefined, {
      singleInference: true,
      fixedSampling: true,
    });
    return {
      text: r.content,
      model: r.reportedModel ?? null,
      inputTokens: r.usage?.promptTokens ?? null,
      outputTokens: r.usage?.completionTokens ?? null,
    };
  };
  const fd = openSync(output, 'wx', 0o600);
  try {
    const log = (kind, data) => {
      if (kind === 'measurement') records.push(data);
      writeSync(fd, JSON.stringify({ kind, data }) + '\n');
      if (['analysis_lock', 'batch_committed', 'commit'].includes(kind)) fsyncSync(fd);
    };
    await run(tasks, model, infer, log, AbortSignal.timeout(900000), 4);
    log('commit', { digest: digest(records) });
  } finally {
    closeSync(fd);
  }
} finally {
  await rm(path, { recursive: true, force: true });
}
