import { z } from 'zod';
import { digest } from './research.js';

const name = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
const integer = z.number().int().safe();
export const mechanismInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('links'),
      start: name,
      terminals: z.array(name).min(1).max(64),
      records: z
        .array(z.object({ from: name, to: name, state: z.enum(['current', 'expired', 'comment']) }).strict())
        .max(256),
    })
    .strict(),
  z
    .object({
      kind: z.literal('calculation'),
      initial: integer,
      steps: z
        .array(z.object({ op: z.enum(['add', 'subtract', 'multiply']), operand: integer }).strict())
        .min(1)
        .max(16),
    })
    .strict(),
  z
    .object({
      kind: z.literal('memory'),
      key: name,
      revision: integer.nonnegative(),
      entries: z.array(z.object({ key: name, revision: integer.nonnegative(), value: name }).strict()).max(256),
    })
    .strict(),
  z.object({ kind: z.literal('language'), request: z.string().trim().min(1).max(12000) }).strict(),
]);
export type Input = z.infer<typeof mechanismInput>;
export const mechanisms = ['traverse', 'calculate', 'recall', 'model', 'abstain'] as const;
export type Mechanism = (typeof mechanisms)[number];
export type Selection = { mechanism: Mechanism; value: string | null; reason: string; proof: string[] };

/** Input is a host-validated representation. Neither a model nor the answer key assigns the operation. */
export function choose(input: unknown): Selection {
  const refuse = (reason: string): Selection => ({ mechanism: 'abstain', value: null, reason, proof: [] });
  const parsed = mechanismInput.safeParse(input);
  if (!parsed.success) return refuse('invalid-input');
  const task = parsed.data;
  switch (task.kind) {
    case 'language':
      return { mechanism: 'model', value: null, reason: 'language-judgment', proof: [] };
    case 'memory': {
      const candidates = task.entries.filter((e) => e.key === task.key && e.revision <= task.revision);
      if (!candidates.length) return refuse('missing-memory');
      const newest = Math.max(...candidates.map((e) => e.revision));
      const current = candidates.filter((e) => e.revision === newest);
      if (new Set(current.map((e) => e.value)).size !== 1) return refuse('conflicting-memory');
      return { mechanism: 'recall', value: current[0]!.value, reason: 'latest-applicable', proof: current.map(digest) };
    }
    case 'calculation': {
      let n = task.initial;
      const proof = [digest(n)];
      for (const { op, operand } of task.steps) {
        n = op === 'add' ? n + operand : op === 'subtract' ? n - operand : n * operand;
        if (!Number.isSafeInteger(n)) return refuse('unsafe-integer');
        proof.push(digest([op, operand, n]));
      }
      return { mechanism: 'calculate', value: String(n), reason: 'exact-integer', proof };
    }
    case 'links': {
      const path = new Set<string>(),
        proof: string[] = [];
      let cursor = task.start;
      while (!task.terminals.includes(cursor)) {
        if (path.has(cursor)) return refuse('cycle');
        path.add(cursor);
        const choices = task.records.filter((e) => e.from === cursor && e.state === 'current');
        if (choices.length !== 1) return refuse(choices.length ? 'conflicting-links' : 'missing-link');
        proof.push(digest(choices[0]));
        cursor = choices[0]!.to;
      }
      if (task.records.some((e) => e.from === cursor && e.state === 'current')) return refuse('ambiguous-terminal');
      return { mechanism: 'traverse', value: cursor, reason: 'unique-path', proof };
    }
  }
}

/** A host opts in by calling this function. The only effect is the caller's language callback. */
export async function dispatch(
  input: unknown,
  language: (request: string, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const selection = choose(input);
  if (selection.mechanism !== 'model') return { ...selection, modelCalls: 0 as const };
  const task = mechanismInput.parse(input);
  if (task.kind !== 'language') throw Error('No language request');
  const value = z
    .string()
    .trim()
    .min(1)
    .max(65536)
    .parse(await language(task.request, signal));
  signal.throwIfAborted();
  return { ...selection, value, modelCalls: 1 as const };
}
