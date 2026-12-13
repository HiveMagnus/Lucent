import { z } from 'zod';
import type { Journal } from './journal.js';
import { preferenceBatch, PreferenceLedger, type PreferenceBatch, type PreferenceHost } from './preferences.js';
import { decisionField } from './decision-intent.js';
import { commitmentPrompt, commitmentFormat, statement } from './commitment.js';
import { digest } from './research.js';

const key = z
  .string()
  .min(1)
  .max(160)
  .refine((s) => s === s.trim());
const scope = z.object({ workspace: key, profile: key, conversation: key, task: key }).strict();
const registry = z.array(decisionField).min(1).max(64);
const observation = z
  .object({ id: key, revision: z.string().regex(/^[a-f0-9]{64}$/), observed: z.string().max(4000).nullable() })
  .strict();
const sample = z.object({ id: z.string(), revision: z.string(), mismatch: z.boolean() }).strict();
const normal = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');
type Field = z.infer<typeof decisionField>;
type Evidence = NonNullable<ReturnType<PreferenceLedger['read']>['evidence']>;
type Review = ReturnType<PreferenceLedger['review']>;
export interface ContinuityHost extends PreferenceHost {
  // Callers must resolve the cited original value, never an inferred summary.
  resolve(request: Evidence): string;
  review(request: Review & { max_tokens: number }): unknown;
}
export { commitmentFormat };
export class DecisionTracker {
  private readonly fields = new Map<string, { spec: Field; ledger: PreferenceLedger }>();
  private readonly binding: string;
  private readonly fingerprint: string;
  constructor(
    private readonly journal: Journal,
    context: z.input<typeof scope>,
    definitions: z.input<typeof registry>,
    private readonly host: ContinuityHost,
  ) {
    const identity = scope.parse(context);
    const specs = registry.parse(definitions).sort((a, b) => (a.field < b.field ? -1 : a.field === b.field ? 0 : 1));
    for (const spec of specs) {
      key.parse(spec.owner);
      if (this.fields.has(spec.field)) throw Error('Duplicate decision field');
      this.fields.set(spec.field, {
        spec,
        ledger: new PreferenceLedger(journal, { ...identity, user: spec.owner }, host),
      });
    }
    this.binding = 'decision-fields:' + digest(identity);
    this.fingerprint = digest(specs);
    this.journal.db.transaction(() => {
      if (journal.state().mode === 'off') throw Error('Tracking disabled');
      const existing = journal.lastEvent(this.binding, 'decision_registry_v1');
      if (!existing) journal.append(this.binding, 'decision_registry_v1', { digest: this.fingerprint });
      else if (z.object({ digest: z.string() }).parse(existing.data).digest !== this.fingerprint)
        throw Error('Decision registry changed');
    })();
  }
  private get(name: string, owner: string) {
    if (this.journal.state().mode === 'off') throw Error('Tracking disabled');
    const item = this.fields.get(name);
    if (!item || item.spec.owner !== owner) throw Error('Unregistered field or wrong owner');
    return item;
  }
  // Safe to supply to the host model only within the authorized conversation.
  definitions(owner: string) {
    if (this.journal.state().mode === 'off') throw Error('Tracking disabled');
    return [...this.fields.values()].filter((f) => f.spec.owner === owner).map(({ spec }) => ({ ...spec }));
  }
  // A classification is advisory. Never accept an instruction or actor ID from its output.
  checkEarlierChoice(
    owner: string,
    name: string,
    input: z.input<typeof statement>,
    infer: (p: string, format: typeof commitmentFormat) => Promise<unknown>,
  ) {
    const { spec } = this.get(name, owner);
    const p = commitmentPrompt(spec, owner, input);
    return infer(p, commitmentFormat).then((v) =>
      v === 'YES' ? ('verify-with-owner' as const) : ('clarify' as const),
    );
  }
  // This method accepts only host-reviewed events. Each batch belongs to one owner.
  record(actor: { role: 'assistant' | 'user'; id: string }, owner: string, input: PreferenceBatch) {
    const who = z
      .object({ role: z.enum(['assistant', 'user']), id: key })
      .strict()
      .parse(actor);
    input = preferenceBatch.parse(input);
    const allowed = input.changes.map((c) => this.get(c.field, owner));
    if (
      !allowed.length ||
      input.changes.some((c) => c.source.role !== who.role) ||
      (who.role === 'user' && who.id !== owner)
    )
      throw Error('Decision author mismatch');
    return allowed[0]!.ledger.apply(input);
  }
  private runKey(ledger: PreferenceLedger, name: string) {
    return 'decision-monitor:' + digest([ledger.namespace, name]);
  }
  private signals(ledger: PreferenceLedger, name: string, revision: string) {
    const seen = new Map<string, boolean>();
    let after = 0,
      streak = 0;
    for (;;) {
      const page = this.journal.events(this.runKey(ledger, name), after, 500);
      for (const e of page) {
        after = e.seq;
        if (e.kind !== 'decision_signal_v1') continue;
        const s = sample.parse(e.data);
        if (s.revision !== revision) continue;
        seen.set(s.id, s.mismatch);
        streak = s.mismatch ? streak + 1 : 0;
      }
      if (page.length < 500) break;
    }
    return { seen, streak };
  }
  read(owner: string, name: string) {
    const { ledger } = this.get(name, owner);
    const view = ledger.read(name);
    const streak = view.decision ? this.signals(ledger, name, view.decision).streak : 0;
    const reviewRequired = streak >= 2;
    const value =
      view.status === 'confirmed' && view.evidence && !reviewRequired ? this.host.resolve(view.evidence) : null;
    return {
      head: view.head,
      decision: view.decision,
      status: view.status,
      value,
      streak,
      reviewRequired,
      proposals: view.proposals,
    };
  }
  // Compare an independent reconstruction with the current verified span, not the previous model prediction.
  observe(owner: string, name: string, input: z.input<typeof observation>) {
    const { ledger } = this.get(name, owner);
    const o = observation.parse(input);
    return this.journal.db.transaction(() => {
      const view = ledger.read(name);
      if (view.status !== 'confirmed' || !view.evidence || view.decision !== o.revision)
        throw Error('Stale or unsettled decision');
      const value = z.string().trim().min(1).parse(this.host.resolve(view.evidence));
      const id = digest(o.id),
        mismatch = o.observed === null || normal(o.observed) !== normal(value);
      const { seen, streak } = this.signals(ledger, name, o.revision);
      if (seen.has(id) && seen.get(id) !== mismatch) throw Error('Conflicting observation');
      if (!seen.has(id) && streak < 2)
        this.journal.append(this.runKey(ledger, name), 'decision_signal_v1', { id, revision: o.revision, mismatch });
      return this.read(owner, name);
    })();
  }
  // Explicit owner history is separate from automatic current-value lookup.
  history(owner: string, name: string, revision: string, budget: number, previous?: string) {
    const { ledger } = this.get(name, owner);
    const view = ledger.read(name);
    if (view.decision !== revision || view.status === 'withdrawn') throw Error('Stale or withdrawn decision');
    const evidence = ledger.review(name, revision, previous);
    return this.host.review({ ...evidence, max_tokens: z.int().positive().parse(budget) });
  }
  recover(owner: string, name: string, revision: string, budget: number, previous?: string) {
    const { ledger } = this.get(name, owner);
    const view = this.read(owner, name);
    if (view.decision !== revision) throw Error('Stale review');
    if (!view.reviewRequired && view.status !== 'disputed' && view.status !== 'tentative') return null;
    const evidence = ledger.review(name, revision, previous);
    return this.host.review({ ...evidence, max_tokens: z.int().positive().parse(budget) });
  }
  // Only consult private memory for a flagged revision that the host has already projected.
  async audit(
    owner: string,
    name: string,
    input: z.input<typeof observation>,
    budget: number,
    remote?: {
      agent: string;
      client: {
        workspaceId: string;
        readPreference(q: {
          id: string;
          lineage: string;
          revision: string;
          owner: string;
        }): Promise<{ state: unknown; value: unknown }>;
      };
    },
  ) {
    const { ledger } = this.get(name, owner);
    const view = this.observe(owner, name, input);
    if (!view.reviewRequired) return { view, review: null, projection: 'skipped' as const };
    const review = this.recover(owner, name, input.revision, budget);
    const ref = ledger.projection(name);
    if (!remote || !ref) return { view, review, projection: 'local' as const };
    if (remote.client.workspaceId !== ref.workspace) throw Error('Preference workspace mismatch');
    const result = await remote.client.readPreference({
      id: ref.id,
      owner: key.parse(remote.agent),
      lineage: ref.lineage,
      revision: ref.revision,
    });
    const current = ledger.projection(name);
    if (current?.revision !== ref.revision || current.id !== ref.id) throw Error('Stale projection review');
    const evidence = ledger.read(name).evidence;
    const agrees =
      evidence &&
      result.state === 'confirmed' &&
      typeof result.value === 'string' &&
      normal(result.value) === normal(this.host.resolve(evidence));
    return { view, review, projection: agrees ? ('consistent' as const) : ('conflicting' as const) };
  }
  async publish(owner: string, name: string, client: Parameters<PreferenceLedger['publish']>[2], agentId: string) {
    const { ledger } = this.get(name, owner);
    if (this.read(owner, name).reviewRequired) throw Error('Review required before projection');
    return ledger.publish(name, (request) => this.host.resolve(request), client, agentId);
  }
}
