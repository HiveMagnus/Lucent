import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { exactMcNemar } from '../dist/stats.js';
import { model } from './budget.mjs';
import { choice, choiceOrder } from './intent-choice.mjs';
import { scoreIntent } from './score-intent.mjs';
import { id, summary } from './intent.mjs';
export function parseChoice(c, extra = false) {
  if (c.finish_reason !== 'stop') return '';
  const s = c.answer.trim().split('\n')[0].trim().toUpperCase();
  const match = /^(?:\*\*([A-E]|ASK)\*\*|`([A-E]|ASK)`|([A-E]|ASK))[.!]?$/.exec(s);
  const label = match?.slice(1).find(Boolean) ?? '';
  return label === 'E' ? (extra ? 'ASK' : '') : label;
}
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
export function fromSummary(t, c) {
  const fields = new Map();
  for (const line of summary(c).split('\n')) {
    const m = /^([a-z_]+)\s*=\s*(.+)$/i.exec(line.trim());
    if (!m || fields.has(m[1].toLowerCase())) return '';
    fields.set(m[1].toLowerCase(), norm(m[2]));
  }
  const values = t.fields.map((f) => fields.get(f));
  if (fields.size !== 2 || !values.every(Boolean)) return '';
  if (values.includes('undecided')) return 'ASK';
  const i = t.options.findIndex((pair) => pair.every((v, j) => norm(v) === values[j]));
  return 'ABCD'[i] ?? '';
}
const call = z
  .object({
    model: z.literal(model),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    ms: z.int().positive(),
    prompt: z.string(),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    finish_reason: z.enum(['stop', 'length']),
    answer: z.string().max(16384),
  })
  .strict();
const count = (a, fn) => a.filter(fn).length;
export function diagnostics(tasks, keys, events, controls) {
  scoreIntent(tasks, keys, events);
  const raw = controls.slice(0, -1);
  if (digest(raw) !== controls.at(-1)?.commit) throw Error('Bad control digest');
  const rows = z
    .array(z.object({ id, calls: z.record(z.string(), call) }).strict())
    .length(tasks.length)
    .parse(raw);
  const extra = new Map(rows.map((r) => [r.id, r.calls])),
    base = new Map(events.slice(0, -1).map((r) => [r.id, r.calls])),
    labels = new Map(keys.map((k) => [k.id, k]));
  const modes = ['latest', 'history', 'guided', 'state', 'lookup', 'fallback', 'historyE', 'guidedE'];
  const results = tasks.map((t) => {
    const k = labels.get(t.id),
      c = base.get(t.id),
      e = extra.get(t.id);
    if (
      !e ||
      digest(Object.keys(e)) !== digest(choiceOrder(t)) ||
      Object.keys(e).some((m) => e[m].prompt !== digest(choice(t, m)))
    )
      throw Error('Wrong control');
    const expected =
      k.target === null
        ? 'ASK'
        : 'ABCD'[t.options.findIndex((p) => p[k.changed] === k.target && p[1 - k.changed] === k.retained)];
    const actions = {
      latest: [c.latest],
      history: [c.history],
      guided: [c.guided],
      state: [c.state, c.apply],
      lookup: [c.state],
      fallback: fromSummary(t, c.state) ? [c.state] : [c.state, c.guided],
      historyE: [e.history],
      guidedE: [e.guided],
    };
    const scores = {};
    for (const mode of modes) {
      const path = actions[mode];
      const pick =
        mode === 'lookup' || (mode === 'fallback' && path.length === 1)
          ? fromSummary(t, c.state)
          : mode === 'state' && !summary(c.state)
            ? ''
            : parseChoice(path.at(-1), mode.endsWith('E'));
      const option = t.options['ABCD'.indexOf(pick)];
      scores[mode] = {
        calls: path.length,
        ok: expected === pick,
        invalid: !pick,
        ask: pick === 'ASK',
        lost: !!pick && !!option && k.target !== null && option[1 - k.changed] !== k.retained,
        wrong: !!pick && !!option && k.target !== null && option[k.changed] !== k.target,
        ms: path.reduce((s, x) => s + x.ms, 0),
        tokens: path.reduce((s, x) => s + x.input + x.output, 0),
      };
    }
    return { k, ...scores };
  });
  const groups = Object.values(Object.groupBy(results, (r) => r.k.group));
  const pass = (g, m) => g.every((r) => r[m].ok);
  const policies = {};
  for (const m of modes) {
    const sum = (f) => results.reduce((s, r) => s + f(r[m]), 0);
    const tokens = sum((x) => x.tokens);
    policies[m] = {
      calls: sum((x) => x.calls),
      correct: count(results, (r) => r[m].ok),
      groups: count(groups, (g) => pass(g, m)),
      byKind: ['original', 'repair', 'conflict', 'resolved'].map((kind) =>
        count(results, (r) => r.k.kind === kind && r[m].ok),
      ),
      invalid: count(results, (r) => r[m].invalid),
      wrongUpdate: count(results, (r) => r[m].wrong),
      lostConstraint: count(results, (r) => r[m].lost),
      unnecessaryAsk: count(results, (r) => r.k.target !== null && r[m].ask),
      tokens,
      perDecision: tokens / tasks.length,
      meanMs: sum((x) => x.ms) / tasks.length,
      p95Ms: results.map((r) => r[m].ms).sort((a, b) => a - b)[Math.ceil(0.95 * tasks.length) - 1],
    };
  }
  const comparisons = ['history', 'guided', 'historyE', 'guidedE', 'lookup'].map((m) => {
    const wins = count(groups, (g) => pass(g, 'state') && !pass(g, m)),
      losses = count(groups, (g) => !pass(g, 'state') && pass(g, m));
    return {
      from: m,
      to: 'state',
      wins,
      losses,
      p: exactMcNemar(wins, losses),
      repairs: count(results, (r) => r.state.ok && !r[m].ok),
      harms: count(results, (r) => !r.state.ok && r[m].ok),
    };
  });
  return { extraCalls: raw.length * 2, policies, comparisons };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (f) => readFileSync(join(process.argv[2], f), 'utf8');
  const events = (f) =>
    read(f)
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
  const tasks = JSON.parse(read('questions.json')),
    labels = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(tasks) !== lock.assignment || digest(labels) !== lock.labels) throw Error('Wrong assignment');
  console.log(JSON.stringify(diagnostics(tasks, labels, events('rows.jsonl'), events('control.jsonl')), null, 2));
}
