import { scoreTriage } from '../dist/triage.js';
// Verify the archived runs offline. Never print questions, model responses or labels.
import assert from 'node:assert/strict';
import { readFileSync as read, existsSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../dist/research.js';
import { scoreBlind } from '../dist/blind.js';
import { scorePairs } from '../dist/abstention.js';
import { scoreReplication } from '../dist/replication.js';
import { scoreReview } from '../dist/review.js';

import { scoreDisagreement } from '../dist/disagreement.js';
import { scoreMeaning } from '../dist/meaning.js';
import { scoreRelations } from '../dist/relations.js';
import { blindPacket, scoreJudgment, trainRisk, risk } from '../dist/judgment.js';
const root = process.argv[2];
if (!root) throw Error('Expected private campaign root');
const seen = new Set(),
  paragraphs = new Set(),
  sources = new Set();
let calls = 0,
  questions = 0;
for (const [name, score] of Object.entries({
  first: scoreBlind,
  pairs: scorePairs,
  retest: scoreReplication,
  review: scoreReview,
  ...(existsSync(join(root, 'judgment', 'lock.json')) ? { judgment: scoreJudgment } : {}),
  ...(existsSync(join(root, 'relations', 'lock.json')) ? { relations: scoreRelations } : {}),
  ...(existsSync(join(root, 'disagreement', 'lock.json')) ? { disagreement: scoreDisagreement } : {}),
  ...(existsSync(join(root, 'meaning', 'lock.json')) ? { meaning: scoreMeaning } : {}),
  ...(existsSync(join(root, 'triage', 'lock.json')) ? { triage: scoreTriage } : {}),
})) {
  const isRisk = ['judgment', 'disagreement', 'triage'].includes(name);
  const isNli = ['relations', 'meaning'].includes(name);
  const file = (f) => read(join(root, name, f), 'utf8');
  const packet = JSON.parse(file('questions.json')),
    keys = JSON.parse(file('keys.json')),
    lock = JSON.parse(file('lock.json')),
    report = JSON.parse(file('report.json'));
  const input = isRisk ? packet.items : packet;
  if (isRisk) {
    const prior = (stage, f) => read(join(root, stage, f), 'utf8');
    const train = ['pairs', 'review'].flatMap((s) => JSON.parse(prior(s, 'questions.json')));
    const labels = ['pairs', 'review'].flatMap((s) => JSON.parse(prior(s, 'keys.json')));
    assert.equal(lock.training, digest([train, labels]));
    assert.deepEqual(trainRisk(train, labels), packet.weights);
    const candidates = prior('review', 'receipts.jsonl')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((r) => r.kind === 'measurement' && r.data.neutral !== 'skip')
      .map((r) => r.data.id);
    const scores = train
      .filter((t) => candidates.includes(t.id))
      .map((t) => risk(packet.weights, t))
      .sort((a, b) => a - b);
    assert.equal(packet.threshold, scores[Math.floor(scores.length / 2)]);
  }
  assert.equal(digest(packet), lock.assignment ?? lock.questions);
  assert.equal(digest(keys), lock.labels ?? lock.keys);
  assert.equal(
    digest(input),
    digest(
      input.map((q) =>
        isNli
          ? { id: q.id, premise: q.premise, hypothesis: q.hypothesis }
          : q.passage === undefined
            ? { id: q.id, text: q.text }
            : { id: q.id, passage: q.passage, question: q.question },
      ),
    ),
  );
  const next = new Set();
  for (const q of input) {
    const text = isNli ? q.premise + '\n' + q.hypothesis : (q.text ?? q.passage + '\n' + q.question);
    const fingerprint = digest(text);
    assert.ok(!seen.has(fingerprint), 'Repeated item');
    seen.add(fingerprint);
    if (q.passage || text.includes('\n')) {
      const p = digest(q.passage ?? text.split('\n').slice(0, -1).join('\n'));
      if (q.passage || isNli) assert.ok(!paragraphs.has(p), 'Passage repeated between studies');
      next.add(p);
    }
  }
  for (const p of next) paragraphs.add(p);
  for (const k of keys) {
    const category = isNli ? 'snli' : (k.group ?? (name === 'retest' ? 'gsm' : 'squad'));
    const source = (['missing', 'reading'].includes(category) ? 'squad' : category) + ':' + (k.index ?? k.source);
    assert.ok(!sources.has(source), 'Repeated source item');
    sources.add(source);
  }
  const events = file('receipts.jsonl').trim().split('\n').map(JSON.parse);
  assert.equal(events[0].kind, 'analysis_lock');
  const validated = name === 'judgment' ? blindPacket.parse(packet) : packet;
  assert.deepStrictEqual(validated, packet);
  assert.equal(events[0].data.assignment, digest(validated));
  assert.equal(events.at(-1).kind, 'commit');
  assert.equal(events.filter((e) => e.kind === 'commit').length, 1);
  const rows = events.filter((e) => e.kind === 'measurement').map((e) => e.data);
  assert.equal(digest(rows), events.at(-1).data.digest);
  assert.equal(digest(rows), report.commit ?? report.receipts);
  const requests = events.filter((e) => e.kind === 'request').map((e) => e.data);
  assert.ok(Object.values(Object.groupBy(requests, (r) => r.batch)).every((batch) => batch.length <= 96));
  const pending = new Set(),
    predictions = new Map();
  for (const e of events.slice(1, -1)) {
    const d = e.data;
    if (isRisk && e.kind === 'prediction') {
      assert.ok(!predictions.has(d.id));
      predictions.set(d.id, d);
    } else if (e.kind === 'request') {
      if (isRisk) assert.ok(predictions.has(d.id));
      const tag = d.id + '/' + (d.arm ?? d.variant ?? d.condition ?? d.pass ?? d.k);
      assert.ok(!pending.has(tag));
      pending.add(tag);
    } else if (e.kind === 'measurement') {
      assert.equal(d.model, events[0].data.model);
      if (isRisk) {
        assert.deepEqual(predictions.get(d.id), { id: d.id, prediction: d.prediction, selected: d.selected });
      }
      if (name === 'meaning') {
        for (const arm of ['direct', 'check']) {
          assert.ok(pending.delete(d.id + '/' + arm));
          assert.equal(requests.find((r) => r.id === d.id && r.arm === arm)?.promptDigest, d[arm].promptDigest);
        }
      } else if (d.prompts) {
        for (const [j, hash] of d.prompts.entries()) {
          const i = name === 'pairs' ? j + 1 : j;
          assert.ok(pending.delete(d.id + '/' + i));
          assert.equal(requests.find((r) => r.id === d.id && (r.pass ?? r.condition ?? r.k) === i)?.digest, hash);
        }
      } else {
        assert.ok(pending.delete(d.id + '/' + (d.arm ?? d.variant)));
        assert.equal(
          requests.find((r) => r.id === d.id && (r.arm ?? r.variant) === (d.arm ?? d.variant))?.promptDigest,
          d.promptDigest,
        );
      }
    } else if (e.kind === 'batch_committed') assert.equal(pending.size, 0);
    else throw Error('Unexpected event');
  }
  assert.equal(pending.size, 0);
  assert.equal(
    requests.length,
    rows.reduce((n, row) => n + (name === 'meaning' ? 2 : (row.prompts?.length ?? 1)), 0),
  );
  const recomputed = score(packet, keys, rows);
  for (const [k, v] of Object.entries(recomputed)) assert.equal(digest(v), digest(report[k]), 'Changed ' + k);
  calls += requests.length;
  questions += input.length;
  console.log(name, input.length, 'questions', requests.length, 'calls', digest(recomputed));
}
console.log({ questions, calls });
