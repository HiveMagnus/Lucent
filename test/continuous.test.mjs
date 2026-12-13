import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../dist/research.js';
import { model } from '../scripts/budget.mjs';
import { apply, run, start } from '../scripts/continuous.mjs';
import { score } from '../scripts/score-continuous.mjs';
import { run as real } from '../scripts/endurance.mjs';
import { score as analyze } from '../scripts/score-endurance.mjs';

const owners = { venue: 'Pat', music: 'Fran', host: 'Pat' };
const t = {
  id: 'f'.repeat(32),
  subject: 'a meeting',
  owners,
  turns: Array.from({ length: 24 }, (_, i) => ({
    speaker: ['Pat', 'Fran', 'Leo'][i % 3],
    text: i === 0 ? 'Use Fox Hall.' : i === 3 ? 'Move to Elm.' : 'Thanks.',
  })),
};
const keys = [
  {
    id: t.id,
    answers: t.turns.map((_, i) => ({
      kind: 'test',
      state: { venue: i < 3 ? 'Fox Hall' : 'Elm', music: '?', host: '?' },
    })),
  },
];
const output = (p, v) => ({
  model,
  thinking: false,
  reasoned: false,
  ms: 12,
  input: 50,
  output: 12,
  finish_reason: 'stop',
  prompt: digest(p),
  answer: JSON.stringify(v),
});
test('edits reject wrong speaker and missing evidence and can undo a single prior change', () => {
  const s = start(t);
  const edit = (i, venue, music = '=') => apply(t, i, 'edits', s, output('', { venue, music, host: '=' }));
  assert.equal(edit(0, 'Fox Hall', 'Fox Hall').blocked, 1);
  assert.equal(edit(1, 'Elm').blocked, 1);
  assert.equal(edit(3, 'unmentioned').blocked, 1);
  edit(3, 'Elm');
  edit(6, '?');
  assert.equal(s.edits.venue, '?');
  edit(9, '^');
  assert.equal(s.edits.venue, 'Fox Hall');
  assert.equal(s.edits.music, '?');
});
test('cumulative metrics include no-call turns, lost constraints, and exact history replay', async () => {
  const events = [];
  await run(
    [t],
    async (p) => output(p, { venue: 'Fox Hall', music: '?', host: '?' }),
    (e) => events.push(e),
  );
  const r = score([t], keys, events);
  assert.equal(r.calls, 64);
  assert.equal(r.policies.history.all.correct, 3);
  assert.equal(r.policies.edits.all.calls, 16);
  assert.equal(r.policies.edits.all.tokens, 16 * 62);
  assert.equal(r.policies.rolling.cumulative[3].turns, 4);
  assert.equal(r.policies.rolling.last.correct, 0);
  events[0].calls.rolling.answer = JSON.stringify({ venue: 'bad', music: '?', host: '?' });
  assert.throws(() => score([t], keys, events), /receipts/);
  events.at(-1).commit = digest(events.slice(0, -1));
  assert.throws(() => score([t], keys, events), /predictions/);
  await assert.rejects(
    run(
      [{ ...t, labels: keys }],
      () => assert.fail(),
      () => assert.fail(),
    ),
  );
});
test('periodic refresh shares identical calls and follows its own state without labels', async () => {
  const input = { id: t.id, fields: Object.keys(owners), turns: t.turns.map((x) => x.text) };
  const events = [];
  await real(
    [input],
    async (p) => output(p, { venue: 'Hall', music: '?', host: '?' }),
    (e) => events.push(e),
  );
  const answers = Array.from({ length: 12 }, () => ({ venue: ['Hall', 'Fox Hall'], music: ['?'], host: ['?'] }));
  const r = analyze([input], [{ id: t.id, states: answers }], events);
  assert.equal(r.calls, 24);
  assert.equal(r.policies.periodic.all.tokens, 12 * 62);
  assert.equal(r.policies.periodic.all.correct, 12);
  assert.equal(r.policies.periodic.allKnown, null);
  assert.equal(events[5].refs.history, events[5].refs.periodic);
  assert.equal(events[6].refs.rolling, events[6].refs.periodic);
});
import { createHash } from 'node:crypto';
import { createStore, collect } from '../scripts/continuity-ledger.mjs';
import { score as ledgerScore } from '../scripts/score-ledger.mjs';
const adapter = {
  sha256: (s) => createHash('sha256').update(s).digest('hex'),
  selectRevisionEvidence: (request, history) => ({
    spans: request.revisions.map((r) => ({
      text: history.find((x) => x.id === r.source.message_id).content.slice(r.source.start, r.source.end),
    })),
  }),
};
const game = {
  ...t,
  owners: { venue: 'Pat', music: 'Fran', host: 'Kai' },
  turns: t.turns.map((x, i) =>
    i === 2 ? { speaker: 'Assistant', text: 'Try Elm?' } : i === 3 ? { speaker: 'Pat', text: 'Please do.' } : x,
  ),
};
test('field ledger restores cited value and pending status across restart, denies invented values', () => {
  const ledger = createStore(game, adapter);
  const change = (i, action, value = '') => ledger.edit(i, output('', { action, value }));
  try {
    for (let i = 0; i < game.turns.length; i++) {
      ledger.ingest(i);
      if (i === 0) change(i, 'SET', 'Fox Hall');
      if (i === 2) assert.throws(() => change(i, 'SET', 'Elm'), /authorized/);
      if (i === 3) change(i, 'ACCEPT', 'Elm');
      if (i === 6) assert.equal(change(i, 'SET', 'Unstated').blocked, 1);
      if (i === 9) change(i, 'OPEN');
      if (i === 12) {
        assert.equal(ledger.values().venue, '?');
        change(i, 'UNDO');
      }
      assert.equal(ledger.values().venue, i < 3 || i >= 12 ? 'Fox Hall' : i < 9 ? 'Elm' : '?');
    }
  } finally {
    ledger.close();
  }
});
test('ledger replay reproduces the full sequence and detects a changed commitment', async () => {
  const events = [];
  await collect(
    [game],
    adapter,
    async (p, f, m, i) =>
      output(
        p,
        m === 'ledger'
          ? i === 0
            ? { action: 'SET', value: 'Fox Hall' }
            : i === 3
              ? { action: 'ACCEPT', value: 'Elm' }
              : { action: 'KEEP', value: '' }
          : { venue: 'Elm', music: '?', host: '?' },
      ),
    (r) => events.push(r),
  );
  const report = await ledgerScore([game], keys, events, adapter);
  assert.equal(report.policies.ledger.all.correct, 24);
  assert.equal(report.reopens, 1);
  events[1].heads = 'a'.repeat(64);
  events.at(-1).commit = digest(events.slice(0, -1));
  await assert.rejects(ledgerScore([game], keys, events, adapter), /Restored/);
});
import { compare, runs } from '../scripts/drift.mjs';
test('count error bursts through the last turn and pair by conversation', () => {
  const a = [false, false, true, false, false, false].map((ok, i) => ({ id: 'a', i, ok }));
  assert.deepEqual(runs(a), { longest: 3, terminalRun: 3, episodes: 2, wrongTurnsInLongRuns: 3 });
  assert.equal(
    compare(
      a,
      a.map((r) => ({ ...r, ok: true })),
    ).wins,
    1,
  );
  assert.throws(() => compare(a, a.slice().reverse()), /Mismatched/);
});
test('numeric service suffix is accepted in both worker feedback and evaluator replay', async () => {
  const values = { Rooms_2__location: 'Den', Travel_1__area: '?', Rooms_2__venue: '?' };
  const g = { id: t.id, fields: Object.keys(values), turns: Array(24).fill('The den.') };
  const events = [];
  let priorUsed = 0;
  await real(
    [g],
    async (p) => {
      if (p.includes('"prior":{"Rooms_2__location":"Den"')) priorUsed++;
      return output(p, values);
    },
    (r) => events.push(r),
  );
  assert.ok(priorUsed >= 10);
  const states = Array.from({ length: 12 }, () => Object.fromEntries(Object.entries(values).map(([f, v]) => [f, [v]])));
  const r = analyze([g], [{ id: t.id, states }], events);
  for (const policy of Object.values(r.policies)) {
    assert.equal(policy.all.invalid, 0);
    assert.equal(policy.all.correct, 12);
  }
});
