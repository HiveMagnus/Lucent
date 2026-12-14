import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { PreferenceLedger } from '../dist/preferences.js';
const scope = { workspace: 'a', profile: 'p', user: 'u', conversation: 'c', task: 't' };
function open(t, path = ':memory:', host = { allows: () => true, canPersist: () => true }) {
  const db = new SqliteDatabase(path);
  t.after(() => {
    db.close();
  });
  const j = new Journal(db);
  return { db, j, ledger: new PreferenceLedger(j, scope, host) };
}
const item = (n, expected, operation = 'choose', opts = {}) => ({
  field: 'room',
  expected,
  operation,
  source: {
    message_id: 'm' + n,
    role: operation === 'propose' ? 'assistant' : 'user',
    source_sha256: 'a'.repeat(64),
    start: 0,
    end: 1,
  },
  ...opts,
});
const batch = (n, ...changes) => ({ sequence: n, event: 'event-' + n, effectiveAt: '2026-12-12T12:00:00Z', changes });
test('atomic fields, restart, delivery replay, ownership and stale writers', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pref-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'journal.sqlite'),
    { j, ledger } = open(t, path);
  const first = batch(1, item(1, null), item(1, null, 'choose', { field: 'genre' }));
  assert.throws(() => ledger.apply(first), /disabled/);
  j.setMode('observe');
  const [a, b] = ledger.apply(first);
  const other = open(t, path).ledger;
  assert.deepEqual(other.apply(first), [a, b]);
  assert.throws(() => other.apply(batch(1, item(1, null))), /Conflicting/);
  assert.throws(() => other.apply(batch(2, item(2, a), item(2, null, 'choose', { field: 'genre' }))), /Stale/);
  assert.equal(ledger.read('room').head, a);
  const [next] = ledger.apply(batch(3, item(3, a)));
  assert.throws(() => other.apply(batch(4, item(4, a))), /Stale/);
  assert.throws(() => other.apply(batch(2, item(2, next))), /order/);
  const [undo] = other.apply(batch(4, item(4, next, 'undo')));
  assert.deepEqual(
    ledger.read('room').evidence.revisions.map((x) => x.revision),
    [a, undo],
  );
  assert.equal(ledger.read('genre').confirmed, b);
  assert.equal(new PreferenceLedger(j, { ...scope, user: 'other' }, { allows: () => true }).read('room').head, null);
});
test('only an authorized user accepts a specific active proposal and expired evidence fails closed', (t) => {
  let blocked = false;
  const { j, ledger: l } = open(t, ':memory:', { allows: (_o, _f, r) => !blocked || r.message_id !== 'm2' });
  j.setMode('observe');
  const [a] = l.apply(batch(1, item(1, null, 'propose')));
  const [b] = l.apply(batch(2, item(2, a, 'propose')));
  assert.deepEqual(l.read('room').proposals, [a, b]);
  const [r] = l.apply(batch(3, item(3, b, 'reject', { proposal: a })));
  assert.throws(() => l.apply(batch(4, item(4, r, 'accept', { proposal: a }))), /Stale/);
  assert.throws(() => l.apply(batch(4, item(4, r, 'accept', { proposal: b, persist: true }))), /authorized/);
  const [v] = l.apply(batch(4, item(4, r, 'accept', { proposal: b })));
  assert.deepEqual(
    l.read('room').evidence.revisions.map((x) => x.revision),
    [b, v],
  );
  blocked = true;
  assert.throws(() => l.read('room'), /unavailable/);
  const [q] = l.apply(batch(5, item(5, v, 'question')));
  assert.equal(l.read('room').unresolved, true);
  assert.throws(() => l.apply(batch(6, item(6, q, 'undo'))), /prior/);
  assert.throws(() => l.apply(batch(6, item(6, q, 'choose', { source: item(6, null, 'propose').source }))), /author/);
});
test('recover an in-flight projection after a lost reply before sending its successor', async (t) => {
  const { j, ledger: l } = open(t);
  j.setMode('observe');
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  await assert.rejects(
    l.publish(
      'room',
      () => 'private value',
      {
        workspaceId: 'a',
        projectPreference: async () => {
          throw Error('lost');
        },
      },
      'agent',
    ),
    /lost/,
  );
  const [b] = l.apply(batch(2, item(2, a, 'choose', { persist: true })));
  assert.equal(l.pending('room').revision, a);
  await l.publish(
    'room',
    () => 'private value',
    {
      workspaceId: 'a',
      projectPreference: async (p) => {
        assert.equal(p.revision, a);
        return { id: 'first' };
      },
    },
    'agent',
  );
  assert.equal(l.pending('room').supersedes, 'first');
  assert.equal(l.pending('room').revision, b);
  assert.throws(() => l.acknowledge('room', b, 'second'), /Invalid/);
  assert.ok(!JSON.stringify(j.events(l.namespace)).includes('private value'));
});
import { citePreferencePatch } from '../dist/preferences.js';
test('literal patch handles two changes, refuses made-up and ambiguous values, and never trusts another speaker', () => {
  const turn = { id: 'm2', role: 'user', content: 'Play rock in the kitchen.' };
  const fields = ['room', 'genre'];
  const refs = citePreferencePatch({ room: 'kitchen', genre: 'rock' }, fields, turn);
  assert.deepEqual(
    refs.map((r) => turn.content.slice(r.source.start, r.source.end)),
    ['kitchen', 'rock'],
  );
  for (const patch of [{ room: 'den' }, { venue: 'kitchen' }, { room: 23 }]) {
    assert.throws(() => citePreferencePatch(patch, fields, turn));
  }
  assert.throws(() => citePreferencePatch({ room: 'kitchen' }, fields, { ...turn, content: 'kitchen or kitchen?' }));
  assert.throws(() => citePreferencePatch({ room: 'kitchen' }, fields, { ...turn, role: 'assistant' }));
});
test('repeated revisions, a subject change, retraction and two pending offers do not cross tasks', (t) => {
  const { ledger: l, j } = open(t);
  j.setMode('observe');
  let head = null;
  for (let i = 1; i <= 4; i++) [head] = l.apply(batch(i, item(i, head)));
  const next = new PreferenceLedger(j, { ...scope, task: 'another' }, { allows: () => true });
  assert.equal(next.read('room').head, null);
  const [p] = l.apply(batch(5, item(5, head, 'propose')));
  const [q] = l.apply(batch(6, item(6, p, 'propose')));
  const [r] = l.apply(batch(7, item(7, q, 'reject', { proposal: p })));
  assert.deepEqual(l.read('room').proposals, [q]);
  const [u] = l.apply(batch(8, item(8, r, 'undo')));
  assert.equal(l.read('room').confirmed, u);
  assert.deepEqual(l.read('room').proposals, []);
  assert.throws(() => l.apply(batch(9, item(9, u, 'accept', { proposal: q }))), /Stale/);
});
test('source matching keeps original Unicode offsets, matches case and rejects embedded substrings', () => {
  const turn = { id: 'm', role: 'user', content: '🎵 Use New York, not Yorktown.' };
  const [r] = citePreferencePatch({ city: 'new york' }, ['city'], turn);
  assert.equal(turn.content.slice(r.source.start, r.source.end), 'New York');
  assert.throws(() => citePreferencePatch({ city: 'New Y' }, ['city'], turn));
  assert.throws(() => citePreferencePatch({ city: 'N.*k' }, ['city'], turn));
  assert.throws(() => citePreferencePatch({ city: 'York' }, ['city'], { ...turn, content: 'York or YORK' }));
});
test('publication checks workspace and consent before exposure and off mode blocks access', async (t) => {
  let consent = true;
  const { ledger: l, j } = open(t, ':memory:', { allows: () => true, canPersist: () => consent });
  j.setMode('observe');
  l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  const client = { workspaceId: 'wrong', projectPreference: async () => assert.fail() };
  await assert.rejects(
    l.publish('room', () => assert.fail(), client, 'test'),
    /workspace/,
  );
  client.workspaceId = 'a';
  await assert.rejects(
    l.publish(
      'room',
      () => {
        consent = false;
        return 'test';
      },
      client,
      'test',
    ),
    /authorization/,
  );
  assert.equal(l.pending('room'), null);
  j.setMode('off');
  assert.throws(() => l.read('room'), /disabled/);
});

