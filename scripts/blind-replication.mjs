import { readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { random } from '../dist/corpus/random.js';
import { replication, scoreReplication } from '../dist/replication.js';
import { digest } from '../dist/research.js';
const [action, source, prior, run] = process.argv.slice(2);
if (!run || !['lock', 'score'].includes(action))
  throw Error('Expected lock|score <gsm file> <excluded questions> <run directory>');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const save = (file, data) => write(join(run, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const get = (file) => JSON.parse(read(join(run, file), 'utf8'));
const code = digest([
  hash(read(new URL(import.meta.url))),
  ...['blind', 'replication', 'research', 'corpus/random', 'stats'].map((name) =>
    hash(read(new URL('../dist/' + name + '.js', import.meta.url))),
  ),
]);
if (action === 'lock') {
  const raw = read(source);
  if (hash(raw) !== '3730d312f6e3440559ace48831e51066acaca737f6eabec99bccb9e4b3c39d14')
    throw Error('Unexpected corpus');
  const prev = JSON.parse(read(prior, 'utf8'));
  const shape = (text) =>
    text
      .toLowerCase()
      .replace(/[\d.,]+/g, '#')
      .replace(/\s+/g, ' ')
      .trim();
  const seen = new Set(prev.map((q) => shape(q.text)));
  const seed = randomBytes(24).toString('hex'),
    cases = [],
    keys = [];
  for (const [index, line] of random(seed).shuffle([...raw.toString().trim().split('\n').entries()])) {
    const { question: text, answer } = JSON.parse(line);
    if (seen.has(shape(text)) || text.length > 2400) continue;
    const id = digest([seed, index]).slice(0, 32);
    seen.add(shape(text));
    cases.push({ id, text });
    keys.push({ id, index, value: Number(answer.split('####').at(-1).trim().replaceAll(',', '')) });
    if (cases.length === replication.n) break;
  }
  if (cases.length !== replication.n || keys.some((k) => !Number.isSafeInteger(k.value)))
    throw Error('Corpus mismatch');
  mkdirSync(run, { mode: 0o700 });
  save('questions.json', cases);
  save('keys.json', keys);
  save('lock.json', {
    replication,
    code,
    seed,
    assignment: digest(cases),
    labels: digest(keys),
    exclude: digest(prev),
    source: hash(raw),
    created: new Date().toISOString(),
  });
  console.log('Locked', cases.length, code);
} else {
  const lock = get('lock.json'),
    q = get('questions.json'),
    keys = get('keys.json');
  if (lock.code !== code || digest(q) !== lock.assignment || digest(keys) !== lock.labels) throw Error('Lock changed');
  const events = read(join(run, 'receipts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const rows = events.filter((r) => r.kind === 'measurement').map((r) => r.data);
  if (
    events[0].kind !== 'analysis_lock' ||
    events[0].data.assignment !== lock.assignment ||
    events.at(-1).kind !== 'commit' ||
    events.at(-1).data.digest !== digest(rows)
  )
    throw Error('Invalid commitment');
  const report = scoreReplication(q, keys, rows);
  save('report.json', { ...report, code, commit: digest(rows) });
  console.log(JSON.stringify(report));
}
