import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  render,
  score,
  interventionAudit,
  assignments,
  checkStage,
  controllers,
  evaluateBatch,
  gate,
  learn,
  operations,
  policySchema,
  resultSchema,
  stages,
  suite,
  summarize,
  type Stage,
  type Result,
  type Policy,
} from './cognitive.js';
import type { Journal } from './journal.js';
import type { Infer } from './study.js';
import { digest, registerAttempt } from './research.js';

export const campaignCommands = {
  'cognitive-pilot/1': '/lucent cognitive pilot',
  'lucent-cognitive/1': '/lucent cognitive full',
  'cognitive-resume/1': '/lucent cognitive resume',
} as const;
const definition = z.object({
  id: z.string().uuid(),
  owner: z.string(),
  model: z.string(),
  generation: z.number(),
  seed: z.string(),
  alpha: z.number(),
  pilot: z.boolean(),
  build: z.string(),
  concurrency: z.number().int().min(1).max(4),
});
const state = z.object({
  id: z.string().uuid(),
  status: z.enum(['running', 'paused', 'pausing', 'cancelled', 'interrupted', 'completed']),
  run: z.string(),
  completed: z.number(),
  maximum: z.number(),
});
type Progress = z.infer<typeof state>;
const vault = (id: string) => 'sealed:' + id;
const registry = 'cognitive-campaigns';
let cachedBuild: string | undefined;
const build = () =>
  (cachedBuild ??= digest([
    suite,
    render.toString(),
    score.toString(),
    assignments.toString(),
    learn.toString(),
    gate.toString(),
    evaluateBatch.toString(),
    stages.map((stage) => digest(assignments(stage, 'probe', { fixed: 'continue', adaptive: {} }))),
  ]));
