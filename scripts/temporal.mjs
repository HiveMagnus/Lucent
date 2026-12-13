import { z } from 'zod';
import { recover } from './intent-recall.mjs';
import { packet } from './intent.mjs';
import { digest } from '../dist/research.js';
const norm = (s) =>
  ' ' +
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim() +
  ' ';
export function mentions(t, line) {
  const text = norm(line.replace(/^(USER|SYSTEM): /, ''));
  return t.fields
    .flatMap((field, i) =>
      [...new Set(t.options.map((o) => o[i]))].map((value) => ({ field, value, at: text.indexOf(norm(value)) })),
    )
    .filter((m) => m.at >= 0)
    .sort((a, b) => a.at - b.at);
}
export function append(log, field, value, source, operation, expected) {
  const head = log.findLast((e) => e.field === field);
  if ((head?.revision ?? null) !== expected) throw Error('Stale preference');
  const event = { field, value, source, operation, parent: expected };
  return [...log, { ...event, revision: digest(event) }];
}
const head = (log, f) => log.findLast((x) => x.field === f);
export async function prepare(input) {
  const start = performance.now();
  const [t] = packet.parse([input]);
  const r = await recover(t);
  const ids = [...r.ids, 'm' + (t.turns.length - 3)];
  let log = [];
  for (const [i, source] of ids.entries()) {
    const line = r.turns[i];
    if (!line.startsWith('USER: ') || line !== t.turns[Number(source.slice(1))]) throw Error('Evidence mismatch');
    const matches = mentions(t, line);
    for (const { field, value } of matches) {
      const previous = head(log, field);
      if (matches.filter((x) => x.field === field).length !== 1 || previous?.value === value) continue;
      // A comparison is not a change to a previously reported preference.
      if (
        previous &&
        /\b(compare|maybe|weigh|considering|tradeoffs|before (?:I|we) (?:pick|commit|settle)|look at .+ again)\b/i.test(
          line,
        )
      )
        continue;
      log = append(log, field, value, source, 'user-mention', previous?.revision ?? null);
    }
  }
  const fields = Object.fromEntries(t.fields.map((f) => [f, log.filter((x) => x.field === f).map((x) => x.value)]));
  const update = { fields, assistant: t.turns.at(-2).slice(8), user: t.turns.at(-1).slice(6) };
  return { log, update, ms: performance.now() - start };
}
export function revise(t, log, raw) {
  const action = z
    .string()
    .parse(raw)
    .trim()
    .split('\n')[0]
    .replace(/\*/g, '')
    .trim()
    .replace(/[.!]$/, '')
    .toUpperCase();
  if (action === 'ASK') return { log, pick: 'ASK' };
  const source = 'm' + (t.turns.length - 1);
  const assistant = mentions(t, t.turns.at(-2));
  const user = mentions(t, t.turns.at(-1));
  let target;
  if (action === 'UNDO') {
    const last = log.findLast((x) => x.parent !== null);
    target = last && log.find((x) => x.revision === last.parent);
  } else if (action === 'FIRST' || action === 'SECOND') {
    if (assistant.length === 2 && assistant[0].field === assistant[1].field)
      target = assistant[action === 'FIRST' ? 0 : 1];
  } else if (action === 'ACCEPT' && assistant.length === 1) target = assistant[0];
  else if (action === 'SET' && user.length === 1) target = user[0];
  if (target) log = append(log, target.field, target.value, source, action, head(log, target.field)?.revision ?? null);
  else if (action !== 'KEEP') return { log, pick: '' };
  const idx = t.options.findIndex((o) => t.fields.every((f, i) => head(log, f)?.value === o[i]));
  return { log, pick: 'ABCD'[idx] ?? '' };
}
