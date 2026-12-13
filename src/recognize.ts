import { choose, type Input } from './mechanism.js';

// Accept only a complete request. Partial matches and unrecognized qualifiers fall through.
const name = '([a-z][a-z0-9_-]{0,23})';
const rev = '(0|[1-9][0-9]{0,8})';
const edge = new RegExp('^' + name + ' (?:leads to|links to|goes to|forwards to|->) ' + name + '$');
const inverse = new RegExp('^' + name + ' receives from ' + name + '$');
const revision = new RegExp(
  '^(?:at )?(?:revision|version) ' + rev + '[, :]+' + name + ' (?:was|is|became|=) ' + name + '$',
);
const property = new RegExp('^' + name + ' (?:was|is) ' + name + ' (?:at|in) (?:revision|version) ' + rev + '$');
const ask = new RegExp('^(?:what (?:is|was)|give|find) ' + name + ' (?:at|in|as of) (?:revision|version) ' + rev + '$');
const start = new RegExp('^(?:starting at|start at|start from|from) ' + name + '(?:, follow the links)?$');
const endpoints = new RegExp('^(?:the )?(?:endpoints|terminals) are ' + name + ' and ' + name + '$');
const endQuestion = /^(?:where (?:do (?:i|we|you)|does it) (?:finish|end|end up)|which endpoint)$/;
const reserved = new Set([
  'unknown',
  'language',
  'not',
  'or',
  'and',
  'maybe',
  'either',
  'unless',
  'if',
  'except',
  'never',
  'no',
]);
export function recognize(text: string): Input | null {
  if (typeof text !== 'string' || text.length > 4096 || !/^[a-zA-Z0-9 .,;:?>_\n\t-]+$/.test(text)) return null;
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^(?:quick question\. |could you help with this\? )/, '')
    .replace(/[.?]$/, '');
  const parts = normalized.split(/[.;\n]/).map((p) => p.trim().replace(/[ \t]+/g, ' '));
  if (parts.length < 2 || parts.length > 32 || parts.some((p) => !p)) return null;
  const question = parts.pop()!;
  const target = ask.exec(question);
  if (target) {
    const entries: Extract<Input, { kind: 'memory' }>['entries'] = [];
    for (const part of parts) {
      const a = revision.exec(part),
        b = property.exec(part);
      if (!a && !b) return null;
      const key = a?.[2] ?? b![1]!,
        value = a?.[3] ?? b![2]!;
      if (reserved.has(key) || reserved.has(value)) return null;
      entries.push({ key, value, revision: Number(a?.[1] ?? b![3]) });
    }
    if (reserved.has(target[1]!)) return null;
    return { kind: 'memory', key: target[1]!, revision: Number(target[2]), entries };
  }
  if (!endQuestion.test(question)) return null;
  let origin: string | undefined, terminals: string[] | undefined;
  const records: Extract<Input, { kind: 'links' }>['records'] = [];
  for (const part of parts) {
    const s = start.exec(part),
      t = endpoints.exec(part),
      a = edge.exec(part),
      b = inverse.exec(part);
    if (s && !origin) origin = s[1];
    else if (t && !terminals && t[1] !== t[2]) terminals = [t[1]!, t[2]!];
    else if (a || b) records.push({ from: a?.[1] ?? b![2]!, to: a?.[2] ?? b![1]!, state: 'current' });
    else return null;
  }
  if (
    !origin ||
    !terminals ||
    !records.length ||
    [origin, ...terminals, ...records.flatMap((r) => [r.from, r.to])].some((v) => reserved.has(v))
  )
    return null;
  return { kind: 'links', start: origin, terminals, records };
}
export function routeText(text: string) {
  const input = recognize(text);
  if (!input) return { action: 'model' as const, reason: 'outside-grammar', value: null };
  const result = choose(input);
  return {
    action: result.value === null ? ('clarify' as const) : ('solve' as const),
    reason: result.reason,
    value: result.value,
  };
}

/** Opt-in host adapter. No model-generated frame is accepted as executable evidence. */
export async function answerText(
  text: string,
  language: (request: string, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (typeof text !== 'string' || !text.trim() || text.length > 12000) throw Error('Invalid request');
  const decision = routeText(text);
  if (decision.action !== 'model') return { ...decision, modelCalls: 0 as const };
  const value = await language(text, signal);
  signal.throwIfAborted();
  if (typeof value !== 'string' || !value.trim() || value.length > 65536) throw Error('Invalid language response');
  return { ...decision, value, modelCalls: 1 as const };
}
