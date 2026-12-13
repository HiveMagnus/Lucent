import { readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { random } from '../dist/corpus/random.js';
import { definition, scoreBlind } from '../dist/blind.js';
import { digest } from '../dist/research.js';
const [action, dir, run] = process.argv.slice(2);
if (!dir || !run || !['lock', 'score'].includes(action))
  throw Error('Expected lock|score <source directory> <private run directory>');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const save = (file, data) => write(join(run, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const get = (file) => JSON.parse(read(join(run, file), 'utf8'));
const protocol = digest([
  hash(read(new URL(import.meta.url))),
  ...['blind', 'recognize', 'mechanism', 'stats', 'corpus/random', 'research'].map((name) =>
    hash(read(new URL('../dist/' + name + '.js', import.meta.url))),
  ),
]);
const sources = {
  'svamp.json': '5be77703a6d891ae476d7c082787ad361392aa02453b132516cdd5f4e7934e3e',
  'gsm.jsonl': '3730d312f6e3440559ace48831e51066acaca737f6eabec99bccb9e4b3c39d14',
  'squad.json': '80a5225e94905956a6446d296ca1093975c4d3b3260f1d6c8f68bc2ab77182d8',
};
if (action === 'lock') {
  const load = (file) => {
    const data = read(join(dir, file));
    if (hash(data) !== sources[file]) throw Error('Source checksum mismatch');
    return data.toString('utf8');
  };
  const seed = randomBytes(24).toString('hex'),
    rng = random(seed),
    questions = [],
    keys = [],
    seen = new Set(),
    contexts = new Set();
  function take(group, n, items) {
    let count = 0;
    for (const item of rng.shuffle(items)) {
      const { text, answers, source, context } = item;
      if (text.length > 2400 || seen.has(text) || (context && contexts.has(context))) continue;
      const id = digest([seed, group, source]).slice(0, 32);
      questions.push({ id, text });
      keys.push({ id, group, source, answers });
      seen.add(text);
      if (context) contexts.add(context);
      if (++count === n) break;
    }
    if (count !== n) throw Error('Insufficient cases');
  }
  take(
    'svamp',
    64,
    JSON.parse(load('svamp.json')).map((o) => ({
      text: o.Body.trim() + ' ' + o.Question.trim(),
      answers: [String(o.Answer)],
      source: o.ID,
    })),
  );
  take(
    'gsm',
    64,
    load('gsm.jsonl')
      .trim()
      .split('\n')
      .map((line, i) => {
        const o = JSON.parse(line);
        return { text: o.question, answers: [o.answer.split('####').at(-1).trim().replaceAll(',', '')], source: i };
      }),
  );
  const reading = JSON.parse(load('squad.json')).data.flatMap((d) =>
    d.paragraphs.flatMap((p) =>
      p.qas.map((q) => ({
        source: q.id,
        text: p.context + '\n' + q.question,
        context: hash(p.context),
        missing: q.is_impossible,
        answers: q.is_impossible ? ['UNKNOWN'] : q.answers.map((a) => a.text),
      })),
    ),
  );
  take(
    'reading',
    32,
    reading.filter((q) => !q.missing),
  );
  take(
    'missing',
    32,
    reading.filter((q) => q.missing),
  );
  const shuffled = rng.shuffle(questions);
  mkdirSync(run, { mode: 0o700 });
  save('questions.json', shuffled);
  save('keys.json', keys);
  save('lock.json', {
    seed,
    sources,
    protocol,
    definition,
    model: 'Qwen4-35B-A3B',
    questions: digest(shuffled),
    keys: digest(keys),
    created: new Date().toISOString(),
  });
  console.log('Locked', questions.length, 'cases', protocol);
} else {
  const lock = get('lock.json'),
    q = get('questions.json'),
    k = get('keys.json');
  if (protocol !== lock.protocol || digest(q) !== lock.questions || digest(k) !== lock.keys)
    throw Error('Lock mismatch');
  const records = read(join(run, 'receipts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const first = records[0],
    last = records.at(-1),
    rows = records.filter((r) => r.kind === 'measurement').map((r) => r.data);
  if (
    first.kind !== 'analysis_lock' ||
    first.data.assignment !== lock.questions ||
    first.data.model !== lock.model ||
    last.kind !== 'commit' ||
    last.data.digest !== digest(rows) ||
    rows.some((r) => r.model !== lock.model)
  )
    throw Error('Invalid inference commitment');
  const report = scoreBlind(q, k, rows);
  save('report.json', { ...report, protocol, receipts: last.data.digest, sources });
  console.log(JSON.stringify(report));
}
