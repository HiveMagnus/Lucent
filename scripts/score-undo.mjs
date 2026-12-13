import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateScope } from './score-scoped.mjs';
import { prepare } from './temporal.mjs';
import { resolveUndo } from './resolve-undo.mjs';
import { parseChoice, fromSummary } from './intent-diagnostics.mjs';
import { digest } from '../dist/research.js';
import { exactMcNemar } from '../dist/stats.js';
const dir = process.argv[2];
const baseline = await evaluateScope(dir);
const read = (f) => readFileSync(join(dir, f), 'utf8');
const tasks = JSON.parse(read('questions.json')),
  labels = JSON.parse(read('keys.json')),
  meta = JSON.parse(read('metadata.json'));
const rows = new Map(
  read('rows.jsonl')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
    .slice(0, -1)
    .map((r) => [r.id, r.calls]),
);
const cases = [];
for (const t of tasks) {
  const c = rows.get(t.id),
    k = labels.find((k) => k.id === t.id);
  const want = k.target === null ? 'ASK' : 'ABCD'[t.options.findIndex((o) => digest(o) === digest(k.target))];
  const { log } = await prepare(t);
  const result = resolveUndo(t, log, c.operation.finish_reason === 'stop' ? c.operation.answer : '');
  const choice = result.pick || parseChoice(c.guided);
  const path = result.pick ? [c.operation] : [c.operation, c.guided];
  cases.push({
    k,
    ok: choice === want,
    state: (fromSummary(t, c.state) || parseChoice(c.guided)) === want,
    asked: choice === 'ASK',
    invalid: !choice,
    fallback: !result.pick,
    ms: path.reduce((s, x) => s + x.ms, meta[t.id].ms),
    tokens: path.reduce((s, x) => s + x.input + x.output, 0),
  });
}
const count = (a, f) => a.filter(f).length;
const sum = (f) => cases.reduce((s, r) => s + f(r), 0);
const groups = Object.values(Object.groupBy(cases, (r) => r.k.group));
const undo = (r) => ['older', 'latest'].includes(r.k.kind);
function compare(filter) {
  const pass = (g, m) => g.filter(filter).every((r) => r[m]);
  const wins = count(groups, (g) => pass(g, 'ok') && !pass(g, 'state')),
    losses = count(groups, (g) => !pass(g, 'ok') && pass(g, 'state'));
  return {
    correct: count(groups, (g) => pass(g, 'ok')),
    state: count(groups, (g) => pass(g, 'state')),
    wins,
    losses,
    p: exactMcNemar(wins, losses),
  };
}
const ms = cases.map((r) => r.ms).sort((a, b) => a - b);
const report = {
  decisions: cases.length,
  groups: groups.length,
  correct: count(cases, (r) => r.ok),
  complete: compare(() => true),
  bothUndo: compare(undo),
  byKind: Object.fromEntries(
    ['older', 'latest', 'open', 'keep', 'accept'].map((k) => [k, count(cases, (r) => r.k.kind === k && r.ok)]),
  ),
  undoByForm: Object.fromEntries(
    ['field', 'value', 'ordinal'].map((k) => [k, count(cases, (r) => r.k.form === k && undo(r) && r.ok)]),
  ),
  unnecessary: count(cases, (r) => r.k.target && r.asked),
  invalid: count(cases, (r) => r.invalid),
  fallback: count(cases, (r) => r.fallback),
  tokens: sum((r) => r.tokens),
  tokensPerDecision: sum((r) => r.tokens) / cases.length,
  meanMs: sum((r) => r.ms) / cases.length,
  p95Ms: ms[Math.ceil(ms.length * 0.95) - 1],
  repairs: count(cases, (r) => r.ok && !r.state),
  harms: count(cases, (r) => !r.ok && r.state),
};
if (
  report.complete.state !== baseline.policies.state.complete ||
  report.bothUndo.state !== baseline.policies.state.bothUndo
)
  throw Error('Control mismatch');
console.log(JSON.stringify(report, null, 2));
