import { mentions, revise } from './temporal.mjs';
import { scoped } from './scoped.mjs';
const words = (s) =>
  ' ' +
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim() +
  ' ';
export function resolveUndo(t, log, raw) {
  const op = raw.trim().split('\n')[0].replace(/\*/g, '').trim().replace(/[.!]$/, '').toUpperCase();
  if (op !== 'UNDO') return revise(t, log, raw);
  const line = t.turns.at(-1);
  const text = words(line.slice(6));
  const changes = log.filter((e) => e.parent !== null);
  const fields = new Set(t.fields.filter((f) => text.includes(words(f))));
  for (const { field } of mentions(t, line)) fields.add(field);
  const ordinal = [];
  if (/\b(earlier|first|oldest|former)\b/.test(text)) ordinal.push(changes[0]);
  if (/\b(later|second|most recent|latest|last|latter)\b/.test(text)) ordinal.push(changes.at(-1));
  for (const event of ordinal) if (event) fields.add(event.field);
  if (fields.size !== 1 || ordinal.length > 1 || /\b(which|either|whether|unsure|maybe|both)\b/.test(text))
    return { log, pick: 'ASK' };
  const r = scoped(t, log, 'UNDO ' + [...fields][0]);
  return r.pick ? r : { log, pick: 'ASK' };
}
