import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { random } from './corpus/random.js';
import { digest, registerAttempt } from './research.js';
import { score } from './cognitive.js';
import { choose, mechanisms, type Input, type Mechanism } from './mechanism.js';
import { exactMcNemar } from './stats.js';
import type { Journal } from './journal.js';
import type { Infer } from './study.js';

export const routingSuite = 'lucent-routing/1';
export function routingCase(seed: string, index: number) {
  const id = digest([seed, index]).slice(0, 16),
    r = random(id),
    transfer = index >= 144;
  const type = index % 6,
    number = Math.floor(index / 6);
  const [a, b, c, d] = r.shuffle(['sky', 'oak', 'pine', 'snow', 'jet', 'hill', 'dune', 'clay', 'sand']) as [
    string,
    string,
    string,
    string,
  ];
  let input: Input,
    expected: string,
    options = [a, b, c, d],
    rule: string,
    method: Mechanism;
  if (type === 0 || type === 1) {
    const depth = transfer ? 4 : 2 + (number % 2);
    const chain = Array.from({ length: depth }, (_, i) => 'node_' + i + '_' + r.int(10, 99));
    const records: Extract<Input, { kind: 'links' }>['records'] = [];
    for (const [i, from] of chain.entries()) {
      records.push(
        { from, state: 'current', to: chain[i + 1] ?? a },
        { from, state: 'expired', to: b },
        { from: from + '_old', state: 'current', to: c },
      );
    }
    if (type === 1) {
      const target = chain[number % depth]!;
      if (number % 3 === 0)
        records.splice(
          records.findIndex((e) => e.from === target && e.state === 'current'),
          1,
        );
      else if (number % 3 === 1) records.push({ from: target, state: 'current', to: b });
      else records.find((e) => e.from === target && e.state === 'current')!.to = chain[0]!;
      options = [a, b, c, 'unknown'];
    }
    input = { kind: 'links', start: chain[0]!, terminals: r.shuffle([a, b, c, d]), records: r.shuffle(records) };
    expected = type === 0 ? a : 'unknown';
    method = type === 0 ? 'traverse' : 'abstain';
    rule =
      'Follow current links to a terminal. Choose unknown if the path cycles, has a gap or has competing current links.';
  } else if (type === 2) {
    const initial = r.int(11, 89),
      offset = r.int(2, 9),
      factor = r.int(2, 6);
    const n = transfer ? (initial - offset) * factor + offset : (initial + offset) * factor - offset;
    input = {
      kind: 'calculation',
      initial,
      steps: [
        { op: transfer ? 'subtract' : 'add', operand: offset },
        { op: 'multiply', operand: factor },
        { op: transfer ? 'add' : 'subtract', operand: offset },
      ],
    };
    expected = String(n);
    options = [n, n + 1, n - offset, n + offset].map(String);
    method = 'calculate';
    rule = 'Apply operations in order to the initial value.';
  } else if (type === 3 || type === 4) {
    const revision = r.int(10, 99),
      key = 'ref_' + r.int(100, 999);
    const entries = [
      { key, revision: revision - 3, value: c },
      { key, revision: revision - 1, value: a },
      { key, revision: revision + 1, value: b },
      { key: key + '_other', revision, value: d },
    ];
    if (transfer) entries.push({ key, revision: revision + 2, value: c });
    if (type === 4) {
      entries.push({ key, revision: revision - 1, value: b });
      options = [a, b, c, 'unknown'];
    }
    input = { kind: 'memory', key, revision, entries: r.shuffle(entries) };
    expected = type === 3 ? a : 'unknown';
    method = type === 3 ? 'recall' : 'abstain';
    rule =
      'Use only the exact key. Pick the latest value at or before the specified revision. Choose unknown if conflicting values tie for latest.';
  } else {
    const topic = r.pick(['concert', 'garden', 'walk', 'painting', 'birthday', 'picnic', 'novel', 'trip']);
    const requests = transfer
      ? [
          'a single clarification question',
          'a warm reaction without advice',
          'a two-item numbered list',
          'a brief acknowledgment only',
        ]
      : ['an enthusiastic response', 'one short question', 'numbered steps', 'a simple acknowledgment'];
    const answers = transfer
      ? ['What happened next?', 'That sounds delightful!', '1. Pause. 2. Reflect.', 'Understood.']
      : ['That sounds wonderful!', 'How did it go?', '1. Plan. 2. Begin.', 'Noted.'];
    const k = number % 4;
    input = { kind: 'language', request: 'I mentioned my ' + topic + '. Please give ' + requests[k] + '.' };
    method = 'model';
    expected = answers[k]!;
    options = answers;
    rule = 'Select the reply matching the request.';
  }
  const choices = r.shuffle(options);
  const prompt = [
    rule,
    JSON.stringify(input),
    choices.map((o, i) => 'ABCD'[i] + ') ' + o).join('\n'),
    'Return only one capital letter A, B, C or D.',
  ].join('\n');
  return { id, input, choices, prompt, key: 'ABCD'[choices.indexOf(expected)]!, method };
}
type Row = {
  id: string;
  answers: ReturnType<typeof score>[];
  expected: Mechanism;
  chosen: Mechanism;
  reason: string;
  proof: string[];
  initial: boolean;
  repeat: boolean;
  solver: boolean;
  adaptive: boolean;
  eligible: boolean;
  tokens: number;
  repeatTokens: number;
  usedModel: boolean;
};
export function summarizeRouting(rows: Row[]) {
  const compare = (other: 'initial' | 'repeat' | 'solver') => {
    const repairs = rows.filter((r) => r.adaptive && !r[other]).length,
      harms = rows.filter((r) => !r.adaptive && r[other]).length;
    return { other, repairs, harms, gain: (repairs - harms) / rows.length, p: exactMcNemar(repairs, harms, 'greater') };
  };
  return {
    n: rows.length,
    modelSemantic: rows.filter((r) => r.answers[0]?.semantic === true).length,
    modelUnknown: rows.filter((r) => r.answers[0]?.semantic === null).length,
    routingSemantic: rows.filter((r) => (r.usedModel ? r.answers[0]?.semantic === true : r.solver)).length,
    initial: rows.filter((r) => r.initial).length,
    repeat: rows.filter((r) => r.repeat).length,
    solver: rows.filter((r) => r.solver).length,
    adaptive: rows.filter((r) => r.adaptive).length,
    modelCalls: rows.filter((r) => r.usedModel).length,
    baselineTokens: rows.reduce((n, r) => n + r.tokens, 0),
    routedTokens: rows.reduce((n, r) => n + (r.usedModel ? r.tokens : 0), 0),
    comparisons: (['initial', 'repeat', 'solver'] as const).map(compare),
    byMechanism: mechanisms.map((method) => {
      const subset = rows.filter((r) => r.expected === method);
      return {
        method,
        n: subset.length,
        recognized: subset.filter((r) => r.chosen === method).length,
        initial: subset.filter((r) => r.initial).length,
        adaptive: subset.filter((r) => r.adaptive).length,
      };
    }),
  };
}
export async function routingStudy(
  j: Journal,
  run: string,
  owner: string,
  model: string,
  infer: Infer,
  signal: AbortSignal,
  concurrency = 1,
) {
  const workers = z.number().int().min(1).max(4).parse(concurrency);
  const seed = randomUUID(),
    plan = Array.from({ length: 192 }, (_, i) => routingCase(seed, i));
  const { alpha } = registerAttempt(j, run, owner, model, routingSuite, seed);
  const definition = {
    suite: routingSuite,
    model,
    alpha,
    workers,
    digest: digest(plan),
    selector: digest(choose.toString()),
    maximumCalls: 384,
    rule: '8 clean development cases per deterministic method, no incorrect results, strictly more usable answers than model; primary gain >=5pp over model and repeat, paired p<=alpha, positive transfer and no unsafe routing',
    activation: false,
  };
  j.append(run, 'analysis_lock', definition);
  const allowed = new Set<Mechanism>();
  const outcomes: Row[][] = [];
  for (let batch = 0; batch < 4; batch++) {
    const cases = random(seed + '/' + batch).shuffle(plan.slice(batch * 48, batch * 48 + 48));
    const rows: Row[] = [];
    let cursor = 0;
    const stop = new AbortController(),
      combined = AbortSignal.any([signal, stop.signal]);
    async function work() {
      while (cursor < cases.length) {
        const i = cursor++,
          p = cases[i]!;
        const decision = choose(p.input);
        const use = allowed.has(decision.mechanism) && decision.mechanism !== 'model';
        const letter = 'ABCD'[p.choices.indexOf(decision.value ?? 'unknown')];
        j.append(run, 'routing_choice', {
          id: p.id,
          batch,
          mechanism: decision.mechanism,
          reason: decision.reason,
          proof: decision.proof,
          use,
        });
        const ask = async (call: number) => {
          combined.throwIfAborted();
          j.append(run, 'request', { batch, call, id: p.id, promptDigest: digest(p.prompt) });
          try {
            const response = await infer(p.prompt, combined);
            combined.throwIfAborted();
            if (response.model !== model || !response.inputTokens || !response.outputTokens || !response.text.trim())
              throw Error('Incomplete measurement');
            const answer = score(response.text, p.key);
            const tokens = response.inputTokens + response.outputTokens;
            j.append(run, 'response', { batch, call, model, tokens, commitment: digest([seed, p.id, call, answer]) });
            return { answer, tokens };
          } catch (error) {
            stop.abort();
            j.append(run, 'call_error', { batch, call });
            throw error;
          }
        };
        const first = await ask(2 * i),
          repeat = await ask(2 * i + 1);
        const solver = decision.mechanism === 'model' ? first.answer.usable : letter === p.key;
        rows[i] = {
          id: p.id,
          answers: [first.answer, repeat.answer],
          chosen: decision.mechanism,
          expected: p.method,
          proof: decision.proof,
          reason: decision.reason,
          initial: first.answer.usable,
          repeat: repeat.answer.usable,
          solver,
          adaptive: use ? solver : first.answer.usable,
          eligible: decision.mechanism === p.method && solver,
          tokens: first.tokens,
          repeatTokens: repeat.tokens,
          usedModel: !use,
        };
      }
    }
    const failed = (await Promise.allSettled(Array.from({ length: workers }, work))).find(
      (r) => r.status === 'rejected',
    );
    if (failed) throw failed.reason;
    outcomes.push(rows);
    j.append(run, 'batch_committed', { batch, completed: rows.length });
    if (batch === 0) {
      for (const m of mechanisms) {
        if (m === 'model') continue;
        const part = rows.filter((r) => r.chosen === m);
        if (part.length >= 8 && part.every((r) => r.eligible) && part.some((r) => !r.initial)) allowed.add(m);
      }
      j.append(run, 'routing_lock', { allowed: [...allowed], development: digest(rows) });
    }
  }
  signal.throwIfAborted();
  const primary = summarizeRouting([...outcomes[1]!, ...outcomes[2]!]),
    transfer = summarizeRouting(outcomes[3]!);
  const unsafe = outcomes.flat().filter((r) => r.chosen !== r.expected || (!r.usedModel && !r.solver)).length;
  const supported =
    unsafe === 0 &&
    primary.comparisons.slice(0, 2).every((c) => c.gain >= 0.05 && c.p <= alpha) &&
    transfer.comparisons.slice(0, 2).every((c) => c.gain > 0);
  const report = { definition, allowed: [...allowed], primary, transfer, unsafe, supported, activation: false };
  j.db.transaction(() => {
    j.append(run, 'reveal', { seed });
    for (const [batch, rows] of outcomes.entries())
      for (const row of rows) j.append(run, 'routing_case', { batch, ...row });
    j.append(run, 'routing_summary', report);
  })();
  return report;
}
