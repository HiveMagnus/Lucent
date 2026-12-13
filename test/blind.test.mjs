import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, readAnswer, runBlind, scoreBlind } from '../dist/blind.js';
import { runPairs, scorePairs } from '../dist/abstention.js';
import { runReview, scoreReview } from '../dist/review.js';
import { numericReply, runReplication, scoreReplication } from '../dist/replication.js';
import { digest } from '../dist/research.js';

const id = (s) => digest(s).slice(0, 32);
const model = 'Qwen4-35B-A3B';
const reply = (text) => ({ text, model, inputTokens: 10, outputTokens: 5 });
async function collect(run, questions, infer) {
  const events = [];
  await run(questions, model, infer, (kind, data) => events.push({ kind, data }), AbortSignal.timeout(5000), 4);
  assert.equal(events[0].kind, 'analysis_lock');
  assert.equal(events.at(-1).kind, 'batch_committed');
  return events.filter((e) => e.kind === 'measurement').map((e) => e.data);
}
test('restricted calculator checks decimal expressions, precedence, and refuses unsupported input', () => {
  assert.equal(calculate('-(9+1)*2 + 1.5 / 0.5'), -17);
  for (const raw of [
    '7',
    '2/0',
    '5*',
    '10 ** 3',
    '(1+2',
    'Math.max(2,3)',
    '2(3)',
    '2 2+1',
    '1e6+1',
    '2+3=4',
    '1+'.repeat(50) + '3',
  ])
    assert.equal(calculate(raw), null);
  assert.equal(readAnswer('3 * 7 = 24', true).checked, '21');
  assert.equal(numericReply('2 ** 3 = 8', 'expression').computed, null);
  assert.equal(numericReply('1. x\nFinal answer: $8', 'steps').stated, 8);
});
test('no labels accepted by inference; locked matrix and same-call comparisons', async () => {
  const q = [{ id: id(1), text: 'A six-pack costs three coins each. What is the total?' }];
  const k = [{ id: q[0].id, answers: ['18'], group: 'svamp' }];
  const calls = [];
  const infer = async (p) => {
    calls.push(p);
    return reply(p.includes('expression') ? '6 * 3 = 16' : '16');
  };
  await assert.rejects(collect(runBlind, [{ ...q[0], answers: ['18'] }], infer));
  assert.equal(calls.length, 0);
  const rows = await collect(runBlind, q, infer);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((p) => !p.includes('18')));
  const report = scoreBlind(q, k, rows.reverse());
  assert.equal(report.groups[0].checked, 1);
  assert.equal(report.groups[0].comparisons[2].wins, 1);
  assert.equal(report.supported, false);
  assert.throws(() => scoreBlind(q, k, [rows[0], rows[0], rows[1]]));
  assert.throws(() => scoreBlind([{ ...q[0], text: 'Changed question' }], k, rows));
});
test('replication detects modified values and losses against strong controls', async () => {
  const qs = Array.from({ length: 128 }, (_, i) => ({ id: id(i), text: 'fixture ' + i }));
  const rows = await collect(runReplication, qs, async (p) => reply(p.startsWith('Write') ? '2*4=9' : '8'));
  const keys = qs.map((q) => ({ id: q.id, value: 8 }));
  const r = scoreReplication(qs, keys, rows);
  assert.equal(r.primary.correct, 128);
  assert.equal(r.supported, false);
  assert.equal(r.primary.controls[2].wins, 128);
  rows.find((r) => r.arm === 'expression').computed = 9;
  assert.throws(() => scoreReplication(qs, keys, rows));
});
for (const [run, score] of [
  [runPairs, scorePairs],
  [runReview, scoreReview],
]) {
  test(run.name + ' checks paired questions, keeps coverage, and rejects missing receipts', async () => {
    const passage = 'Mira has a blue notebook.';
    const questions = ['Who owns the notebook?', 'Who manufactured the notebook?'].map((question, i) => ({
      id: id(i),
      passage,
      question,
    }));
    const keys = questions.map((q, i) => ({
      id: q.id,
      article: id('article'),
      pair: id(passage),
      split: 'primary',
      answers: i ? [] : ['Mira'],
    }));
    const infer = async (prompt) =>
      reply(prompt.includes('"candidate":') ? (prompt.includes('manufactured') ? 'NO' : 'YES') : 'Mira');
    const rows = await collect(run, questions, infer);
    const r = score(questions, keys, rows);
    assert.equal(r.supported, false);
    if (run === runPairs) assert.equal(r.primary.metrics[2].pairs, 1);
    else assert.equal(r.arms[3].correct, 1);
    assert.throws(() => score(questions, keys, rows.slice(1)));
    rows[0].prompts.pop();
    assert.throws(() => score(questions, keys, rows));
  });
}
test('cancellation, unknown models and unmetered calls do not complete', async () => {
  const qs = [{ id: id(2), text: 'fixture' }];
  for (const patch of [{ inputTokens: null }, { model: null }, { text: '' }])
    await assert.rejects(collect(runBlind, qs, async () => ({ ...reply('1'), ...patch })));
  await assert.rejects(
    runBlind(
      qs,
      model,
      async () => reply('1'),
      () => {},
      AbortSignal.abort(),
    ),
  );
});

import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('isolated CLI needs only the questions, persists a private commitment, and refuses overwrite', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'blind-fixture-'));
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    assert.equal(body.tools.length, 0);
    assert.equal(body.max_tokens, 96);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        model,
        choices: [{ message: { content: '12' } }],
        usage: { prompt_tokens: 30, completion_tokens: 2 },
      }),
    );
  });
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const questions = join(dir, 'questions.json'),
    output = join(dir, 'receipts.jsonl');
  await writeFile(questions, JSON.stringify([{ id: id('sample'), text: 'What is three times four?' }]));
  const execute = () =>
    promisify(execFile)(process.execPath, ['scripts/blind-infer.mjs', 'first', questions, output], {
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        LUCENT_LAB_MODEL_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
        LUCENT_LAB_API_KEY: 'fixture-token',
      },
    });
  await execute();
  const raw = await readFile(output, 'utf8');
  const events = raw.trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).data.digest, digest(events.filter((x) => x.kind === 'measurement').map((x) => x.data)));
  assert.equal((await stat(output)).mode & 0o077, 0);
  assert.ok(!raw.includes('fixture-token'));
  await assert.rejects(execute(), /EEXIST/);
  assert.equal(await readFile(output, 'utf8'), raw);
});
