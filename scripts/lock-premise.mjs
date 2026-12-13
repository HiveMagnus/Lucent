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
  throw Error('Corpus mismatch');
const prior = ['first', 'pairs', 'review', 'judgment', 'disagreement', 'triage'].flatMap((n) => {
  const q = JSON.parse(readFileSync(join(root, n, 'questions.json')));
  return q.items ?? q;
});
const seen = new Set(prior.map((t) => t.question ?? t.text.split('\n').at(-1)));
const seed = randomBytes(24).toString('hex'),
  rng = random(seed),
  tasks = [],
  keys = [];
for (const a of rng.shuffle(JSON.parse(data).data)) {
  let n = 0;
  for (const p of rng.shuffle(a.paragraphs)) {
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
          (q) => q.is_impossible === b && !seen.has(q.question) && q.question.length <= 512 && (b || q.answers.length),
        ),
    );
    if (!chosen.every(Boolean) || chosen[0].question === chosen[1].question) continue;
    seen.add(p.context);
    for (const q of chosen) {
      const id = digest([seed, q.id]).slice(0, 32);
      seen.add(q.question);
      tasks.push({ id, passage: p.context, question: q.question });
      keys.push({
        id,
        pair: digest(p.context).slice(0, 32),
        article: digest(a.title).slice(0, 32),
        answers: q.answers.map((a) => a.text),
      });
    }
    if (++n === 5) break;
  }
}
const input = packet.parse(rng.shuffle(tasks));
if (input.length < 200) throw Error('Too few pairs');
const dir = join(root, 'premise');
mkdirSync(dir, { mode: 0o700 });
const save = (name, val) =>
  writeFileSync(join(dir, name + '.json'), JSON.stringify(val, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
save('questions', input);
save('keys', keys);
save('lock', {
  seed,
  assignment: digest(input),
  labels: digest(keys),
  prior: digest(prior),
  worker: digest(
    ['lock-premise', 'premise', 'budget', 'blind-budget'].map((f) =>
      readFileSync(new URL(f + '.mjs', import.meta.url), 'utf8'),
    ),
  ),
  primary:
    'On identical literal candidates from a single reasoning-off direct answer, compare UNKNOWN flags from the same premise prompt with reasoning on vs off. Report unsupported precision, capture, false alarms and paired changes. Incomplete calls never flag or reject.',
  secondary:
    'Compare neutral and evidence review with reasoning off. Simulate retaining candidates except on NO. Report complete pairs, individual repairs and losses, total tokens and serial times. Exploratory intersection of both flags. No live activation.',
});
console.log(input.length);
