import { checkHost } from './check-preference-host.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
let labToken;
// Synthetic only. Provide a dedicated, empty loopback Qdrant, never a shared store.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { DecisionTracker } from '../dist/continuity.js';
import { PreferenceLedger } from '../dist/preferences.js';
const [ember, memory, port, restorePort] = process.argv.slice(2);
if (!ember || !memory || !port || !/^\d+$/.test(port))
  throw Error('Expected Emberfold root, HiveMem root and isolated Qdrant port');
const load = (root, f) => import(pathToFileURL(resolve(root, f)).href);
const { sha256, selectRevisionEvidence, selectRevisionReview } = await load(ember, 'packages/core/dist/index.js');
const { HiveMem } = await load(memory, 'sdks/typescript/dist/index.js');
const { createHiveMemServer, InMemoryHiveMemStore, QdrantHiveMemPersistence, signToken } = await load(
  memory,
  'ts-core/dist/src/index.js',
);
const url = 'http://127.0.0.1:' + port;
const temp = mkdtempSync(join(tmpdir(), 'lucent-revisions-'));
const secret = randomBytes(32).toString('hex');
let store, server, client, db, ledger, tracker;
const scope = { workspace: 'default', profile: 'lab', user: 'sample', conversation: 'example', task: 'music' };
const history = [];
const owner = 'lab';
const host = {
  allows: (_, f, r) =>
    history.some((m) => m.id === r.message_id && m.role === r.role && sha256(m.content) === r.source_sha256),
  canPersist: () => true,
};
async function start() {
  const p = new QdrantHiveMemPersistence({ url, journalPath: join(temp, 'recovery.json') });
  store = new InMemoryHiveMemStore({ persistence: p, snapshot: await p.load() });
  server = createHiveMemServer({ jwtSecret: secret, store });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const token = signToken(secret, {
    sub: owner,
    scope: 'memories:read memories:write',
    exp: Math.floor(Date.now() / 1000) + 600,
  });
  labToken = token;
  client = new HiveMem({ token, baseUrl: 'http://127.0.0.1:' + server.address().port, maxRetries: 0 });
  db = new SqliteDatabase(join(temp, 'journal.sqlite'));
  const j = new Journal(db);
  j.setMode('observe');
  ledger = new PreferenceLedger(j, scope, host);
  const { user, ...context } = scope;
  tracker = new DecisionTracker(
    j,
    context,
    [
      { field: 'room', owner: user, definition: 'Room for music' },
      { field: 'genre', owner: user, definition: 'Music genre' },
    ],
    { ...host, resolve: value, review: (q) => selectRevisionReview(q, history) },
  );
}
async function stop() {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise((res) => server.close(res));
  }
  await store?.flushPersistence();
  if (db?.open) db.close();
}
function submit(operation, field, content, proposal, options = {}) {
  const sequence = history.length + 1;
  const role = operation === 'propose' ? 'assistant' : 'user',
    id = 'm' + sequence;
  history.push({ id, role, content });
  const source = { role, message_id: id, start: 0, end: content.length, source_sha256: sha256(content) };
  return ledger.apply({
    event: id,
    sequence,
    effectiveAt: new Date().toISOString(),
    changes: [
      {
        field,
        operation,
        expected: ledger.read(field).head,
        source,
        proposal,
        persist: operation !== 'propose',
        ...options,
      },
    ],
  })[0];
}
const value = (input) => selectRevisionEvidence({ ...input, max_tokens: 2048 }, history).spans[0].text;
const publish = (name) => ledger.publish(name, value, client, owner);
try {
  const p = new QdrantHiveMemPersistence({ url });
  assert.deepEqual(await p.collectionNames(), [], 'An empty isolated database is required');
  await start();
  submit('choose', 'room', 'den');
  const first = await publish('room');
  submit('choose', 'genre', 'jazz');
  const other = await publish('genre');
  const priorTime = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 10));
  const offer = submit('propose', 'room', 'kitchen');
  submit('accept', 'room', 'yes', offer);
  let saved;
  await assert.rejects(
    ledger.publish(
      'room',
      value,
      {
        workspaceId: 'default',
        projectPreference: async (input) => {
          saved = await client.projectPreference(input);
          throw Error('lost response');
        },
      },
      owner,
    ),
    /lost response/,
  );
  await stop();
  await start();
  assert.equal(await publish('room'), saved.id);
  assert.equal((await client.getMemory(saved.id)).content, 'kitchen');
  const undo = submit('undo', 'room', 'undo');
  assert.equal(ledger.read('room').confirmed, undo);
  const restored = await publish('room');
  await assert.rejects(client.getMemory(saved.id));
  assert.equal((await client.getMemory(restored)).content, 'den');
  assert.equal((await client.getMemory(other)).content, 'jazz');
  assert.equal((await client.getMemory(first, { includeHistory: true })).superseded_by, saved.id);
  await assert.rejects(client.getMemory(first));
  const at = await client.searchMemories('den', { as_of: priorTime });
  assert.ok(JSON.stringify(at).includes(first));
  const change = (operation, content, extra = {}) => {
    const sequence = history.length + 1,
      id = 'm' + sequence;
    history.push({ id, role: 'user', content });
    return tracker.record({ id: scope.user, role: 'user' }, scope.user, {
      event: id,
      sequence,
      effectiveAt: new Date().toISOString(),
      changes: [
        {
          field: 'room',
          operation,
          expected: tracker.read(scope.user, 'room').head,
          persist: true,
          source: { message_id: id, role: 'user', source_sha256: sha256(content), start: 0, end: content.length },
          ...extra,
        },
      ],
    })[0];
  };
  const remote = () => ({ client, agent: owner });
  const audit = (id) => tracker.audit(scope.user, 'room', { id, revision: undo, observed: 'kitchen' }, 2048, remote());
  assert.equal((await audit('one')).review, null);
  await stop();
  await start();
  const diagnosis = await audit('two');
  assert.equal(diagnosis.projection, 'consistent');
  assert.equal(diagnosis.view.value, null);
  assert.deepEqual(
    diagnosis.review.spans.map((s) => s.text),
    ['den', 'kitchen', 'yes', 'undo'],
  );
  assert.equal(tracker.read(scope.user, 'genre').value, 'jazz');
  const proposalRevision = diagnosis.review.previous;
  change('restore', 'Please reinstate the previous room', { restore: proposalRevision });
  assert.equal(tracker.read(scope.user, 'room').value, 'kitchen');
  const republish = () => tracker.publish(scope.user, 'room', client, owner);
  const corrected = await republish();
  assert.equal((await client.getMemory(corrected)).content, 'kitchen');
  for (const [op, status] of [
    ['tentative', 'tentative'],
    ['dispute', 'disputed'],
    ['withdraw', 'withdrawn'],
  ]) {
    const revision = change(op, 'private unresolved text');
    const ref = ledger.pending('room');
    const id = await republish();
    assert.deepEqual(await client.readPreference({ owner, id, revision, lineage: ref.lineage }), {
      state: status,
      value: null,
    });
    assert.equal((await client.getMemory(id)).content, '[preference ' + status + ']');
    await assert.rejects(client.getMemory(corrected));
  }
  await stop();
  await start();
  assert.equal(tracker.read(scope.user, 'room').status, 'withdrawn');
  assert.throws(() => change('restore', 'recover', { restore: undo }), /historical/);
  assert.equal(tracker.read(scope.user, 'genre').value, 'jazz');
  console.log(
    'PASS: drift persisted across restart, verified two heads with Emberfold, matched HiveMem, required owner correction, withheld unresolved values and blocked resurrection.',
  );
  const base = { owner, lineage: sha256('race'), content: 'one', supersedes: null, revision: sha256('original') };
  const root = await client.projectPreference(base);
  const race = await Promise.allSettled(
    ['red', 'blue'].map((content) =>
      client.projectPreference({ ...base, revision: sha256(content), content, supersedes: root.id }),
    ),
  );
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
  const winner = race.find((x) => x.status === 'fulfilled').value;
  const old = await client.projectPreference({
    ...base,
    revision: sha256('expiry'),
    lineage: sha256('expiry-line'),
    expiresAt: new Date(Date.now() + 500).toISOString(),
  });
  const principal = { agentId: owner, scopes: ['memories:read', 'memories:write'], rawClaims: {} };
  if (process.env.LUCENT_ADAPTER) await checkHost(temp, client, owner, process.env.LUCENT_ADAPTER);
  const python = spawn(process.env.PYTHON || 'python3', ['scripts/check-python-preferences.py'], {
    env: { PATH: process.env.PATH, PYTHONPATH: resolve(memory, 'sdks/python/src') },
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  const finished = once(python, 'exit');
  python.stdin.end(JSON.stringify({ owner, token: labToken, base_url: 'http://127.0.0.1:' + server.address().port }));
  assert.equal((await finished)[0], 0);
  console.log('PASS: Python sync and async SDK against the same durable server');
  submit('choose', 'alternate', 'one');
  await publish('alternate');
  submit('choose', 'alternate', 'two', undefined, { override: true, persist: false });
  assert.equal(await publish('alternate'), null);
  assert.equal(ledger.projection('alternate'), null);
  submit('choose', 'alternate', 'new', undefined, { restart: true });
  await assert.rejects(publish('alternate'));
  assert.throws(() => selectRevisionEvidence({ ...ledger.read('genre').evidence, max_tokens: 1 }, history), /BUDGET/);
  assert.throws(
    () => selectRevisionEvidence({ ...ledger.read('genre').evidence, max_tokens: 4096 }, []),
    /UNAVAILABLE/,
  );
  assert.throws(
    () =>
      selectRevisionEvidence(
        { ...ledger.read('genre').evidence, max_tokens: 4096 },
        history.map((m) => ({ ...m, content: 'modified' })),
      ),
    /UNAVAILABLE/,
  );
  const admin = { ...principal, scopes: ['admin:all'] };
  submit('choose', 'local', 'original');
  const initial = await publish('local');
  submit('choose', 'local', 'never transmit', undefined, { persist: false });
  const suppressed = await publish('local');
  assert.ok(suppressed);
  await assert.rejects(client.getMemory(initial));
  assert.equal((await client.getMemory(suppressed)).metadata.preference_state_v1, 'withdrawn');
  assert.equal(ledger.projection('local'), null);
  assert.ok(!JSON.stringify(store.snapshot()).includes('never transmit'));
  const send = (field, custom) => ledger.publish(field, value, { workspaceId: 'default', ...custom }, owner);
  for (const field of ['beforecommit', 'aftercommit']) {
    submit('choose', field, 'blocked');
    let delayed;
    await assert.rejects(
      send(field, {
        projectPreference: async (input) => {
          delayed = input;
          if (field === 'aftercommit') await client.projectPreference(input);
          throw Error('offline');
        },
      }),
      /offline/,
    );
    await stop();
    await start();
    submit('withdraw', field, 'withdrawn here');
    let marker;
    await assert.rejects(
      send(field, {
        reconcilePreference: async (input) => {
          marker = await client.reconcilePreference(input);
          throw Error('lost suppression');
        },
      }),
      /lost suppression/,
    );
    await stop();
    await start();
    assert.equal(await publish(field), marker.id);
    assert.equal(await publish(field), null);
    await assert.rejects(client.projectPreference(delayed));
    assert.equal((await client.getMemory(marker.id)).metadata.preference_state_v1, 'withdrawn');
  }
  for (const field of ['deleted', 'expired', 'purged']) {
    submit('choose', field, 'previous');
    const id = await send(field, {
      projectPreference: (input) =>
        client.projectPreference({
          ...input,
          ...(field === 'expired' ? { expiresAt: new Date(Date.now() + 600).toISOString() } : {}),
        }),
    });
    if (field === 'expired') await new Promise((resolve) => setTimeout(resolve, 750));
    else store.deleteMemory(principal, id);
    if (field === 'purged') store.purgeMemories(admin, { workspace_id: 'default', dry_run: false });
    await stop();
    await start();
    await assert.rejects(client.getMemory(id, { includeHistory: true }));
    submit('choose', field, 'new consent', undefined, { restart: true });
    const fresh = await publish(field);
    assert.equal((await client.getMemory(fresh)).content, 'new consent');
    await assert.rejects(client.getMemory(id, { includeHistory: true }));
    assert.equal(await publish(field), null);
  }
  console.log('PASS: stale suppression, interrupted saves, withdrawal retries, deletion, expiry and purge recovery');
  store.deleteMemory(principal, winner.id);
  await store.flushPersistence();
  const snapshot = structuredClone(store.snapshot());
  await stop();
  await new Promise((r) => setTimeout(r, 550));
  await start();
  await assert.rejects(client.getMemory(old.id));
  await assert.rejects(client.getMemory(winner.id, { includeHistory: true }));
  await assert.rejects(client.getMemory(restored));
  let backup = new InMemoryHiveMemStore({ snapshot });
  if (restorePort) {
    assert.match(restorePort, /^\d+$/);
    const restoreUrl = 'http://127.0.0.1:' + restorePort;
    const restore = new QdrantHiveMemPersistence({ url: restoreUrl });
    assert.deepEqual(await restore.collectionNames(), []);
    await restore.save(snapshot);
    backup = new InMemoryHiveMemStore({ snapshot: await new QdrantHiveMemPersistence({ url: restoreUrl }).load() });
    assert.equal(backup.getMemory(principal, first, true).superseded_by, saved.id);
    console.log('PASS: persisted snapshot restored into a second empty Qdrant.');
  }
  assert.equal(backup.getMemory(principal, restored, true).content, 'den');
  assert.throws(() => backup.getMemory(principal, restored));
  assert.throws(() => backup.getMemory(principal, winner.id, true));
  assert.throws(() => backup.getMemory({ ...principal, agentId: 'other' }, first, true));
  console.log(
    'PASS: scoped evidence, persistent replay after lost response, undo, as-of, racing successors, expiry, deletion, owner isolation and snapshot rehydration.',
  );
} finally {
  await stop();
  rmSync(temp, { recursive: true, force: true });
}
