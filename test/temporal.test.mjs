import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare, revise, append } from '../scripts/temporal.mjs';
import { order, prompt } from '../scripts/temporal-prompts.mjs';
import { run } from '../scripts/temporal-worker.mjs';
import { model } from '../scripts/budget.mjs';
import { digest } from '../dist/research.js';
const t = {
  id: 'f'.repeat(32),
  fields: ['room', 'genre'],
  turns: [
    'USER: Play jazz in the den.',
    'SYSTEM: Try rock?',
    'USER: Change rooms to the kitchen.',
    'SYSTEM: Would you like rock?',
    'USER: No thanks.',
  ],
  options: [
    ['den', 'jazz'],
    ['den', 'rock'],
    ['kitchen', 'jazz'],
    ['kitchen', 'rock'],
  ],
};
test('Emberfold user evidence leads to independent revisions with a reversible head', async () => {
  const { log, update } = await prepare(t);
  assert.deepEqual(update.fields, { room: ['den', 'kitchen'], genre: ['jazz'] });
  assert.deepEqual(
    log.map((e) => e.source),
    ['m0', 'm0', 'm2'],
  );
  assert.equal(revise(t, log, 'KEEP').pick, 'C');
  assert.equal(revise(t, log, 'ASK').log, log);
  const undo = revise(t, log, 'UNDO');
  assert.equal(undo.pick, 'A');
  assert.equal(undo.log.at(-1).parent, log.at(-1).revision);
  assert.equal(undo.log.filter((e) => e.field === 'genre').length, 1);
  assert.equal(log.length, 3);
  assert.throws(() => append(log, 'room', 'den', 'm4', 'SET', log[0].revision), /Stale/);
});
test('assistant proposals remain separate until a user accepts, positional choices respect order', async () => {
  const { log } = await prepare(t);
  assert.equal(revise(t, log, 'ACCEPT').pick, 'D');
  const pair = { ...t, turns: [...t.turns.slice(0, -2), 'SYSTEM: Kitchen or den?', 'USER: The second.'] };
  assert.equal(revise(pair, log, 'FIRST').pick, 'C');
  assert.equal(revise(pair, log, 'SECOND').pick, 'A');
  assert.equal(revise(pair, log, 'ACCEPT').pick, '');
  assert.equal(revise(t, log, 'SECOND').pick, '');
  assert.equal(revise(t, log, 'accept or ask').pick, '');
  assert.equal(revise({ ...t, turns: [...t.turns.slice(0, -1), 'USER: Switch to rock.'] }, log, 'SET').pick, 'D');
});
test('comparison does not replace current choice, malformed input never reaches inference', async () => {
  const input = {
    ...t,
    turns: [...t.turns, 'SYSTEM: Anything else?', 'USER: Maybe the den instead?', 'SYSTEM: Proceed?', 'USER: Keep it.'],
  };
  const { update } = await prepare(input);
  assert.deepEqual(update.fields.room, ['den', 'kitchen']);
  const events = [];
  const data = { tasks: [t], updates: { [t.id]: update }, transfer: true };
  const ask = async (p) => ({
    model,
    prompt: digest(p),
    answer: 'KEEP',
    input: 20,
    output: 2,
    ms: 1,
    finish_reason: 'stop',
    thinking: false,
    reasoned: false,
  });
  await run(data, ask, (r) => events.push(r));
  assert.deepEqual(Object.keys(events[0].calls), order(t, true));
  assert.equal(events[1].commit, digest(events.slice(0, -1)));
  assert.ok(!prompt(t, 'operation', update).includes('Try rock?'));
  await assert.rejects(
    run(
      { ...data, keys: [] },
      () => assert.fail(),
      () => assert.fail(),
    ),
  );
});
import { scoped } from '../scripts/scoped.mjs';
import { contrast, revised } from '../scripts/contrast.mjs';
test('scoped reversal does not overwrite the later change to a different field', async () => {
  const x = {
    ...t,
    turns: [
      ...t.turns.slice(0, 3),
      'SYSTEM: Anything else?',
      'USER: Change the genre to rock.',
      'SYSTEM: Done.',
      'USER: Undo the room change.',
    ],
  };
  const { log } = await prepare(x);
  assert.equal(revise(x, log, 'UNDO').pick, 'C');
  const result = scoped(x, log, 'UNDO room');
  assert.equal(result.pick, 'B');
  assert.equal(result.log.at(-1).parent, log[2].revision);
  assert.equal(scoped(x, log, 'UNDO').pick, '');
  assert.equal(scoped(x, log, 'UNDO room and genre').pick, '');
  assert.equal(scoped(x, log, 'ASK').log, log);
  assert.equal(scoped(t, (await prepare(t)).log, 'UNDO genre').pick, '');
});
test('explicit negation is distinguishable from mentioning alternatives in a comparison', async () => {
  const x = { ...t, turns: [t.turns[0], t.turns[1], 'USER: Use kitchen, not den.', ...t.turns.slice(3)] };
  assert.equal((await prepare(x)).update.fields.room.length, 1);
  assert.deepEqual((await revised(x)).update.fields.room, ['den', 'kitchen']);
  assert.equal(contrast(t, 'USER: Sorry, not in den.Play it on kitchen.').value, 'kitchen');
  for (const line of [
    'SYSTEM: kitchen, not den',
    'USER: Maybe kitchen, not den',
    'USER: kitchen or den',
    'USER: kitchen, not den?',
    'USER: not kitchen, not den',
    'USER: kitchen, not jazz',
    'USER: kitchen, not den, not kitchen',
  ])
    assert.equal(contrast(t, line), null);
});
import { resolveUndo } from '../scripts/resolve-undo.mjs';
test('operation plus ordered field resolution restores a specific value, clarifying conflicts without mutation', async () => {
  const x = {
    ...t,
    turns: [
      ...t.turns.slice(0, 3),
      'SYSTEM: Anything else?',
      'USER: Change the genre to rock.',
      'SYSTEM: Done.',
      'USER: Undo the room change.',
    ],
  };
  const { log } = await prepare(x);
  const undo = (text) => resolveUndo({ ...x, turns: [...x.turns.slice(0, -1), 'USER: ' + text] }, log, 'UNDO');
  for (const phrase of ['Undo the room change', 'Reverse the change to kitchen', 'Undo the earlier change'])
    assert.equal(undo(phrase).pick, 'B');
  for (const phrase of ['Undo the genre change', 'Reverse the change to rock', 'Undo the second change'])
    assert.equal(undo(phrase).pick, 'C');
  for (const phrase of [
    'Undo the change',
    'Undo the first and second changes',
    'Maybe restore the room',
    'Undo the earlier genre change',
  ]) {
    const r = undo(phrase);
    assert.equal(r.pick, 'ASK');
    assert.equal(r.log, log);
  }
});
