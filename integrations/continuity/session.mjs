// Session-only adapter. No network, durable writes, model calls, or access to other conversations.
import { DatabaseSync } from 'node:sqlite';
import { TopicReview } from './lucent/topic-review.js';
import { Journal } from './lucent/journal.js';
import { DecisionTracker } from './lucent/continuity.js';
import { selectRevisionReview, selectRevisionEvidence, sha256 } from './emberfold/index.js';
import { z } from 'zod';
const event = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), text: z.string().max(512) }).strict();
const request = z.object({ events: z.array(event).max(64), paused: z.boolean(), turn: event }).strict();
const usage =
  'decision topics | decision search room = den | decision review room | decision approve room = review_id | decision dismiss room = review_id | decision set room = den | decision show room | decision history room | decision check room = den | decision undo room | decision tentative room | decision dispute room | decision withdraw room | decision forget room | decision pause | decision resume';
function database() {
  const db = new DatabaseSync(':memory:');
  let index = 0;
  const journal = new Journal({
    exec: (sql) => db.exec(sql),
    prepare: (s) => db.prepare(s),
    transaction: (fn) => () => {
      const name = 'local' + ++index;
      db.exec('SAVEPOINT ' + name);
      try {
        const value = fn();
        db.exec('RELEASE ' + name);
        return value;
      } catch (e) {
        db.exec('ROLLBACK TO ' + name + '; RELEASE ' + name);
        throw e;
      }
    },
  });
  journal.setMode('observe');
  return { db, journal };
}
export function command(text) {
  const match =
    /^decision (set|show|history|search|review|approve|dismiss|check|undo|tentative|dispute|withdraw|forget|define|use) ([a-z][a-z0-9_]{0,47})(?: = ([^\r\n]{1,240}))?$/i.exec(
      text.trim(),
    );
  if (!match) return null;
  const [, op, name, raw] = match;
  const action = op.toLowerCase(),
    field = name.toLowerCase(),
    value = raw?.trim();
  if (
    ['set', 'check', 'define', 'use', 'search', 'approve', 'dismiss'].includes(action) !== !!value ||
    (!value && raw !== undefined)
  )
    return null;
  return { action, field, value };
}
const basic = (events, paused, result) => ({ events, paused, result });
export function handle(input) {
  const { events, paused, turn } = request.parse(input);
  const text = turn.text.trim();
  if (/^decision pause$/i.test(text)) return basic(events, true, { status: 'paused' });
  if (/^decision resume$/i.test(text)) return basic(events, false, { status: 'resumed' });
  if (/^decision forget all$/i.test(text)) return basic([], paused, { status: 'forgotten' });
  if (!paused && /^decision topics$/i.test(text)) {
    return basic(events, false, {
      topics: [...new Set(events.map((e) => command(e.text)?.field).filter(Boolean))].sort(),
    });
  }
  const target = command(text);
  if (!target) return basic(events, paused, { status: 'help', usage });
  const { field, action, value } = target;
  const match = (e) => command(e.text)?.field === field;
  if (action === 'forget')
    return basic(
      events.filter((e) => !match(e)),
      paused,
      { field, status: 'forgotten' },
    );
  if (paused) return basic(events, true, { status: 'paused' });
  const existing = events.find((e) => e.id === turn.id);
  if (existing && existing.text !== turn.text) throw Error('Conflicting request');
  const writes = ['approve', 'dismiss', 'define', 'set', 'check', 'tentative', 'dispute', 'undo', 'withdraw'];
  const next = writes.includes(action) && !existing ? [...events, turn] : events;
  if (next.length > 64)
    return basic(events, false, { status: 'capacity', hint: 'Forget an unused field before adding more.' });
  const prior = next.filter(match);
  const definition =
    prior
      .map((e) => command(e.text))
      .filter((c) => c.action === 'define')
      .at(-1)?.value ?? 'Current choice of ' + field.replaceAll('_', ' ') + ' in this conversation';
  const history = [];
  const { db, journal } = database();
  try {
    const tracker = new DecisionTracker(
      journal,
      { workspace: 'local', profile: 'session', conversation: 'direct', task: 'current' },
      [{ field, owner: 'owner', definition }],
      {
        allows: (_, name, s) =>
          name === field &&
          history.some(
            (m) =>
              m.id === s.message_id &&
              m.role === s.role &&
              sha256(m.content) === s.source_sha256 &&
              s.end <= m.content.length,
          ),
        resolve: (q) => selectRevisionEvidence({ ...q, max_tokens: 4096 }, history).spans[0].text,
        review: (q) => selectRevisionReview(q, history),
      },
    );
    const reviews = new TopicReview(tracker);
    for (const [i, e] of prior.entries()) {
      const item = command(e.text);
      if (item.action === 'define') continue;
      const current = tracker.read('owner', field);
      if (item.action === 'check') {
        if (current.status !== 'confirmed') return basic(events, false, { status: 'no-confirmed-value' });
        const view = tracker.observe('owner', field, { id: e.id, revision: current.decision, observed: item.value });
        if (view.reviewRequired && !current.reviewRequired) reviews.stage('owner', field, 4096);
        continue;
      }
      if (item.action === 'dismiss') {
        if (!reviews.dismiss('owner', item.value)) throw Error('Review unavailable');
        continue;
      }
      if (item.action === 'approve') {
        const content = 'approve ' + item.value;
        history.push({ id: e.id, role: 'user', content });
        reviews.approve('owner', item.value, {
          event: e.id,
          sequence: i + 1,
          effectiveAt: new Date(i + 1).toISOString(),
          source: { role: 'user', message_id: e.id, start: 0, end: content.length, source_sha256: sha256(content) },
        });
        continue;
      }
      const operation = item.action === 'set' ? 'choose' : item.action;
      const content = item.value ?? item.action;
      const message = { role: 'user', id: e.id, content };
      history.push(message);
      tracker.record({ role: 'user', id: 'owner' }, 'owner', {
        event: e.id,
        sequence: i + 1,
        effectiveAt: new Date(i + 1).toISOString(),
        changes: [
          {
            operation,
            field,
            expected: current.head,
            source: { role: 'user', message_id: e.id, source_sha256: sha256(content), start: 0, end: content.length },
          },
        ],
      });
    }
    const state = tracker.read('owner', field);
    const result = {
      field,
      ...(action === 'define' ? { definition } : {}),
      status: state.reviewRequired ? 'unresolved review' : state.status,
      reviewRequired: state.reviewRequired,
      value: state.reviewRequired ? null : state.value,
    };
    if (action === 'search')
      return basic(next, false, {
        field,
        matches: reviews
          .search('owner', field, value, 4096)
          .map((s) => ({ reference: s.message_id.slice(0, 10), text: s.text, current: s.current })),
      });
    if (action === 'review') result.pending = reviews.list('owner');
    if (action === 'use') result.request = value;
    if (action === 'history' && state.decision && state.status !== 'withdrawn') {
      const checked = state.reviewRequired
        ? tracker.recover('owner', field, state.decision, 4096)
        : tracker.history('owner', field, state.decision, 4096);
      result.evidence = checked.spans.map((s) => ({
        reference: s.message_id.slice(0, 10),
        text: s.text,
        revision: s.revision === checked.head ? 'current evidence' : 'earlier evidence',
      }));
    }
    return basic(next, false, result);
  } finally {
    db.close();
  }
}
export function selfTest() {
  let state = { events: [], paused: false };
  for (const [i, text] of [
    'decision set room = den',
    'decision set room = kitchen',
    'decision check room = den',
    'decision check room = den',
    'decision undo room',
    'decision forget room',
  ].entries()) {
    state = handle({ events: state.events, paused: state.paused, turn: { id: sha256(String(i)), text } });
    if (
      i === 3 &&
      (!state.result.reviewRequired ||
        state.result.status !== 'unresolved review' ||
        state.result.evidence ||
        state.result.pending ||
        state.result.value !== null)
    )
      throw Error('Review failed');
    if (i === 4 && state.result.value !== 'den') throw Error('Undo failed');
  }
  if (state.events.length) throw Error('Forget failed');
  return { verified: true, review: true, undo: true, forget: true };
}
