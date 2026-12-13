import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
if (!process.argv[2]) throw Error('Expected a local HiveMem build entry point');
const { InMemoryHiveMemStore, createHiveMemServer, signToken } = await import(
  pathToFileURL(resolve(process.argv[2])).href
);
import { prepare, revise } from './temporal.mjs';
const t = {
  id: 'f'.repeat(32),
  fields: ['room', 'genre'],
  turns: [
    'USER: Play jazz in the den.',
    'SYSTEM: Shall I start?',
    'USER: Move it to the kitchen.',
    'SYSTEM: Anything else?',
    'USER: Undo that switch.',
  ],
  options: [
    ['den', 'jazz'],
    ['den', 'rock'],
    ['kitchen', 'jazz'],
    ['kitchen', 'rock'],
  ],
};
const state = await prepare(t);
const { log, pick } = revise(t, state.log, 'UNDO');
assert.equal(pick, 'A');
assert.equal(log.length, 4);
const secret = randomBytes(32).toString('hex');
const server = createHiveMemServer({ jwtSecret: secret, store: new InMemoryHiveMemStore() });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port + '/v1/memories';
async function request(actor, endpoint, body, revision) {
  const token = signToken(secret, {
    sub: actor,
    scope: 'memories:read memories:write',
    exp: Math.floor(Date.now() / 1000) + 180,
  });
  const r = await fetch(url + endpoint, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      ...(body ? { 'idempotency-key': 'lab-' + revision } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json(), replay: r.headers.get('idempotent-replayed') };
}
try {
  const ids = new Map();
  for (const e of log) {
    const body = {
      type: 'episodic',
      scope: 'private',
      content: 'Synthetic request ' + e.field + ' ' + e.value,
      metadata: { source_revision: e.revision, field: e.field },
      ...(e.parent ? { supersedes: ids.get(e.parent) } : {}),
    };
    const a = await request('lab', '', body, e.revision);
    assert.equal(a.status, 201);
    ids.set(e.revision, a.data.id);
    const b = await request('lab', '', body, e.revision);
    assert.equal(a.data.id, b.data.id);
    assert.equal(b.replay, 'true');
  }
  assert.equal(new Set(ids.values()).size, 4);
  for (const [i, e] of log.entries()) {
    const path = '/' + ids.get(e.revision);
    const live = await request('lab', path);
    assert.equal(live.status, e.field === 'genre' || i === 3 ? 200 : 404);
    const prior = await request('lab', path + '?include_history=true');
    assert.equal(prior.status, 200);
    assert.equal(prior.data.supersedes, ids.get(e.parent) ?? null);
    assert.equal((await request('other', path + '?include_history=true')).status, 404);
  }
  console.log(
    'PASS: four distinct revisions, four idempotent replays, two live heads, two hidden prior versions, four scoped reads and four cross-owner denials.',
  );
} finally {
  server.closeAllConnections();
  server.close();
}
