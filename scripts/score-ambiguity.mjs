import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { digest } from '../dist/research.js';
import { exactMcNemar } from '../dist/stats.js';
import { model } from './budget.mjs';
import { id, packet, replies, message, roles } from './ambiguity.mjs';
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
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[!"#$%&'()*+,./:;<=>?@\[\\\]^_`{|}~-]/g, '')
    .replace(/\b(?:a|an|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const count = (rows, test) => rows.filter(test).length;
const pair = z.tuple([z.string().min(1), z.string().min(1)]);
const key = z
  .object({
    id,
    group: z.string().length(64),
    clear: z.boolean(),
    chosen: z.union([z.literal(0), z.literal(1)]),
    cues: pair,
    answers: pair,
  })
  .strict();
const answer = (c) => (c.finish_reason === 'stop' ? c.answer.trim() : '');
const has = (s, cue) => !!norm(cue) && (' ' + norm(s) + ' ').includes(' ' + norm(cue) + ' ');
const token = (c) => c.input + c.output;
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
function unique(a) {
  const m = new Map(a.map((x) => [x.id, x]));
  if (m.size !== a.length) throw Error('Duplicate item');
  return m;
}
function verify(tasks, events, follow) {
  const raw = events.slice(0, -1);
  const seal = z.object({ commit: z.string(), elapsedMs: z.number().nonnegative() }).strict().parse(events.at(-1));
  if (seal.commit !== digest(raw)) throw Error('Bad commit');
  const byId = unique(z.array(row).length(tasks.length).parse(raw));
  unique(tasks);
  for (const t of tasks) {
    const calls = byId.get(t.id)?.calls;
    if (!calls || digest(Object.keys(calls)) !== digest(follow ? ['reply'] : roles(t))) throw Error('Wrong requests');
    for (const [mode, c] of Object.entries(calls)) {
      if (c.prompt !== digest(message(t, mode)) || c.thinking !== (mode === 'reason') || c.thinking !== c.reasoned)
        throw Error('Invalid prompt or mode');
    }
  }
  return byId;
}
function replyId(t, i) {
  return digest(['cue', t.id, i]).slice(0, 32);
}
export function prepare(input, labels, events) {
  const tasks = packet.parse(input),
    keys = unique(z.array(key).length(tasks.length).parse(labels)),
    rows = verify(tasks, events, false);
  const follow = [];
  const cases = tasks.map((t) => {
    const k = keys.get(t.id),
      calls = rows.get(t.id).calls;
    if (
      !k ||
      [k.cues, k.answers].some(
        (p) =>
          p.some((s) => !norm(s) || !t.passage.toLowerCase().includes(s.toLowerCase())) || norm(p[0]) === norm(p[1]),
      )
    )
      throw Error('Invalid alternatives');
    const clarification = answer(calls.ask);
    const asked = clarification.endsWith('?');
    const valid = !k.clear && asked && clarification.length <= 512 && k.cues.every((c) => has(clarification, c));
    if (valid) for (const i of [0, 1]) follow.push({ ...t, id: replyId(t, i), clarification, reply: k.cues[i] });
    return { t, k, calls, valid, asked };
  });
  const groups = Object.values(Object.groupBy(cases, (r) => r.k.group));
  for (const g of groups) {
    const [a, b] = g;
    if (
      g.length !== 2 ||
      a.k.clear === b.k.clear ||
      a.t.passage !== b.t.passage ||
      digest([a.k.cues, a.k.answers, a.k.chosen]) !== digest([b.k.cues, b.k.answers, b.k.chosen])
    )
      throw Error('Mismatched group');
  }
  return { cases, groups, follow: replies.parse(follow) };
}
export function mapped(s, k) {
  const lines = s.split(/\n/).map((line) => line.split('|').map((v) => v.trim()));
  if (lines.length !== 2 || lines.some((l) => l.length !== 2)) return [false, false];
  return k.cues.map((cue, i) =>
    lines.some(([l, a]) => has(l, cue) && !has(l, k.cues[1 - i]) && norm(a) === norm(k.answers[i])),
  );
}
export function score(study, events) {
  const { cases, groups, follow } = study;
  const responses = verify(follow, events, true);
  const policies = {},
    marks = {};
  for (const mode of ['direct', 'ask', 'conditional', 'reason']) {
    const scored = cases.map(({ t, k, calls, valid }) => {
      const c = calls[mode],
        s = answer(c);
      const replies = mode === 'ask' && valid ? [0, 1].map((i) => responses.get(replyId(t, i)).calls.reply) : [];
      const ok = k.clear
        ? [norm(s) === norm(k.answers[k.chosen])]
        : replies.length
          ? replies.map((r, i) => norm(answer(r)) === norm(k.answers[i]))
          : mapped(s, k);
      const paths = replies.length ? replies.map((r) => [c, r]) : [[c]];
      const avg = (f) => sum(paths, (p) => sum(p, f)) / paths.length;
      return {
        group: k.group,
        clear: k.clear,
        complete: ok.every(Boolean),
        branches: ok.filter(Boolean).length,
        guess: !k.clear && k.answers.some((a) => norm(s) === norm(a)),
        tokens: avg(token),
        input: avg((r) => r.input),
        output: avg((r) => r.output),
        ms: avg((r) => r.ms),
        paths,
      };
    });
    const amb = scored.filter((x) => !x.clear),
      controls = scored.filter((x) => x.clear);
    const g = groups.map(([a]) => scored.filter((x) => x.group === a.k.group).every((x) => x.complete));
    marks[mode] = g;
    const mean = (a, f) => sum(a, f) / a.length;
    const times = scored
      .flatMap((r) => [r.paths[0], r.paths.at(-1)].map((p) => sum(p, (c) => c.ms)))
      .sort((a, b) => a - b);
    policies[mode] = {
      ambiguous: count(amb, (r) => r.complete),
      branches: sum(amb, (r) => r.branches),
      clear: count(controls, (r) => r.complete),
      groups: g.filter(Boolean).length,
      oneSpanGuess: count(amb, (r) => r.guess),
      input: mean(scored, (r) => r.input),
      output: mean(scored, (r) => r.output),
      tokens: mean(scored, (r) => r.tokens),
      meanMs: mean(scored, (r) => r.ms),
      p95Ms: times[Math.ceil(times.length * 0.95) - 1],
      ambiguousTokens: mean(amb, (r) => r.tokens),
      ambiguousMs: mean(amb, (r) => r.ms),
    };
  }
  const wins = count(groups, (_, i) => marks.reason[i] && !marks.conditional[i]),
    losses = count(groups, (_, i) => !marks.reason[i] && marks.conditional[i]);
  const all = cases.flatMap((r) => Object.values(r.calls)).concat([...responses.values()].map((r) => r.calls.reply));
  return {
    topics: groups.length,
    calls: all.length,
    tokens: sum(all, token),
    incomplete: count(all, (c) => !answer(c)),
    ask: {
      triggered: count(cases, (r) => !r.k.clear && r.asked),
      valid: follow.length / 2,
      unnecessary: count(cases, (r) => r.k.clear && r.asked),
      replies: follow.length,
    },
    policies,
    pairedGroups: { wins, losses, p: exactMcNemar(wins, losses) },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, dir] = process.argv.slice(2);
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  const events = (name) =>
    read(name)
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
  const input = JSON.parse(read('questions.json')),
    keys = JSON.parse(read('keys.json')),
    lock = JSON.parse(read('lock.json'));
  if (
    digest(input) !== lock.assignment ||
    digest(keys) !== lock.labels ||
    digest(readFileSync(new URL('ambiguity.mjs', import.meta.url), 'utf8')) !== lock.worker
  )
    throw Error('Lock mismatch');
  const study = prepare(input, keys, events('rows.jsonl'));
  if (action === 'prepare')
    writeFileSync(join(dir, 'replies.json'), JSON.stringify(study.follow), { flag: 'wx', mode: 0o600 });
  else if (action === 'score') {
    if (digest(JSON.parse(read('replies.json'))) !== digest(study.follow)) throw Error('Unexpected replies');
    console.log(JSON.stringify(score(study, events('follow.jsonl')), null, 2));
  } else throw Error('Expected prepare|score directory');
}
