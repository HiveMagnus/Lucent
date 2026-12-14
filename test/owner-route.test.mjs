import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ArdentRuntime, createArdentApi, initProfile, loadConfig } from '@hivemagnus/ardent';
import { Journal } from '../dist/journal.js';

// The optional Ardent owner route, staged the way scripts/build-continuity-adapters.mjs lays it out.
// Emberfold is not a Lucent dependency, so a small stand-in selects the cited span. The store is a
// synthetic fake. The three-project check exercises the same route against the real ones.
const emberfold = `import { createHash } from 'node:crypto';
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export function selectRevisionEvidence(request, messages) {
  const head = request.revisions.find((r) => r.revision === request.head);
  const message = messages.find((m) => m.id === head.source.message_id);
  if (!message || sha256(message.content) !== head.source.source_sha256) throw Error('EVIDENCE_UNAVAILABLE');
  const text = message.content.slice(head.source.start, head.source.end);
  return { spans: [{ ...head.source, revision: head.revision, text }] };
}
export const selectRevisionReview = selectRevisionEvidence;
`;

function stage(dir) {
  mkdirSync(join(dir, 'lucent'));
  mkdirSync(join(dir, 'emberfold'));
  for (const name of [
    'preferences',
    'topic-review',
    'journal',
    'engine',
    'stats',
    'beliefs',
    'research',
    'continuity',
    'commitment',
    'decision-intent',
  ])
    copyFileSync(join('dist', name + '.js'), join(dir, 'lucent', name + '.js'));
  writeFileSync(join(dir, 'emberfold/index.js'), emberfold);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', private: true }));
  copyFileSync('integrations/continuity/managed.mjs', join(dir, 'managed.mjs'));
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'dir');
}

// One record per revision. A fault throws an error whose text repeats the value, as a careless store might.
function store() {
  const records = new Map();
  const faults = { project: false, read: false };
  const down = (value) => Object.assign(Error('store unavailable while handling ' + value), { statusCode: 503 });
  return {
    faults,
    workspaceId: 'workspace-fixture',
    async projectPreference(input) {
      if (faults.project) throw down(input.content);
      const id = createHash('sha256').update(input.revision).digest('hex').slice(0, 32);
      records.set(id, input);
      return { id };
    },
    async readPreference(input) {
      const record = records.get(input.id);
      if (faults.read) throw down(record?.content);
      if (record?.revision !== input.revision) throw Error('Invalid or stale preference head');
      return { state: record.status ?? 'confirmed', value: record.content };
    },
    async reconcilePreference() {
      throw Object.assign(Error('refused'), { statusCode: 409, details: { detail: 'No verified termination' } });
    },
  };
}

