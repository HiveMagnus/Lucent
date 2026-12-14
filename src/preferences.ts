import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Journal } from './journal.js';
import { digest } from './research.js';

const key = z.string().trim().min(1).max(160);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const scope = z.object({ workspace: key, profile: key, user: key, conversation: key, task: key }).strict();
const field = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const citation = z
  .object({
    message_id: key,
    role: z.enum(['user', 'assistant']),
    source_sha256: hash,
    start: z.int().nonnegative(),
    end: z.int().positive(),
  })
  .strict()
  .refine((s) => s.end > s.start);
const change = z
  .object({
    field,
    expected: hash.nullable(),
    operation: z.enum([
      'choose',
      'propose',
      'accept',
      'reject',
      'question',
      'undo',
      'tentative',
      'dispute',
      'withdraw',
      'restore',
    ]),
    proposal: hash.optional(),
    restore: hash.optional(),
    source: citation,
    persist: z.boolean().default(false),
    override: z.literal(true).optional(),
    restart: z.literal(true).optional(),
    erase: z.literal(true).optional(),
  })
  .strict();
export const preferenceBatch = z
  .object({
    event: key,
    sequence: z.int().positive(),
    effectiveAt: z.iso.datetime(),
    changes: z.array(change).min(1).max(16),
  })
  .strict();
const entry = change.extend({
  revision: hash,
  parent: hash.nullable(),
  dependencies: z.array(hash),
  sequence: z.int().positive(),
  effectiveAt: z.iso.datetime(),
});
type Entry = z.infer<typeof entry>;
type Scope = z.input<typeof scope>;
type Reference = z.infer<typeof citation>;
export type PreferenceBatch = z.input<typeof preferenceBatch>;
export interface PreferenceHost {
  // The caller must verify ownership, role, source digest, offsets and current access.
  allows(scope: Scope, field: string, source: Reference): boolean;
  canPersist?(scope: Scope, field: string): boolean;
}
const kind = 'preference_event_v1';
const stored = z.object({ event: hash, commit: hash, sequence: z.int().positive(), entries: z.array(entry) });
const receipt = z.object({ field, revision: hash, memory: key });
// Built once. The journal replay parses one of these per record.
const claimed = receipt.omit({ memory: true });
const agentBinding = z.object({ id: hash });
type Fence = {
  field: string;
  revision: string;
  pending: string | null;
  supersedes: string | null;
  mode: 'suppress' | 'restart' | 'erase';
};
const committed = (e: Entry) => ['choose', 'accept', 'undo', 'restore'].includes(e.operation);
const statusOf = (e: Entry) =>
  e.operation === 'tentative'
    ? ('tentative' as const)
    : e.operation === 'dispute' || e.operation === 'question'
      ? ('disputed' as const)
      : e.operation === 'withdraw'
        ? ('withdrawn' as const)
        : ('confirmed' as const);
const decision = (e: Entry) => committed(e) || statusOf(e) !== 'confirmed';
const projectable = (e: Entry) => decision(e) && e.operation !== 'question';
const live = (line: Entry[]) => {
  const index = line.findLastIndex((e) => e.operation === 'withdraw' || e.restart);
  return index < 0 ? line : line.slice(index + (line[index]?.restart ? 0 : 1));
};

export function preferenceNamespace(input: Scope) {
  return 'preference:' + digest(scope.parse(input));
}

