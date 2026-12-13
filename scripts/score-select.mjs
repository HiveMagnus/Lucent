import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest } from '../dist/research.js';
import { exactMcNemar } from '../dist/stats.js';
import { model } from './budget.mjs';
import { packet, id } from './intent.mjs';
import { order, prompt, reconstruct } from './select-intent.mjs';
import { fromSummary, parseChoice } from './intent-diagnostics.mjs';
const kinds = ['original', 'tentative', 'conflict', 'undo', 'reject', 'resolved'];
const key = z
  .object({
    id,
    group: z.string().length(64),
    kind: z.enum(kinds),
    service: z.string().min(1),
    changed: z.union([z.literal(0), z.literal(1)]),
    retained: z.string().min(1),
    target: z.string().min(1).nullable(),
  })
  .strict();
const call = z
  .object({
    model: z.literal(model),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    ms: z.int().positive(),
    prompt: z.string().length(64),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    finish_reason: z.enum(['stop', 'length']),
    answer: z.string().max(16384),
  })
  .strict();
const row = z.object({ id, calls: z.record(z.string(), call) }).strict();
const count = (a, f) => a.filter(f).length;
const sum = (a, f) => a.reduce((n, x) => n + f(x), 0);
function unique(a) {
  const m = new Map(a.map((t) => [t.id, t]));
  if (m.size !== a.length) throw Error('Duplicate id');
  return m;
}
export function score(input, labels, events, design = { order, prompt }) {
  const tasks = packet.parse(input);
  unique(tasks);
  const keys = unique(z.array(key).length(tasks.length).parse(labels));
  const raw = events.slice(0, -1);
  if (digest(raw) !== events.at(-1)?.commit) throw Error('Bad receipt digest');
  const rows = unique(z.array(row).length(tasks.length).parse(raw));
  const results = tasks.map((t) => {
    const k = keys.get(t.id),
      c = rows.get(t.id)?.calls;
    if (!k || !c || digest(Object.keys(c)) !== digest(design.order(t))) throw Error('Missing or unordered decisions');
    for (const [m, x] of Object.entries(c))
      if (x.prompt !== digest(design.prompt(t, m))) throw Error('Prompt mismatch');
    const target =
      k.target === null
        ? 'ASK'
        : 'ABCD'[t.options.findIndex((p) => p[k.changed] === k.target && p[1 - k.changed] === k.retained)];
    if (
      !target ||
      ['tentative', 'conflict'].includes(k.kind) !== (target === 'ASK') ||
      new Set(t.options.map(digest)).size !== 4 ||
      [0, 1].some((i) => new Set(t.options.map((p) => p[i])).size !== 2)
    )
      throw Error('Invalid options');
    const decision = (pick, path, extraMs = 0) => {
      const option = pick ? t.options['ABCD'.indexOf(pick)] : null;
      return {
        ok: target === pick,
        invalid: !pick,
        ask: pick === 'ASK',
        lost: !!option && target !== 'ASK' && option[1 - k.changed] !== k.retained,
        stale: !!option && target !== 'ASK' && option[k.changed] !== k.target,
        calls: path.length,
        input: sum(path, (x) => x.input),
        output: sum(path, (x) => x.output),
        ms: sum(path, (x) => x.ms) + extraMs,
      };
    };
    const guided = decision(parseChoice(c.guided), [c.guided]);
    const policies = { guided };
    if (c.state) {
      const pick = fromSummary(t, c.state);
      policies.state = pick ? decision(pick, [c.state]) : decision(parseChoice(c.guided), [c.state, c.guided]);
      policies.selective = reconstruct(t) ? policies.state : guided;
    }
    if (design.extend) Object.assign(policies, design.extend(t, c, decision));
    return { t, k, policies };
  });
  const groups = Object.values(Object.groupBy(results, (r) => r.k.group));
  for (const g of groups) {
    const o = g.find((r) => r.k.kind === 'original');
    if (
      g.length !== kinds.length ||
      new Set(g.map((r) => r.k.kind)).size !== kinds.length ||
      !o ||
      g.some(
        (r) =>
          r.k.retained !== o.k.retained ||
          r.k.changed !== o.k.changed ||
          digest(r.t.fields) !== digest(o.t.fields) ||
          digest(r.t.options.map(digest).sort()) !== digest(o.t.options.map(digest).sort()) ||
          digest(r.t.turns.slice(0, o.t.turns.length)) !== digest(o.t.turns),
      )
    )
      throw Error('Bad group');
  }
  const pass = (g, m) => g.every((r) => r.policies[m].ok);
  const policies = {};
  for (const m of Object.keys(results[0].policies)) {
    const a = results.map((r) => ({ ...r.policies[m], kind: r.k.kind, open: r.k.target === null }));
    const times = a.map((x) => x.ms).sort((a, b) => a - b);
    const input = sum(a, (x) => x.input),
      output = sum(a, (x) => x.output);
    policies[m] = {
      correct: count(a, (x) => x.ok),
      groups: count(groups, (g) => pass(g, m)),
      byKind: Object.fromEntries(kinds.map((kind) => [kind, count(a, (x) => x.kind === kind && x.ok)])),
      settled: count(a, (x) => !x.open && x.ok),
      askedOnOpen: count(a, (x) => x.open && x.ask),
      premature: count(a, (x) => x.open && !x.ask && !x.invalid),
      interruptions: count(a, (x) => !x.open && x.ask),
      lost: count(a, (x) => x.lost),
      stale: count(a, (x) => x.stale),
      invalid: count(a, (x) => x.invalid),
      calls: sum(a, (x) => x.calls),
      input,
      output,
      perDecision: (input + output) / a.length,
      meanMs: sum(a, (x) => x.ms) / a.length,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    };
  }
  const comparisons = [];
  const names = Object.keys(policies);
  for (const [i, to] of names.entries())
    for (const from of names.slice(0, i)) {
      const wins = count(groups, (g) => pass(g, to) && !pass(g, from)),
        losses = count(groups, (g) => pass(g, from) && !pass(g, to));
      comparisons.push({
        from,
        to,
        wins,
        losses,
        p: exactMcNemar(wins, losses),
        repairs: count(results, (r) => r.policies[to].ok && !r.policies[from].ok),
        harms: count(results, (r) => r.policies[from].ok && !r.policies[to].ok),
      });
    }
  const all = raw.flatMap((r) => Object.values(r.calls));
  return {
    groups: groups.length,
    services: new Set(labels.map((x) => x.service)).size,
    decisions: tasks.length,
    calls: all.length,
    tokens: sum(all, (c) => c.input + c.output),
    truncated: count(all, (c) => c.finish_reason === 'length'),
    policies,
    comparisons,
  };
}
export function readStudy(dir) {
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  const input = JSON.parse(read('questions.json')),
    labels = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (digest(input) !== lock.assignment || digest(labels) !== lock.labels) throw Error('Lock mismatch');
  return [
    input,
    labels,
    read('rows.jsonl')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s)),
  ];
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(score(...readStudy(process.argv[2])), null, 2));
