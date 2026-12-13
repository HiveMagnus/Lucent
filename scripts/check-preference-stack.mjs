// Synthetic only. Provide a dedicated, empty loopback Qdrant, never a shared store.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { PreferenceLedger } from '../dist/preferences.js';
const [ember, memory, port, restorePort] = process.argv.slice(2);
if (!ember || !memory || !port || !/^\d+$/.test(port))
  throw Error('Expected Emberfold root, HiveMem root and isolated Qdrant port');
const load = (root, f) => import(pathToFileURL(resolve(root, f)).href);
const { sha256, selectRevisionEvidence } = await load(ember, 'packages/core/dist/index.js');
const { HiveMem } = await load(memory, 'sdks/typescript/dist/index.js');
const { createHiveMemServer, InMemoryHiveMemStore, QdrantHiveMemPersistence, signToken } = await load(
  memory,
  'ts-core/dist/src/index.js',
);
const url = 'http://127.0.0.1:' + port;
const temp = mkdtempSync(join(tmpdir(), 'lucent-revisions-'));
const secret = randomBytes(32).toString('hex');
let store, server, client, db, ledger;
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
  client = new HiveMem({ token, baseUrl: 'http://127.0.0.1:' + server.address().port, maxRetries: 0 });
  db = new SqliteDatabase(join(temp, 'journal.sqlite'));
  const j = new Journal(db);
  j.setMode('observe');
  ledger = new PreferenceLedger(j, scope, host);
}
async function stop() {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise((res) => server.close(res));
  }
  await store?.flushPersistence();
  if (db?.open) db.close();
}
function submit(operation, field, content, proposal) {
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
      { field, operation, expected: ledger.read(field).head, source, proposal, persist: operation !== 'propose' },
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
  store.deleteMemory(principal, winner.id);
  await store.flushPersistence();
  const snapshot = structuredClone(store.snapshot());
  await stop();
  await new Promise((r) => setTimeout(r, 550));
  await start();
  await assert.rejects(client.getMemory(old.id));
  await assert.rejects(client.getMemory(winner.id, { includeHistory: true }));
  assert.equal((await client.getMemory(restored)).content, 'den');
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
  assert.equal(backup.getMemory(principal, restored).content, 'den');
  assert.throws(() => backup.getMemory(principal, winner.id, true));
  assert.throws(() => backup.getMemory({ ...principal, agentId: 'other' }, first, true));
  console.log(
    'PASS: scoped evidence, persistent replay after lost response, undo, as-of, racing successors, expiry, deletion, owner isolation and snapshot rehydration.',
  );
} finally {
  await stop();
  rmSync(temp, { recursive: true, force: true });
}