test('suppression fences an unacknowledged save, even when its response arrives late', async (t) => {
  const { ledger: l, j } = open(t);
  j.setMode('observe');
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  l.claim('room');
  const [b] = l.apply(batch(2, item(2, a, 'withdraw')));
  assert.throws(() => l.acknowledge('room', a, 'late'), /Invalid/);
  assert.equal(l.pending('room').status, 'withdrawn');
  await assert.rejects(
    l.publish('room', () => assert.fail(), { workspaceId: 'a', projectPreference: () => assert.fail() }, 'test'),
    /reconciliation/i,
  );
  await l.publish(
    'room',
    () => assert.fail(),
    {
      workspaceId: 'a',
      projectPreference: () => assert.fail(),
      reconcilePreference: async (req) => {
        assert.equal(req.pending, a);
        assert.equal(req.revision, b);
        assert.equal(req.supersedes, null);
        assert.ok(!('content' in req));
        return { id: 'marker' };
      },
    },
    'test',
  );
  assert.equal(l.pending('room'), null);
});
test('local edits default to suppression, only deliberate overrides preserve a saved default', (t) => {
  const { ledger: l, j } = open(t);
  j.setMode('observe');
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  l.claim('room');
  l.acknowledge('room', a, 'original');
  const [b] = l.apply(batch(2, item(2, a, 'choose', { override: true })));
  assert.equal(l.pending('room'), null);
  assert.throws(() => l.apply(batch(3, item(3, b, 'choose', { override: true, persist: true }))));
  l.apply(batch(3, item(3, b)));
  assert.equal(l.pending('room').status, 'withdrawn');
  assert.equal(l.projection('room'), null);
});
test('a temporary override waits until the saved choice it preserves is delivered', async (t) => {
  const { ledger: l, j } = open(t);
  j.setMode('observe');
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  assert.throws(() => l.apply(batch(2, item(2, a, 'choose', { override: true }))), /temporary override/);
  assert.equal(l.pending('room').revision, a);
  const client = { workspaceId: 'a', projectPreference: async () => ({ id: 'saved' }) };
  assert.equal(await l.publish('room', () => 'private value', client, 'agent'), 'saved');
  const [b] = l.apply(batch(2, item(2, a, 'choose', { override: true })));
  const [c] = l.apply(batch(3, item(3, b, 'choose', { override: true })));
  assert.equal(l.read('room').confirmed, c);
  assert.equal(l.pending('room'), null);
});
test('restart is an explicit new choice with consent and a known predecessor', (t) => {
  const { ledger: l, j } = open(t);
  j.setMode('observe');
  assert.throws(() => l.apply(batch(1, item(1, null, 'choose', { persist: true, restart: true }))));
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  l.claim('room');
  l.acknowledge('room', a, 'original');
  assert.throws(() => l.apply(batch(2, item(2, a, 'choose', { restart: true }))));
  l.apply(batch(2, item(2, a, 'choose', { persist: true, restart: true })));
  assert.equal(l.pending('room').status, 'withdrawn');
});
test('denied persistence keeps reconciliation pending and the original agent is bound', async (t) => {
  let allowed = true;
  const { ledger: l, j } = open(t, ':memory:', { allows: () => true, canPersist: () => allowed });
  j.setMode('observe');
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  const client = {
    workspaceId: 'a',
    projectPreference: async () => ({ id: 'saved' }),
    reconcilePreference: async () => ({ id: 'gone' }),
  };
  await l.publish('room', () => 'value', client, 'agent');
  l.apply(batch(2, item(2, a, 'withdraw')));
  allowed = false;
  await assert.rejects(
    l.publish('room', () => assert.fail(), client, 'agent'),
    /authorization/,
  );
  assert.equal(l.read('room').status, 'withdrawn');
  allowed = true;
  await assert.rejects(l.reconcile('room', client, 'other'), /agent mismatch/);
  assert.equal(l.pending('room').status, 'withdrawn');
  assert.equal(await l.reconcile('room', client, 'agent'), 'gone');
});

