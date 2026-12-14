import { musicReply } from './music-owner-view.mjs';
// Scripted, synthetic owner actions in the disposable Ardent harness.
// The management conversation remains private. Playback conversations have
// distinct session IDs and never read its transcript or raw memory history.
import assert from 'node:assert/strict';

export async function justThisOnce({ store, restart, checkIsolation, interrupt, call, apply, event, client, saves }) {
  const owner = 'alice';
  const fresh = () => store().resetSession(owner, 'direct', 'jazz-demo').id;
  let session = fresh();
  let temporary;
  // The demo clock represents the owner's local calendar. An override
  // expires at the first change of conversation or calendar day.
  let day = 1;
  const saved = (status = 200) => call({ action: 'saved' }, status);
  const before = await saved();
  assert.equal(before.value, null);
  let head = before.head;
  async function change(command, status = 200) {
    const result = await apply(event(command), head, status);
    head = result.head;
    return result;
  }
  function next() {
    const old = session;
    session = fresh();
    assert.notEqual(session, old);
    assert.equal(store().sessionMessages(session, owner).length, 0);
  }
  // Only public fixture strings appear in the demo. Assert the response that
  // Ardent actually stored in the owner's new conversation.
  function show(step, request, reply, expected, room) {
    const task = store().accept({
      caller: owner, context: 'direct', sessionId: session, prompt: request,
      backend: 'llamacpp', deadlineMs: Date.now() + 60000,
    });
    store().finishWithAssistant(task.id, 'completed', reply);
    const messages = store().sessionMessages(session, owner);
    assert.equal(messages.at(-2).content, request);
    assert.equal(messages.at(-1).role, 'assistant');
    assert.equal(messages.at(-1).content, expected);
    assert.equal(messages.at(-1).task_id, task.id);
    if (process.env.LUCENT_ONCE_DEMO === '1') {
      console.log('DEMO ' + JSON.stringify({ step, request, reply: messages.at(-1).content, room }));
    }
  }
  async function playback(conversation) {
    const persistent = await saved();
    const local = temporary?.session === conversation && temporary.day === day && temporary.head === persistent.head;
    const selection = local ? await call({ action: 'read' }) : persistent;
    return { persistent, selection };
  }
  async function play(step, expected, expectedRoom) {
    const { persistent, selection } = await playback(session);
    assert.equal(persistent.value, expectedRoom);
    const answer = musicReply('play', selection);
    show(step, 'Play some jazz.', answer, expected, persistent.value);
  }
  const first = await change('save room = den');
  const stored = saves.at(-1);
  assert.equal((await client.getMemory(stored)).content, 'den');
  assert.equal(first.value, 'den');
  show('Save a choice', 'Remember that I like jazz in the den.',
    musicReply('save', await saved()),
    'Saved. I’ll use the den for jazz.', first.value);

  await checkIsolation();
  const override = await change('temporary room = patio');
  temporary = { session, day, head: override.head };
  const baseline = await saved();
  assert.equal(baseline.value, 'den');
  assert.equal((await client.getMemory(stored)).content, 'den');
  show('Just this once', 'Use the patio just tonight.',
    musicReply('temporary', override, baseline),
    'The patio for this conversation. The den is still saved.', baseline.value);
  await play('Same conversation', 'Jazz on the patio.', 'den');
  const tonight = session;
  next();
  await play('Fresh conversation', 'Jazz in the den.', 'den');

  day++;
  assert.equal((await playback(tonight)).selection.value, 'den');

  const withdrawn = await change('withdraw room');
  assert.equal(withdrawn.status, 'withdrawn');
  assert.equal((await saved()).value, null);
  await assert.rejects(client.getMemory(stored));
  show('Withdraw', 'Stop remembering my room for jazz.',
    musicReply('withdraw', withdrawn),
    'Room preference withdrawn. I’ll ask next time.', null);
  await restart();
  next();
  await play('After restart', 'Where would you like to hear jazz?', null);
  next();
  await play('Another fresh conversation', 'Where would you like to hear jazz?', null);

  const count = saves.length;
  interrupt(true);
  const pending = await change('save room = den', 409);
  assert.equal(pending.reason, 'delivery_pending');
  assert.equal(pending.pending, true);
  const unavailable = await saved(409);
  assert.ok(!('value' in unavailable));
  assert.equal(saves.length, count);
  show('Opt in again · interrupted', 'Please save the den for jazz again.',
    musicReply('save', pending),
    'Not saved yet. The connection was interrupted. I’ll wait for confirmation.', 'pending');
  next();
  const uncertain = await saved(409);
  assert.equal(uncertain.reason, 'delivery_pending');
  show('While delivery is pending', 'Play some jazz.',
    musicReply('play', uncertain),
    'Where would you like to hear jazz?', 'pending');
  interrupt(false);
  const delivered = await call({ action: 'retry' });
  assert.equal(saves.length, count + 1);
  assert.equal(delivered.value, 'den');
  assert.equal((await client.getMemory(saves.at(-1))).content, 'den');
  show('Retry confirmed', 'Try saving it again.',
    musicReply('save', await saved()),
    'Saved. I’ll use the den for jazz.', delivered.value);
  await restart();
  next();
  await play('Restart after opting in', 'Jazz in the den.', 'den');
  await change('erase room');
  assert.equal((await saved()).value, null);
  console.log('PASS: fresh Ardent conversations, temporary room, withdrawal, restart, pending delivery and explicit reconsent');
}
