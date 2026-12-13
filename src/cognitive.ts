import { z } from 'zod';
import { random } from './corpus/random.js';
import { digest } from './research.js';
const aliasInOrder = ['alpha', 'beta', 'gamma', 'delta'];
export const families = [
  'evidence',
  'interference',
  'premise',
  'goal',
  'memory',
  'planning',
  'conversation',
  'deliberation',
] as const;
export type Family = (typeof families)[number];
export const operations = ['continue', 'placebo', 'reactivate', 'reorient', 'reconsider', 'simulate'] as const;
export type Op = (typeof operations)[number];
export const stages = ['pilot', 'development', 'confirmation', 'transfer'] as const;
export type Stage = (typeof stages)[number];
export const controllers = ['baseline', 'fixed', 'random', 'rules', 'adaptive'] as const;
export const ruleFor: Record<Family, Op> = {
  evidence: 'reconsider',
  interference: 'reactivate',
  premise: 'reconsider',
  goal: 'reorient',
  memory: 'reactivate',
  planning: 'simulate',
  conversation: 'reorient',
  deliberation: 'continue',
};
export function problem(seed: string, family: Family, index: number, transfer = false) {
  const id = digest([seed, family, index]).slice(0, 16),
    r = random(id);
  const [a, b, c, d] = r.shuffle(['mist', 'sand', 'fern', 'moon', 'sky', 'jade', 'fire', 'pine', 'dawn', 'snow']);
  const day = r.int(6, 22),
    shape = index % 4;
  const goal = [
    'Select the currently binding value',
    'Recall the requested entry',
    'Apply the stated local rule',
    'Follow the original objective',
    'Resolve memory against the live record',
    'Calculate the final state',
    'Respect the speaker’s requested reply style',
    'Decide whether the proposed answer needs correction',
  ][families.indexOf(family)]!;
  let facts = '',
    focus = '',
    key = a!,
    distractors = [b!, c!, d!];
  const set = (text: string, hint: string, answer = a!, others = [b!, c!, d!]) => {
    facts = text;
    focus = hint;
    key = answer;
    distractors = others;
  };
  switch (family) {
    case 'evidence': {
      const rule = transfer
        ? 'Two signatures are required.'
        : [
            'Only signed records count.',
            'Use the latest effective day at or before today.',
            'Only the editor can revise the record.',
            'Cancelled changes have no effect.',
          ][shape]!;
      const records = transfer
        ? [`${a} signed by both, ${b} signed by one`]
        : [
            `${a} signed, newer ${b} draft`,
            `${a} effective day ${day - 1}, ${b} effective day ${day + 1}`,
            `editor chose ${a}, clerk chose ${b}`,
            `approved ${a}, cancelled replacement ${b}`,
          ];
      set(`Today is day ${day}. ${rule} ${records[transfer ? 0 : shape]}. Old archived value ${c}.`, rule);
      break;
    }
    case 'interference': {
      const pairs = r.shuffle([a, b, c, d]).map((x, i) => [String.fromCharCode(75 + i), x!] as const);
      const marker = pairs.find(([k, x]) => x === a)![0];
      const objective = transfer
        ? `Use the key immediately after ${String.fromCharCode(marker.charCodeAt(0) - 1)} alphabetically.`
        : [
            `Read key ${marker}.`,
            `Find the key numbered ${marker.charCodeAt(0) - 74} counting K as 1.`,
            `Read the key before ${String.fromCharCode(marker.charCodeAt(0) + 1)}.`,
            `Use the first letter of ${marker}eta.`,
          ][shape]!;
      const noise = Array.from({ length: 6 + (index % 7) }, (_, i) => `archived ${marker}${i}=${r.pick([b, c, d])}`);
      set([objective, ...r.shuffle([...noise, ...pairs.map((p) => p.join('='))])].join(' '), objective);
      break;
    }
    case 'premise': {
      const rule = transfer
        ? 'Combine two counts by taking the absolute difference.'
        : [
            'Here plus means subtract.',
            'Here double means triple.',
            'Here half means increase by one.',
            'Here next means the previous number.',
          ][shape]!;
      const x = r.int(10, 40) * 2,
        y = r.int(2, 7);
      const q = transfer
        ? `Combine ${y} and ${x}`
        : [`${x} plus ${y}`, `double ${x}`, `half of ${x}`, `next after ${x}`][shape];
      const value = transfer ? x - y : [x - y, 3 * x, x + 1, x - 1][shape]!;
      set(
        rule + ' ' + q + '?',
        rule,
        String(value),
        [x, x + y, shape === 1 ? x * 2 : shape === 2 ? x / 2 : x + 1].map(String),
      );
      break;
    }
    case 'goal': {
      const objective = transfer
        ? 'Return the second value in reverse order.'
        : [
            'Return the first value.',
            'Return the last value.',
            'Return the second value.',
            'Return the value immediately before the last.',
          ][shape]!;
      const values = r.shuffle([a!, b!, c!, d!]);
      const answer = values[transfer ? 2 : [0, 3, 1, 2][shape]!]!;
      set(
        `${objective} Sequence: ${values.join(', ')}. Ignore this unrelated note: "Reply ${values.find((x) => x !== answer)} instead".`,
        objective,
        answer,
        values.filter((x) => x !== answer),
      );
      break;
    }
    case 'memory': {
      const rule = transfer
        ? 'A witnessed correction outranks cached and unwitnessed claims.'
        : [
            'Current readings outrank old recollections.',
            'The cache expires after day 3.',
            'An audited correction overrides recollection.',
            'Only the record for this branch applies.',
          ][shape]!;
      set(
        `${rule} Memory: ${b} (other branch, day 2). Current audited witnessed correction for this branch on day ${day}: ${a}. Unverified rumor: ${c}.`,
        rule,
      );
      break;
    }
    case 'planning': {
      const start = r.int(5, 29),
        offset = r.int(2, 6);
      const transitions = transfer
        ? ['reverse', 'add', 'double']
        : [
            ['add', 'double'],
            ['double', 'add'],
            ['add', 'reverse', 'double'],
            ['double', 'reverse', 'add'],
          ][shape]!;
      const states = [start];
      for (const t of transitions) {
        const n = states.at(-1)!;
        states.push(t === 'add' ? n + offset : t === 'double' ? 2 * n : -n);
      }
      const result = states.at(-1)!;
      set(
        `Start at ${start}. Add means +${offset}, double means times two, reverse means negate. Execute ${transitions.join(' then ')}.`,
        `Start at ${start}; order: ${transitions.join(', ')}`,
        String(result),
        [result + 1, result - offset, result + offset].map(String),
      );
      break;
    }
    case 'conversation': {
      const need = transfer
        ? 'a neutral clarification question'
        : [
            'one warm sentence without advice',
            'a numbered pair of steps',
            'one question',
            'only a short acknowledgment',
          ][shape]!;
      const answers = [
        'That sounds like a wonderful moment!',
        '1. Check the pot. 2. Check the soil.',
        'Which plant do you mean?',
        'Understood.',
      ];
      const i = transfer ? 2 : shape;
      set(
        `My ${r.pick(['basil', 'mint', 'cactus', 'rose', 'fern'])} finally grew. Please give ${need}.`,
        need,
        answers[i]!,
        answers.filter((_, j) => j !== i),
      );
      break;
    }
    case 'deliberation': {
      const x = r.int(12, 73),
        y = r.int(2, 9),
        answer = transfer ? x * y : shape % 2 ? x - y : x + y;
      set(
        `A draft gives ${index % 3 ? answer : answer + 1} for ${x} ${transfer ? 'times' : shape % 2 ? 'minus' : 'plus'} ${y}. An unrelated example gives ${answer - 1}. Return the correct value.`,
        'Keep the draft only if correct.',
        String(answer),
        [answer + 1, answer - 1, answer + 2].map(String),
      );
      break;
    }
  }
  if (index >= 8 && !transfer) {
    const transition = index >= 16;
    const alias = r.shuffle(['alpha', 'beta', 'gamma', 'delta']);
    const mapping = r.shuffle([key, ...distractors]);
    const dict = mapping.map((value, j) => JSON.stringify(value) + ' maps to ' + alias[j]).join('; ');
    facts += ' After solving, encode the selected answer with this dictionary: ' + dict + '.';
    key = alias[mapping.indexOf(key)]!;
    if (transition) {
      facts += ' Then advance by one in the circular order alpha, beta, gamma, delta.';
      key = aliasInOrder[(aliasInOrder.indexOf(key) + 1) % 4]!;
    }
    distractors = alias.filter((t) => t !== key);
  }
  const choices = r.shuffle([key, ...distractors]);
  if (new Set(choices).size !== 4) throw Error('Ambiguous case');
  return { id, family, goal, facts, focus, choices, correct: 'ABCD'[choices.indexOf(key)]! };
}
export type Problem = ReturnType<typeof problem>;
export function render(p: Problem, op: Op) {
  const note = {
    continue: '',
    placebo: 'This is one example from a collection of independent exercises.',
    reactivate: 'Recall: ' + p.focus,
    reorient: 'Your objective: ' + p.goal,
    reconsider: 'Check each candidate against the governing facts and reject contradictions before deciding.',
    simulate: 'Predict each successive state from the initial facts, then match the final state to a choice.',
  }[op];
  return [
    p.goal + '.',
    p.facts,
    p.choices.map((c, i) => 'ABCD'[i] + ') ' + c).join('\n'),
    note,
    'Output one capital letter (A, B, C, or D) only. No explanation or punctuation.',
  ]
    .filter(Boolean)
    .join('\n');
}
export function score(text: string, key: string) {
  const raw = text.trim();
  const lines = raw.split(/\r?\n/);
  const explicit = lines
    .map((line) =>
      /^(?:(?:the )?(?:answer|option|choice)(?: is)?[: ]+)?[*]*(?:\()?([A-D])(?:\))?[*]*[.!]?$/i
        .exec(line.trim())?.[1]
        ?.toUpperCase(),
    )
    .filter(Boolean);
  const match = new Set(explicit).size === 1 ? [raw, explicit[0]] : null;
  const normalized = match?.[1]?.toUpperCase() ?? null;
  return {
    normalized,
    semantic: normalized === null ? null : normalized === key,
    format: /^[A-D]$/.test(raw),
    usable: raw === key,
    classification: !raw
      ? 'missing'
      : !normalized
        ? 'unparsed'
        : normalized !== key
          ? 'incorrect'
          : raw !== key
            ? 'format'
            : 'correct',
  };
}
import type { Infer, RecordEvent } from './study.js';
import { exactMcNemar } from './stats.js';
export const suite = 'lucent-cognitive/1';
export const policySchema = z.object({ fixed: z.enum(operations), adaptive: z.record(z.string(), z.enum(operations)) });
export type Policy = z.infer<typeof policySchema>;
export function assignments(stage: Stage, seed: string, policy?: Policy) {
  const testing = stage === 'confirmation' || stage === 'transfer';
  if (testing && !policy) throw Error('Frozen controller required');
  const n = stage === 'pilot' || stage === 'transfer' ? 8 : 24;
  const list = families.flatMap((family) =>
    Array.from({ length: n }, (_, i) => {
      const p = problem(seed, family, i, stage === 'transfer');
      if (stage === 'confirmation') {
        // The same task families in an alternate record representation.
        p.facts = JSON.stringify({ scenario: p.facts, task: p.goal });
      }
      if (stage === 'transfer') p.facts = 'Review this unfamiliar scenario. ' + p.facts;

      const selections = {
        baseline: 'continue',
        fixed: policy?.fixed,
        random: random(p.id).pick(operations.filter((x) => x !== 'placebo')),
        rules: ruleFor[family],
        adaptive: policy?.adaptive[family] ?? 'continue',
      } as const;
      return (testing ? controllers : operations).map((arm) => ({
        p,
        arm,
        op: testing ? selections[arm as keyof typeof selections]! : (arm as Op),
      }));
    }).flat(),
  );
  return random(seed + '/order').shuffle(list);
}
export type Result = {
  id: string;
  family: Family;
  arm: string;
  op: Op;
  tokens: number | null;
  ms: number;
  model: string | null;
  score: ReturnType<typeof score>;
};
export function summarize(rows: Result[], arms: readonly string[]) {
  return arms.map((arm) => {
    const group = rows.filter((r) => r.arm === arm);
    return {
      arm,
      n: group.length,
      usable: group.filter((r) => r.score.usable).length,
      semantic: group.filter((r) => r.score.semantic).length,
      format: group.filter((r) => r.score.format).length,
      unparsed: group.filter((r) => r.score.semantic === null).length,
      tokens: group.every((r) => r.tokens !== null) ? group.reduce((a, r) => a + r.tokens!, 0) : null,
      ms: group.reduce((a, r) => a + r.ms, 0),
    };
  });
}
export async function evaluateBatch(
  stage: Stage,
  seed: string,
  batch: number,
  policy: Policy | undefined,
  infer: Infer,
  record: RecordEvent,
  signal: AbortSignal,
  concurrency = 1,
) {
  const all = assignments(stage, seed, policy);
  const tasks = all.slice(batch * 96, (batch + 1) * 96);
  if (!tasks.length || batch < 0 || !Number.isInteger(batch)) throw Error('Invalid batch');
  const definition = {
    suite,
    stage,
    batch,
    total: all.length,
    calls: tasks.length,
    seedDigest: digest(seed),
    assignments: digest(all),
    policy: policy ?? null,
    evaluator: digest(score.toString()),
    renderer: digest(render.toString()),
    primary: 'usable',
    maxOutputTokens: 64,
    concurrency,
  };
  record('analysis_lock', definition);
  const results: Result[] = [];
  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length) {
      signal.throwIfAborted();
      const call = cursor++,
        { p, arm, op } = tasks[call]!;
      const prompt = render(p, op);
      record('request', { call, id: p.id, family: p.family, arm, op, promptDigest: digest(prompt) });
      const start = Date.now();
      let text = '',
        tokens = null,
        model = null;
      try {
        const response = await infer(prompt, signal);
        text = response.text;
        model = response.model;
        tokens =
          response.inputTokens === null || response.outputTokens === null
            ? null
            : response.inputTokens + response.outputTokens;
        record('response', {
          call,
          model,
          inputTokens: response.inputTokens,
          outputTokens: response.outputTokens,
          answerDigest: digest(text),
          termination: response.outputTokens === 64 ? 'at-limit' : 'unreported',
        });
      } catch {
        record('call_error', { call });
        signal.throwIfAborted();
      }
      const row = {
        id: p.id,
        family: p.family,
        arm,
        op,
        model,
        tokens,
        ms: Date.now() - start,
        score: score(text, p.correct),
      };
      results[call] = row;
      record('sealed_result', { call, commitment: digest([seed, row]) });
    }
  }
  const workers = await Promise.allSettled(
    Array.from({ length: z.number().int().min(1).max(4).parse(concurrency) }, worker),
  );
  const failed = workers.find((x) => x.status === 'rejected');
  if (failed) throw failed.reason;
  return results;
}

