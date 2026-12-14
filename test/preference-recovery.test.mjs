import assert from 'node:assert/strict';
import test from 'node:test';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { PreferenceLedger } from '../dist/preferences.js';

// Seeded owner actions with lost requests, lost replies and process restarts. The store below is a
// synthetic model of one private preference chain: one successor per parent, value-free markers,
// reconciliation and deletion. scripts/check-preference-stack.mjs covers the real server and SDK.
const scope = { workspace: 'a', profile: 'p', user: 'u', conversation: 'c', task: 't' };
const refuse = (statusCode, detail) => Object.assign(Error(detail), { statusCode, details: { detail } });

function chain() {
  const records = new Map();
  const slot = (parent) => 'slot:' + (parent ?? 'root');
  const visible = (id) => {
    const r = records.get(id);
    if (!r || r.deleted || r.successor) throw refuse(404, 'Memory not found');
    return r;
  };
  function create(input, closed) {
    const id = slot(input.supersedes);
    if (records.has(id)) {
      const prior = visible(id);
      if (prior.revision !== input.revision || prior.content !== input.content || prior.mode !== input.mode)
        throw refuse(409, 'Preference parent already has a different successor');
      return prior;
    }
    if (input.supersedes !== null && input.supersedes !== closed) {
      const parent = visible(input.supersedes);
      if (parent.revision === input.revision) throw refuse(409, 'Invalid preference predecessor');
      parent.successor = id;
    }
    const record = { ...input, id, deleted: false, successor: null };
    records.set(id, record);
    return record;
  }
  return {
    project: (p) => visible(create({ ...p, mode: undefined }).id),
    reconcile({ revision, supersedes, pending, mode }) {
      if (pending === revision) throw refuse(422, 'Boundary must have a fresh revision');
      let parent = supersedes;
      if (pending) {
        const occupied = records.get(slot(supersedes))?.revision;
        if (occupied === pending) parent = slot(supersedes);
        else if (occupied !== undefined && occupied !== revision)
          throw refuse(409, 'Another writer owns this successor');
      }
      let closed;
      if (parent !== null) {
        const prior = records.get(parent);
        if (!prior) throw refuse(404, 'Memory not found');
        if (prior.deleted) closed = parent;
      }
      if (mode === 'restart' && !closed) throw refuse(409, 'No verified termination');
      const input = { revision, content: '[preference withdrawn]', state: 'withdrawn', supersedes: parent, mode };
      const boundary = create(input, closed);
      if (mode === 'erase') for (const r of records.values()) if (r !== boundary) r.deleted = true;
      return visible(boundary.id);
    },
    current: () => [...records.values()].filter((r) => !r.deleted && !r.successor && r.state === 'confirmed'),
    remove: (id) => (visible(id).deleted = true),
  };
}

function sequence(seed, journal) {
  // Each sequence owns one conversation, so one journal serves them all.
  const owner = { ...scope, conversation: 'c' + seed };
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = (list) => list[Math.floor(random() * list.length)];
  const store = chain();
  const open = () => new PreferenceLedger(journal, owner, { allows: () => true, canPersist: () => true });
  const values = new Map();
  const sent = [];
  const saved = new Set();
  const trace = [];
  let fault = 'none';
  const call = (work) => {
    const failure = fault;
    fault = 'none';
    if (failure === 'lost request') throw Error('timeout');
    const result = work();
    if (failure === 'lost reply') throw Error('timeout');
    return result;
  };
  const client = {
    workspaceId: scope.workspace,
    async projectPreference({ revision, content, supersedes, status = 'confirmed' }) {
      sent.push(content);
      return call(() => store.project({ revision, content, supersedes, state: status }));
    },
    reconcilePreference: async (input) => call(() => store.reconcile(input)),
  };
  let ledger = open();
  const drain = async () => {
    for (let i = 0; i < 2 && ledger.pending('room'); i++)
      await ledger.publish('room', (evidence) => values.get(evidence.head), client, 'agent');
    if (ledger.pending('room')) throw Error('Delivery pending');
  };
  // Outcomes the store may converge to. A restart is refused unless the old head is verified gone.
  let wanted = [undefined];
  let removed = false;
  return (async () => {
    const steps = 3 + Math.floor(random() * 8);
    for (let n = 1; n <= steps; n++) {
      const verb = pick(['save', 'save', 'local', 'temporary', 'withdraw', 'erase', 'restart', 'remove']);
      if (random() < 0.2) ledger = open();
      if (verb === 'remove') {
        const [head] = store.current();
        if (!head) continue;
        store.remove(head.id);
        trace.push('remote deletion');
        removed = true;
        continue;
      }
      const withdrawal = verb === 'withdraw' || verb === 'erase';
      const value = 'value ' + n;
      try {
        const [revision] = ledger.apply({
          event: 'event-' + n,
          sequence: n,
          effectiveAt: '2026-12-12T12:00:00Z',
          changes: [
            {
              field: 'room',
              expected: ledger.read('room').head,
              operation: withdrawal ? 'withdraw' : 'choose',
              persist: verb !== 'temporary' && verb !== 'local',
              ...(verb === 'temporary' ? { override: true } : {}),
              ...(verb === 'restart' ? { restart: true } : {}),
              ...(verb === 'erase' ? { erase: true } : {}),
              source: { message_id: 'm' + n, role: 'user', source_sha256: 'a'.repeat(64), start: 0, end: 1 },
            },
          ],
        });
        values.set(revision, value);
        trace.push(verb + ' ' + n);
        if (verb === 'save') wanted = [value];
        if (verb === 'restart') wanted = [...wanted, value];
        if (verb === 'local' || withdrawal) wanted = [undefined];
        if (verb === 'save' || verb === 'restart') saved.add(value);
        if (verb === 'restart') removed = false;
      } catch (error) {
        trace.push(verb + ' ' + n + ' refused: ' + error.message);
      }
      fault = pick(['none', 'none', 'lost request', 'lost reply', 'skip']);
      if (fault === 'skip') fault = 'none';
      else await drain().catch((error) => trace.push('  ' + error.message));
    }
    ledger = open();
    fault = 'none';
    let failure = 'never drained';
    for (let i = 0; i < 6 && failure; i++) failure = await drain().then(() => null, (error) => error.message);
    const story = '\n' + trace.join('\n');
    for (const content of sent)
      assert.ok(content.startsWith('[preference ') || saved.has(content), 'unsaved value sent' + story);
    // A deleted head needs fresh owner consent. Staying pending until a restart is the contract.
    if (removed) return;
    assert.equal(failure, null, 'recovery did not converge' + story);
    const current = store.current().map((r) => r.content);
    assert.ok(current.length <= 1, 'two current values' + story);
    assert.ok(wanted.includes(current[0]), 'store holds ' + current[0] + ', wanted ' + wanted + story);
  })();
}

test('owner decisions converge on the store through lost requests, lost replies and restarts', async (t) => {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  const journal = new Journal(db);
  journal.setMode('advise');
  for (let seed = 1; seed <= 400; seed++) await sequence(seed, journal);
});