export function current(j: Journal) {
  const event = j.lastEvent(registry, 'progress');
  return event ? state.parse(event.data) : null;
}
function progress(j: Journal, value: Progress) {
  j.append(registry, 'progress', value);
  j.append(value.run, 'campaign_progress', value);
  if (value.id !== value.run) j.append(value.id, 'campaign_progress', value);
  return value;
}
export function command(j: Journal, id: string, action: 'pause' | 'cancel') {
  return j.db.transaction(() => {
    const p = current(j);
    if (!p || p.id !== id || !['running', 'pausing', 'paused'].includes(p.status)) throw Error('No matching campaign');
    if (action === 'pause' && p.status !== 'running') throw Error('Already paused');
    return progress(j, { ...p, status: action === 'pause' ? 'pausing' : 'cancelled' });
  })();
}
export function recoverCampaign(j: Journal) {
  const p = current(j);
  if (p && (p.status === 'running' || p.status === 'pausing')) {
    const pending = j.lastEvent(p.id, 'batch_started'),
      done = j.lastEvent(p.id, 'batch_committed');
    progress(j, { ...p, status: pending && pending.seq > (done?.seq ?? 0) ? 'interrupted' : 'paused' });
  }
}
export function campaignSummary(j: Journal, id: string) {
  const d = j.lastEvent(vault(id), 'campaign_definition');
  if (!d) return null;
  const { seed, ...info } = definition.parse(d.data);
  const p = current(j);
  return {
    ...info,
    seedCommitment: digest(seed),
    progress: p?.id === id ? p : state.parse(j.lastEvent(id, 'campaign_progress')?.data),
    summaries: stages.map((s) => j.lastEvent(id, 'summary_' + s)?.data).filter(Boolean),
    controller: j.lastEvent(id, 'effectiveness')?.data ?? null,
    decision: j.lastEvent(id, 'campaign_decision')?.data ?? null,
  };
}
export function batchRows(j: Journal, id: string, stage: Stage, batch: number) {
  const event = j.lastEvent(vault(id), 'results_' + stage + '_' + batch);
  return event ? z.object({ rows: z.array(resultSchema).max(96) }).parse(event.data).rows : null;
}
export async function campaign(
  j: Journal,
  run: string,
  mode: 'pilot' | 'full' | 'resume',
  owner: string,
  model: string,
  concurrency: number,
  infer: Infer,
  signal: AbortSignal,
) {
  const revision = build();
  const { d, p } = j.db.transaction(() => {
    const last = current(j);
    if (mode === 'resume') {
      if (!last || last.status !== 'paused') throw Error('No resumable campaign');
      const d = definition.parse(j.lastEvent(vault(last.id), 'campaign_definition')?.data);
      if (d.owner !== owner || d.model !== model || d.generation !== j.state().generation || d.build !== revision)
        throw Error('Campaign scope changed');
      return { d, p: progress(j, { ...last, run, status: 'running' }) };
    }
    if (last && ['running', 'paused', 'pausing'].includes(last.status)) throw Error('Campaign already active');
    const seed = randomUUID(),
      pilot = mode === 'pilot';
    const attempt = registerAttempt(j, run, owner, model, pilot ? 'cognitive-pilot' : 'adaptive-executive', seed);
    const d = definition.parse({
      id: run,
      owner,
      model,
      generation: j.state().generation,
      seed,
      alpha: attempt.alpha,
      pilot,
      build: revision,
      concurrency,
    });
    j.append(vault(run), 'campaign_definition', d);
    j.append(run, 'campaign_plan', {
      suite,
      pilot,
      build: revision,
      maximumCalls: pilot ? 384 : 2432,
      batchCalls: 96,
      outputTokens: 64,
      threshold: 0.05,
      alpha: d.alpha,
      comparators: controllers.slice(0, -1),
      seedCommitment: digest(seed),
    });
    return { d, p: progress(j, { id: run, run, status: 'running', maximum: pilot ? 384 : 2432, completed: 0 }) };
  })();
  let policy: Policy | undefined,
    confirmation: Result[] = [];
  const boundary = () => {
    signal.throwIfAborted();
    const latest = current(j);
    if (latest?.id !== p.id || latest.status === 'cancelled' || j.state().generation !== d.generation)
      throw Error('Campaign stopped');
    if (latest.status === 'pausing') {
      progress(j, { ...p, status: 'paused' });
      return false;
    }
    return true;
  };
  try {
    for (const stage of (d.pilot ? ['pilot'] : ['development', 'confirmation', 'transfer']) as Stage[]) {
      const seed = d.seed + '-' + stage;
      const count = Math.ceil(assignments(stage, seed, policy).length / 96);
      const rows: Result[] = [];
      for (let batch = 0; batch < count; batch++) {
        const cached = batchRows(j, d.id, stage, batch);
        if (cached) {
          rows.push(...cached);
          continue;
        }
        if (!boundary()) return campaignSummary(j, d.id)!;
        j.append(d.id, 'batch_started', { stage, batch, run });
        const guardedInfer: Infer = (prompt, stop) => {
          const status = current(j)?.status;
          if (status === 'cancelled' || d.generation !== j.state().generation) throw Error('Cancelled');
          if (Buffer.byteLength(prompt) > 32768) throw Error('Input limit');
          return infer(prompt, stop);
        };
        const result = await evaluateBatch(
          stage,
          seed,
          batch,
          policy,
          guardedInfer,
          (kind, data) => j.append(run, kind, { ...data, batch, stage }),
          signal,
          d.concurrency,
        );
        signal.throwIfAborted();
        j.db.transaction(() => {
          const status = current(j)?.status;
          if (status !== 'running' && status !== 'pausing') throw Error('Cancelled');
          j.append(vault(d.id), 'results_' + stage + '_' + batch, { rows: result });
          j.append(d.id, 'batch_committed', { stage, batch, run, count: result.length });
          p.completed += result.length;
          progress(j, { ...p, status });
        })();
        rows.push(...result);
      }
      if (!boundary()) return campaignSummary(j, d.id)!;
      if (!checkStage(rows, stage, seed, model, policy)) throw Error('Incomplete or incompatible results');
      const summary = { stage, arms: summarize(rows, policy ? controllers : operations), ...(policy?{audit:interventionAudit(rows)}:{}) };
      if (!j.lastEvent(d.id, 'summary_' + stage)) j.append(d.id, 'summary_' + stage, summary);
      if (stage === 'development') {
        const evidence = learn(rows);
        policy = policySchema.parse(evidence.policy);
        if (!j.lastEvent(d.id, 'effectiveness')) j.append(d.id, 'effectiveness', evidence);
      }
      if (stage === 'confirmation') confirmation = rows;
      if (stage === 'transfer')
        j.append(d.id, 'campaign_decision', { ...gate(confirmation, rows, d.alpha), activated: false });
    }
    j.db.transaction(() => {
      progress(j, { ...p, status: 'completed' });
      j.append(d.id, 'reveal', { seed: d.seed, assignments: p.completed });
    })();
    return campaignSummary(j, d.id)!;
  } catch (error) {
    if (current(j)?.status !== 'cancelled') progress(j, { ...p, status: 'interrupted' });
    throw error;
  }
}
export function history(j: Journal, limit = 30) {
  return z
    .array(z.object({ run: z.string() }))
    .parse(
      j.db.prepare("select run from lucent_events_v1 where kind='campaign_plan' order by seq desc limit ?").all(limit),
    )
    .map(({ run }) => campaignSummary(j, run));
}
export function promote(j: Journal, id: string, owner: string, model: string, expectedGeneration: number) {
  return j.db.transaction(() => {
    const s = j.state(),
      d = campaignSummary(j, id);
    if (
      s.mode !== 'automatic-within-policy' ||
      s.generation !== expectedGeneration ||
      !d ||
      d.owner !== owner ||
      d.model !== model ||
      d.build !== build() ||
      d.progress?.status !== 'completed' ||
      !j.lastEvent(id, 'reveal') ||
      j.lastEvent(id, 'promoted') ||
      !z.object({ eligible: z.literal(true) }).safeParse(d.decision).success
    )
      throw Error('Controller unavailable');
    // Verify the frozen matrix instead of trusting a summary flag or an imported report.
    const locked = definition.parse(j.lastEvent(vault(id), 'campaign_definition')?.data);
    if (locked.pilot) throw Error('Pilot is descriptive');
    const load = (stage: Stage, n: number, policy?: Policy) => {
      const rows = Array.from({ length: n }, (_, i) => batchRows(j, id, stage, i) ?? []).flat();
      if (!checkStage(rows, stage, locked.seed + '-' + stage, model, policy)) throw Error('Incomplete evidence');
      return rows;
    };
    const learned = learn(load('development', 12)).policy;
    if (
      digest(learned) !== digest(resolvePolicy(j, id)) ||
      !gate(load('confirmation', 10, learned), load('transfer', 4, learned), locked.alpha).eligible
    )
      throw Error('Controller evidence failed');
    const revision = randomUUID();
    j.start(revision);
    if (!j.finish(revision, { campaign: id }, { scope: 'adaptive', owner, model, controller: id }))
      throw Error('Controller rejected');
    j.append(id, 'promoted', { revision });
    return { revision };
  })();
}
export function resolvePolicy(j: Journal, id: string) {
  const d = definition.parse(j.lastEvent(vault(id), 'campaign_definition')?.data);
  if (d.build !== build()) return null;
  return z.object({ policy: policySchema }).parse(j.lastEvent(id, 'effectiveness')?.data).policy;
}
export function replaySource(j: Journal, id: string, caseId: string, model: string) {
  const d = definition.parse(j.lastEvent(vault(id), 'campaign_definition')?.data);
  if (d.model !== model || d.build !== build() || !j.lastEvent(id, 'reveal')) throw Error('Unreconstructable source');
  const stage = d.pilot ? 'pilot' : 'development';
  const task = assignments(stage, d.seed + '-' + stage).find((t) => t.p.id === caseId);
  if (!task) throw Error('Unknown case');
  return task.p;
}
export function logPage(j: Journal, kinds: string[], after: number) {
  const raw = j.db
    .prepare(
      'SELECT seq,run,kind,payload FROM lucent_events_v1 WHERE kind IN (' +
        kinds.map(() => '?').join(',') +
        ') AND seq>? ORDER BY seq LIMIT 100',
    )
    .all(...kinds, after);
  const entries = z
    .array(z.object({ seq: z.number(), run: z.string(), kind: z.string(), payload: z.string() }))
    .parse(raw);
  return {
    events: entries.map(({ payload, ...event }) => ({
      ...event,
      data: z.record(z.string(), z.unknown()).parse(JSON.parse(payload)),
    })),
    next: entries.length === 100 ? entries.at(-1)!.seq : null,
  };
}
