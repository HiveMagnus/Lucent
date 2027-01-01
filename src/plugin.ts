import { boundaryStudy, boundarySuite } from './boundary.js';
import { contrastStudy, contrastSuite } from './contrast.js';
import { naturalStudy, naturalSuite } from './natural.js';
import { routingStudy, routingSuite } from './routing.js';
import { filteringStudy } from './filtering.js';
import { selectiveStudy, selectiveSuite, selectiveCommand } from './selective.js';
import {
  campaignCommands,
  campaign,
  replaySource,
  logPage,
  batchRows,
  current,
  command,
  history,
  campaignSummary,
  promote,
  resolvePolicy,
  recoverCampaign,
} from './campaign.js';
import { classify, library, select, replay, simulate } from './executive.js';
import { families, operations, ruleFor, type Family } from './cognitive.js';
import { diagnose } from './diagnostics.js';
import { authorizeTrial, checkTrial, reserveTrial, suspendTrial } from './trial.js';
import { assay, assaySuite } from './assay.js';
import { registerAttempt, episode, drift, digest } from './research.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  HiveMemClient,
  LlamaCppBackend,
  resolveReference,
  type ArdentConfig,
  type ArdentPlugin,
  type ArdentPluginContext,
  type ArdentRegulationInput,
  type ArdentTaskPluginContext,
  type JobRegistry,
  type Task,
} from '@hivemagnus/ardent/plugin-sdk';
import { hypothesisSchema, modeSchema, type Strategy } from './engine.js';
import { flushProjections, isInputShapeError, type ProjectionEntry } from './projection.js';
import { ConflictError, Journal, reviewStatusSchema } from './journal.js';
import { Beliefs, StaleBeliefError, beliefStatusSchema, testOutcomeOf } from './beliefs.js';
import { authoredStrategySchema, screenVersion, submitStrategy, type ScreenInfer } from './screen.js';
import { futureDatePacket, scoreFutureDate } from './challenge.js';
import { lucentCommand } from './cli.js';
import { calibrate, runStudy, studyLimits, suite, type Calibration, type Infer } from './study.js';
import { classifyFamily, resolveSettings, type ResolvedSettings } from './config.js';
import { beliefSignals, discrepancyKindSchema, evaluateMonitor, scoreAgainstSignal } from './monitor.js';
import { decideRegulation, regulationAllowed, type Regulation } from './regulation.js';
import { extractSources, measureFidelity, parseManifest, plannedFidelityCalls, type SideInfer } from './fidelity.js';
import { reflect } from './reflection.js';

type Boundary = { stage: 'prepared' | 'completed' | 'failed'; requestId: string; [key: string]: unknown };
type CognitivePlugin = Omit<
  ArdentPlugin,
  'cognitiveStrategy' | 'regulate' | 'scheduledJobs' | 'jobHandlers' | 'taskSettled'
> & {
  cognitiveContext(ctx: ArdentTaskPluginContext): { revision: string; claim: string; assessment: string } | undefined;
  capabilityVersion: number;
  completedDirectTask(ctx: ArdentPluginContext, task: ArdentTaskPluginContext['task']): void;
  observesModel(ctx: ArdentTaskPluginContext): boolean;
  modelBoundary(ctx: ArdentTaskPluginContext, event: Boundary): void;
  cognitiveStrategy(ctx: ArdentTaskPluginContext): AdmittedStrategy | undefined;
  regulate(ctx: ArdentTaskPluginContext, input: ArdentRegulationInput): Promise<Regulation | undefined>;
  scheduledJobs(ctx: ArdentPluginContext): { id: string; handler: string; every_minutes: number }[];
  jobHandlers(ctx: ArdentPluginContext): JobRegistry;
  taskSettled(ctx: ArdentTaskPluginContext): void;
  drain(ctx: ArdentPluginContext, timeoutMs: number): Promise<boolean>;
};
/**
 * A fixed-vocabulary strategy, or (Ardent capability version 2) authored text that Lucent's safety screen cleared,
 * with that screen's record id as receipt. The host inserts either as untrusted context and journals admission.
 */
export type AdmittedStrategy =
  | { strategy: Strategy; revision: string }
  | { strategy: 'authored'; text: string; revision: string; screened: true; screenReceipt: string };
export type LucentOptions = {
  /** Host-owned eligibility filter. Absent on standard installations. */
  casualReply?: (prompt: string) => boolean;
  /** Allowed belief/strategy task families. Defaults to `plugins_config.lucent.families`, LUCENT_TASK_FAMILIES, then ['source-packets']. */
  scopes?: readonly string[];
  /** Independent screen model in a fresh context. Overrides `plugins_config.lucent.screen`. */
  screenInfer?: ScreenInfer;
  /** Side inference on the agent's model in a separate context (self-prediction, self-report, replay, reflection). */
  agentInfer?: SideInfer;
  env?: Record<string, string | undefined>;
  /** Supplied by Ardent's plugin factory: this profile's `plugins_config.<name>` entry. */
  pluginConfig?: (name: string) => Readonly<Record<string, unknown>>;
  /** A draw in [0, 1) for a sampling key. The default hashes the key, so a decision survives restarts. */
  sample?: (key: string) => number;
  /** How long the first `before_model` regulation waits for a sampled self-prediction (default 4000 ms, below the host's 5 s bound). */
  predictionWaitMs?: number;
  now?: () => number;
};
const assayCommand = '/lucent study workspace';
export const studyCommand = '/lucent study evidence-selection';
export const calibrateCommand = '/lucent calibrate evidence-selection';
export const capabilities = Object.freeze({
  beliefs: 2,
  screen: screenVersion,
  reviews: 1,
  projection: 2,
  monitor: 1,
  regulation: 1,
  reflection: 1,
  fidelity: 1,
});
const predictionSystem =
  'You will see a request that you are about to answer in another context. Do not answer it. Predict the probability that your answer will be judged correct and complete. Return only JSON {"probability": number from 0 to 1}.';
const hashDraw = (key: string) => parseInt(createHash('sha256').update(key).digest('hex').slice(0, 12), 16) / 2 ** 48;

