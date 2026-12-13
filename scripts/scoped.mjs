import { append, revise } from './temporal.mjs';
export function scoped(t, log, raw) {
  const line = raw.trim().split('\n')[0].replace(/[`*]/g, '').trim().replace(/[.!]$/, '');
  if (/^(KEEP|ASK|ACCEPT)$/i.test(line)) return revise(t, log, line);
  const target = /^UNDO\s+([a-z_]+)$/i.exec(line)?.[1]?.toLowerCase();
  if (!target || !t.fields.includes(target)) return { log, pick: '' };
  const head = log.findLast((e) => e.field === target);
  const prior = log.find((e) => e.revision === head?.parent && e.field === target);
  if (!head || !prior) return { log, pick: '' };
  const next = append(log, target, prior.value, 'm' + (t.turns.length - 1), 'UNDO', head.revision);
  return revise(t, next, 'KEEP');
}
