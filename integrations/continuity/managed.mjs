// Optional management-only Ardent integration. No callbacks from the model or chat channels.
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Journal } from './lucent/journal.js';
import { DecisionTracker } from './lucent/continuity.js';
import { PreferenceLedger } from './lucent/preferences.js';
import { sha256, selectRevisionEvidence, selectRevisionReview } from './emberfold/index.js';

const id = z.string().trim().min(1).max(160);
const field = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const binding = z
  .object({ profile: id, workspace: id, owner: id, agent: id, session: id, task: id, field, definition: id })
  .strict();
const body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z.object({ action: z.literal('saved') }).strict(),
  z.object({ action: z.literal('retry') }).strict(),
  z
    .object({
      action: z.literal('apply'),
      taskId: z.uuid(),
      expected: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
    })
    .strict(),
]);

// Why an owner request did not return a verified result. Each reason is one fixed word with its HTTP
// status and wording. A response or log line never carries a value, a prompt or text from the store.
const refusals = {
  owner_credential: [403, 'disabled or denied'],
  mode: [403, 'disabled or denied'],
  authorization: [403, 'disabled or denied'],
  source_unavailable: [422, 'source task unavailable'],
  source_invalid: [422, 'source task is not a decision command for this field'],
  stale_head: [409, 'expected head is not current'],
  change_refused: [409, 'change not allowed in the current state'],
  delivery_pending: [409, 'recorded locally, not confirmed by the store'],
  restart_refused: [409, 'store did not verify termination, previous choice kept'],
  projection_unverified: [409, 'store did not confirm the saved choice'],
  stale_response: [409, 'changed during the request'],
  unverified: [409, 'unverified'],
};
class Refusal extends Error {
  constructor(reason, stage, cause) {
    super(reason, { cause });
    this.reason = reason;
    this.stage = stage;
  }
}
// Local stages throw fixed literals, which are safe to log. Store errors are reduced to a class and a status.
function describe(error) {
  const cause = error instanceof Refusal ? error.cause : error;
  const local = error instanceof Refusal && ['source', 'record', 'read'].includes(error.stage);
  return {
    reason: error instanceof Refusal ? error.reason : 'unverified',
    ...(error instanceof Refusal ? { stage: error.stage } : {}),
    ...(cause instanceof Error ? { cause: cause.name } : {}),
    ...(local && cause?.constructor === Error ? { detail: cause.message.slice(0, 120) } : {}),
    ...(Number.isInteger(cause?.statusCode) ? { upstream_status: cause.statusCode } : {}),
  };
}