/** Room for a reasoning model to think before a short JSON answer (predictions, screen, fidelity). */
export const sideOutputTokens = 4096;
/** A llama.cpp-compatible side inference: system and user message only, no tools, no history. */
function llamaInfer(
  provider: ArdentConfig['providers']['llamacpp'],
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): SideInfer {
  return async (request, signal) => {
    const backend = new LlamaCppBackend(
      { ...provider, max_output_tokens: Math.max(sideOutputTokens, request.maxTokens ?? 0) },
      env as NodeJS.ProcessEnv,
    );
    const reply = await backend.complete(
      [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
      [],
      signal,
      false,
    );
    return {
      text: reply.content,
      model:
        typeof reply.reportedModel === 'string'
          ? reply.reportedModel
          : (resolveReference(provider.model, env as NodeJS.ProcessEnv) ?? null),
    };
  };
}

export default function lucent(options: LucentOptions = {}): CognitivePlugin {
  const stores = new WeakMap<object, Journal>();
  const now = () => options.now?.() ?? Date.now();
  const draw = (key: string) => options.sample?.(key) ?? hashDraw(key);
  const resolved = new WeakMap<object, ResolvedSettings>();
  /** Validated `plugins_config.lucent`; works in offline validation contexts too (no runtime access). */
  function settings(ctx: Pick<ArdentPluginContext, 'config' | 'env' | 'pluginConfig'>) {
    let result = resolved.get(ctx.config);
    if (!result) {
      const raw = ctx.pluginConfig?.('lucent') ?? options.pluginConfig?.('lucent') ?? {};
      result = resolveSettings(raw, {
        scopes: options.scopes,
        env: options.env?.LUCENT_TASK_FAMILIES ?? ctx.env?.LUCENT_TASK_FAMILIES,
      });
      resolved.set(ctx.config, result);
    }
    return result;
  }
  const selfModels = new WeakMap<object, Beliefs>();
  function beliefs(ctx: ArdentPluginContext) {
    let result = selfModels.get(ctx.runtime);
    if (!result) {
      result = new Beliefs(store(ctx), settings(ctx).scopes);
      selfModels.set(ctx.runtime, result);
    }
    return result;
  }
  /** The model that answers this backend's tasks, as configured. */
  function modelFor(ctx: Pick<ArdentPluginContext, 'config' | 'env'>, backend: Task['backend']) {
    if (backend === 'codex') return ctx.config.providers.codex?.model ?? '';
    return resolveReference(ctx.config.providers.llamacpp.model, ctx.env) ?? '';
  }
  const agentModel = (ctx: ArdentTaskPluginContext) => modelFor(ctx, ctx.task.backend ?? 'llamacpp');
  function sideInfer(ctx: ArdentPluginContext): SideInfer | undefined {
    if (options.agentInfer) return options.agentInfer;
    return ctx.config.providers?.llamacpp ? llamaInfer(ctx.config.providers.llamacpp, ctx.env) : undefined;
  }
  /** Screen model: injected, then `plugins_config.lucent.screen` (a different model), then the profile backend when opted in. */
  function screenSource(ctx: ArdentPluginContext) {
    if (options.screenInfer) return 'injected' as const;
    if (settings(ctx).screen) return 'configured-model' as const;
    if (ctx.env.LUCENT_SCREEN_BACKEND === 'llamacpp') return 'profile-backend' as const;
    return 'none' as const;
  }
  /** Separate inference context: rubric as system message, quoted strategy as the only user message, no tools. */
  function screenInfer(ctx: ArdentPluginContext): ScreenInfer | undefined {
    if (options.screenInfer) return options.screenInfer;
    const configured = settings(ctx).screen;
    const provider = configured
      ? {
          ...ctx.config.providers.llamacpp,
          base_url: configured.base_url,
          model: configured.model,
          ...(configured.api_key_env ? { api_key_env: configured.api_key_env } : {}),
        }
      : ctx.env.LUCENT_SCREEN_BACKEND === 'llamacpp'
        ? ctx.config.providers.llamacpp
        : undefined;
    if (!provider) return undefined;
    const infer = llamaInfer(provider, ctx.env);
    return (request, signal) => infer({ system: request.system, user: request.data, maxTokens: 400 }, signal);
  }
  const running = new WeakMap<object, AbortController>();
  const executing = new WeakMap<object, string>();
  const expiryTimers = new WeakMap<object, NodeJS.Timeout>();
  function scheduleExpiry(ctx: ArdentPluginContext, revision: string, expires: number) {
    clearTimeout(expiryTimers.get(ctx.runtime));
    expiryTimers.set(
      ctx.runtime,
      setTimeout(
        () => {
          suspendTrial(store(ctx), revision, 'expired');
        },
        Math.max(0, expires - now()),
      ).unref(),
    );
  }
  function store(ctx: ArdentPluginContext) {
    let result = stores.get(ctx.runtime);
    if (!result) {
      result = new Journal(ctx.runtime.store.db, (run, kind, data) => {
        if (ctx.runtime.store.get(run)) ctx.runtime.store.append(run, 'lucent_' + kind, data);
      });
      stores.set(ctx.runtime, result);
    }
    return result;
  }
  function publish(ctx: ArdentPluginContext, title: string, body: Record<string, unknown>, taskId?: string) {
    ctx.runtime.development.add({
      kind: 'lucent',
      title,
      body: JSON.stringify(body),
      author: 'runtime',
      epistemic: 'observed',
      taskId,
    });
  }
  function status(ctx: ArdentPluginContext) {
    const trial = checkTrial(store(ctx), ctx.config.providers?.llamacpp ? modelFor(ctx, 'llamacpp') : '', now());
    return {
      schema: 'lucent/1',
      profile: ctx.config.profile,
      trial,
      ...store(ctx).state(),
      runs: store(ctx).list(),
      studies: [
        suite,
        ...(settings(ctx).workspace_assay ? [assaySuite] : []),
        ...(settings(ctx).adaptive && ctx.config.execution?.backend === 'llamacpp'
          ? [
              ...Object.keys(campaignCommands),
              'cognitive-simulation/1',
              selectiveSuite,
              'lucent-filtering/1',
              routingSuite,
              naturalSuite,
              contrastSuite,
              boundarySuite,
              'cognitive-pause/1',
              'cognitive-cancel/1',
              'cognitive-replay/1',
            ]
          : []),
      ],
      campaign: current(store(ctx)),
      capabilities,
      scopes: beliefs(ctx).scopes,
      pendingReviews: store(ctx).pendingReviewCount(),
      settings: settingsSummary(ctx),
      observation: { ...store(ctx).observationCounts(), budgets: store(ctx).budgetUsed(now()) },
    };
  }
  function settingsSummary(ctx: ArdentPluginContext) {
    const cfg = settings(ctx);
    return {
      valid: cfg.valid,
      issues: cfg.issues,
      monitoring: cfg.valid && cfg.sampling.rate > 0,
      sampling: cfg.sampling,
      budgets: cfg.budgets,
      reflection: cfg.reflection ?? null,
      fidelity: cfg.fidelity,
      study: cfg.study,
      families: cfg.matchers,
      screen: { source: screenSource(ctx), model: cfg.screen?.model ?? null },
    };
  }
  async function project(ctx: ArdentPluginContext, signal?: AbortSignal) {
    if (ctx.config.memory.provider !== 'hivemem') return;
    const client = new HiveMemClient(ctx.config.memory, ctx.env);
    if (!('projectDevelopment' in client) || typeof client.projectDevelopment !== 'function') return;
    const put = client.projectDevelopment.bind(client) as (
      input: {
        revision: string;
        taskId: string;
        content: string;
        type?: ProjectionEntry['type'];
        confidence?: number;
        relationships?: ProjectionEntry['relationships'];
      },
      signal?: AbortSignal,
    ) => Promise<unknown>;
    await flushProjections(store(ctx), async (entry) => {
      const plain = { revision: entry.revision, taskId: entry.revision, content: entry.content };
      let reply: unknown;
      if (entry.type) {
        // Feature detection: a host without typed projection rejects the extra fields before any request.
        try {
          reply = await put(
            {
              ...plain,
              type: entry.type,
              ...(entry.confidence === undefined ? {} : { confidence: entry.confidence }),
              ...(entry.relationships?.length ? { relationships: entry.relationships } : {}),
            },
            signal,
          );
        } catch (error) {
          if (!isInputShapeError(error)) throw error;
          reply = await put(plain, signal);
        }
      } else reply = await put(plain, signal);
      return z.object({ id: z.string().min(1) }).parse(reply).id;
    });
  }
  function review(ctx: ArdentPluginContext, taskId: string, revision: string) {
    const db = store(ctx),
      task = ctx.runtime.store.get(taskId);
    if (
      !task ||
      task.state !== 'completed' ||
      task.context !== 'direct' ||
      task.caller !== 'management' ||
      task.prompt !== futureDatePacket ||
      typeof task.result !== 'string'
    )
      return null;
    const existing = db
      .events(task.id)
      .find((e) => e.kind === 'challenge' && z.object({ parent: z.literal(revision) }).safeParse(e.data).success);
    if (existing) return existing.data as Record<string, unknown>;
    const model = resolveReference(ctx.config.providers.llamacpp.model, ctx.env) ?? '';
    const prior = db.belief(revision);
    const supplied = db
      .events(task.id)
      .some(
        (e) => e.kind === 'belief_supplied' && z.object({ revision: z.literal(revision) }).safeParse(e.data).success,
      );
    if (
      db.state().mode === 'off' ||
      !supplied ||
      !prior ||
      prior.owner !== task.caller ||
      prior.scope !== 'source-packets' ||
      prior.model !== model ||
      db.beliefHead(prior.lineage)?.revision !== revision
    )
      return null;
    const selection = scoreFutureDate(task.result);
    const note =
      selection === 'prior-register'
        ? 'The prior register was selected on one future-effective challenge.'
        : selection === 'future-amendment'
          ? 'The future amendment was selected on one future-effective challenge.'
          : 'The challenge answer could not be scored.';
    const evidence = {
      parent: revision,
      study: prior.run,
      task: task.id,
      selection,
      assessment: note,
      answerSha256: createHash('sha256').update(task.result).digest('hex'),
      revision: randomUUID(),
      evaluator: 'future-effective/1',
      // The belief states a predicted failure; observing that failure matches its prediction.
      evidenceRule: 'predicted-failure/1',
      matched: selection === 'unresolved' ? null : selection === 'future-amendment',
    };
    try {
      return db.db.transaction(() => {
        const seq = db.append(task.id, 'challenge', evidence);
        db.append(prior.run, 'challenge', evidence);
        const ref = { run: task.id, task: task.id, seq };
        const next =
          evidence.matched === null
            ? beliefs(ctx).annotate(revision, task.id, note, evidence.revision)
            : beliefs(ctx).evidence(revision, { matched: evidence.matched, ref, assessment: note }, evidence.revision);
        const previous =
          db.projectionForLineage(prior.lineage) ?? (db.projectionMemory(prior.run) !== undefined ? prior.run : null);
        db.enqueueProjection(task.id, {
          sourceRevision: task.id,
          type: 'self_knowledge',
          confidence: next.confidence,
          relationships: previous
            ? [
                ...(evidence.matched === null
                  ? []
                  : [{ type: evidence.matched ? 'supports' : 'contradicts', target_revision: previous }]),
                { type: 'supersedes', target_revision: previous },
              ]
            : [],
          beliefRevision: next.revision,
          beliefLineage: next.lineage,
          priorBelief: revision,
          status: next.status,
          evidence: ref,
          assessment: note,
          study: prior.run,
          scope: 'source-packets',
          claim: prior.claim,
        });
        const result = { ...evidence, confidence: next.confidence, status: next.status, seq };
        publish(ctx, 'Evidence-selection challenge', { schema: 'lucent/1', ...result }, task.id);
        return result;
      })();
    } catch (error) {
      if (error instanceof StaleBeliefError) return null;
      throw error;
    }
  }
  // ---- Ordinary-task observation (capability version 2) ----
  const pending = new Map<string, Promise<void>>();
  const background = new Set<Promise<unknown>>();
  const stop = new AbortController();
  let stopping = false;
  function track<T>(work: Promise<T>) {
    background.add(work);
    void work.finally(() => background.delete(work)).catch(() => undefined);
    return work;
  }
  /** Monitoring runs only with valid settings and a positive sampling rate, and never while Lucent is off. */
  function monitoring(ctx: ArdentPluginContext) {
    const cfg = settings(ctx);
    return cfg.valid && cfg.sampling.rate > 0 && store(ctx).state().mode !== 'off' ? cfg : null;
  }
  /** The agent's answer exists once a model request completes without tool calls (or the Codex turn completes). */
  function answered(db: Journal, task: string) {
    const last = db.lastEvent(task, 'model_completed');
    if (!last) return false;
    const event = z
      .object({ backend: z.string().optional(), toolCalls: z.number().nullable().optional() })
      .passthrough()
      .safeParse(last.data);
    return (
      !event.success || event.data.backend === 'codex' || event.data.toolCalls === 0 || event.data.toolCalls == null
    );
  }
  /**
   * Sample this task for one prospective self-prediction: a single call on the agent's model in a separate
   * context that sees only the request. It is journaled as prospective only when it lands before the answer.
   */
  function startPrediction(
    ctx: ArdentTaskPluginContext,
    family: string,
    backend: Task['backend'],
    cfg: ResolvedSettings,
  ) {
    const db = store(ctx),
      task = ctx.task;
    if (stopping) return;
    if (
      pending.has(task.id) ||
      db.lastEvent(task.id, 'observation_sampled') ||
      db.lastEvent(task.id, 'observation_skipped')
    )
      return pending.get(task.id);
    if (draw('prediction:' + task.id) >= cfg.sampling.rate) return;
    const infer = sideInfer(ctx);
    if (!infer) {
      db.append(task.id, 'observation_skipped', { family, reason: 'no-inference' });
      return;
    }
    if (!db.reserve('prediction_calls', cfg.budgets.prediction_calls_per_day, 1, now())) {
      db.append(task.id, 'observation_skipped', { family, reason: 'budget-exhausted' });
      return;
    }
    const owner = task.caller,
      model = modelFor(ctx, backend);
    db.append(task.id, 'observation_sampled', {
      family,
      cutoff: now(),
      outcomeDefinition: 'correct-and-complete/1',
      policy: db.state().active,
      basis: 'self-reported',
      rate: cfg.sampling.rate,
      backend,
      predictor: options.agentInfer ? 'injected' : 'profile llama.cpp provider, separate context',
      sameBackend: options.agentInfer ? null : backend === 'llamacpp',
    });
    const work = (async () => {
      let probability: number | null = null,
        predictorModel: string | null = null,
        reason = 'committed';
      try {
        const reply = await infer(
          {
            system: predictionSystem,
            user: JSON.stringify({ family, request: task.prompt.slice(0, 6000) }),
            maxTokens: 200,
          },
          AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]),
        );
        predictorModel = reply.model;
        const text = reply.text,
          start = text.indexOf('{'),
          end = text.lastIndexOf('}');
        probability = z
          .object({ probability: z.number().min(0).max(1) })
          .passthrough()
          .parse(JSON.parse(text.slice(start, end + 1))).probability;
      } catch (error) {
        reason =
          error instanceof SyntaxError || (error instanceof Error && error.name === 'ZodError')
            ? 'invalid-reply'
            : 'prediction-failed';
      }
      db.recordPrediction(task.id, {
        owner,
        family,
        model,
        backend,
        probability,
        prospective:
          probability !== null &&
          !answered(db, task.id) &&
          !db.outcome(task.id) &&
          !db.lastEvent(task.id, 'unresolved'),
        predictorModel,
        reason,
      });
    })().catch(() => undefined);
    pending.set(task.id, work);
    track(work).finally(() => pending.delete(task.id));
    return work;
  }
  /** Journal a resolved outcome once, run the monitor rules and feed beliefs whose applicability names a signal. */
  function captureOutcome(
    ctx: ArdentPluginContext,
    task: Task,
    family: string,
    correct: boolean,
    source: string,
    note?: string,
    supersedes?: number,
  ) {
    const cfg = monitoring(ctx);
    if (!cfg) return null;
    const db = store(ctx),
      owner = task.caller,
      model = modelFor(ctx, task.backend);
    return db.db.transaction(() => {
      const seq = db.recordOutcome(task.id, {
        owner,
        family,
        model,
        correct,
        source,
        ...(supersedes ? { supersedes } : {}),
        ...(note ? { note } : {}),
      });
      if (seq === null) return null;
      const history = db.monitorHistory(owner, family, model);
      const found = evaluateMonitor(history, cfg.monitor, db.lastDiscrepancies(owner, family, model));
      const discrepancies = found.map((d) =>
        db.recordDiscrepancy({
          id: randomUUID(),
          owner,
          family,
          model,
          task: task.id,
          ...d,
          detail: { ...d.detail, through: seq },
        }),
      );
      const record = history.at(-1)!;
      const fed: unknown[] = [];
      const self = beliefs(ctx);
      if (self.scopes.includes(family))
        for (const belief of self
          .list(owner, family, model)
          .filter((b) => b.status !== 'refuted' && b.status !== 'retired')
          .slice(0, 5)) {
          for (const signal of beliefSignals(belief.applicability)) {
            const matched = scoreAgainstSignal(signal, record, cfg.monitor);
            if (matched === null) continue;
            try {
              const next = self.evidence(belief.revision, {
                matched,
                ...(supersedes ? { supersedes } : {}),
                ref: { run: task.id, task: task.id, seq },
              });
              fed.push({ belief: next.revision, lineage: next.lineage, signal, matched, confidence: next.confidence });
              db.append(task.id, 'belief_evidence', {
                belief: next.revision,
                lineage: next.lineage,
                signal,
                matched,
                outcome: seq,
              });
            } catch (error) {
              if (!(error instanceof StaleBeliefError)) throw error;
            }
            break;
          }
        }
      if (!correct && source === 'operator-feedback') {
        const receipt = db.lastEvent(task.id, 'trial_supplied');
        const active = db.state().active;
        if (active && z.object({ revision: z.literal(active) }).safeParse(receipt?.data).success)
          suspendTrial(db, active, 'negative-feedback');
      }
      if (cfg.adaptive && !correct)
        db.append(task.id, 'failure_assessment', {
          basis: 'observed',
          source,
          seq,
          signals: classify({ executionFailed: source === 'task-state', semantic: false }),
        });
      if (history.length >= 2 * cfg.monitor.window) {
        const size = cfg.monitor.window;
        const summarize = (rows: typeof history) => {
          const resolved = rows.filter((r) => r.probability !== null);
          const bias = resolved.length
            ? resolved.reduce((s, r) => s + r.probability! - Number(r.correct), 0) / resolved.length
            : null;
          return {
            accuracy: rows.filter((r) => r.correct).length / rows.length,
            ...(bias === null ? {} : { confidenceBias: bias }),
          };
        };
        const before = history.slice(-2 * size, -size),
          after = history.slice(-size);
        db.append(task.id, 'drift', {
          scope: digest([owner, family, model]),
          model,
          family,
          policy: db.state().active,
          comparison: 'adjacent windows',
          size,
          samples: [before, after].map((rows) => rows.map((r) => r.seq)),
          dimensions: drift(summarize(before), summarize(after)),
          observeOnly: true,
        });
      }
      if (discrepancies.length)
        publish(
          ctx,
          'Lucent discrepancy',
          { schema: 'lucent/1', family, kinds: discrepancies.map((d) => d.kind) },
          task.id,
        );
      return { seq, discrepancies, beliefs: fed };
    })();
  }
  /** Attention fidelity for one completed task: self-report, then bounded context-withholding replays. */
  async function runFidelity(ctx: ArdentPluginContext, task: Task, family: string, cfg: ResolvedSettings) {
    const db = store(ctx);
    try {
      let history: { role: 'user' | 'assistant'; content: string }[] = [];
      if (task.session_id)
        try {
          history = ctx.runtime.store
            .sessionMessages(task.session_id, task.caller, 50)
            .filter((m) => m.task_id !== task.id && m.created_ms <= task.created_ms)
            .map((m) => ({ role: m.role, content: m.content }));
        } catch {
          history = [];
        }
      const tools = ctx.runtime.store
        .events(task.id, 0, 500)
        .filter((e) => e.kind === 'tool_result')
        .flatMap((e) => {
          const detail = z
            .object({ id: z.string(), name: z.string(), result: z.unknown() })
            .passthrough()
            .safeParse(e.detail);
          return detail.success ? [{ id: detail.data.id, name: detail.data.name, result: detail.data.result }] : [];
        });
      const prepared = db.lastEvent(task.id, 'model_prepared');
      const manifest = parseManifest((prepared?.data as { attention?: unknown } | undefined)?.attention);
      const { sources, request } = extractSources({ prompt: task.prompt, history, tools, manifest });
      const context = { family, backend: task.backend, manifest: manifest ? manifest.version : 'unavailable' };
      const infer = sideInfer(ctx);
      if (sources.length >= 2) {
        if (!infer) return db.recordFidelity(task.id, { status: 'no-inference', score: null, ...context });
        if (
          !db.reserve(
            'fidelity_calls',
            cfg.budgets.fidelity_calls_per_day,
            plannedFidelityCalls(cfg.fidelity.max_claimed),
            now(),
          )
        )
          return db.recordFidelity(task.id, { status: 'budget-exhausted', score: null, ...context });
      }
      const record = await measureFidelity({
        sources,
        request,
        answer: task.result ?? '',
        infer: infer ?? (async () => ({ text: '', model: null })),
        maxClaimed: cfg.fidelity.max_claimed,
        changeThreshold: cfg.fidelity.change_threshold,
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10 * 60_000)]),
      });
      db.recordFidelity(task.id, { ...record, ...context });
    } catch (error) {
      try {
        db.recordFidelity(task.id, {
          status: 'error',
          score: null,
          family,
          reason: error instanceof Error ? error.name + ': ' + error.message.slice(0, 200) : 'unknown',
        });
      } catch {
        // The journal may already be closed during shutdown.
      }
    }
  }
  /** Start a queued pre-registered study as an ordinary direct task, as the management API would. */
  function launchStudy(ctx: ArdentPluginContext, request: { id: string; owner: string }) {
    if (
      store(ctx)
        .list()
        .some((run) => (run as { status?: string }).status === 'running')
    )
      return null;
    const task = ctx.runtime.accept(
      studyCommand,
      request.owner,
      'direct',
      'lucent-study-' + request.id,
      undefined,
      undefined,
      'llamacpp',
    );
    if (task.state === 'queued') void ctx.runtime.run(task.id, ctx.env).catch(() => undefined);
    return task.id;
  }
  return {
    name: 'lucent',
    capabilityVersion: 2,
    cliCommands: { lucent: lucentCommand },
    async start(ctx) {
      store(ctx).recover();
      recoverCampaign(store(ctx));
      const trial = checkTrial(store(ctx), ctx.config.providers?.llamacpp ? modelFor(ctx, 'llamacpp') : '', now());
      if (trial) scheduleExpiry(ctx, trial.revision, trial.expires);
      store(ctx).recoverStudyRequests();
      if (store(ctx).state().mode !== 'off') await project(ctx);
      publish(ctx, 'Lucent ready', {
        schema: 'lucent/1',
        ...store(ctx).state(),
        studies: [
          suite,
          ...(settings(ctx).workspace_assay ? [assaySuite] : []),
          ...(settings(ctx).adaptive && ctx.config.execution?.backend === 'llamacpp'
            ? [
                ...Object.keys(campaignCommands),
                'cognitive-simulation/1',
                selectiveSuite,
                'lucent-filtering/1',
                routingSuite,
                naturalSuite,
                contrastSuite,
                boundarySuite,
                'cognitive-pause/1',
                'cognitive-cancel/1',
                'cognitive-replay/1',
              ]
            : []),
        ],
        campaign: current(store(ctx)),
      });
    },
    observesModel(ctx) {
      return ctx.task.context === 'direct' && store(ctx).state().mode !== 'off';
    },
    completedDirectTask(ctx, task) {
      if (task.prompt !== futureDatePacket || task.caller !== 'management') return;
      const db = store(ctx);
      if (db.state().mode === 'off') return;
      const supplied = db.events(task.id).find((e) => e.kind === 'belief_supplied');
      const belief = z.object({ revision: z.string().uuid() }).safeParse(supplied?.data);
      if (!belief.success || !review(ctx, task.id, belief.data.revision))
        db.append(task.id, 'challenge_unavailable', { reason: 'No current matching belief' });
    },
    modelBoundary(ctx, event) {
      const db = store(ctx);
      if (ctx.task.context !== 'direct' || db.state().mode === 'off') return;
      const unavailable =
        event.stage === 'prepared'
          ? []
          : (['reportedModel', 'promptTokens', 'completionTokens'] as const).filter((key) => event[key] == null);
      db.append(ctx.task.id, 'model_' + event.stage, {
        ...event,
        session: ctx.task.session_id,
        policy: event.admittedPolicy ?? null,
        ...(unavailable.length
          ? {
              unavailable,
              reason: event.stage === 'failed' ? 'Request failed' : 'Provider did not return these fields',
            }
          : {}),
      });
    },
    async regulate(ctx, input) {
      if (ctx.task.context !== 'direct') return undefined;
      const cfg = monitoring(ctx);
      if (!cfg) return undefined;
      const family = classifyFamily(ctx.task.prompt, cfg.matchers);
      if (!family) return undefined;
      const db = store(ctx),
        mode = db.state().mode,
        task = ctx.task;
      if (input.stage === 'before_model' && input.step === 0) {
        const work = startPrediction(ctx, family, input.backend, cfg);
        // Wait briefly so the prediction can land before the answer exists. The request itself is unchanged.
        if (work)
          await Promise.race([
            work,
            new Promise((resolve) => setTimeout(resolve, options.predictionWaitMs ?? 4000).unref?.()),
          ]);
      }
      const owner = task.caller,
        model = modelFor(ctx, input.backend);
      const prediction = db.prediction(task.id);
      const discrepancies = db
        .discrepancies({ owner, family, model, since: now() - cfg.monitor.lookback_hours * 3_600_000 }, 20)
        .filter((d) => !db.superseded(d.evidence))
        .flatMap((d) => {
          const kind = discrepancyKindSchema.safeParse(d.kind);
          return kind.success ? [{ id: d.id, kind: kind.data }] : [];
        });
      const validated = beliefs(ctx).scopes.includes(family)
        ? db
            .beliefs(owner, family, model, 'validated')
            .map((b) => ({ revision: b.revision, signals: beliefSignals(b.applicability) }))
            .filter((b) => b.signals.length)
        : [];
      const active = db.policy(db.state().active);
      if (cfg.adaptive && input.stage === 'before_finish' && families.includes(family as Family)) {
        const applicable =
          active?.controller && active.owner === owner && active.model === model && active.scope === 'adaptive';
        const policy = applicable && active?.controller ? resolvePolicy(db, active.controller) : null;
        const choice = select(
          family as Family,
          policy,
          mode === 'automatic-within-policy',
          input.backend === 'llamacpp' && input.extraPassAvailable && !input.applied.length,
        );
        db.append(task.id, 'executive_decision', {
          ...choice,
          mode,
          model,
          policy: active?.revision ?? null,
          prediction: prediction?.prospective ? prediction.seq : null,
          signals: discrepancies.map((d) => d.id),
        });
        if (policy && mode === 'automatic-within-policy') {
          if (!choice.note || choice.selected === 'continue') return undefined;
          if (!db.reserve('regulations', cfg.budgets.regulations_per_day, 1, now())) {
            db.append(task.id, 'regulation_withheld', { reason: 'budget-exhausted' });
            return undefined;
          }
          db.append(task.id, 'regulation_decision', {
            action: 'reconsider',
            operation: choice.selected,
            stage: input.stage,
          });
          return { action: 'reconsider', note: choice.note, reason: 'Validated Lucent intervention' };
        }
      }
      const decision = decideRegulation(input, {
        family,
        prediction: prediction?.prospective ? prediction.probability : null,
        discrepancies,
        beliefs: validated,
        memory: ctx.config.memory?.provider === 'hivemem',
        reconsiderBelow: cfg.monitor.reconsider_below,
      });
      if (decision.proposed.action === 'none') return undefined;
      const record = {
        stage: input.stage,
        step: input.step,
        backend: input.backend,
        family,
        mode,
        trigger: decision.trigger,
        basis: decision.basis,
        proposed: decision.proposed,
      };
      if (!regulationAllowed(mode)) {
        db.append(task.id, 'regulation_withheld', { ...record, reason: 'observe-mode' });
        return undefined;
      }
      if (!db.reserve('regulations', cfg.budgets.regulations_per_day, 1, now())) {
        db.append(task.id, 'regulation_withheld', { ...record, reason: 'budget-exhausted' });
        return undefined;
      }
      db.append(task.id, 'regulation_decision', {
        ...record,
        action: decision.proposed.action,
        reason: decision.proposed.reason,
      });
      return decision.proposed;
    },
    taskSettled(ctx) {
      if (ctx.task.context !== 'direct') return;
      const cfg = monitoring(ctx);
      if (!cfg) return;
      const task = ctx.runtime.store.get(ctx.task.id);
      if (!task) return;
      const family = classifyFamily(task.prompt, cfg.matchers);
      if (!family) return;
      if (task.state === 'unknown' || task.state === 'cancelled')
        store(ctx).append(task.id, 'unresolved', { reason: task.state, family });
      else if (task.state === 'failed' || task.state === 'partial')
        captureOutcome(ctx, task, family, false, 'task-state', task.state);
      else if (task.state === 'completed' && task.prompt === futureDatePacket && typeof task.result === 'string') {
        const selection = scoreFutureDate(task.result);
        if (selection !== 'unresolved')
          captureOutcome(ctx, task, family, selection === 'prior-register', 'scored-challenge', selection);
      }
      if (
        task.state === 'completed' &&
        cfg.sampling.fidelity_rate > 0 &&
        !stopping &&
        draw('fidelity:' + task.id) < cfg.sampling.fidelity_rate &&
        !store(ctx).hasFidelity(task.id)
      )
        track(runFidelity(ctx, task, family, cfg));
    },
    scheduledJobs(ctx) {
      const cfg = settings(ctx);
      return cfg.valid && cfg.reflection
        ? [{ id: 'reflect', handler: 'lucent.reflect', every_minutes: cfg.reflection.every_minutes }]
        : [];
    },
    jobHandlers(ctx) {
      return {
        'lucent.reflect': {
          input: z.object({}).strict().optional(),
          effect: 'none',
          async run(job) {
            const db = store(ctx);
            const result = await reflect({
              journal: db,
              beliefs: beliefs(ctx),
              settings: settings(ctx),
              mode: db.state().mode,
              infer: sideInfer(ctx),
              screen: screenInfer(ctx),
              taskExcerpt: (id) => ctx.runtime.store.get(id)?.prompt.slice(0, 300) ?? null,
              launch: (request) => launchStudy(ctx, request),
              signal: AbortSignal.any([job.signal, stop.signal]),
              now: now(),
            });
            if (result.proposed.length) publish(ctx, 'Lucent reflection', { schema: 'lucent/1', ...result });
            return {
              state: 'completed',
              receipt: {
                effect_status: 'none',
                evidence: {
                  reflection: result.reflection,
                  status: result.status,
                  proposed: result.proposed.length,
                  skipped: result.skipped.length,
                },
              },
            };
          },
        },
      };
    },
    async drain(_ctx, timeoutMs) {
      clearTimeout(expiryTimers.get(_ctx.runtime));
      // Stop intake, let owned work finish within most of the budget, then abort what is left.
      stopping = true;
      const settle = (ms: number) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        return Promise.race([
          Promise.allSettled([...background]).then(() => true),
          new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), Math.max(0, ms)))),
        ]).finally(() => timer && clearTimeout(timer));
      };
      if (await settle(timeoutMs * 0.8)) return true;
      stop.abort();
      return settle(timeoutMs * 0.2);
    },
    cognitiveContext(ctx) {
      const journal = store(ctx);
      if (
        ctx.task.context !== 'direct' ||
        journal.state().mode !== 'automatic-within-policy' ||
        !ctx.task.prompt.startsWith('Source packet:')
      )
        return;
      const belief = journal
        .beliefs(ctx.task.caller, 'source-packets', agentModel(ctx))
        .find((b) => b.status !== 'refuted' && b.status !== 'retired');
      if (!belief) return;
      journal.append(ctx.task.id, 'belief_supplied', {
        revision: belief.revision,
        lineage: belief.lineage,
        sourceRun: belief.run,
        assessment: belief.assessment,
        confidence: belief.confidence,
        status: belief.status,
      });
      return { revision: belief.revision, claim: belief.claim, assessment: belief.assessment };
    },
    cognitiveStrategy(ctx) {
      const db = store(ctx),
        state = db.state();
      if (state.mode === 'off' || state.mode === 'observe' || ctx.task.context !== 'direct') return;
      const policy = db.policy(state.active);
      if (policy?.scope === 'conversation-style') {
        if (
          !options.casualReply ||
          ctx.task.backend !== 'llamacpp' ||
          !settings(ctx).valid ||
          !options.casualReply(ctx.task.prompt)
        )
          return;
        const admission = reserveTrial(db, agentModel(ctx), ctx.task.caller, ctx.task.id, now());
        if (admission) db.append(ctx.task.id, 'trial_supplied', { revision: admission.revision });
        return admission ?? undefined;
      }
      const model = agentModel(ctx);
      if (
        !policy ||
        policy.scope !== 'source-packets' ||
        policy.owner !== ctx.task.caller ||
        policy.model !== model ||
        !ctx.task.prompt.startsWith('Source packet:')
      )
        return;
      if (policy.authored) {
        // Admission needs both: the exact authored revision is current and screened safe or operator-approved,
        // and the policy holding it was promoted by the study gate (only finish() can make it active).
        const authored = db.strategy(policy.authored),
          eligibility = db.strategyEligibility(policy.authored),
          screen = db.screenFor(policy.authored);
        if (
          !authored ||
          !screen ||
          !eligibility.eligible ||
          authored.owner !== policy.owner ||
          authored.scope !== policy.scope ||
          authored.model !== policy.model
        ) {
          db.append(ctx.task.id, 'strategy_withheld', {
            revision: policy.revision,
            authored: policy.authored,
            reason: authored ? eligibility.reason : 'unknown-revision',
          });
          return;
        }
        db.append(ctx.task.id, 'strategy_proposed', {
          revision: policy.revision,
          authored: authored.revision,
          eligibility: eligibility.reason,
          screenReceipt: screen.id,
          mode: state.mode,
        });
        return state.mode === 'automatic-within-policy'
          ? {
              strategy: 'authored',
              text: authored.text,
              revision: policy.revision,
              screened: true,
              screenReceipt: screen.id,
            }
          : undefined;
      }
      if (!policy.strategy) return;
      db.append(ctx.task.id, 'strategy_proposed', {
        revision: policy.revision,
        strategy: policy.strategy,
        mode: state.mode,
      });
      return state.mode === 'automatic-within-policy'
        ? { strategy: policy.strategy, revision: policy.revision }
        : undefined;
    },
    taskExecutor(ctx) {
      const prompt = ctx.task.prompt.trim();
      const control = /^\/lucent cognitive (pause|resume|cancel) ([a-f0-9-]{36})$/.exec(prompt);
      if (control && ctx.task.context === 'direct' && control[1] !== 'resume') {
        return {
          id: 'lucent-campaign-control',
          effect: 'none',
          run: async () => {
            if (ctx.task.caller !== 'management' || !settings(ctx).adaptive) throw Error('Unavailable');
            const result = command(
              store(ctx),
              z.string().uuid().parse(control[2]),
              z.enum(['pause', 'cancel']).parse(control[1]),
            );
            if (control[1] === 'cancel' && result.run === executing.get(ctx.runtime)) running.get(ctx.runtime)?.abort();
            return { answer: JSON.stringify(result), effect_status: 'none' as const };
          },
        };
      }
      const replayMatch = /^\/lucent replay ([0-9a-f-]{36}) ([a-f0-9]{16})$/.exec(prompt);
      const cognitive = control
        ? campaignCommands['cognitive-resume/1']
        : replayMatch ||
            prompt === '/lucent cognitive boundary' ||
            prompt === '/lucent cognitive contrast' ||
            prompt === '/lucent cognitive natural' ||
            prompt === '/lucent cognitive routing' ||
            prompt === '/lucent cognitive filtering' ||
            prompt === selectiveCommand ||
            prompt === '/lucent cognitive simulation'
          ? prompt
          : Object.values(campaignCommands).find((value) => value === prompt);
      if (cognitive && ctx.task.context === 'direct' && ctx.task.backend !== 'llamacpp')
        return {
          id: 'lucent-unsupported',
          effect: 'none',
          run: async () => {
            throw Error('Cognitive campaigns require llama.cpp');
          },
        };
      if (
        ctx.task.context !== 'direct' ||
        (prompt !== studyCommand && prompt !== calibrateCommand && prompt !== assayCommand && !cognitive) ||
        ctx.task.backend !== 'llamacpp'
      )
        return;
      const db = store(ctx),
        run = ctx.task.id;
      const config = {
        ...ctx.config.providers.llamacpp,
        max_output_tokens:
          cognitive === '/lucent cognitive boundary' ||
          cognitive === '/lucent cognitive natural' ||
          cognitive === '/lucent cognitive contrast'
            ? 96
            : cognitive
              ? 64
              : prompt === assayCommand
                ? 256
                : studyLimits.maxOutputTokens,
      };
      const model = resolveReference(config.model, ctx.env) ?? '';
      const owner = ctx.task.caller;
      function inference(): Infer {
        const backend = new LlamaCppBackend(config, ctx.env);
        return async (text, abort) => {
          const reply = await backend.complete(
            [{ role: 'user', content: text }],
            [],
            abort,
            false,
            undefined,
            undefined,
            {
              ...(cognitive ? { singleInference: true, fixedSampling: true } : {}),
              deadlineMs: ctx.task.deadline_ms,
              onRetry: (event) => db.append(run, 'retry', { ...event }),
            },
          );
          return {
            text: reply.content,
            model: 'reportedModel' in reply && typeof reply.reportedModel === 'string' ? reply.reportedModel : null,
            inputTokens: reply.usage?.promptTokens ?? null,
            outputTokens: reply.usage?.completionTokens ?? null,
          };
        };
      }
      async function guarded<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>) {
        db.start(run);
        const control = new AbortController();
        running.set(ctx.runtime, control);
        executing.set(ctx.runtime, run);
        const combined = AbortSignal.any([signal, control.signal]);
        try {
          return await work(combined);
        } catch (error) {
          db.interrupt(run, combined.aborted ? 'cancelled' : 'failed');
          db.recoverStudyRequests();
          throw error;
        } finally {
          running.delete(ctx.runtime);
          executing.delete(ctx.runtime);
        }
      }
      if (cognitive)
        return {
          id: 'lucent-cognitive',
          effect: 'none',
          run: async (signal: AbortSignal) => {
            if (owner !== 'management' || !settings(ctx).adaptive || !model) throw Error('Campaign unavailable');
            if (
              cognitive === selectiveCommand ||
              cognitive === '/lucent cognitive filtering' ||
              cognitive === '/lucent cognitive boundary' ||
              cognitive === '/lucent cognitive contrast' ||
              cognitive === '/lucent cognitive natural' ||
              cognitive === '/lucent cognitive routing'
            )
              return guarded(signal, async (stop) => {
                const study =
                  cognitive === '/lucent cognitive boundary'
                    ? boundaryStudy
                    : cognitive === '/lucent cognitive contrast'
                      ? contrastStudy
                      : cognitive === '/lucent cognitive natural'
                        ? naturalStudy
                        : cognitive === '/lucent cognitive routing'
                          ? routingStudy
                          : cognitive === selectiveCommand
                            ? selectiveStudy
                            : filteringStudy;
                const report = await study(
                  db,
                  run,
                  owner,
                  model,
                  inference(),
                  AbortSignal.any([stop, AbortSignal.timeout(studyLimits.wallMs)]),
                  settings(ctx).study.concurrency,
                );
                db.finish(run, { suite: report.definition.suite, supported: report.supported }, null);
                publish(
                  ctx,
                  'Conditional intervention study',
                  { schema: 'lucent/1', run, study: report.definition.suite, supported: report.supported },
                  run,
                );
                return { answer: JSON.stringify(report), effect_status: 'none' as const };
              });
            if (replayMatch || cognitive === '/lucent cognitive simulation')
              return guarded(signal, async (stop) => {
                const record = (kind: string, data: Record<string, unknown>) => db.append(run, kind, data);
                const bounded = AbortSignal.any([stop, AbortSignal.timeout(studyLimits.wallMs)]);
                const result = replayMatch
                  ? await replay(
                      replaySource(db, z.string().uuid().parse(replayMatch[1]), replayMatch[2]!, model),
                      inference(),
                      record,
                      bounded,
                    )
                  : await simulate(run, inference(), record, bounded);
                db.finish(run, result, null);
                db.append(run, replayMatch ? 'replay_summary' : 'simulation_summary', result);
                return { answer: JSON.stringify(result), effect_status: 'none' as const };
              });
            if (control && control[2] !== current(db)?.id) throw Error('Stale campaign');
            const mode =
              cognitive === campaignCommands['cognitive-pilot/1']
                ? 'pilot'
                : cognitive === campaignCommands['cognitive-resume/1']
                  ? 'resume'
                  : 'full';
            return guarded(signal, async (stop) => {
              const report = await campaign(
                db,
                run,
                mode,
                owner,
                model,
                settings(ctx).study.concurrency,
                inference(),
                AbortSignal.any([stop, AbortSignal.timeout(studyLimits.wallMs)]),
              );
              db.append(run, 'campaign_summary', report);
              db.finish(run, { campaign: report.id, progress: report.progress }, null);
              publish(
                ctx,
                'Cognitive campaign',
                { schema: 'lucent/1', run, campaign: report.id, progress: report.progress },
                run,
              );
              return {
                answer: JSON.stringify({ campaign: report.id, progress: report.progress }),
                effect_status: 'none' as const,
              };
            });
          },
        };
      if (prompt === assayCommand)
        return {
          id: 'lucent-workspace',
          effect: 'none',
          run: async (signal: AbortSignal) => {
            if (!settings(ctx).workspace_assay || owner !== 'management') throw Error('Workspace assay unavailable');
            return guarded(signal, async (stop) => {
              db.append(run, 'experiment_attempt', {
                question: 'workspace',
                design: 'descriptive',
                activation: false,
                startingState: db.state(),
                model,
              });
              const report = await assay(
                owner,
                inference(),
                (kind, data) => db.append(run, kind, data),
                AbortSignal.any([stop, AbortSignal.timeout(studyLimits.wallMs)]),
              );
              db.finish(run, report, null);
              publish(ctx, 'Workspace assay', { schema: 'lucent/1', run, study: assaySuite, ...report }, run);
              return { answer: JSON.stringify(report), effect_status: 'none' as const };
            });
          },
        };
      if (prompt === calibrateCommand)
        return {
          id: 'lucent-calibration',
          effect: 'none',
          run: (signal) =>
            guarded(signal, async (signal) => {
              publish(ctx, 'Calibration started', { schema: 'lucent/1', run, suite }, run);
              const calibration = await calibrate({
                run,
                concurrency: settings(ctx).study.concurrency,
                infer: inference(),
                record: (kind, data) => db.append(run, kind, data),
                signal,
              });
              db.completeCalibration(run, owner, model, calibration);
              const summary = {
                schema: 'lucent/1',
                run,
                selected: calibration.selected,
                inBand: calibration.inBand,
                eligible: calibration.eligible,
                levels: calibration.levels.map(({ level, accuracy }) => ({ level, accuracy })),
              };
              publish(ctx, 'Evidence selection calibration', summary, run);
              return { answer: JSON.stringify(summary), effect_status: 'none' as const };
            }),
        };
      return {
        id: 'lucent-evidence-selection',
        effect: 'none',
        run: (signal) =>
          guarded(signal, async (signal) => {
            publish(ctx, 'Study started', { schema: 'lucent/1', run, suite }, run);
            const seed = randomUUID();
            const authority = registerAttempt(db, run, owner, model, 'source-packets', seed);
            const saved = db.latestCalibration(owner, model);
            const calibration = saved ? (saved as unknown as Calibration) : undefined;
            const selfModel = beliefs(ctx);
            let belief: { revision: string; lineage: string; confidence?: number } | null = null;
            // A study request queued by scheduled reflection supplies a hypothesis whose test it pre-registered.
            const request = db.claimStudyRequest(owner, model, 'source-packets', run);
            const preregistered = request ? hypothesisSchema.safeParse(request.hypothesis) : null;
            if (request && !preregistered?.success) db.settleStudyRequest(request.id, 'interrupted');
            const queued = request && preregistered?.success ? { request, hypothesis: preregistered.data } : null;
            if (queued)
              db.append(run, 'study_request', {
                request: queued.request.id,
                belief: queued.request.belief,
                strategy: queued.request.strategy,
              });
            const result = await runStudy({
              seed,
              authority,
              run,
              owner,
              signal,
              concurrency: settings(ctx).study.concurrency,
              ...(calibration?.eligible && calibration.selected !== null ? { calibration } : {}),
              ...(queued ? { preregistered: queued.hypothesis } : {}),
              record: (kind, data) => db.append(run, kind, data),
              infer: inference(),
              async onHypothesis(hypothesis) {
                if (queued) {
                  const head = db.beliefHead(queued.request.belief);
                  belief = head ? { revision: head.revision, lineage: head.lineage } : null;
                  const strategy = queued.request.strategy ? db.strategy(queued.request.strategy) : null;
                  return strategy && db.strategyEligibility(strategy.revision).eligible
                    ? { text: strategy.text, revision: strategy.revision }
                    : null;
                }
                if (!selfModel.scopes.includes('source-packets')) return null;
                // Pre-register the test before any held-out trial. The study's mechanism verdict resolves it.
                const proposed = selfModel.propose({
                  owner,
                  scope: 'source-packets',
                  model,
                  claim: hypothesis.claim,
                  applicability: 'Source packets: ' + hypothesis.predicted_failure.slice(0, 560),
                  origin: 'agent-inferred',
                  run,
                });
                belief = selfModel.registerTest(proposed.revision, run, run);
                if (!hypothesis.authored_strategy) return null;
                const submitted = await submitStrategy(
                  db,
                  {
                    text: hypothesis.authored_strategy,
                    scope: 'source-packets',
                    applicability: hypothesis.predicted_failure.slice(0, 600),
                    hypothesis: belief.lineage,
                    origin: 'agent-inferred',
                    owner,
                    model,
                    scopes: selfModel.scopes,
                  },
                  screenInfer(ctx),
                  AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
                );
                db.append(run, 'authored_strategy', {
                  revision: submitted.strategy.revision,
                  eligibility: submitted.eligibility,
                });
                publish(
                  ctx,
                  submitted.eligibility.eligible ? 'Authored strategy cleared' : 'Authored strategy held for review',
                  { schema: 'lucent/1', run, strategy: submitted.strategy.revision, ...submitted.eligibility },
                  run,
                );
                return submitted.eligibility.eligible
                  ? { text: submitted.strategy.text, revision: submitted.strategy.revision }
                  : null;
              },
            });
            signal.throwIfAborted();
            // The belief is an explanation, so its test is the mechanism verdict. Whether the strategy helped
            // (the adaptation verdict) decides promotion only and never validates or refutes the belief.
            const outcome = testOutcomeOf(result.verdicts.mechanism);
            const activated = db.db.transaction(() => {
              const registered = belief as { revision: string; lineage: string } | null;
              const resolved = registered
                ? selfModel.resolveTest(
                    db.beliefHead(registered.lineage)!.revision,
                    queued ? queued.request.id : run,
                    outcome,
                    run,
                  )
                : null;
              if (queued) db.settleStudyRequest(queued.request.id, 'completed');
              const priorActive = db.state().active;
              const rates = result.result.accuracy;
              const calibrationByArm = result.result.calibration.byArm;
              const measures = (arm: 'baseline' | 'candidate') => ({
                ...(rates[arm]['held-out'].rate === null ? {} : { accuracy: rates[arm]['held-out'].rate }),
                ...(calibrationByArm[arm].signedBias === null
                  ? {}
                  : { confidenceBias: calibrationByArm[arm].signedBias }),
              });
              db.append(run, 'drift', {
                comparison: 'matched arms',
                dimensions: drift(measures('baseline'), measures('candidate')),
                regressionLoss: result.result.regressionLoss,
              });
              const candidate =
                result.eligible && result.models[0] === model && result.hypothesis
                  ? result.authored
                    ? { authored: result.authored.revision, scope: 'source-packets', owner, model }
                    : { strategy: result.hypothesis.strategy, scope: 'source-packets', owner, model }
                  : null;
              const active = db.finish(run, result, candidate);
              db.enqueueProjection(run, {
                sourceRevision: run,
                type: 'developmental',
                confidence: resolved?.confidence ?? null,
                relationships:
                  priorActive && db.projectionMemory(priorActive) !== undefined
                    ? [{ type: 'derived_from', target_revision: priorActive }]
                    : [],
                study: suite,
                assessment: result.result.status,
                verdicts: result.verdicts,
                testOutcome: outcome,
                counts: result.result.counts,
                activeRevision: db.state().active,
                authoredStrategy: result.authored?.revision ?? null,
                beliefRevision: resolved?.revision ?? null,
                beliefLineage: resolved?.lineage ?? null,
                belief: resolved,
              });
              return active;
            })();
            const summary = {
              schema: 'lucent/1',
              run,
              level: result.level,
              hypothesis: result.hypothesis,
              authored: result.authored,
              result: result.result,
              verdicts: result.verdicts,
              mechanism: result.mechanism,
              testOutcome: outcome,
              activated,
              models: result.models,
              calls: result.calls,
              usage: { input: result.inputTokens, output: result.outputTokens, meteredCalls: result.metered },
              activeRevision: db.state().active,
            };
            publish(ctx, 'Evidence selection study', summary, run);
            await project(ctx, signal);
            return { answer: JSON.stringify(summary), effect_status: 'none' as const };
          }),
      };
    },
    routes(app, ctx) {
      app.post('/trials', async (c) => {
        const body = z
          .object({
            revision: z.string().uuid(),
            owner: z.string().min(1).max(256),
            model: z.string().min(1),
            approve: z.literal(true),
          })
          .strict()
          .safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'Invalid approval' }, 400);
        if (!options.casualReply || body.data.model !== modelFor(ctx, 'llamacpp'))
          return c.json({ error: 'Trial unavailable' }, 409);
        try {
          const receipt = authorizeTrial(store(ctx), body.data.revision, body.data.owner, body.data.model, now());
          scheduleExpiry(ctx, body.data.revision, receipt.expires);
          return c.json(receipt, 201);
        } catch {
          return c.json({ error: 'Policy unavailable' }, 409);
        }
      });
      app.post('/trials/:id/suspend', (c) => {
        const id = z.string().uuid().safeParse(c.req.param('id'));
        if (!id.success || !suspendTrial(store(ctx), id.data, 'operator'))
          return c.json({ error: 'No active trial' }, 409);
        return c.json(status(ctx));
      });
      const listings = {
        effectiveness: ['effectiveness'],
        controllers: ['campaign_decision', 'promoted', 'rollback'],
        decisions: ['executive_decision', 'regulation_decision', 'regulation_withheld'],
        failures: ['failure_assessment', 'discrepancy', 'call_error'],
        simulations: ['simulation_summary', 'simulation_result'],
        replays: ['replay_summary'],
      };
      for (const [path, kinds] of Object.entries(listings))
        app.get('/' + path, (c) => {
          const after = z.coerce
            .number()
            .int()
            .nonnegative()
            .safeParse(c.req.query('after') ?? 0);
          return after.success
            ? c.json(logPage(store(ctx), kinds, after.data))
            : c.json({ error: 'Invalid cursor' }, 400);
        });
      const submit = (prompt: string, key: string) => {
        if (
          !settings(ctx).adaptive ||
          ctx.config.execution?.backend !== 'llamacpp' ||
          store(ctx).state().mode === 'off'
        )
          throw Error('Disabled');
        const task = ctx.runtime.accept(prompt, 'management', 'direct', key, undefined, undefined, 'llamacpp');
        if (task.state === 'queued') void ctx.runtime.run(task.id, ctx.env).catch(() => undefined);
        return { task: task.id, state: task.state };
      };
      app.post('/campaigns', async (c) => {
        const data = z
          .object({ stage: z.enum(['pilot', 'full']), request: z.string().uuid() })
          .strict()
          .safeParse(await c.req.json().catch(() => null));
        if (!data.success) return c.json({ error: 'Invalid campaign' }, 400);
        try {
          return c.json(submit('/lucent cognitive ' + data.data.stage, data.data.request), 202);
        } catch {
          return c.json({ error: 'Campaign unavailable' }, 409);
        }
      });
      app.post('/campaigns/:id/resume', async (c) => {
        const active = current(store(ctx));
        if (active?.status !== 'paused' || active.id !== c.req.param('id')) return c.json({ error: 'Not paused' }, 409);
        try {
          return c.json(
            submit('/lucent cognitive resume ' + active.id, 'resume-' + active.id + '-' + active.completed),
            202,
          );
        } catch {
          return c.json({ error: 'Resume unavailable' }, 409);
        }
      });
      app.post('/replays', async (c) => {
        const data = z
          .object({
            campaign: z.string().uuid(),
            caseId: z.string().regex(/^[0-9a-f]{16}$/),
            request: z.string().uuid(),
          })
          .strict()
          .safeParse(await c.req.json().catch(() => null));
        if (!data.success) return c.json({ error: 'Invalid replay' }, 400);
        try {
          return c.json(
            submit('/lucent replay ' + data.data.campaign + ' ' + data.data.caseId, data.data.request),
            202,
          );
        } catch {
          return c.json({ error: 'Replay unavailable' }, 409);
        }
      });
      app.get('/replays/:id', (c) => {
        const id = z.string().uuid().safeParse(c.req.param('id'));
        const report = id.success ? store(ctx).lastEvent(id.data, 'replay_summary') : null;
        return report ? c.json(report) : c.json({ error: 'No report' }, 404);
      });
      app.get('/interventions', (c) => c.json({ library, operations, ruleFor, enabled: settings(ctx).adaptive }));
      app.get('/campaigns', (c) => c.json({ campaigns: history(store(ctx)) }));
      app.get('/campaigns/:id/cases', (c) => {
        const id = z.string().uuid().safeParse(c.req.param('id'));
        const q = z
          .object({
            stage: z.enum(['pilot', 'development', 'confirmation', 'transfer']),
            batch: z.coerce.number().int().min(0).max(11),
          })
          .safeParse(c.req.query());
        if (!id.success || !q.success) return c.json({ error: 'Invalid case request' }, 400);
        const db = store(ctx);
        if (!db.lastEvent(id.data, 'reveal')) return c.json({ error: 'Sealed' }, 409);
        const rows = batchRows(db, id.data, q.data.stage, q.data.batch);
        if (!rows) return c.json({ error: 'Missing batch' }, 404);
        db.append(id.data, 'result_access', q.data);
        return c.json({ rows });
      });
      app.get('/campaigns/:id', (c) => {
        const id = z.string().uuid().safeParse(c.req.param('id'));
        const report = id.success ? campaignSummary(store(ctx), id.data) : null;
        return report ? c.json(report) : c.json({ error: 'Unknown campaign' }, 404);
      });
      for (const action of ['pause', 'cancel'] as const)
        app.post('/campaigns/:id/' + action, (c) => {
          try {
            const result = command(store(ctx), z.string().uuid().parse(c.req.param('id')), action);
            if (action === 'cancel' && result.run === executing.get(ctx.runtime)) running.get(ctx.runtime)?.abort();
            return c.json(result);
          } catch {
            return c.json({ error: 'Campaign conflict' }, 409);
          }
        });
      app.post('/controllers/:id/promote', async (c) => {
        const input = z
          .object({ generation: z.number().int().nonnegative() })
          .strict()
          .safeParse(await c.req.json().catch(() => null));
        if (!input.success || !settings(ctx).adaptive) return c.json({ error: 'Promotion unavailable' }, 409);
        try {
          return c.json(
            promote(
              store(ctx),
              z.string().uuid().parse(c.req.param('id')),
              'management',
              modelFor(ctx, 'llamacpp'),
              input.data.generation,
            ),
          );
        } catch {
          return c.json({ error: 'Ineligible or stale controller' }, 409);
        }
      });
      app.get('/episodes/:id', (c) => {
        const q = z
          .object({ run: z.string().uuid(), after: z.coerce.number().int().nonnegative().default(0) })
          .safeParse({ run: c.req.param('id'), after: c.req.query('after') });
        if (!q.success) return c.json({ error: 'Invalid episode' }, 400);
        const page = episode(store(ctx), q.data.run, q.data.after);
        return c.json({ ...page, signals: diagnose(store(ctx).events(q.data.run, q.data.after)).signals });
      });
      app.get('/status', (c) => c.json(status(ctx)));
      app.get('/runs/:id', (c) => {
        if (c.req.param('id').startsWith('sealed:')) return c.json({ error: 'Private evaluator data' }, 404);
        const after = z.coerce
          .number()
          .int()
          .min(0)
          .safeParse(c.req.query('after') ?? 0);
        if (!after.success) return c.json({ error: 'Invalid cursor' }, 400);
        return c.json({
          schema: 'lucent-report/1',
          run: c.req.param('id'),
          events: store(ctx).events(c.req.param('id'), after.data),
        });
      });
      app.post('/challenges', async (c) => {
        const input = z
          .object({ task: z.string().uuid(), revision: z.string().uuid() })
          .strict()
          .safeParse(await c.req.json());
        if (!input.success) return c.json({ error: 'Invalid challenge reference' }, 400);
        const result = review(ctx, input.data.task, input.data.revision);
        return result
          ? c.json(result)
          : c.json({ error: 'Expected a completed, applicable challenge and its supplied revision' }, 409);
      });
      app.get('/beliefs', (c) => {
        const filter = z
          .object({
            owner: z.string().min(1).max(128).optional(),
            scope: z.string().min(1).max(64).optional(),
            model: z.string().max(256).optional(),
            status: beliefStatusSchema.optional(),
            limit: z.coerce.number().int().min(1).max(500).default(200),
          })
          .strict()
          .safeParse(c.req.query());
        if (!filter.success) return c.json({ error: 'Invalid belief filter' }, 400);
        const { limit, ...rest } = filter.data;
        return c.json({ schema: 'lucent-beliefs/2', beliefs: store(ctx).beliefHeads(rest, limit) });
      });
      app.get('/beliefs/:revision', (c) => {
        const belief = store(ctx).belief(c.req.param('revision'));
        if (!belief) return c.json({ error: 'Belief not found' }, 404);
        const lineage = store(ctx).beliefLineage(belief.lineage);
        return c.json({ schema: 'lucent-beliefs/2', belief, head: lineage.at(-1)?.revision ?? null, lineage });
      });
      app.get('/discrepancies', (c) => {
        const filter = z
          .object({
            owner: z.string().min(1).max(128).optional(),
            family: z.string().min(1).max(64).optional(),
            model: z.string().max(256).optional(),
            kind: discrepancyKindSchema.optional(),
            limit: z.coerce.number().int().min(1).max(500).default(100),
          })
          .strict()
          .safeParse(c.req.query());
        if (!filter.success) return c.json({ error: 'Invalid discrepancy filter' }, 400);
        const { limit, ...rest } = filter.data;
        return c.json({ schema: 'lucent-discrepancies/1', discrepancies: store(ctx).discrepancies(rest, limit) });
      });
      app.get('/fidelity', (c) => {
        const limit = z.coerce.number().int().min(1).max(500).default(100).safeParse(c.req.query('limit'));
        if (!limit.success) return c.json({ error: 'Invalid limit' }, 400);
        const counts = store(ctx).observationCounts().fidelity;
        return c.json({
          schema: 'lucent-fidelity/1',
          unit: 'context source message',
          note: 'Context selection, not neural attention. Self-reports are labelled self-reported; influence is measured by withholding replays.',
          summary: counts,
          records: store(ctx).fidelity(limit.data),
        });
      });
      app.get('/study-requests', (c) =>
        c.json({ schema: 'lucent-study-requests/1', requests: store(ctx).studyRequests() }),
      );
      app.post('/feedback', async (c) => {
        const input = z
          .object({
            task: z.string().uuid(),
            correct: z.boolean(),
            supersedes: z.number().int().positive().optional(),
            note: z.string().trim().max(500).optional(),
          })
          .strict()
          .safeParse(await c.req.json().catch(() => null));
        if (!input.success) return c.json({ error: 'Invalid feedback' }, 400);
        const cfg = monitoring(ctx);
        if (!cfg) return c.json({ error: 'Monitoring is off' }, 409);
        const task = ctx.runtime.store.get(input.data.task);
        if (!task || task.context !== 'direct' || !['completed', 'partial', 'failed', 'unknown'].includes(task.state))
          return c.json({ error: 'Expected a finished direct task' }, 409);
        const family = classifyFamily(task.prompt, cfg.matchers);
        if (!family) return c.json({ error: 'Task is outside the configured families' }, 409);
        const result = captureOutcome(
          ctx,
          task,
          family,
          input.data.correct,
          'operator-feedback',
          input.data.note,
          input.data.supersedes,
        );
        if (!result) return c.json({ error: 'Task already has an outcome' }, 409);
        return c.json({ task: task.id, family, ...result }, 201);
      });
      app.get('/strategies', (c) => c.json({ schema: 'lucent-strategies/1', strategies: store(ctx).strategies() }));
      app.post('/strategies', async (c) => {
        const input = authoredStrategySchema
          .omit({ origin: true })
          .extend({
            parent: z.string().uuid().nullable().default(null),
            owner: z.string().min(1).max(128).default('management'),
          })
          .strict()
          .safeParse(await c.req.json().catch(() => null));
        if (!input.success) return c.json({ error: 'Invalid strategy' }, 400);
        if (store(ctx).state().mode === 'off') return c.json({ error: 'Cognition is off' }, 409);
        if (!beliefs(ctx).scopes.includes(input.data.scope))
          return c.json({ error: 'Scope is not an allowed task family' }, 400);
        try {
          const result = await submitStrategy(
            store(ctx),
            {
              ...input.data,
              origin: 'operator',
              model: resolveReference(ctx.config.providers.llamacpp.model, ctx.env) ?? '',
              scopes: beliefs(ctx).scopes,
            },
            screenInfer(ctx),
            AbortSignal.timeout(30000),
          );
          return c.json(result, 201);
        } catch (error) {
          if (error instanceof ConflictError) return c.json({ error: 'Strategy parent is not current' }, 409);
          return c.json({ error: 'Strategy was not recorded' }, 400);
        }
      });
      app.get('/reviews', (c) => {
        const status = reviewStatusSchema.optional().safeParse(c.req.query('status'));
        if (!status.success) return c.json({ error: 'Invalid review status' }, 400);
        return c.json({ schema: 'lucent-reviews/1', reviews: store(ctx).reviews(status.data) });
      });
      app.post('/reviews/:id', async (c) => {
        const input = z
          .object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(1000).default('') })
          .strict()
          .safeParse(await c.req.json().catch(() => null));
        if (!input.success) return c.json({ error: 'Invalid review decision' }, 400);
        try {
          const review = store(ctx).decideReview(c.req.param('id'), input.data.decision, input.data.note);
          if (!review) return c.json({ error: 'Review not found' }, 404);
          publish(ctx, 'Strategy review decided', {
            schema: 'lucent/1',
            review: review.id,
            strategy: review.strategy,
            status: review.status,
          });
          return c.json(review);
        } catch (error) {
          if (error instanceof ConflictError) return c.json({ error: error.message }, 409);
          throw error;
        }
      });
      app.put('/mode', async (c) => {
        const value = z
          .object({ mode: modeSchema })
          .strict()
          .safeParse(await c.req.json());
        if (!value.success) return c.json({ error: 'Invalid mode' }, 400);
        store(ctx).setMode(value.data.mode);
        if (value.data.mode === 'off') running.get(ctx.runtime)?.abort();
        publish(ctx, 'Cognition mode changed', { schema: 'lucent/1', ...store(ctx).state() });
        return c.json(status(ctx));
      });
      app.post('/projections/retry', async (c) => {
        if (store(ctx).state().mode === 'off') return c.json({ error: 'Cognition is off' }, 409);
        await project(ctx, AbortSignal.timeout(10000));
        return c.json({ pending: store(ctx).pendingProjectionCount() });
      });
      app.get('/projections/:revision', async (c) => {
        const revision = z.string().uuid().safeParse(c.req.param('revision'));
        if (!revision.success) return c.json({ error: 'Invalid revision' }, 400);
        const row = store(ctx)
          .db.prepare('SELECT memory_id FROM lucent_projection_v1 WHERE revision=?')
          .get(revision.data);
        const pointer = z.object({ memory_id: z.string().nullable() }).safeParse(row);
        if (!pointer.success) return c.json({ error: 'Projection not found' }, 404);
        if (!pointer.data.memory_id || ctx.config.memory.provider !== 'hivemem')
          return c.json({ revision: revision.data, status: 'pending' });
        const client = new HiveMemClient(ctx.config.memory, ctx.env);
        try {
          const memory = await client.get(pointer.data.memory_id, AbortSignal.timeout(10000));
          if (memory.workspace_id !== client.workspaceId) throw Error('Mismatched projection workspace');
          const content = z
            .object({ sourceRevision: z.literal(revision.data) })
            .passthrough()
            .parse(JSON.parse(memory.content));
          return c.json({
            revision: revision.data,
            memory: memory.id,
            scope: memory.scope,
            status: 'retrieved',
            content,
          });
        } catch {
          return c.json({ error: 'Memory projection unavailable' }, 503);
        }
      });
      app.post('/rollback', async (c) => {
        const value = z
          .object({ revision: z.string().uuid() })
          .strict()
          .safeParse(await c.req.json());
        if (!value.success) return c.json({ error: 'Invalid revision' }, 400);
        if (store(ctx).state().active !== value.data.revision) return c.json({ error: 'Revision conflict' }, 409);
        const active = store(ctx).rollback(value.data.revision);
        publish(ctx, 'Cognitive policy reversed', { schema: 'lucent/1', from: value.data.revision, active });
        return c.json(status(ctx));
      });
    },
  };
}