// A disposable profile with the staged route, a capturing logger and the fake store.
async function harness(run) {
  const dir = mkdtempSync(join(tmpdir(), 'lucent-owner-route-'));
  const state = { authorized: true, logs: [], client: store(), runtime: null };
  try {
    stage(dir);
    const { managedPreferences } = await import(pathToFileURL(join(dir, 'managed.mjs')));
    const home = join(dir, 'host');
    await initProfile(home, { profile: 'lab' });
    const loaded = await loadConfig(home);
    const management = randomBytes(32).toString('hex');
    const ownerToken = randomBytes(32).toString('hex');
    const env = { [loaded.config.api.token_env]: management, LUCENT_PREFERENCE_OWNER_TOKEN: ownerToken };
    const logger = { debug() {}, info() {}, child: () => logger };
    for (const level of ['warn', 'error'])
      logger[level] = (message, fields) => state.logs.push({ level, message, ...fields });
    let api, session;
    // Start, or restart, the profile on the same journal.
    state.boot = async () => {
      state.runtime?.close();
      state.runtime = new ArdentRuntime(home, loaded.config, env);
      state.runtime.logger = logger;
      session = state.runtime.store.session('alice', 'direct', 'subject');
      const binding = {
        profile: 'lab',
        session: session.id,
        owner: 'alice',
        agent: 'agent-fixture',
        workspace: state.client.workspaceId,
        task: 'music',
        field: 'room',
        definition: 'Listening room',
      };
      await state.runtime.usePlugins([managedPreferences(binding, state.client, () => state.authorized)], env);
      api = createArdentApi(state.runtime, loaded, env);
    };
    await state.boot();
    state.setMode = (mode) => new Journal(state.runtime.store.db).setMode(mode);
    state.event = (prompt, who = 'alice') => {
      const store = state.runtime.store;
      const task = store.accept({
        caller: who,
        context: 'direct',
        sessionId: who === 'alice' ? session.id : store.session(who, 'direct', 'subject').id,
        prompt: 'decision ' + prompt,
        backend: 'llamacpp',
        deadlineMs: Date.now() + 60000,
      });
      store.finishWithAssistant(task.id, 'completed', 'recorded fixture');
      return task.id;
    };
    state.call = async (body) => {
      const response = await api.request('/api/v1/plugins/lucent-preferences/owner', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + management,
          'X-Preference-Owner': ownerToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return { http: response.status, ...(await response.json()) };
    };
    state.apply = (taskId, expected) => state.call({ action: 'apply', taskId, expected });
    // Reasons, stages and fixed ledger wording only: no chosen value, prompt, credential or store text.
    state.clean = (...values) => {
      const text = JSON.stringify(state.logs);
      for (const secret of [...values, 'decision ', management, ownerToken, 'handling'])
        assert.ok(!text.includes(secret), secret);
    };
    await run(state);
  } finally {
    state.runtime?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the owner route names each refusal and logs it without the value', () =>
  harness(async (h) => {
    const { logs, client, event, call, apply } = h;
    // Each refusal has its status, its reason, and exactly one log line carrying the same reason.
    async function refused(promise, status, reason, logged = {}) {
      const before = logs.length;
      const result = await promise;
      assert.deepEqual([result.http, result.reason], [status, reason]);
      assert.equal(logs.length, before + 1);
      const line = logs.at(-1);
      assert.equal(line.message, 'Owner preference request refused');
      assert.deepEqual(
        { plugin: line.plugin, field: line.field, reason: line.reason, http_status: line.http_status },
        { plugin: 'lucent-preferences', field: 'room', reason, http_status: status },
      );
      for (const [key, value] of Object.entries(logged)) assert.equal(line[key], value, key);
      if (status === 403) assert.deepEqual(Object.keys(result).sort(), ['error', 'http', 'reason']);
      else assert.equal(result.verified, false);
      assert.ok(!('value' in result));
      return result;
    }

      const first = event('save room = den');
      await refused(apply(first, null), 403, 'mode', { stage: 'access', level: 'warn' });
      h.setMode('advise');
      h.authorized = false;
      await refused(apply(first, null), 403, 'authorization');
      h.authorized = true;

      await refused(apply(randomUUID(), null), 422, 'source_unavailable', { detail: 'Source unavailable' });
      await refused(apply(event('save room = balcony', 'bob'), null), 422, 'source_unavailable');
      for (const prompt of ['prefer room = den', 'save hall = den', 'withdraw room = den', 'save room'])
        await refused(apply(event(prompt), null), 422, 'source_invalid', { stage: 'source' });

      const early = await refused(apply(event('restart room = attic'), null), 409, 'change_refused', {
        stage: 'record',
        detail: 'Restart needs an authorized new choice and a predecessor',
      });
      assert.deepEqual([early.head, early.pending], [null, false]);

      const saved = await apply(first, null);
      assert.deepEqual([saved.http, saved.value], [200, 'den']);
      const replay = await refused(apply(first, null), 409, 'stale_head', { stage: 'record' });
      assert.equal(replay.head, saved.head);

      client.faults.read = true;
      await refused(call({ action: 'read' }), 409, 'projection_unverified', { stage: 'verify', upstream_status: 503 });
      client.faults.read = false;

      client.faults.project = true;
      const lost = await refused(apply(event('save room = kitchen'), saved.head), 409, 'delivery_pending', {
        stage: 'deliver',
        upstream_status: 503,
        cause: 'Error',
      });
      assert.equal(lost.pending, true);
      await refused(call({ action: 'read' }), 409, 'delivery_pending', { stage: 'read' });
      await refused(apply(event('temporary room = patio'), lost.head), 409, 'change_refused', {
        detail: 'Invalid temporary override',
      });
      client.faults.project = false;
      const delivered = await call({ action: 'retry' });
      assert.deepEqual([delivered.http, delivered.value, delivered.head], [200, 'kitchen', lost.head]);

      const restart = await refused(apply(event('restart room = attic'), delivered.head), 409, 'restart_refused', {
        stage: 'deliver',
        upstream_status: 409,
      });
      assert.deepEqual([restart.head, restart.pending], [delivered.head, false]);
      assert.equal((await call({ action: 'read' })).value, 'kitchen');

      h.authorized = false;
      await refused(call({ action: 'read' }), 403, 'authorization');
      h.authorized = true;

      h.clean('den', 'balcony', 'kitchen', 'patio', 'attic');
      assert.ok(logs.every((line) => line.level === 'warn'));
  }));

test('a failed startup recovery and an unexpected failure are both logged', () =>
  harness(async (h) => {
    const { logs, client } = h;
    h.setMode('advise');
    client.faults.project = true;
    const lost = await h.apply(h.event('save room = den'), null);
    assert.deepEqual([lost.http, lost.reason, lost.pending], [409, 'delivery_pending', true]);
    logs.length = 0;
    // Startup retries the journaled delivery. The store is still down, the profile still starts.
    await h.boot();
    assert.deepEqual(
      logs.map((l) => [l.level, l.message, l.reason, l.stage, l.upstream_status]),
      [['warn', 'Owner preference recovery deferred at startup', 'delivery_pending', 'deliver', 503]],
    );
    client.faults.project = false;
    assert.deepEqual([(await h.call({ action: 'retry' })).value, logs.length], ['den', 1]);
    // A malformed store answer is not one of the named refusals. It must fail closed and be visible.
    client.readPreference = async () => undefined;
    const body = await h.call({ action: 'read' });
    assert.deepEqual(
      { http: body.http, error: body.error, reason: body.reason, verified: body.verified, pending: body.pending },
      { http: 409, error: 'unverified', reason: 'unverified', verified: false, pending: false },
    );
    assert.equal(body.head, lost.head);
    assert.deepEqual(
      { level: logs[1].level, reason: logs[1].reason, stage: logs[1].stage, cause: logs[1].cause },
      { level: 'error', reason: 'unverified', stage: 'verify', cause: 'TypeError' },
    );
    assert.equal(logs.length, 2);
    h.clean('den');
  }));
