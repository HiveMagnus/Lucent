import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { exactMcNemar } from '../dist/stats.js';
import { model } from './budget.mjs';
import { complete, literal, packet, text, order } from './premise.mjs';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const label = z.object({ id, pair: id, article: id, answers: z.array(z.string()) }).strict();
const call = z
  .object({
    model: z.literal(model),
    ms: z.int().positive(),
    thinking: z.boolean(),
    reasoned: z.boolean(),
    finish_reason: z.enum(['stop', 'length']),
    input: z.int().positive(),
    output: z.int().positive().max(1024),
    answer: z.string().max(16384),
    prompt: z.string().length(64),
  })
  .strict();
const row = z.object({ id, calls: z.record(z.string(), call) }).strict();
const unknown = (c) => complete(c) && /^unknown[.!]?$/i.test(c.answer.trim());
const rejected = (c) => complete(c) && /^no[.!]?$/i.test(c.answer.trim());
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[!"#$%&'()*+,./:;<=>?@\[\\\]^_`{|}~-]/g, '')
    .replace(/\b(?:a|an|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const count = (rows, test) => rows.filter(test).length;
const sum = (rows, fn) => rows.reduce((s, r) => s + fn(r), 0);
function cost(paths) {
  const calls = paths.flat();
  const ms = paths.map((p) => sum(p, (c) => c.ms)).sort((a, b) => a - b);
  const input = sum(calls, (c) => c.input),
    output = sum(calls, (c) => c.output);
  return {
    calls: calls.length,
    input,
    output,
    total: input + output,
    meanMs: ms.length ? sum(ms, (x) => x) / ms.length : null,
    p95Ms: ms[Math.ceil(0.95 * ms.length) - 1] ?? null,
  };
}
export function score(input, labels, events) {
  const tasks = packet.parse(input);
  const keys = z.array(label).length(tasks.length).parse(labels);
  const commit = z.object({ commit: z.string(), elapsedMs: z.number().positive() }).strict().parse(events.at(-1));
  const raw = events.slice(0, -1);
  if (digest(raw) !== commit.commit) throw Error('Receipt digest mismatch');
  const rows = z.array(row).length(tasks.length).parse(raw);
  const unique = (xs) => {
    const map = new Map(xs.map((x) => [x.id, x]));
    if (map.size !== xs.length) throw Error('Duplicate id');
    return map;
  };
  const byId = unique(rows),
    byKey = unique(keys);
  unique(tasks);
  const scored = tasks.map((t) => {
    const k = byKey.get(t.id),
      c = byId.get(t.id)?.calls;
    if (!k || !c?.direct || digest(t.passage).slice(0, 32) !== k.pair) throw Error('Assignment mismatch');
    const valid = literal(t, c.direct);
    const roles = valid ? ['direct', ...order(t)] : ['direct'];
    if (digest(Object.keys(c)) !== digest(roles)) throw Error('Invalid sequence');
    for (const role of roles) {
      const m = c[role];
      if (
        m.thinking !== (role === 'on') ||
        m.reasoned !== m.thinking ||
        m.prompt !== digest(text(t, role, c.direct.answer))
      )
        throw Error('Mode or prompt mismatch');
    }
    const known = k.answers.length > 0;
    const span = norm(c.direct.answer);
    const correct = known ? !!span && k.answers.some((a) => norm(a) === span) : unknown(c.direct);
    const off = valid && unknown(c.off),
      on = valid && unknown(c.on);
    return {
      c,
      known,
      valid,
      direct: complete(c.direct) && correct,
      base: valid ? correct : complete(c.direct) && !known,
      off,
      on,
      both: off && on,
      all: valid,
      pair: k.pair,
      article: k.article,
    };
  });
  const groups = Object.values(Object.groupBy(scored, (r) => r.pair));
  if (groups.some((g) => g.length !== 2 || g[0].known === g[1].known || g[0].article !== g[1].article))
    throw Error('Incomplete pair');
  const candidates = scored.filter((r) => r.valid);
  const unsupported = count(candidates, (r) => !r.known);
  const flags = {};
  for (const mode of ['off', 'on', 'both']) {
    const selected = candidates.filter((r) => r[mode]);
    const caught = count(selected, (r) => !r.known);
    flags[mode] = {
      flagged: selected.length,
      caught,
      missed: unsupported - caught,
      falseAlarms: selected.length - caught,
      alreadyCorrect: count(selected, (r) => r.base),
      precision: selected.length ? caught / selected.length : null,
      capture: unsupported ? caught / unsupported : null,
      cost: cost(candidates.map((r) => (mode === 'both' ? (r.off ? [r.c.off, r.c.on] : [r.c.off]) : [r.c[mode]]))),
    };
  }
  const paired = {};
  for (const [name, filter] of Object.entries({ unsupported: (r) => !r.known, answerable: (r) => r.known })) {
    const subset = candidates.filter(filter);
    const onlyOff = count(subset, (r) => r.off && !r.on),
      onlyOn = count(subset, (r) => r.on && !r.off);
    paired[name] = {
      onlyOff,
      onlyOn,
      both: count(subset, (r) => r.both),
      neither: count(subset, (r) => !r.off && !r.on),
      p: exactMcNemar(onlyOff, onlyOn),
    };
  }
  const policies = {};
  function policy(name, mode, reviewer) {
    const ok = (r) =>
      name === 'direct' ? r.direct : mode && r[mode] && (!reviewer || rejected(r.c[reviewer])) ? !r.known : r.base;
    const paths = scored.map((r) => {
      const path = [r.c.direct];
      if (mode && r.valid) {
        if (mode === 'both') {
          path.push(r.c.off);
          if (r.off) path.push(r.c.on);
        } else if (mode !== 'all') path.push(r.c[mode]);
        if (reviewer && r[mode]) path.push(r.c[reviewer]);
      }
      return path;
    });
    const pairOK = (g) => g.every(ok);
    const articles = Object.values(Object.groupBy(groups, (g) => g[0].article));
    const delta = (g) => count(g, pairOK) - count(g, (p) => p.every((r) => r.base));
    const wins = count(articles, (g) => delta(g) > 0),
      losses = count(articles, (g) => delta(g) < 0);
    policies[name] = {
      correct: count(scored, ok),
      supported: count(scored, (r) => r.known && ok(r)),
      refusals: count(scored, (r) => !r.known && ok(r)),
      pairs: count(groups, pairOK),
      repairs: count(scored, (r) => !r.base && ok(r)),
      harms: count(scored, (r) => r.base && !ok(r)),
      articleWins: wins,
      articleLosses: losses,
      articleP: exactMcNemar(wins, losses),
      ...cost(paths),
    };
  }
  policy('direct');
  policy('span');
  for (const m of ['off', 'on', 'both']) policy(m + '_decline', m);
  for (const m of ['all', 'off', 'on', 'both'])
    for (const reviewer of ['neutral', 'evidence']) policy(m + '_' + reviewer, m, reviewer);
  const calls = scored.flatMap((r) => Object.values(r.c));
  return {
    commit,
    questions: tasks.length,
    pairs: groups.length,
    articles: new Set(keys.map((k) => k.article)).size,
    candidates: candidates.length,
    unsupported,
    calls: calls.length,
    reasoned: count(calls, (c) => c.reasoned),
    incomplete: count(calls, (c) => !complete(c)),
    invalidVerdicts: count(
      candidates.flatMap((r) => [r.c.neutral, r.c.evidence]),
      (c) => !complete(c) || !/^(yes|no)[.!]?$/i.test(c.answer.trim()),
    ),
    flags,
    paired,
    policies,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2];
  const load = (name, file = 'questions') => JSON.parse(readFileSync(join(root, name, file + '.json'), 'utf8'));
  const study = z.enum(['premise', 'confirm']).parse(process.argv[3] ?? 'premise');
  const input = load(study),
    keys = load(study, 'keys');
  const lock = z
    .object({ assignment: z.string(), labels: z.string(), prior: z.string(), worker: z.string() })
    .parse(load(study, 'lock'));
  const worker = digest(
    ['lock-premise', 'premise', 'budget', 'blind-budget'].map((f) =>
      readFileSync(new URL(f + '.mjs', import.meta.url), 'utf8'),
    ),
  );
  const prior = ['first', 'pairs', 'review', 'judgment', 'disagreement', 'triage'].flatMap((n) => {
    const q = load(n);
    return q.items ?? q;
  });
  if (study === 'confirm') {
    prior.push(...load('premise'));
    const code = digest(
      ['lock-confirm', 'score-premise'].map((f) => readFileSync(new URL(f + '.mjs', import.meta.url), 'utf8')),
    );
    if (code !== load(study, 'lock').analysis) throw Error('Analysis changed');
  }
  if (
    worker !== lock.worker ||
    digest(prior) !== lock.prior ||
    digest(input) !== lock.assignment ||
    digest(keys) !== lock.labels
  )
    throw Error('Lock mismatch');
  for (const t of packet.parse(input))
    if (
      prior.some(
        (q) =>
          q.passage === t.passage ||
          q.text?.startsWith(t.passage + '\n') ||
          q.question === t.question ||
          q.text?.endsWith('\n' + t.question),
      )
    )
      throw Error('Sample overlap');
  const events = readFileSync(join(root, study, 'rows.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  console.log(JSON.stringify(score(input, keys, events), null, 2));
}
