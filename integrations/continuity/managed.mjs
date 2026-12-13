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

export function managedPreferences(settings, client, authorized) {
  const spec = binding.parse(settings);
  if (client.workspaceId !== spec.workspace || typeof authorized !== 'function')
    throw Error('Invalid preference binding');
  const context = { profile: spec.profile, workspace: spec.workspace, conversation: spec.session, task: spec.task };
  const scope = { ...context, user: spec.owner };
  const name = spec.field;
  let journal;
  function host(ctx) {
    if (ctx.config.profile !== spec.profile || !ctx.runtimeAvailable) throw Error('Wrong profile');
    const store = ctx.runtime.store;
    journal ??= new Journal(store.db);
    const enabled = () => {
      const secret = ctx.env.LUCENT_PREFERENCE_OWNER_TOKEN;
      return Boolean(
        secret &&
        secret.length >= 32 &&
        secret !== ctx.env[ctx.config.api.token_env] &&
        journal.state().mode === 'advise' &&
        authorized({ ...spec }) === true,
      );
    };
    if (!enabled()) return null;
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
    async function drain() {
      if (!enabled()) throw Error('Authorization denied');
      for (let i = 0; i < 2 && ledger.pending(name); i++) await tracker.publish(spec.owner, name, client, spec.agent);
      if (!enabled() || ledger.pending(name)) throw Error('Delivery pending');
    }
    async function execute(input) {
      if (input.action === 'apply') {
        const t = source(input.taskId);
        const parts =
          /^decision (save|restart|local|temporary|withdraw|erase) ([a-z][a-z0-9_]{0,63})(?: = ([^\r\n]{1,240}))?$/.exec(
            t.prompt,
          );
        if (!parts || parts[2] !== name) throw Error('Invalid source');
        const verb = parts[1],
          withdraw = verb === 'withdraw' || verb === 'erase';
        if (withdraw === Boolean(parts[3]) || parts[3]?.trim() === '') throw Error('Invalid operation');
        const end = withdraw ? t.prompt.length : t.prompt.trimEnd().length;
        const start = withdraw ? 0 : end - parts[3].trim().length;
        const last = journal.lastEvent(ledger.namespace, 'preference_event_v1');
        const seq = last ? z.object({ sequence: z.int().positive() }).parse(last.data).sequence : 0;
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
      }
      if (input.action !== 'read') await drain();
      if (ledger.pending(name)) throw Error('Delivery pending');
      const view = tracker.read(spec.owner, name);
      const ref = ledger.projection(name);
      if (ref && view.status === 'confirmed') {
        const remote = await client.readPreference({ ...ref, owner: spec.agent });
        if (remote.state !== 'confirmed' || remote.value !== view.value?.trim()) throw Error('Projection unavailable');
      }
      if (!enabled() || ledger.read(name).head !== view.head) throw Error('Stale response');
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
      if (instance) await instance.drain().catch(() => {});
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
          if (!instance) return c.json({ error: 'disabled or denied' }, 403);
          return c.json(await instance.execute(parsed.data));
        } catch {
          let recovery = {};
          try {
            recovery = instance?.recovery() ?? {};
          } catch {
            /* no disclosure without access */
          }
          return c.json({ error: 'unverified or pending', verified: false, ...recovery }, 409);
        }
      });
    },
  };
}
