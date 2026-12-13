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
import { testDisagreement } from '../scripts/continuity-disagreement.mjs';
test('disagreement replay bills both trackers and a conditional reread without correcting the original ledger', async () => {
  const events = [];
  await collect(
    [game],
    adapter,
    async (p, format, m, i) => {
      if (m === 'ledger') return output(p, { action: 'KEEP', value: '' });
      if (m === 'edits')
        return output(p, { venue: i === 0 ? 'Fox Hall' : i === 3 ? 'Elm' : '=', music: '=', host: '=' });
      return output(p, { venue: i < 3 ? 'Fox Hall' : 'Elm', music: '?', host: '?' });
    },
    (r) => events.push(r),
  );
  const r = await testDisagreement([[game], keys, events], adapter);
  assert.equal(r.flags.repairs, 8);
  assert.equal(r.flags.harms, 0);
  assert.equal(r.summary.all.calls, 16 * 2 + 8);
  assert.equal(r.summary.all.correct, 24);
  assert.equal(r.versusLedger.repairs, 24);
});
import { collect as transfer } from '../scripts/continuity-transfer.mjs';
import { scoreTransfer } from '../scripts/score-transfer-long.mjs';
test('paired prompts retain independent ledgers and every extra request is charged', async () => {
  const events = [];
  await transfer(
    [game],
    adapter,
    async (p, f, m, i) =>
      output(
        p,
        m === 'focused' || m === 'ledger'
          ? m === 'focused' && i === 0
            ? { action: 'SET', value: 'Fox Hall' }
            : { action: 'KEEP', value: '' }
          : { venue: '?', music: '?', host: '?' },
      ),
    (r) => events.push(r),
  );
  const report = await scoreTransfer([[game], keys, events], adapter);
  assert.equal(report.policies.focused.all.correct, 3);
  assert.equal(report.policies.ledger.all.correct, 0);
  assert.equal(report.calls, 2 * 24 + 3 * 16);
  assert.equal(report.tokens, report.calls * 62);
});
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { read } from '../scripts/score-continuous.mjs';
test('field-order recovery requires both original and validated packet identity', (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), 'continuity-digest-'));
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (file, value) => writeFileSync(join(dir, file), JSON.stringify(value));
  const { id, owners, subject, turns } = game;
  save('lock.json', { assignment: digest([{ id, owners, subject, turns }]), labels: digest(keys) });
  save('keys.json', keys);
  save('rows.jsonl', {});
  save('questions.json', [{ id, subject, owners, turns }]);
  assert.equal(read(dir)[0][0].subject, subject);
  save('questions.json', [{ id, subject: 'different', owners, turns }]);
  assert.throws(() => read(dir), /changed/);
  save('questions.json', [{ id, subject, owners, turns, expected: 'not allowed' }]);
  assert.throws(() => read(dir));
});
import { run as domainRun } from '../scripts/service-context.mjs';
import { score as serviceScore } from '../scripts/score-service-context.mjs';
test('known-service routing preserves values across topic switches and bills only relevant requests', async () => {
  const values = { Books_1__author: 'Lee', Trips_1__location: 'Rome', Books_1__title: 'Moon' };
  const e = {
    id: t.id,
    fields: Object.keys(values),
    turns: Array(24).fill('Thanks'),
    definitions: { ...values },
    routes: Array.from({ length: 12 }, (_, i) => [i === 0 ? 'Books_1' : i === 1 ? 'Trips_1' : 'Other_1']),
  };
  const events = [];
  await domainRun(
    [e],
    async (p, f) => output(p, Object.fromEntries(f.json_schema.schema.required.map((k) => [k, values[k]]))),
    (r) => events.push(r),
  );
  const states = Array.from({ length: 12 }, (_, i) =>
    Object.fromEntries(e.fields.map((k) => [k, [i === 0 && k === 'Trips_1__location' ? '?' : values[k]]])),
  );
  const r = serviceScore([e], [{ id: t.id, split: 'transfer', states }], events);
  assert.equal(r.calls, 26);
  assert.equal(r.transfer.policies.routed.all.correct, 12);
  assert.equal(r.transfer.policies.routed.all.calls, 2);
  assert.equal(r.transfer.policies.history.all.correct, 11);
});
import { run as verifyOld } from '../scripts/reaffirm.mjs';
import { score as oldScore } from '../scripts/score-reaffirm.mjs';
test('a reinstatement check can veto a mistaken change, paying for verification on candidates only', async () => {
  const items = ['The notes still say East.', 'Use East again.'].map((text, i) => ({
    id: String(i).repeat(32),
    field: 'city',
    subject: 'event',
    old: 'East',
    current: 'West',
    turns: [
      { speaker: 'Jo', text: 'Hi' },
      { speaker: 'Assistant', text: 'Your choice?' },
      { speaker: 'Lee', text },
    ],
  }));
  const k = items.map((t, i) => ({ id: t.id, group: 'pair', change: !!i })),
    events = [];
  await verifyOld(
    items,
    async (p, f) =>
      output(p, f.json_schema.name === 'edit' ? { action: 'SET', value: 'East' } : p.includes('Use East again') ? 'YES' : 'NO'),
    (r) => events.push(r),
  );
  const r = oldScore(items, k, events);
  assert.equal(r.policies.focused.falseReinstatements, 1);
  assert.equal(r.policies.selective.pairs, 1);
  assert.equal(r.policies.selective.calls, 4);
});
