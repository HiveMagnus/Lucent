import { families, learn, problem, render, score, summarize, type Family, type Result } from './cognitive.js';
import { random } from './corpus/random.js';
import { digest } from './research.js';
import type { Infer, RecordEvent } from './study.js';

/** Matched offline learning exposures. Never use held-out controller results for training. */
export function specialists(development: Result[], seed: string) {
  const specialize = (focus: Family[]) => {
    const history = development.filter((r) => focus.includes(r.family));
    return { focus, exposures: history.length, history: digest(history), policy: learn(history).policy };
  };
  return {
    seed,
    source: digest(development),
    profiles: {
      evidence: specialize(['evidence', 'interference', 'memory', 'premise']),
      planning: specialize(['goal', 'planning', 'deliberation', 'conversation']),
      shared: specialize([...families]),
    },
  };
}
export async function compareAgents(
  experiment: ReturnType<typeof specialists>,
  agents: Record<keyof typeof experiment.profiles, Infer>,
  log: RecordEvent,
  signal: AbortSignal,
) {
  const { seed, profiles } = experiment;
  log('individuality_lock', { ...experiment, maximumCalls: 96 });
  const rows: Result[] = [];
  for (let i = 0; i < 32; i++) {
    const family = families[i % 8]!;
    const p = problem(seed, family, Math.floor(i / 8) + 4, true);
    for (const name of random(seed + i).shuffle(Object.keys(profiles) as (keyof typeof profiles)[])) {
      signal.throwIfAborted();
      const op = profiles[name].policy.adaptive[family] ?? 'continue';
      const start = Date.now();
      const reply = await agents[name](render(p, op), signal);
      const result = {
        id: p.id,
        family,
        arm: name,
        op,
        model: reply.model,
        ms: Date.now() - start,
        tokens:
          reply.inputTokens === null || reply.outputTokens === null ? null : reply.inputTokens + reply.outputTokens,
        score: score(reply.text, p.correct),
      };
      rows.push(result);
      log('individuality_result', result);
    }
  }
  const report = {
    arms: summarize(rows, Object.keys(profiles)),
    policies: profiles,
    comparable: new Set(rows.map((r) => r.model)).size === 1 && rows.every((r) => r.model && r.tokens !== null),
    activation: false,
  };
  log('individuality_summary', report);
  return report;
}