// The journal stores references only. Exact values are resolved from authorized sources on each read.
export class PreferenceLedger {
  readonly namespace: string;
  private readonly owner: Scope;
  constructor(
    private readonly journal: Journal,
    owner: Scope,
    private readonly host: PreferenceHost,
  ) {
    this.owner = Object.freeze(scope.parse(owner));
    this.namespace = preferenceNamespace(this.owner);
  }
  private history() {
    const events: ReturnType<typeof stored.parse>[] = [];
    const receipts: z.infer<typeof receipt>[] = [];
    const claims = new Map<string, string>();
    // Derive the outbox from the same transaction as the owner event. This also
    // recovers pre-upgrade journals without rewriting their immutable records.
    const fences = new Map<string, Fence>();
    const refused = new Set<string>();
    let after = 0;
    for (;;) {
      const page = this.journal.events(this.namespace, after, 500);
      for (const r of page) {
        if (r.kind === kind) {
          const event = stored.parse(r.data);
          events.push(event);
          for (const e of event.entries) {
            if (!decision(e) || e.override || fences.has(e.field)) continue;
            const pending = claims.get(e.field) ?? null;
            const supersedes = receipts.findLast((a) => a.field === e.field)?.memory ?? null;
            if (!pending && !supersedes) continue;
            if (e.restart || !e.persist || e.operation === 'withdraw' || (pending && !committed(e))) {
              const needsValue = e.restart || (e.persist && e.operation !== 'withdraw');
              fences.set(e.field, {
                field: e.field,
                revision: needsValue ? digest(['boundary', e.revision]) : e.revision,
                mode: e.restart ? 'restart' : e.erase ? 'erase' : 'suppress',
                pending,
                supersedes,
              });
              claims.delete(e.field);
            }
          }
        }
        if (r.kind === 'preference_restart_refused_v1') {
          const { field: name, revision } = claimed.parse(r.data);
          const fence = fences.get(name);
          if (fence?.mode !== 'restart' || fence.revision !== digest(['boundary', revision]))
            throw Error('Unexpected restart refusal');
          refused.add(revision);
          if (fence.pending) claims.set(name, fence.pending);
          fences.delete(name);
        }
        if (r.kind === 'preference_fenced_v1') {
          const ack = receipt.parse(r.data);
          if (fences.get(ack.field)?.revision !== ack.revision) throw Error('Unexpected reconciliation receipt');
          receipts.push(ack);
          fences.delete(ack.field);
        }
        if (r.kind === 'preference_claim_v1') {
          const c = claimed.parse(r.data);
          claims.set(c.field, c.revision);
        }
        if (r.kind === 'preference_ack_v1') {
          const ack = receipt.parse(r.data);
          // Older hosts may already have delivered a newer authorized replacement.
          const delivered = events.flatMap((x) => x.entries).find((x) => x.revision === ack.revision);
          const barrier = fences.get(ack.field);
          if (barrier && delivered && delivered.persist && barrier.pending !== ack.revision) fences.delete(ack.field);
          receipts.push(ack);
          claims.delete(ack.field);
        }
        after = r.seq;
      }
      if (page.length < 500) break;
    }
    return {
      events,
      receipts,
      claims,
      fences,
      refused,
      entries: events.flatMap((e) => e.entries).filter((e) => !refused.has(e.revision)),
    };
  }
  private check(e: Entry) {
    if (this.host.allows(this.owner, e.field, e.source) !== true) throw Error('Preference evidence unavailable');
  }
  private evidence(entries: Entry[], head: Entry) {
    const byId = new Map(entries.map((e) => [e.revision, e]));
    const found = new Set<string>();
    const visit = (e: Entry) => {
      this.check(e);
      if (found.has(e.revision)) return;
      found.add(e.revision);
      for (const ref of e.dependencies) {
        const dep = byId.get(ref);
        if (!dep || dep.field !== head.field || dep.sequence >= e.sequence)
          throw Error('Invalid preference dependency');
        visit(dep);
      }
    };
    visit(head);
    return entries
      .filter((e) => found.has(e.revision))
      .map((e) => ({
        namespace: this.namespace,
        field: e.field,
        revision: e.revision,
        source: e.source,
        dependencies: e.dependencies,
      }));
  }
  private bindAgent(agentId: string) {
    const id = digest(key.parse(agentId));
    this.journal.db.transaction(() => {
      this.enabled();
      const prior = this.journal.lastEvent(this.namespace, 'preference_agent_v1');
      if (prior && agentBinding.parse(prior.data).id !== id) throw Error('Preference agent mismatch');
      if (!prior) this.journal.append(this.namespace, 'preference_agent_v1', { id });
    })();
  }
  // Host adapters recheck current permissions and resolve only the cited value span.
  async publish(
    name: string,
    resolve: (request: NonNullable<ReturnType<PreferenceLedger['pending']>>['evidence']) => string,
    client: {
      readonly workspaceId: string;
      reconcilePreference?: (
        input: Omit<Fence, 'field'> & { owner: string; lineage: string },
      ) => Promise<{ id: string }>;
      projectPreference: (input: {
        owner: string;
        lineage: string;
        revision: string;
        content: string;
        supersedes: string | null;
        status?: ReturnType<typeof statusOf>;
      }) => Promise<{ id: string }>;
    },
    agentId: string,
  ) {
    if (client.workspaceId !== this.owner.workspace) throw Error('Preference workspace mismatch');
    if (this.host.canPersist?.(this.owner, name) !== true) throw Error('Preference authorization changed');
    this.bindAgent(agentId);
    const recovery = this.history().fences.get(name);
    if (recovery) {
      const id = await this.reconcile(name, client, agentId);
      if (!this.pending(name)) return id;
    }
    const item = this.claim(name);
    if (!item) return null;
    const value =
      item.status === 'confirmed'
        ? z.string().trim().min(1).max(4000).parse(resolve(item.evidence))
        : '[preference ' + item.status + ']';
    if (this.pending(name)?.revision !== item.revision) throw Error('Preference authorization changed');
    const result = await client.projectPreference({
      owner: key.parse(agentId),
      lineage: item.lineage,
      revision: item.revision,
      content: value,
      status: item.status,
      supersedes: item.supersedes,
    });
    if (this.host.canPersist?.(this.owner, name) !== true) throw Error('Preference authorization changed');
    if (this.pending(name)?.revision !== item.revision) throw Error('Projection changed during delivery');
    this.acknowledge(name, item.revision, result.id);
    return result.id;
  }
  /** Only a verified value-free marker may complete a pending suppression. */
  async reconcile(name: string, client: Parameters<PreferenceLedger['publish']>[2], agentId: string) {
    this.enabled();
    field.parse(name);
    const owner = key.parse(agentId);
    if (client.workspaceId !== this.owner.workspace) throw Error('Preference workspace mismatch');
    const { entries, fences: outbox } = this.history();
    const fence = outbox.get(name);
    if (!fence) return null;
    // Check the authorizing event itself even if another local decision followed it.
    const intent = entries.find(
      (e) => e.field === name && (e.revision === fence.revision || digest(['boundary', e.revision]) === fence.revision),
    );
    if (!intent) throw Error('Missing reconciliation intent');
    this.check(intent);
    if (!client.reconcilePreference || this.host.canPersist?.(this.owner, name) !== true)
      throw Error('Preference reconciliation unavailable or denied');
    this.bindAgent(owner);
    const { revision, supersedes, pending, mode } = fence;
    let result;
    try {
      result = await client.reconcilePreference({
        owner,
        lineage: digest([this.namespace, name]),
        revision,
        supersedes,
        pending,
        mode,
      });
    } catch (error) {
      // Never discard an uncertain request on a timeout, an arbitrary conflict or a 404.
      const rejected = z
        .object({ statusCode: z.literal(409), details: z.object({ detail: z.literal('No verified termination') }) })
        .safeParse(error);
      if (mode === 'restart' && rejected.success)
        this.journal.db.transaction(() => {
          this.enabled();
          if (this.history().fences.get(name)?.revision === revision)
            this.journal.append(this.namespace, 'preference_restart_refused_v1', {
              field: name,
              revision: intent.revision,
            });
        })();
      throw error;
    }
    const ack = receipt.parse({ field: name, revision, memory: result.id });
    this.journal.db.transaction(() => {
      this.enabled();
      if (this.host.canPersist?.(this.owner, name) !== true) throw Error('Preference authorization changed');
      this.check(intent);
      const { receipts, fences } = this.history();
      const last = receipts.findLast((r) => r.field === name);
      if (last?.revision === revision && last.memory === ack.memory) return;
      if (fences.get(name)?.revision !== revision) throw Error('Stale reconciliation');
      this.journal.append(this.namespace, 'preference_fenced_v1', ack);
    })();
    return ack.memory;
  }
  private enabled() {
    if (this.journal.state().mode === 'off') throw Error('Preferences disabled');
  }
  apply(input: PreferenceBatch) {
    this.enabled();
    const b = preferenceBatch.parse(input);
    if (new Set(b.changes.map((c) => c.field)).size !== b.changes.length) throw Error('Ambiguous field update');
    return this.journal.db.transaction(() => {
      const { events, entries, claims, receipts, fences, refused } = this.history();
      const event = digest(b.event),
        commit = digest(b);
      const duplicate = events.find((e) => e.event === event);
      if (duplicate) {
        if (duplicate.entries.some((e) => refused.has(e.revision))) throw Error('Restart refused');
        if (duplicate.commit !== commit) throw Error('Conflicting delivery');
        for (const e of duplicate.entries) this.evidence(entries, e);
        return duplicate.entries.map((e) => e.revision);
      }
      if ((events.at(-1)?.sequence ?? 0) >= b.sequence) throw Error('Out of order preference event');
      const updates = b.changes.map((c) => {
        if (fences.get(c.field)?.mode === 'restart') throw Error('Retry pending restart before changing the field');
        const lineage = entries.filter((e) => e.field === c.field);
        if ((lineage.at(-1)?.revision ?? null) !== c.expected) throw Error('Stale preference head');
        if (c.source.role !== (c.operation === 'propose' ? 'assistant' : 'user')) throw Error('Wrong evidence author');
        if (c.erase && (c.operation !== 'withdraw' || fences.has(c.field) || !c.persist))
          throw Error('Erasure requires an explicit authorized withdrawal');
        // An override hides the field's saved decision from the outbox, so that decision must
        // already be delivered. Otherwise it would never reach the store and nothing would stay pending.
        const saved = lineage.findLast((e) => decision(e) && !e.override);
        const undelivered =
          !!saved?.persist && receipts.findLast((a) => a.field === c.field)?.revision !== saved.revision;
        if (
          c.override &&
          (c.operation !== 'choose' || c.persist || claims.has(c.field) || fences.has(c.field) || undelivered)
        )
          throw Error('Invalid temporary override');
        if (
          c.restart &&
          (c.operation !== 'choose' ||
            !c.persist ||
            fences.has(c.field) ||
            (!receipts.some((a) => a.field === c.field) && !claims.has(c.field)))
        )
          throw Error('Restart needs an authorized new choice and a predecessor');
        const active = live(lineage);
        const dependencies: string[] = [];
        const current = active.findLast(committed);
        if (c.restore && c.operation !== 'restore') throw Error('Unexpected restore target');
        if (c.operation === 'restore') {
          const previous = active.find((e) => e.revision === c.restore && committed(e));
          if (!previous || previous === current) throw Error('Invalid historical target');
          dependencies.push(previous.revision);
        }
        if (c.operation === 'accept' || c.operation === 'reject') {
          const proposal = lineage.find((e) => e.revision === c.proposal && e.operation === 'propose');
          if (
            !proposal ||
            lineage.some((e) => e.sequence > proposal.sequence && (decision(e) || e.proposal === proposal.revision))
          )
            throw Error('Stale proposal');
          dependencies.push(proposal.revision);
        } else if (c.proposal) throw Error('Unexpected proposal');
        if (c.operation === 'undo') {
          const prior = lineage.find((e) => e.revision === current?.parent && committed(e));
          if (!prior || !current) throw Error('No prior preference');
          this.evidence(lineage, current);
          dependencies.push(prior.revision);
        }
        const e = entry.parse({
          ...c,
          revision: digest([this.namespace, commit, c.field]),
          parent: c.restart ? null : (current?.revision ?? null),
          dependencies,
          sequence: b.sequence,
          effectiveAt: b.effectiveAt,
        });
        if (e.persist && (!projectable(e) || this.host.canPersist?.(this.owner, c.field) !== true))
          throw Error('Persistence not authorized');
        this.evidence([...lineage, e], e);
        return e;
      });
      this.journal.append(this.namespace, kind, { event, commit, sequence: b.sequence, entries: updates });
      return updates.map((e) => e.revision);
    })();
  }
  read(name: string) {
    this.enabled();
    const { entries } = this.history();
    field.parse(name);
    const line = entries.filter((e) => e.field === name);
    const current = live(line).findLast(committed);
    const pending = line.filter(
      (e) =>
        e.operation === 'propose' &&
        !line.some((x) => x.sequence > e.sequence && (x.proposal === e.revision || decision(x))),
    );
    const selected = line.findLast(decision);
    return {
      head: line.at(-1)?.revision ?? null,
      confirmed: current?.revision ?? null,
      status: selected ? statusOf(selected) : ('unset' as const),
      decision: selected?.revision ?? null,
      unresolved: !!selected && !committed(selected),
      proposals: pending.map((e) => {
        this.check(e);
        return e.revision;
      }),
      evidence: selected
        ? { namespace: this.namespace, field: name, head: selected.revision, revisions: this.evidence(line, selected) }
        : null,
    };
  }
  // Resolve only the specified field. A withdrawal is a hard history boundary.
  review(name: string, expected: string, priorRevision?: string) {
    this.enabled();
    field.parse(name);
    const line = this.history().entries.filter((e) => e.field === name);
    const current = line.findLast(decision);
    if (!current || current.revision !== hash.parse(expected) || current.operation === 'withdraw')
      throw Error('Stale or unavailable decision');
    const available = live(line).filter((e) => committed(e) && e !== current);
    const prior =
      priorRevision === undefined ? available.at(-1) : available.find((e) => e.revision === hash.parse(priorRevision));
    if (priorRevision !== undefined && !prior) throw Error('Invalid historical target');
    const refs = [...this.evidence(line, current), ...(prior ? this.evidence(line, prior) : [])];
    return {
      namespace: this.namespace,
      field: name,
      head: current.revision,
      previous: prior?.revision ?? null,
      revisions: [...new Map(refs.map((r) => [r.revision, r])).values()],
    };
  }
  // Explicit owner lookup for a fresh conversation. Only skip temporary
  // overrides, never a local change, withdrawal, dispute or pending write.
  savedChoice(name: string) {
    this.enabled();
    field.parse(name);
    if (this.host.canPersist?.(this.owner, name) !== true) throw Error('Preference authorization changed');
    const { entries, receipts, claims, fences } = this.history();
    if (claims.has(name) || fences.has(name) || this.pending(name)) throw Error('Preference delivery pending');
    const selected = entries.findLast((e) => e.field === name && decision(e) && !e.override);
    if (!selected?.persist || !committed(selected)) return null;
    const ack = receipts.findLast((r) => r.field === name);
    if (ack?.revision !== selected.revision) throw Error('Missing preference receipt');
    return {
      ref: { id: ack.memory, lineage: digest([this.namespace, name]), revision: ack.revision, workspace: this.owner.workspace },
      evidence: { namespace: this.namespace, field: name, head: selected.revision, revisions: this.evidence(entries, selected) },
    };
  }
  projection(name: string) {
    const view = this.read(name);
    if (!view.decision || this.host.canPersist?.(this.owner, name) !== true) return null;
    const { entries, receipts } = this.history();
    const receipt = receipts.findLast((r) => r.field === name);
    if (!entries.some((e) => e.revision === view.decision && e.persist) || receipt?.revision !== view.decision)
      return null;
    return {
      id: receipt.memory,
      lineage: digest([this.namespace, name]),
      revision: receipt.revision,
      workspace: this.owner.workspace,
    };
  }
  // A persisted event is its own outbox entry. Coalesce unsent versions, retaining the last acknowledged predecessor.
  pending(name: string) {
    const view = this.read(name);
    if (!view.decision || this.host.canPersist?.(this.owner, name) !== true) return null;
    const { entries, receipts, claims, fences } = this.history();
    const boundary = fences.get(name);
    if (boundary)
      return {
        revision: boundary.revision,
        field: name,
        namespace: this.namespace,
        supersedes: boundary.supersedes,
        lineage: digest([this.namespace, name]),
        status: 'withdrawn' as const,
        evidence: { namespace: this.namespace, field: name, head: boundary.revision, revisions: [] },
      };
    const e = entries.find((x) => x.revision === (claims.get(name) ?? view.decision));
    if (e && e.revision !== view.decision) {
      const head = entries.find((x) => x.revision === view.decision);
      if (
        !head?.persist ||
        view.unresolved ||
        entries.some((x) => x.field === name && x.sequence > e.sequence && x.operation === 'withdraw')
      )
        throw Error('Outstanding projection must be reconciled');
    }
    const previous = receipts.findLast((r) => r.field === name);
    if (!e?.persist || previous?.revision === e.revision) return null;
    return {
      revision: e.revision,
      field: name,
      namespace: this.namespace,
      supersedes: previous?.memory ?? null,
      lineage: digest([this.namespace, name]),
      status: statusOf(e),
      evidence: { namespace: this.namespace, field: name, head: e.revision, revisions: this.evidence(entries, e) },
    };
  }
  claim(name: string) {
    return this.journal.db.transaction(() => {
      if (this.history().fences.has(name)) throw Error('Preference reconciliation required');
      const item = this.pending(name);
      if (item && !this.history().claims.has(name))
        this.journal.append(this.namespace, 'preference_claim_v1', { field: name, revision: item.revision });
      return item;
    })();
  }
  acknowledge(name: string, revision: string, memory: string) {
    this.enabled();
    const r = receipt.parse({ field: name, revision, memory });
    this.journal.db.transaction(() => {
      const { entries, receipts, claims } = this.history();
      const e = entries.find((x) => x.field === name && x.revision === revision && x.persist);
      const prior = receipts.findLast((x) => x.field === name);
      if (prior?.revision === revision && prior.memory === memory) return;
      if (
        claims.get(name) !== revision ||
        !e ||
        (prior && (entries.find((x) => x.revision === prior.revision)?.sequence ?? -1) >= e.sequence)
      )
        throw Error('Invalid projection acknowledgement');
      this.journal.append(this.namespace, 'preference_ack_v1', r);
    })();
  }
}

// Convert a candidate patch into citations, never into automatic writes. The host
// authenticates the speaker, checks the meaning and supplies the expected heads.
export function citePreferencePatch(input: unknown, allowed: readonly string[], turn: unknown) {
  const message = z
    .object({ id: key, role: z.literal('user'), content: z.string().min(1).max(65536) })
    .strict()
    .parse(turn);
  const fields = new Set(z.array(field).min(1).max(16).parse(allowed));
  const patch = z.record(field, z.string().min(1).max(512)).parse(input);
  return Object.entries(patch).map(([name, value]) => {
    if (!fields.has(name) || !value.trim()) throw Error('Field outside requested scope');
    // Match whole words while preserving UTF-16 offsets and the user's original spelling.
    const literal = value.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(?<![\\p{L}\\p{N}_])' + literal + '(?![\\p{L}\\p{N}_])', 'giu');
    const match = re.exec(message.content);
    if (!match || re.exec(message.content)) throw Error('No unique literal evidence');
    const start = match.index;
    return {
      field: name,
      source: citation.parse({
        message_id: message.id,
        role: 'user',
        source_sha256: createHash('sha256').update(message.content).digest('hex'),
        start,
        end: start + match[0].length,
      }),
    };
  });
}
