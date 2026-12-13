import { createHash, randomBytes } from 'node:crypto';
import { readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { random } from '../dist/corpus/random.js';
import { protocol, scoreMeaning } from '../dist/meaning.js';
import { digest } from '../dist/research.js';
const [action, source, run] = process.argv.slice(2);
if (!run || !['lock', 'score'].includes(action)) throw Error('Expected lock|score <SNLI test jsonl> <run directory>');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const save = (file, data) => write(join(run, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const get = (file) => JSON.parse(read(join(run, file), 'utf8'));
const code = digest([
  hash(read(new URL(import.meta.url))),
  ...['meaning', 'stats', 'corpus/random', 'research'].map((name) =>
    hash(read(new URL('../dist/' + name + '.js', import.meta.url))),
  ),
]);
if (action === 'lock') {
  const raw = read(source);
  if (hash(raw) !== '19791633606945e9bfb33a3a45b5e7b2793963fd01b310f8edfd45950c4d8caf') throw Error('Wrong source');
  const seed = randomBytes(24).toString('hex'),
    rng = random(seed),
    questions = [],
    keys = [],
    seen = new Set();
  const prior = JSON.parse(read(join(run, '../relations/questions.json'), 'utf8'));
  for (const t of prior) {
    seen.add(t.premise);
    seen.add(t.hypothesis);
  }
  const records = raw
    .toString()
    .trim()
    .split('\n')
    .map((line, index) => ({ ...JSON.parse(line), index }));
  for (const [premise, group] of rng.shuffle([...Map.groupBy(records, (r) => r.premise)])) {
    if (seen.has(premise)) continue;
    const selected = [0, 1, 2].map((label) =>
      rng.shuffle(group).find((r) => r.label === label && !seen.has(r.hypothesis)),
    );
    if (selected.some((r) => !r) || new Set(selected.map((r) => r.hypothesis)).size !== 3) continue;
    for (const r of selected) {
      seen.add(r.hypothesis);
      const id = digest([seed, r.index]).slice(0, 32);
      questions.push({ id, premise, hypothesis: r.hypothesis });
      keys.push({
        id,
        source: r.index,
        group: digest(premise).slice(0, 32),
        target: ['entailment', 'neutral', 'contradiction'][r.label],
      });
    }
    if (questions.length === protocol.n * 3) break;
  }
  if (questions.length !== protocol.n * 3) throw Error('Incomplete sample');
  const input = rng.shuffle(questions);
  mkdirSync(run, { mode: 0o700 });
  save('questions.json', input);
  save('keys.json', keys);
  save('lock.json', {
    protocol,
    code,
    seed,
    exclude: digest(prior),
    assignment: digest(input),
    labels: digest(keys),
    source: hash(raw),
    created: new Date().toISOString(),
  });
  console.log('Locked', input.length, code);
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
    events.at(-1).data.digest !== digest(rows)
  )
    throw Error('Uncommitted results');
  const report = scoreMeaning(input, keys, rows);
  save('report.json', { ...report, code, commit: digest(rows) });
  console.log(JSON.stringify(report));
}
