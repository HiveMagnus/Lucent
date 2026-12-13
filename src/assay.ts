import { broadcast } from './interventions.js';
import { workspace } from './engine.js';
import { digest } from './research.js';
import type { Infer, RecordEvent } from './study.js';

export const conditions = [
  'intact',
  'withheld',
  'transplanted',
  'direct',
  'disconnected',
  'shuffled',
  'reflection',
  'changed-premise',
  'recall',
  'intent',
  'simulation',
  'placebo',
] as const;
export const assaySuite = 'workspace/1';
export async function assay(owner: string, infer: Infer, record: RecordEvent, signal: AbortSignal) {
  const definition = {
    suite: assaySuite,
    revision: 2,
    conditions,
    sets: 8,
    calls: 96,
    primary: 'exact destination or unknown',
    comparison: 'paired descriptive accuracy',
    equivalenceMargin: 0.05,
    activation: false,
  };
  record('definition', definition);
  record('analysis_lock', { digest: digest(definition) });
  const totals = Object.fromEntries(conditions.map((c) => [c, { correct: 0, answered: 0 }]));
  let calls = 0;
  for (let i = 0; i < 8; i++) {
    const code = String(310 + i),
      other = String(420 + i);
    const left = 'Relay A forwards to Relay B.';
    for (let k = 0; k < conditions.length; k++) {
      const condition = conditions[(k + i) % conditions.length]!;
      signal.throwIfAborted();
      const destination = condition === 'transplanted' ? other : code;
      const fact = 'Relay B forwards to port ' + destination + '.';
      const empty = condition === 'withheld' || condition === 'direct';
      const selected = workspace(
        owner,
        'relay',
        empty ? [] : [{ id: 'relay-b', owner, scope: 'relay', revision: digest(fact), text: fact, priority: 1 }],
        1,
      );
      const context = { condition, set: i };
      record('workspace', { ...context, selected: selected.selected.map((item) => item.id) });
      const delivered =
        condition === 'disconnected'
          ? []
          : broadcast(
              selected,
              'route-planner',
              (items) => items.map((r) => r.text),
              (kind, data) => record(kind, { ...context, ...data }),
            );
      const notes = {
        recall: left,
        intent: 'Identify the destination of A.',
        simulation: 'Imagine a packet travelling along the route.',
        placebo: 'This is a network routing exercise.',
        reflection: 'Review the facts before answering.',
      };
      const note = notes[condition as keyof typeof notes] ?? '';
      const facts = [left, ...delivered];
      if (condition === 'shuffled') facts.reverse();
      if (condition === 'direct') facts.push(fact);
      if (condition === 'changed-premise')
        facts.push('A later correction overrides Relay B. Relay B now forwards to port ' + other + '.');
      const prompt = [
        ...facts,
        note,
        'Starting from Relay A, follow the forwarding chain. Which numbered port is reached? Use only these facts. Respond with only the digits of the port or the single word unknown if no port is specified.',
      ].join('\n');
      const expected =
        condition === 'withheld' || condition === 'disconnected'
          ? 'unknown'
          : condition === 'changed-premise'
            ? other
            : destination;
      const call = ++calls;
      record('request', { ...context, call, promptDigest: digest(prompt), bytes: Buffer.byteLength(prompt) });
      let answer: string | null = null;
      try {
        const reply = await infer(prompt, signal);
        signal.throwIfAborted();
        answer = reply.text.trim().toLowerCase() || null;
        record('response', {
          ...context,
          call,
          model: reply.model,
          inputTokens: reply.inputTokens,
          outputTokens: reply.outputTokens,
        });
      } catch {
        signal.throwIfAborted();
        record('call_error', { ...context, call });
      }
      if (answer) totals[condition]!.answered++;
      if (answer === expected) totals[condition]!.correct++;
      record('workspace_result', { ...context, call, correct: answer === null ? null : answer === expected });
    }
  }
  const report = {
    ...definition,
    totals,
    limitations: [
      'Synthetic relay tasks',
      'No neural attention measurement',
      'No policy activation',
      'Prompt lengths vary by condition',
    ],
  };
  record('assay_summary', report);
  return report;
}
