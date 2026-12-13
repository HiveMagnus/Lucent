import { createHash, randomBytes } from 'node:crypto';
import { readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { random } from '../dist/corpus/random.js';
import { protocol, scoreTriage } from '../dist/triage.js';
import { blindPacket, risk, trainRisk } from '../dist/judgment.js';
import { digest } from '../dist/research.js';
const [action, source, excluded, run] = process.argv.slice(2);
if (!run || !['lock', 'score'].includes(action))
  throw Error('Expected lock|score <source file> <prior runs directory> <run directory>');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const save = (file, data) => write(join(run, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const get = (file) => JSON.parse(read(join(run, file), 'utf8'));
const code = digest([
  hash(read(new URL(import.meta.url))),
  ...['triage', 'disagreement', 'judgment', 'stats', 'corpus/random', 'research'].map((name) =>
    hash(read(new URL('../dist/' + name + '.js', import.meta.url))),
  ),
]);
if (action === 'lock') {
  const raw = read(source);
  if (hash(raw) !== '80a5225e94905956a6446d296ca1093975c4d3b3260f1d6c8f68bc2ab77182d8') throw Error('Wrong source');
  const prior = ['first', 'pairs', 'review'].flatMap((s) =>
    JSON.parse(read(join(excluded, s, 'questions.json'), 'utf8')),
  );
  prior.push(...JSON.parse(read(join(excluded, 'judgment', 'questions.json'), 'utf8')).items);
  prior.push(...JSON.parse(read(join(excluded, 'disagreement', 'questions.json'), 'utf8')).items);
  const seed = randomBytes(24).toString('hex'),
    rng = random(seed),
    questions = [],
    keys = [],
    seen = new Set(prior.map((r) => r.question ?? r.text.split('\n').at(-1)));
  const articles = rng.shuffle(JSON.parse(raw).data);
  if (articles.length !== 35) throw Error('Incorrect article count');
  for (const [i, article] of articles.entries()) {
    if (questions.length === 256) break;
    const before = questions.length;
    const split = 'primary';
    let n = 0;
    for (const p of rng.shuffle(article.paragraphs)) {
      if (
        p.context.length > 1800 ||
        prior.some((q) => q.passage === p.context || q.text?.startsWith(p.context + '\n')) ||
        seen.has(p.context)
      )
        continue;
      const selected = [false, true].map((flag) =>
        rng
          .shuffle(p.qas)
          .find(
            (q) =>
              q.is_impossible === flag &&
              q.question.length <= 512 &&
              !seen.has(q.question) &&
              (flag || q.answers.length > 0),
          ),
      );
      if (selected.some((q) => !q)) continue;
      seen.add(p.context);
      for (const q of selected) {
        const id = digest([seed, q.id]).slice(0, 32);
        seen.add(q.question);
        questions.push({ id, passage: p.context, question: q.question });
        keys.push({
          id,
          source: q.id,
          pair: digest(p.context).slice(0, 32),
          article: digest(article.title).slice(0, 32),
          answers: q.answers.map((a) => a.text),
          split,
        });
      }
      if (++n === 4) break;
    }
    if (n !== 4) {
      questions.length = before;
      keys.length = before;
    }
  }
  if (questions.length !== 256) throw Error('Incomplete sample');
  const load = (stage, file) => read(join(excluded, stage, file), 'utf8');
  const training = ['pairs', 'review'].flatMap((s) => JSON.parse(load(s, 'questions.json')));
  const labels = ['pairs', 'review'].flatMap((s) => JSON.parse(load(s, 'keys.json')));
  const weights = trainRisk(training, labels);
  const candidates = new Set(
    load('review', 'receipts.jsonl')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((e) => e.kind === 'measurement' && e.data.neutral !== 'skip')
      .map((e) => e.data.id),
  );
  const previous = training
    .filter((t) => candidates.has(t.id))
    .map((t) => risk(weights, t))
    .sort((a, b) => a - b);
  if (!previous.length) throw Error('No prior candidates');
  const threshold = previous[Math.floor(previous.length / 2)];
  const input = blindPacket.parse({ items: rng.shuffle(questions), weights, threshold });
  mkdirSync(run, { mode: 0o700 });
  save('questions.json', input);
  save('keys.json', keys);
  save('lock.json', {
    protocol,
    code,
    seed,
    assignment: digest(input),
    labels: digest(keys),
    exclude: digest(prior),
    training: digest([training, labels]),
    threshold,
    source: hash(raw),
    created: new Date().toISOString(),
  });
  console.log('Locked', input.items.length, 'questions', code);
} else {
  const lock = get('lock.json'),
    input = get('questions.json'),
    keys = get('keys.json');
  if (lock.code !== code || digest(input) !== lock.assignment || digest(keys) !== lock.labels)
    throw Error('Changed analysis');
  const events = read(join(run, 'receipts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const rows = events.filter((r) => r.kind === 'measurement').map((r) => r.data);
  if (
    events[0].kind !== 'analysis_lock' ||
    events[0].data.assignment !== lock.assignment ||
    events.at(-1).kind !== 'commit' ||
    events.at(-1).data.digest !== digest(rows) ||
    rows.some((r) => r.model !== 'Qwen4-35B-A3B')
  )
    throw Error('Uncommitted results');
  if (
    events.filter((e) => e.kind === 'error').length ||
    events.filter((e) => e.kind === 'prediction').length !== rows.length
  )
    throw Error('Incomplete evidence');
  for (const row of rows) {
    const prediction = events.findIndex((e) => e.kind === 'prediction' && e.data.id === row.id);
    const requests = events.filter((e) => e.kind === 'request' && e.data.id === row.id);
    if (
      prediction < 0 ||
      events[prediction].data.prediction !== row.prediction ||
      events[prediction].data.selected !== row.selected ||
      requests.length !== row.prompts.length ||
      requests.some((r) => events.indexOf(r) < prediction || r.data.digest !== row.prompts[r.data.k])
    )
      throw Error('Prediction or prompt mismatch');
  }
  const report = scoreTriage(input, keys, rows);
  save('report.json', { ...report, code, protocol, commit: digest(rows) });
  console.log(JSON.stringify(report));
}
