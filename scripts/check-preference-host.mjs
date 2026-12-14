import { justThisOnce } from './just-this-once.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ArdentRuntime, createArdentApi, initProfile, loadConfig } from '@hivemagnus/ardent';
import { Journal } from '../dist/journal.js';
export async function checkHost(dir, client, agent, adapter) {
  const { managedPreferences } = await import(pathToFileURL(join(adapter, 'managed.mjs')));
  const profile = 'lab';
  const home = join(dir, 'host');
  await initProfile(home, { profile });
  const loaded = await loadConfig(home);
  const mgmt = randomBytes(32).toString('hex'),
    secret = randomBytes(32).toString('hex');
  const env = { [loaded.config.api.token_env]: mgmt, LUCENT_PREFERENCE_OWNER_TOKEN: secret };
  let enabled = true,
    offline = false,
    verification = null,
    runtime,
    session,
    api,
    journal;
  const saves = [];
  const transport = {
    workspaceId: client.workspaceId,
    async projectPreference(input) {
      if (offline === 'before') throw Error('delivery interrupted before dispatch');
      const receipt = await client.projectPreference(input);
      saves.push(receipt.id);
      if (offline) throw Error('response lost');
      return receipt;
    },
    async readPreference(input) {
      const result = await client.readPreference(input);
      if (verification === 'revoke') enabled = false;
      if (verification === 'mismatch') return { ...result, value: 'wrong room' };
      return result;
    },
    reconcilePreference: (input) => client.reconcilePreference(input),
  };
  async function boot(plugin = true, task = 'music') {
    runtime = new ArdentRuntime(home, loaded.config, env);
    journal = new Journal(runtime.store.db);
    session = runtime.store.session('alice', 'direct', 'subject');
    const binding = {
      profile,
      session: session.id,
      owner: 'alice',
      agent,
      workspace: client.workspaceId,
      task,
      field: 'room',
      definition: 'Listening room',
    };
    await runtime.usePlugins(plugin ? [managedPreferences(binding, transport, () => enabled)] : [], env);
    api = createArdentApi(runtime, loaded, env);
  }
  function event(prompt, who = 'alice', sid = session.id) {
    const task = runtime.store.accept({
      caller: who,
      context: 'direct',
      sessionId: sid,
      prompt: 'decision ' + prompt,
      backend: 'llamacpp',
      deadlineMs: Date.now() + 60000,
    });
    runtime.store.finishWithAssistant(task.id, 'completed', 'recorded fixture');
    return task.id;
  }
  async function call(body, status = 200, auth = mgmt, owner = secret) {
    const r = await api.request('/api/v1/plugins/lucent-preferences/owner', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + auth, 'X-Preference-Owner': owner, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    assert.equal(r.status, status, text.slice(0, 180));
    return [200, 403, 409, 422].includes(status) && text.startsWith('{') ? JSON.parse(text) : undefined;
  }
  const read = { action: 'read' };
  const apply = (taskId, expected, status = 200) => call({ action: 'apply', taskId, expected }, status);
  // A refusal names its reason. The same word is all a caller needs to choose the next step.
  const reason = async (result, expected) => assert.equal((await result).reason, expected);
  await boot();
  try {
    await call(read, 401, 'wrong');
    await call(read, 403, mgmt, 'wrong');
    const first = event('save room =   den  ');
    for (const mode of ['off', 'observe']) {
      journal.setMode(mode);
      await reason(apply(first, null, 403), 'mode');
      assert.equal(saves.length, 0);
    }
    journal.setMode('advise');
    const other = runtime.store.session('bob', 'direct', 'subject');
    await reason(apply(event('save room = balcony', 'bob', other.id), null, 422), 'source_unavailable');
    await reason(apply(event('save hall = den'), null, 422), 'source_invalid');
    await call({ ...read, owner: 'bob' }, 400);
    const a = await apply(first, null);
    assert.equal(a.value, 'den');
    assert.equal(a.reference, first);
    assert.equal((await client.getMemory(saves[0])).content, 'den');
    await reason(apply(first, null, 409), 'stale_head');
    const override = await apply(event('temporary room = patio'), a.head);
    assert.equal(override.value, 'patio');
    assert.equal((await client.getMemory(saves[0])).content, 'den');
    const saved = { action: 'saved' };
    assert.equal((await call(saved)).value, 'den');
    await call(saved, 403, mgmt, 'wrong');
    verification = 'mismatch';
    const mismatch = await call(saved, 409);
    assert.equal(mismatch.reason, 'projection_unverified');
    assert.ok(!('value' in mismatch));
    verification = 'revoke';
    const revoked = await call(saved, 403);
    assert.equal(revoked.reason, 'authorization');
    assert.ok(!('value' in revoked));
    enabled = true;
    verification = null;
    const local = await apply(event('local room = studio'), override.head);
    assert.equal(local.value, 'studio');
    assert.equal((await call(saved)).value, null);
    await assert.rejects(client.getMemory(saves[0]));
    offline = true;
    await reason(apply(event('save room = kitchen'), local.head, 409), 'delivery_pending');
    const blocked = await call(read, 409);
    const pending = await call(saved, 409);
    assert.equal(pending.reason, 'delivery_pending');
    assert.ok(!('value' in pending));
    assert.equal(blocked.reason, 'delivery_pending');
    assert.ok(blocked.pending && blocked.head && !('value' in blocked));
    await reason(apply(event('temporary room = attic'), blocked.head, 409), 'change_refused');
    runtime.close();
    await boot(false);
    await call(read, 404);
    offline = false;
    runtime.close();
    await boot();
    const b = await call(read);
    assert.equal(b.value, 'kitchen');
    assert.equal(saves[1], saves[2]);
    enabled = false;
    await reason(call(read, 403), 'authorization');
    enabled = true;
    const refused = await apply(event('restart room = attic'), b.head, 409);
    assert.equal(refused.reason, 'restart_refused');
    assert.equal(refused.pending, false);
    assert.equal(refused.head, b.head);
    assert.equal((await call(read)).value, 'kitchen');
    assert.equal((await call({ action: 'retry' })).value, 'kitchen');
    const w = await apply(event('withdraw room'), b.head);
    assert.equal(w.value, null);
    await assert.rejects(client.getMemory(saves[1]));
    const c = await apply(event('save room = library'), w.head);
    assert.equal(c.value, 'library');
    const erased = await apply(event('erase room'), c.head);
    assert.equal(erased.value, null);
    for (const id of saves) await assert.rejects(client.getMemory(id, { includeHistory: true }));
    runtime.close();
    await boot();
    assert.equal((await call(read)).status, 'withdrawn');
    assert.equal((await call(saved)).value, null);
    runtime.close();
    await boot(true, 'jazz');
    assert.equal((await call(read)).status, 'unset');
    await justThisOnce({
      store: () => runtime.store,
      restart: async () => { runtime.close(); await boot(true, 'jazz'); },
      checkIsolation: async () => {
        runtime.close();
        await boot(true, 'classical');
        assert.equal((await call(saved)).value, null);
        runtime.close();
        await boot(true, 'jazz');
        assert.equal((await call(saved)).value, 'den');
      },
      interrupt: (flag) => { offline = flag ? 'before' : false; },
      call, apply, event, client, saves,
    });
    console.log(
      'PASS: authenticated Ardent profile, owner sources, correction, disabled modes, rollback, restart and erasure',
    );
  } finally {
    runtime.close();
  }
}
