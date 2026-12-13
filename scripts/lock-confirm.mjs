import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { random } from '../dist/corpus/random.js';
import { digest } from '../dist/research.js';
import { packet } from './premise.mjs';
const root = process.argv[2];
const data = readFileSync(join(root, 'squad.json'));
if (
  createHash('sha256').update(data).digest('hex') !== '80a5225e94905956a6446d296ca1093975c4d3b3260f1d6c8f68bc2ab77182d8'
)
  throw Error('Wrong corpus');
const prior = ['first', 'pairs', 'review', 'judgment', 'disagreement', 'triage', 'premise'].flatMap((n) => {
  const q = JSON.parse(readFileSync(join(root, n, 'questions.json')));
  return q.items ?? q;
});
const seen = new Set(prior.map((t) => t.question ?? t.text.split('\n').at(-1)));
const seed = randomBytes(24).toString('hex'),
  rng = random(seed),
  tasks = [],
  keys = [];
const pool = rng
  .shuffle(JSON.parse(data).data)
  .map((a) => ({ article: digest(a.title).slice(0, 32), passages: rng.shuffle(a.paragraphs) }));
while (tasks.length < 256) {
  const before = tasks.length;
  for (const { article, passages } of pool) {
    while (passages.length) {
      const p = passages.pop();
      if (
        p.context.length > 1800 ||
        seen.has(p.context) ||
        prior.some((t) => t.passage === p.context || t.text?.startsWith(p.context + '\n'))
      )
        continue;
      const chosen = [true, false].map((b) =>
        rng
          .shuffle(p.qas)
          .find(
            (q) =>
              q.is_impossible === b && !seen.has(q.question) && q.question.length <= 512 && (b || q.answers.length),
          ),
      );
      if (!chosen.every(Boolean) || chosen[0].question === chosen[1].question) continue;
      seen.add(p.context);
      for (const q of chosen) {
        const id = digest([seed, q.id]).slice(0, 32);
        seen.add(q.question);
        tasks.push({ id, passage: p.context, question: q.question });
        keys.push({ id, pair: digest(p.context).slice(0, 32), article, answers: q.answers.map((a) => a.text) });
      }
      break;
    }
    if (tasks.length === 256) break;
  }
  if (before === tasks.length) throw Error('Insufficient passages');
}
const input = packet.parse(rng.shuffle(tasks)),
  dir = join(root, 'confirm');
mkdirSync(dir, { mode: 0o700 });
const save = (name, val) =>
  writeFileSync(join(dir, name + '.json'), JSON.stringify(val, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
const code = (names) => digest(names.map((f) => readFileSync(new URL(f + '.mjs', import.meta.url), 'utf8')));
save('questions', input);
save('keys', keys);
save('lock', {
  seed,
  assignment: digest(input),
  labels: digest(keys),
  prior: digest(prior),
  worker: code(['lock-premise', 'premise', 'budget', 'blind-budget']),
  analysis: code(['lock-confirm', 'score-premise']),
  primary:
    'Offline only. For literal direct answers, decline if both premise checks return UNKNOWN. Compare complete pairs to span-only by two-sided article sign test. Count individual gains and losses. No abstention for incomplete checks.',
  secondary:
    'Compare off alone, on alone and neutral review. Report total cost, latency, flag precision and capture. No activation.',
});
