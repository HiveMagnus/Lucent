// Exploratory parser for an explicit contrast between two known alternatives.
// Do not infer commitment from a question or a negated mention alone.
import { packet } from './intent.mjs';
import { mentions, append, prepare } from './temporal.mjs';
import { recover } from './intent-recall.mjs';
export function contrast(t, line) {
  if (
    !line.startsWith('USER: ') ||
    /[?"“”]|\b(if|maybe|might|either|or|whether|perhaps|compare|consider|said|suggested|instead of|not only)\b/i.test(
      line,
    )
  )
    return null;
  const hits = mentions(t, line);
  if (hits.length !== 2 || hits[0].field !== hits[1].field) return null;
  const [a, b] = hits;
  const s = line
    .slice(6)
    .toLowerCase()
    .trim()
    .replace(/[.!]+$/, '');
  const left = a.value.toLowerCase(),
    right = b.value.toLowerCase();
  const p = s.indexOf(left),
    q = s.lastIndexOf(right);
  if (p < 0 || q <= p || q + right.length !== s.length || s.indexOf(right) !== q || s.lastIndexOf(left) !== p)
    return null;
  const before = s.slice(0, p),
    between = s.slice(p + left.length, q);
  if (!/\bnot\b/.test(before) && /^\s*[,;]\s*not\s+(?:(?:in|on|at)\s+)?$/.test(between)) return a;
  if (
    /^(?:sorry[,!.]?\s*)?not\s+(?:(?:in|on|at)\s+)?$/.test(before) &&
    /^\s*[,;.!]\s*(?:(?:play|put|move|switch|use)(?: it)?\s+)?(?:(?:in|on|to|at)\s+)?$/.test(between)
  )
    return b;
  return null;
}
export async function revised(input) {
  const [t] = packet.parse([input]),
    start = performance.now();
  const base = await prepare(t);
  const r = await recover(t);
  const sources = [...r.ids, 'm' + (t.turns.length - 3)];
  let log = [];
  for (const [i, source] of sources.entries()) {
    const correction = contrast(t, r.turns[i]);
    const events = correction
      ? [{ ...correction, operation: 'contrast' }]
      : base.log.filter((x) => x.source === source);
    for (const e of events) {
      const prior = log.findLast((p) => p.field === e.field);
      if (prior?.value !== e.value) log = append(log, e.field, e.value, source, e.operation, prior?.revision ?? null);
    }
  }
  const fields = Object.fromEntries(t.fields.map((f) => [f, log.filter((x) => x.field === f).map((x) => x.value)]));
  return { log, update: { ...base.update, fields }, ms: performance.now() - start };
}
