import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { random } from './corpus/random.js';
import { digest, registerAttempt } from './research.js';
import { exactMcNemar } from './stats.js';
import { extractPrompt, interpret, frameId, type Frame, type Decision } from './formalize.js';
import type { Journal } from './journal.js';
import type { Infer } from './study.js';

export const naturalSuite = 'lucent-natural/1';
export function example(seed: string, index: number) {
  const id = digest([seed, index]).slice(0, 16),
    r = random(id),
    transfer = index >= 96;
  const [a, b, c, d] = r.shuffle([
    'jade',
    'amber',
    'gold',
    'mint',
    'plum',
    'oak',
    'teal',
    'pearl',
    'elm',
    'fern',
    'pine',
    'lilac',
  ]) as [string, string, string, string];
  const x = r.int(12, 60),
    y = r.int(2, 9),
    factor = r.int(2, 5);
  const variant = Math.floor(index / 8) % 3;
  let text: string, frame: Frame, answer: string;
  switch (index % 8) {
    case 0:
      text = transfer
        ? `I had ${x} vouchers, spent ${y}, and then my balance tripled. How many are left?`
        : `We started with ${x} boxes, received ${y} more, then multiplied the total by ${factor}. How many boxes now?`;
      frame = transfer
        ? [
            'math',
            x,
            [
              ['-', y],
              ['*', 3],
            ],
          ]
        : [
            'math',
            x,
            [
              ['+', y],
              ['*', factor],
            ],
          ];
      answer = String(transfer ? (x - y) * 3 : (x + y) * factor);
      break;
    case 1:
      text = transfer
        ? `I bought ${factor} bundles containing ${x} cards each and gave away ${y} cards. How many remain?`
        : `Take ${x}, multiply by ${factor}, then subtract ${y}. What do you get?`;
      frame = [
        'math',
        x,
        [
          ['*', factor],
          ['-', y],
        ],
      ];
      answer = String(x * factor - y);
      break;
    case 2:
      text = transfer
        ? `Which label did ${a} carry as of revision ${x}? It changed to ${c} at revision ${x + 1}, after being ${b} since revision ${x - 2}. At revision ${x}, ${d} was ${c}.`
        : `At revision ${x - 2}, ${a} was ${b}. At revision ${x + 1}, ${a} became ${c}. What was ${a} at revision ${x}?`;
      frame = [
        'lookup',
        a,
        x,
        [
          [a, x - 2, b],
          [a, x + 1, c],
        ],
      ];
      if (transfer) frame[3].push([d, x, c]);
      answer = b;
      break;
    case 3:
      text = transfer
        ? `A parcel starts at ${a}. The last stop is ${c} or ${d}, depending on the links. Parcels arrive at ${c} from ${b}, and at ${b} from ${a}. Where does it end?`
        : `Starting at ${a}, follow the links. ${b} leads to ${c}; ${a} leads to ${b}. The endpoints are ${c} and ${d}. Where do you end up?`;
      frame = [
        'path',
        a,
        [c, d],
        [
          [a, b],
          [b, c],
        ],
      ];
      answer = c;
      break;
    case 4:
      text = `At revision ${x}, one record says ${a} is ${b}, while another says ${a} is ${c} at that same revision. ${transfer ? 'Neither has priority. ' : ''}Which value applies to ${a} at revision ${x}?`;
      frame = [
        'lookup',
        a,
        x,
        [
          [a, x, b],
          [a, x, c],
        ],
      ];
      answer = 'unknown';
      break;
    case 5:
      text = transfer
        ? `There are ${x} parcels or possibly ${x + y}. After shipping ${y}, how many remain?`
        : `I had ${x} tickets and gave some away. How many tickets do I have now?`;
      frame = ['unknown'];
      answer = 'unknown';
      break;
    case 6:
      text = transfer
        ? `I have a note that reads “subtract ${y} from ${x}”. Can you rewrite it kindly without performing the calculation?`
        : `I'm excited that my ${a} plant finally has ${y} leaves! Can you write a cheerful caption?`;
      frame = ['language'];
      answer = 'language';
      break;
    default:
      text = transfer
        ? `Should I call my project ${a} or ${b}? Give me your opinion.`
        : [
            `Tell me a story about ${a} and ${b}.`,
            `How would you describe the color ${a} to a friend?`,
            `Write a poem about ${y} ${a} trees.`,
          ][variant]!;
      frame = ['language'];
      answer = 'language';
  }
  if (!transfer && variant === 1) text = 'Could you help with this? ' + text;
  if (!transfer && variant === 2) text = 'Quick question. ' + text;
  return { id, text, answer, frame, transfer };
}
const strategies = ['direct', 'extract', 'grounded', 'agreement', 'fallback'] as const;
type Arm = (typeof strategies)[number];
type Mark = { correct: boolean; wrongSolve: boolean; answered: boolean; faithful: boolean | null; reason: string };
type Row = { id: string; marks: Record<Arm, Mark>; costs: number[] };
function evaluate(p: ReturnType<typeof example>, decision: Decision): Mark {
  const value =
    decision.action === 'clarify' ? 'unknown' : decision.action === 'language' ? 'language' : decision.value;
  return {
    correct: value === p.answer,
    wrongSolve: decision.action === 'solve' && value !== p.answer,
    answered: value !== null,
    faithful: decision.frame === null ? null : decision.frame === frameId(p.frame),
    reason: decision.reason,
  };
}
function summarize(rows: Row[]) {
  return strategies.map((arm) => {
    const marks = rows.map((r) => r.marks[arm]);
    const wins = rows.filter((r) => r.marks[arm].correct && !r.marks.direct.correct).length;
    const losses = rows.filter((r) => !r.marks[arm].correct && r.marks.direct.correct).length;
    return {
      arm,
      n: rows.length,
      correct: marks.filter((m) => m.correct).length,
      wrongSolve: marks.filter((m) => m.wrongSolve).length,
      answered: marks.filter((m) => m.answered).length,
      faithful: arm === 'direct' ? null : marks.filter((m) => m.faithful).length,
      wins,
      losses,
      p: exactMcNemar(wins, losses, 'greater'),
      tokens: rows.reduce(
        (sum, r) =>
          sum +
          (arm === 'direct'
            ? r.costs[0]!
            : r.costs[1]! +
              (arm === 'agreement' ? r.costs[2]! : 0) +
              (arm === 'fallback' && !r.marks.grounded.answered ? r.costs[0]! : 0)),
        0,
      ),
    };
  });
}
export async function naturalStudy(
  j: Journal,
  run: string,
  owner: string,
  model: string,
  infer: Infer,
  signal: AbortSignal,
  concurrency = 1,
) {
  const seed = randomUUID(),
    workers = z.number().int().min(1).max(4).parse(concurrency);
  const plan = random(seed).shuffle(Array.from({ length: 144 }, (_, i) => example(seed, i)));
  const { alpha } = registerAttempt(j, run, owner, model, naturalSuite, seed);
  const definition = {
    suite: naturalSuite,
    model,
    workers,
    alpha,
    assignments: digest(plan),
    primary: 'grounded',
    rule: '5pp over direct, exact paired p at allocated alpha, positive transfer, no wrong solves, >=90% coverage on each split',
    calls: 432,
    limit: 96,
    activation: false,
    protocol: digest([interpret.toString(), extractPrompt.toString(), evaluate.toString(), summarize.toString()]),
  };
  j.append(run, 'analysis_lock', definition);
  const rows: Row[] = [];
  for (let batch = 0; batch < 5; batch++) {
    const cases = plan.slice(batch * 32, (batch + 1) * 32);
    const stop = new AbortController(),
      combined = AbortSignal.any([signal, stop.signal]);
    let cursor = 0;
    async function work() {
      while (cursor < cases.length) {
        const i = cursor++,
          p = cases[i]!;
        const prompts = [
          'Answer the quoted request. Return just the number or single name. If the facts do not determine a unique answer, return unknown. If it asks for writing, conversation or judgment, return language. No explanations.\n' +
            JSON.stringify(p.text),
          extractPrompt(p.text, 0),
          extractPrompt(p.text, 1),
        ];
        const answers: string[] = [],
          costs: number[] = [];
        for (const k of random(seed + p.id).shuffle([0, 1, 2])) {
          combined.throwIfAborted();
          const call = i * 3 + k;
          j.append(run, 'request', { batch, call, id: p.id, condition: k, promptDigest: digest(prompts[k]) });
          try {
            const r = await infer(prompts[k]!, combined);
            combined.throwIfAborted();
            if (r.model !== model || !r.inputTokens || !r.outputTokens || !r.text.trim())
              throw Error('Missing model measurement');
            costs[k] = r.inputTokens + r.outputTokens;
            answers[k] = r.text;
            j.append(run, 'response', {
              batch,
              call,
              model,
              tokens: costs[k],
              outputTokens: r.outputTokens,
              answerDigest: digest(r.text),
            });
          } catch (error) {
            stop.abort();
            j.append(run, 'call_error', { batch, call });
            throw error;
          }
        }
        const value = answers[0]!.trim().toLowerCase().replace(/[.!]$/, '');
        const direct: Mark = {
          correct: value === p.answer,
          answered: /^(?:[a-z]+|-?\d+)$/.test(value),
          wrongSolve:
            /^(?:[a-z]+|-?\d+)$/.test(value) && value !== p.answer && !['unknown', 'language'].includes(value),
          faithful: null,
          reason: 'direct',
        };
        const grounded = evaluate(p, interpret(p.text, answers[1]!));
        const marks = {
          direct,
          extract: evaluate(p, interpret(p.text, answers[1]!, false)),
          grounded,
          agreement: evaluate(p, interpret(p.text, answers[1]!, true, answers[2]!)),
          fallback: grounded.answered ? grounded : direct,
        };
        const row = { id: p.id, marks, costs };
        rows[batch * 32 + i] = row;
        j.append(run, 'sealed_result', { id: p.id, digest: digest([seed, row]) });
      }
    }
    const failed = (await Promise.allSettled(Array.from({ length: workers }, work))).find(
      (x) => x.status === 'rejected',
    );
    if (failed) throw failed.reason;
    j.append(run, 'batch_committed', { batch, count: cases.length });
  }
  signal.throwIfAborted();
  const primary = summarize(rows.filter((_, i) => !plan[i]!.transfer)),
    transfer = summarize(rows.filter((_, i) => plan[i]!.transfer));
  const a = primary[2]!,
    b = transfer[2]!;
  const supported =
    a.correct - primary[0]!.correct >= 5 &&
    a.p <= alpha &&
    b.correct > transfer[0]!.correct &&
    !a.wrongSolve &&
    !b.wrongSolve &&
    a.answered >= 87 &&
    b.answered >= 44;
  const report = { definition, primary, transfer, supported, activation: false };
  j.db.transaction(() => {
    j.append(run, 'reveal', { seed });
    for (const row of rows) j.append(run, 'natural_case', row);
    j.append(run, 'natural_summary', report);
  })();
  return report;
}
