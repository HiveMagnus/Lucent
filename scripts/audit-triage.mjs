// Secondary exact randomization check, holding the observed review count in each article fixed.
import { readFileSync as read } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { scoreTriage } from '../dist/triage.js';
import { digest } from '../dist/research.js';
const root = process.argv[2];
if (!root) throw Error('Expected private triage directory');
const file = (f) => read(join(root, f), 'utf8');
const q = JSON.parse(file('questions.json')),
  keys = JSON.parse(file('keys.json')),
  report = JSON.parse(file('report.json'));
const rows = file('receipts.jsonl')
  .trim()
  .split('\n')
  .map(JSON.parse)
  .filter((e) => e.kind === 'measurement')
  .map((e) => e.data);
assert.equal(report.commit, digest(rows));
const actual = scoreTriage(q, keys, rows);
for (const [k, v] of Object.entries(actual)) assert.equal(digest(report[k]), digest(v));
function combinations(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - i + 1)) / i;
  return result;
}
const candidates = rows
  .filter((r) => r.review !== 'skip')
  .map((r) => {
    const k = keys.find((k) => k.id === r.id);
    return { article: k.article, flag: r.conflict, unsupported: !k.answers.length };
  });
let distribution = [1],
  expected = 0;
for (const group of Map.groupBy(candidates, (c) => c.article).values()) {
  const n = group.length,
    m = group.filter((r) => r.unsupported).length,
    k = group.filter((r) => r.flag).length;
  expected += (k * m) / n;
  const next = Array(distribution.length + k).fill(0);
  for (let i = 0; i <= k; i++) {
    const probability = (combinations(m, i) * combinations(n - m, k - i)) / combinations(n, k);
    distribution.forEach((v, j) => (next[i + j] += v * probability));
  }
  distribution = next;
}
assert.ok(Math.abs(distribution.reduce((a, b) => a + b, 0) - 1) < 1e-9);
const observed = actual.flagged.unsupported;
console.log(
  JSON.stringify({
    analysis: 'post hoc, exact within-article randomization',
    observed,
    expected,
    upperTail: distribution.slice(observed).reduce((a, b) => a + b, 0),
  }),
);