test('reconciliation checks the withdrawn source even after a subsequent choice', async (t) => {
  let revoke = false;
  const { ledger: l, j } = open(t, ':memory:', {
    allows: (_, __, r) => !revoke || r.message_id !== 'm2',
    canPersist: () => true,
  });
  j.setMode('observe');
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  l.claim('room');
  const [w] = l.apply(batch(2, item(2, a, 'withdraw')));
  l.apply(batch(3, item(3, w, 'choose', { persist: true })));
  revoke = true;
  await assert.rejects(
    l.reconcile(
      'room',
      { workspaceId: 'a', projectPreference: () => assert.fail(), reconcilePreference: () => assert.fail() },
      'agent',
    ),
    /evidence unavailable/,
  );
  revoke = false;
  const client = {
    workspaceId: 'a',
    projectPreference: () => assert.fail(),
    reconcilePreference: async () => {
      revoke = true;
      return { id: 'marker' };
    },
  };
  await assert.rejects(l.reconcile('room', client, 'agent'), /evidence unavailable/);
  revoke = false;
  assert.equal(l.pending('room').status, 'withdrawn');
});

test('only a definitive restart refusal restores the previous owner head and permits erasure', async (t) => {
  const { ledger: l, j } = open(t);
  j.setMode('advise');
  const [a] = l.apply(batch(1, item(1, null, 'choose', { persist: true })));
  l.claim('room');
  l.acknowledge('room', a, 'saved');
  const [r] = l.apply(batch(2, item(2, a, 'choose', { persist: true, restart: true })));
  const error = Object.assign(new Error('refusal'), { statusCode: 409, details: { detail: 'another writer' } });
  const client = {
    workspaceId: 'a',
    reconcilePreference: async () => {
      throw error;
    },
  };
  await assert.rejects(l.reconcile('room', client, 'agent'), /refusal/);
  assert.equal(l.read('room').head, r);
  error.details.detail = 'No verified termination';
  await assert.rejects(l.reconcile('room', client, 'agent'), /refusal/);
  assert.equal(l.read('room').head, a);
  assert.equal(l.pending('room'), null);
  l.apply(batch(3, item(3, a, 'withdraw', { persist: true, erase: true })));
  assert.equal(l.pending('room').status, 'withdrawn');
});
