import { z } from 'zod';
import type { DecisionTracker } from './continuity.js';
import { digest } from './research.js';
import type { PreferenceBatch } from './preferences.js';

const token = z.string().regex(/^[a-f0-9]{64}$/);
const evidence = z.object({
  head: token,
  previous: token.nullable(),
  spans: z
    .array(z.object({ revision: token, message_id: z.string().min(1), text: z.string().min(1).max(65536) }))
    .max(256),
});
const candidate = z.object({
  owner: z.string().min(1),
  field: z.string().min(1),
  decision: token,
  expected: token,
  restore: token,
});
type Candidate = z.infer<typeof candidate>;

// Private, bounded staging area. Only existing, cited values are eligible for review.
// The host obtains owner identity and the approval source from the authenticated turn.
export class TopicReview {
  private readonly drafts = new Map<string, Candidate>();
  constructor(private readonly tracker: DecisionTracker) {}
  search(owner: string, field: string, text: string, budget = 1024) {
    const query = z.string().trim().min(1).max(160).parse(text).toLowerCase();
    const current = this.tracker.read(owner, field);
    if (!current.decision || current.status === 'withdrawn') return [];
    const data = evidence.parse(this.tracker.history(owner, field, current.decision, budget));
    return data.spans
      .filter((s) => s.text.toLowerCase().includes(query))
      .slice(-8)
      .map((s) => ({ ...s, current: s.revision === data.head }));
  }
  stage(owner: string, field: string, budget = 1024, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const view = this.tracker.read(owner, field);
    if (!view.reviewRequired || !view.decision || !view.head) return null;
    const review = evidence.parse(this.tracker.recover(owner, field, view.decision, budget));
    if (
      review.head !== view.decision ||
      !review.previous ||
      !review.spans.some((s) => s.revision === review.previous) ||
      !review.spans.some((s) => s.revision === review.head)
    )
      return null;
    const next = candidate.parse({
      owner,
      field,
      decision: view.decision,
      expected: view.head,
      restore: review.previous,
    });
    signal?.throwIfAborted();
    if (this.tracker.read(owner, field).head !== view.head) throw Error('Review changed');
    const id = digest(next);
    if (!this.drafts.has(id) && this.drafts.size >= 64) throw Error('Review capacity reached');
    this.drafts.set(id, next);
    return id;
  }
  list(owner: string) {
    const result: { id: string; field: string }[] = [];
    for (const [id, d] of this.drafts) {
      if (d.owner !== owner) continue;
      const view = this.tracker.read(owner, d.field);
      if (view.head !== d.expected || !view.reviewRequired) {
        this.drafts.delete(id);
        continue;
      }
      result.push({ id, field: d.field });
    }
    return result;
  }
  dismiss(owner: string, id: string) {
    return this.drafts.get(id)?.owner === owner && this.drafts.delete(id);
  }
  approve(
    owner: string,
    id: string,
    turn: Omit<PreferenceBatch, 'changes'> & { source: PreferenceBatch['changes'][number]['source'] },
  ) {
    const d = this.drafts.get(token.parse(id));
    if (!d || d.owner !== owner) throw Error('No pending owner review');
    const v = this.tracker.read(owner, d.field);
    if (v.head !== d.expected || !v.reviewRequired || v.decision !== d.decision) throw Error('Review changed');
    const { source, event, sequence, effectiveAt } = turn;
    const [revision] = this.tracker.record({ role: 'user', id: owner }, owner, {
      event,
      sequence,
      effectiveAt,
      changes: [{ field: d.field, operation: 'restore', restore: d.restore, expected: d.expected, source }],
    });
    this.drafts.delete(id);
    return revision;
  }
}
