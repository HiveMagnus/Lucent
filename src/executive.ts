import { z } from 'zod';
import { digest } from './research.js';
import { random } from './corpus/random.js';
import { operations, render, score, type Problem, type Op, type Family, type Policy, ruleFor } from './cognitive.js';
import type { Infer, RecordEvent } from './study.js';

export const library = [
  ['continue', 'none', 'Use the original decision.'],
  ['reactivate', 'reconsider', 'Recall the relevant facts already supplied. Verify them before answering.'],
  ['reorient', 'reconsider', 'Check the original goal and the requested output constraints before answering.'],
  ['verify', 'reconsider', 'Compare each conclusion against the available evidence.'],
  [
    'reconsider',
    'reconsider',
    'Check each candidate against the governing facts and reject contradictions before deciding.',
  ],
  ['retrieve', 'retrieve', 'Retrieve previously verified evidence for this task family.'],
  [
    'simulate',
    'reconsider',
    'Predict each successive state from the initial facts, then match the final state to a choice.',
  ],
  ['abstain', 'flag_uncertainty', 'Evidence is insufficient for a confident conclusion.'],
  ['delegate', 'request-only', 'Request permitted independent assistance.'],
].map(([id, action, note]) => ({ id, action, note, passes: action === 'reconsider' ? 1 : 0 }));
export function select(family: Family, policy: Policy | null, automatic: boolean, available: boolean) {
  const op = policy?.adaptive[family] ?? ruleFor[family];
  const entry = library.find((item) => item.id === op);
  const allowed = automatic && policy && available && entry?.action === 'reconsider';
  return {
    family,
    proposed: op,
    selected: allowed ? op : 'continue',
    reason: !policy
      ? 'unvalidated'
      : !automatic
        ? 'observe'
        : !available
          ? 'unavailable'
          : op === 'continue'
            ? 'insufficient-benefit'
            : 'confirmed',
    note: allowed ? entry.note : null,
  };
}
export function classify(input: {
  executionFailed?: boolean;
  format?: boolean;
  semantic?: boolean | null;
  missingEvidence?: boolean;
  omitted?: boolean;
  objectiveMissed?: boolean;
  stale?: boolean;
  contradiction?: boolean;
  transitionWrong?: boolean;
  damaged?: boolean;
  invalidStep?: boolean;
}) {
  const signals = [
    [input.executionFailed, 'execution'],
    [input.format === false, 'format'],
    [input.missingEvidence, 'missing-knowledge'],
    [input.omitted, 'selection'],
    [input.objectiveMissed, 'goal-drift'],
    [input.stale, 'memory-interference'],
    [input.contradiction, 'integration'],
    [input.transitionWrong, 'planning'],
    [input.damaged, 'excessive-deliberation'],
    [input.invalidStep, 'reasoning'],
  ]
    .filter(([present]) => present)
    .map(([, kind]) => kind);
  return signals.length
    ? signals
    : input.semantic === null
      ? ['insufficient']
      : input.semantic === false
        ? ['unknown']
        : [];
}
export async function replay(p: Problem, infer: Infer, record: RecordEvent, signal: AbortSignal) {
  const arms: Op[] = ['continue', 'continue', ...operations.slice(1)];
  const rows: {
    op: Op;
    score: ReturnType<typeof score>;
    model: string | null;
    tokens: (number | null)[];
    digest: string;
  }[] = [];
  record('replay_lock', { id: p.id, inputs: digest(p), arms });
  for (const op of arms) {
    signal.throwIfAborted();
    const prompt = render(p, op);
    const reply = await infer(prompt, signal);
    const outcome = score(reply.text, p.correct);
    const row = {
      op,
      score: outcome,
      model: reply.model,
      tokens: [reply.inputTokens, reply.outputTokens],
      digest: digest(prompt),
    };
    rows.push(row);
    record('replay_outcome', row);
  }
  const stable =
    !!rows[0]!.score.normalized &&
    rows[0]!.score.normalized === rows[1]!.score.normalized &&
    rows[0]!.score.format === rows[1]!.score.format &&
    rows.every((r) => r.model && r.model === rows[0]!.model);
  return {
    id: p.id,
    rows,
    stable,
    benefits: stable ? rows.filter((row) => row.score.usable && !rows[0]!.score.usable).map((row) => row.op) : [],
    activation: false,
  };
}
export const simulationArms = ['direct', 'recall', 'objective', 'one-step', 'three-step', 'placebo', 'oracle'] as const;
export function environment(index: number, seed: string) {
  const r = random(seed + ':' + index);
  const start = r.int(5, 20),
    step = r.int(2, 5);
  const domain = ['queued jobs', 'document revision', 'available slots', 'workflow counter'][index % 4]!;
  const actions = r.shuffle(['add ' + step, 'double', 'subtract 1']);
  const states: number[] = [];
  let n = start;
  for (const action of actions) {
    n = action === 'double' ? n * 2 : action === 'subtract 1' ? n - 1 : n + step;
    states.push(n);
  }
  return { domain, start, actions, states };
}
export async function simulate(seed: string, infer: Infer, record: RecordEvent, signal: AbortSignal) {
  const observations: {
    arm: string;
    correct: boolean | null;
    predictions: number[] | null;
    wrongTransitions: number | null;
  }[] = [];
  record('simulation_lock', {
    seed: digest(seed),
    arms: simulationArms,
    cases: 12,
    calls: 84,
    horizon: 3,
    generator: digest(environment.toString()),
  });
  for (let i = 0; i < 12; i++) {
    const state = environment(i, seed);
    for (const arm of random(seed + i).shuffle(simulationArms)) {
      signal.throwIfAborted();
      const steps = arm === 'one-step' ? 1 : arm === 'three-step' ? 3 : 0;
      const extra = {
        direct: '',
        recall: 'Recall that the initial value is ' + state.start,
        objective: 'Find the final value after all updates.',
        placebo: 'This exercise concerns a finite sequence.',
        oracle: 'Verified states: ' + state.states.join(','),
        'one-step': 'Predict the first state explicitly.',
        'three-step': 'Predict all three states explicitly.',
      }[arm];
      const prompt = `Initial ${state.domain}: ${state.start}. Apply in order: ${state.actions.join(', ')}. ${extra} Return JSON only {"predictions":[first ${steps} values after updates, empty for zero],"final":integer}.`;
      const reply = await infer(prompt, signal);
      let raw: unknown = null;
      try {
        raw = JSON.parse(reply.text);
      } catch {}
      const parsed = z
        .object({ predictions: z.array(z.number().int()).length(steps), final: z.number().int() })
        .strict()
        .safeParse(raw);
      const predictions = parsed.data?.predictions ?? null;
      const result = {
        i,
        arm,
        model: reply.model,
        steps,
        predictions,
        states: state.states,
        correct: parsed.success ? parsed.data.final === state.states.at(-1) : null,
        wrongTransitions: predictions ? predictions.filter((n, j) => state.states[j] !== n).length : null,
        input: reply.inputTokens,
        output: reply.outputTokens,
      };
      observations.push(result);
      record('simulation_result', result);
    }
  }
  return {
    activation: false,
    conditions: simulationArms.map((arm) => {
      const rows = observations.filter((r) => r.arm === arm);
      return {
        arm,
        n: rows.length,
        correct: rows.filter((r) => r.correct === true).length,
        unparsed: rows.filter((r) => r.correct === null).length,
        predictions: rows.reduce((n, r) => n + (r.predictions?.length ?? 0), 0),
        errors: rows.reduce((n, r) => n + (r.wrongTransitions ?? 0), 0),
      };
    }),
  };
}