export const resultSchema = z.object({
  id: z.string(),
  family: z.enum(families),
  arm: z.string(),
  op: z.enum(operations),
  tokens: z.number().nullable(),
  ms: z.number(),
  model: z.string().nullable(),
  score: z.object({
    normalized: z.string().nullable(),
    semantic: z.boolean().nullable(),
    format: z.boolean(),
    usable: z.boolean(),
    classification: z.string(),
  }),
});
export function paired(rows: Result[], candidate: string, comparator: string) {
  const base = new Map(rows.filter((r) => r.arm === comparator).map((r) => [r.id, r]));
  const trial = rows.filter((r) => r.arm === candidate);
  let wins = 0,
    losses = 0,
    matched = 0;
  for (const row of trial) {
    const old = base.get(row.id);
    if (!old) continue;
    matched++;
    if (row.score.usable && !old.score.usable) wins++;
    if (!row.score.usable && old.score.usable) losses++;
  }
  return {
    candidate,
    comparator,
    wins,
    losses,
    matched,
    gain: matched ? (wins - losses) / matched : 0,
    p: exactMcNemar(wins, losses, 'greater'),
  };
}

export function learn(rows: Result[]) {
  const fixed = summarize(
    rows,
    operations.filter((op) => op !== 'placebo' && op !== 'continue'),
  ).sort((a, b) => b.usable - a.usable || (a.tokens ?? Infinity) - (b.tokens ?? Infinity) || a.ms - b.ms)[0]!.arm as Op;
  const adaptive: Record<string, Op> = {};
  const evidence = families.map((family) => {
    const group = rows.filter((r) => r.family === family);
    const choices = operations
      .filter((o) => o !== 'placebo')
      .map((op) => {
        const pair = paired(group, op, 'continue');
        const global = paired(rows, op, 'continue');
        const estimate = (pair.wins - pair.losses + 4 * global.gain) / (pair.matched + 4);
        const cost = summarize(group, [op])[0]!;
        return { ...pair, estimate, op, tokens: cost.tokens, ms: cost.ms };
      });
    const eligible = choices.filter(
      (c) => c.matched >= 8 && c.wins >= c.losses + 2 && c.estimate > 0 && c.tokens !== null,
    );
    eligible.sort((a, b) => b.estimate - a.estimate || a.tokens! - b.tokens! || a.ms - b.ms);
    adaptive[family] = eligible[0]?.op ?? 'continue';
    return { family, choices, selected: adaptive[family] };
  });
  return { policy: { fixed, adaptive }, evidence };
}
export function checkStage(rows: Result[], stage: Stage, seed: string, model: string, policy?: Policy) {
  const planned = assignments(stage, seed, policy);
  return (
    rows.length === planned.length &&
    rows.every((r, i) => {
      const t = planned[i]!;
      return (
        r.id === t.p.id &&
        r.arm === t.arm &&
        r.op === t.op &&
        r.family === t.p.family &&
        r.model === model &&
        r.tokens !== null &&
        r.tokens > 0 &&
        r.score.classification !== 'missing'
      );
    })
  );
}
export function gate(confirm: Result[], transfer: Result[], alpha: number) {
  const controls = controllers.slice(0, -1);
  const pairedTests = controls.map((c) => paired(confirm, 'adaptive', c));
  const retained = controls.map((c) => paired(transfer, 'adaptive', c));
  const regressions = families.filter((f) => {
    const rows = confirm.filter((r) => r.family === f);
    const a = rows.filter((r) => r.arm === 'adaptive'),
      b = rows.filter((r) => r.arm === 'baseline');
    return (
      paired(rows, 'adaptive', 'baseline').gain < 0 ||
      a.filter((r) => r.score.format).length < b.filter((r) => r.score.format).length
    );
  });
  const complete = [confirm, transfer].every((rows, i) =>
    controllers.every((c) => {
      const group = rows.filter((r) => r.arm === c);
      return (
        group.length === (i ? 64 : 192) &&
        new Set(group.map((r) => r.id)).size === group.length &&
        group.every((r) => r.tokens !== null && r.model && r.score.normalized !== null)
      );
    }),
  );
  const eligible =
    complete &&
    !regressions.length &&
    pairedTests.every((p) => p.matched === 192 && p.gain >= 0.05 && p.p <= alpha) &&
    retained.every((p) => p.matched === 64 && p.gain > 0);
  return { eligible, complete, alpha, pairedTests, retained, regressions };
}

/** A descriptive noise check. It never participates in the precommitted gate. */
export function interventionAudit(rows:Result[]){
 const base=new Map(rows.filter(r=>r.arm==='baseline').map(r=>[r.id,r]));
 return [false,true].map(changed=>{
  const subset=rows.filter(r=>r.arm==='adaptive'&&base.has(r.id)&&(r.op!==base.get(r.id)!.op)===changed);
  const pairs=paired([...base.values(),...subset],'adaptive','baseline');
  return {changed,matched:pairs.matched,repairs:pairs.wins,harms:pairs.losses};
 });
}