export function managedPreferences(settings, client, authorized) {
  const spec = binding.parse(settings);
  if (client.workspaceId !== spec.workspace || typeof authorized !== 'function')
    throw Error('Invalid preference binding');
  const context = { profile: spec.profile, workspace: spec.workspace, conversation: spec.session, task: spec.task };
  const scope = { ...context, user: spec.owner };
  const name = spec.field;
  let journal;
  function report(ctx, message, error, extra = {}) {
    const fields = { plugin: 'lucent-preferences', field: name, ...extra, ...describe(error) };
    try {
      ctx.runtime.logger?.[fields.reason === 'unverified' ? 'error' : 'warn']?.(message, fields);
    } catch {
      /* logging never changes the response */
    }
  }
  function host(ctx) {
    if (ctx.config.profile !== spec.profile || !ctx.runtimeAvailable) throw Error('Wrong profile');
    const store = ctx.runtime.store;
    journal ??= new Journal(store.db);
    const denial = () => {
      const secret = ctx.env.LUCENT_PREFERENCE_OWNER_TOKEN;
      if (!secret || secret.length < 32 || secret === ctx.env[ctx.config.api.token_env]) return 'owner_credential';
      if (journal.state().mode !== 'advise') return 'mode';
      return authorized({ ...spec }) === true ? null : 'authorization';
    };
    const enabled = () => denial() === null;
    const ensure = (stage) => {
      const denied = denial();
      if (denied) throw new Refusal(denied, stage);
    };
    const denied = denial();
    if (denied) return { denied };
    function source(taskId) {
      const t = store.get(taskId);
      if (
        !t ||
        t.context !== 'direct' ||
        t.state !== 'completed' ||
        t.caller !== spec.owner ||
        t.session_id !== spec.session
      )
        throw Error('Source unavailable');
      return t;
    }
    function messages(q) {
      return q.revisions.map((r) => ({
        id: r.source.message_id,
        role: 'user',
        content: source(r.source.message_id).prompt,
      }));
    }
    const adapter = {
      allows: (_, f, r) =>
        enabled() && f === name && r.role === 'user' && sha256(source(r.message_id).prompt) === r.source_sha256,
      canPersist: enabled,
      resolve: (q) => selectRevisionEvidence({ ...q, max_tokens: 2048 }, messages(q)).spans[0].text,
      review: (q) => selectRevisionReview(q, messages(q)),
    };
    const tracker = new DecisionTracker(
      journal,
      context,
      [{ field: name, owner: spec.owner, definition: spec.definition }],
      adapter,
    );
    const ledger = new PreferenceLedger(journal, scope, adapter);
    const refusedRestart = () => journal.lastEvent(ledger.namespace, 'preference_restart_refused_v1')?.seq;
    async function drain() {
      ensure('deliver');
      const before = refusedRestart();
      try {
        for (let i = 0; i < 2 && ledger.pending(name); i++)
          await tracker.publish(spec.owner, name, client, spec.agent);
      } catch (cause) {
        ensure('deliver');
        // The ledger journals a terminal refusal only when the store answers that nothing was terminated.
        throw new Refusal(refusedRestart() === before ? 'delivery_pending' : 'restart_refused', 'deliver', cause);
      }
      ensure('deliver');
      if (ledger.pending(name)) throw new Refusal('delivery_pending', 'deliver');
    }
    async function execute(input) {
      let stage = 'source';
      try {
        return await attempt(input, (next) => (stage = next));
      } catch (error) {
        if (error instanceof Refusal) throw error;
        // Access withdrawn part-way fails closed inside the ledger. Report it as the denial it is.
        throw new Refusal(denial() ?? 'unverified', stage, error);
      }
    }
    async function attempt(input, at) {
      if (input.action === 'apply') {
        let t;
        try {
          t = source(input.taskId);
        } catch (cause) {
          throw new Refusal('source_unavailable', 'source', cause);
        }
        const parts =
          /^decision (save|restart|local|temporary|withdraw|erase) ([a-z][a-z0-9_]{0,63})(?: = ([^\r\n]{1,240}))?$/.exec(
            t.prompt,
          );
        if (!parts || parts[2] !== name) throw new Refusal('source_invalid', 'source');
        const verb = parts[1],
          withdraw = verb === 'withdraw' || verb === 'erase';
        if (withdraw === Boolean(parts[3]) || parts[3]?.trim() === '') throw new Refusal('source_invalid', 'source');
        const end = withdraw ? t.prompt.length : t.prompt.trimEnd().length;
        const start = withdraw ? 0 : end - parts[3].trim().length;
        at('record');
        const last = journal.lastEvent(ledger.namespace, 'preference_event_v1');
        const seq = last ? z.object({ sequence: z.int().positive() }).parse(last.data).sequence : 0;
        try {
          tracker.record({ id: spec.owner, role: 'user' }, spec.owner, {
            event: t.id,
            sequence: seq + 1,
            effectiveAt: new Date(t.created_ms).toISOString(),
            changes: [
              {
                field: name,
                operation: withdraw ? 'withdraw' : 'choose',
                expected: input.expected,
                persist: !['temporary', 'local'].includes(verb),
                ...(verb === 'temporary' ? { override: true } : {}),
                ...(verb === 'restart' ? { restart: true } : {}),
                ...(verb === 'erase' ? { erase: true } : {}),
                source: { message_id: t.id, role: 'user', source_sha256: sha256(t.prompt), start, end },
              },
            ],
          });
        } catch (cause) {
          ensure('record');
          // Nothing was journaled. A moved head needs a fresh read; any other refusal needs a different command.
          const stale = ledger.read(name).head !== input.expected;
          throw new Refusal(stale ? 'stale_head' : 'change_refused', 'record', cause);
        }
      }
      if (input.action !== 'read' && input.action !== 'saved') await drain();
      at('read');
      ensure('read');
      if (ledger.pending(name)) throw new Refusal('delivery_pending', 'read');
      if (input.action === 'saved') {
        const head = ledger.read(name).head;
        const saved = ledger.savedChoice(name);
        if (!saved) return { head, status: 'unset', value: null };
        const value = adapter.resolve(saved.evidence).trim();
        let remote;
        try {
          remote = await client.readPreference({ ...saved.ref, owner: spec.agent });
        } catch (cause) {
          throw new Refusal('projection_unverified', 'verify', cause);
        }
        ensure('verify');
        if (ledger.read(name).head !== head || ledger.savedChoice(name)?.ref.id !== saved.ref.id)
          throw new Refusal('stale_response', 'verify');
        if (remote.state !== 'confirmed' || remote.value !== value)
          throw new Refusal('projection_unverified', 'verify');
        return { head, status: 'confirmed', value };
      }
      const view = tracker.read(spec.owner, name);
      const ref = ledger.projection(name);
      at('verify');
      if (ref && view.status === 'confirmed') {
        let remote;
        try {
          remote = await client.readPreference({ ...ref, owner: spec.agent });
        } catch (cause) {
          throw new Refusal('projection_unverified', 'verify', cause);
        }
        if (remote.state !== 'confirmed' || remote.value !== view.value?.trim())
          throw new Refusal('projection_unverified', 'verify');
      }
      ensure('verify');
      if (ledger.read(name).head !== view.head) throw new Refusal('stale_response', 'verify');
      return {
        status: view.status,
        head: view.head,
        value: view.value?.trim() ?? null,
        reference: ledger.read(name).evidence?.revisions.at(-1)?.source.message_id ?? null,
      };
    }
    return {
      execute,
      drain,
      recovery: () => {
        if (!enabled()) return {};
        const view = ledger.read(name);
        return { head: view.head, pending: !!ledger.pending(name) };
      },
    };
  }
  return {
    name: 'lucent-preferences',
    async registerTools(ctx) {
      if (!ctx.runtimeAvailable) return;
      const instance = host(ctx);
      // A remote outage must not prevent gateway startup. Pending work remains durable.
      if (!instance.denied)
        await instance.drain().catch((error) => report(ctx, 'Owner preference recovery deferred at startup', error));
    },
    routes(app, ctx) {
      app.post('/owner', async (c) => {
        c.header('Cache-Control', 'no-store');
        const secret = ctx.env.LUCENT_PREFERENCE_OWNER_TOKEN;
        const proof = c.req.header('X-Preference-Owner') ?? '';
        if (
          !secret ||
          secret.length < 32 ||
          secret === ctx.env[ctx.config.api.token_env] ||
          !timingSafeEqual(Buffer.from(sha256(secret)), Buffer.from(sha256(proof)))
        )
          return c.json({ error: 'denied' }, 403);
        const parsed = body.safeParse(await c.req.json().catch(() => null));
        if (!parsed.success) return c.json({ error: 'invalid owner request' }, 400);
        let instance;
        try {
          instance = host(ctx);
          if (instance.denied) throw new Refusal(instance.denied, 'access');
          return c.json(await instance.execute(parsed.data));
        } catch (error) {
          const reason = error instanceof Refusal ? error.reason : 'unverified';
          const [status, text] = refusals[reason];
          const request = { action: parsed.data.action, http_status: status };
          if (parsed.data.action === 'apply') request.task_id = parsed.data.taskId;
          report(ctx, 'Owner preference request refused', error, request);
          if (status === 403) return c.json({ error: text, reason }, 403);
          let recovery = {};
          try {
            recovery = instance?.recovery?.() ?? {};
          } catch {
            /* no disclosure without access */
          }
          return c.json({ error: text, reason, verified: false, ...recovery }, status);
        }
      });
    },
  };
}
