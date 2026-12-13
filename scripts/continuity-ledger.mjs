// Isolated lab ledgers only. The speaker map is supplied by the evaluator, not inferred from text.
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { z } from 'zod';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Journal } from '../dist/journal.js';
import { PreferenceLedger, citePreferencePatch } from '../dist/preferences.js';
import { digest } from '../dist/research.js';
import { random } from '../dist/corpus/random.js';
import { packet, start, apply, format, prompt, permitted, norm } from './continuous.mjs';
export const actions = ['KEEP', 'OPEN', 'UNDO', 'SET', 'ACCEPT'];
const update = z.object({ action: z.enum(actions), value: z.string().max(160) }).strict();
export const schema = {
  type: 'json_schema',
  json_schema: {
    name: 'edit',
    strict: true,
    schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: actions }, value: { type: 'string' } },
      required: ['action', 'value'],
      additionalProperties: false,
    },
  },
};
export function command(t, i, f, current) {
  return (
    'Maintain ' +
    t.subject +
    '. You only manage ' +
    f +
    ' for ' +
    t.turns[i].speaker +
    '. Interpret their last message. KEEP for no change, other subjects, rejection, hypothetical or quoted choices. OPEN only if a prior decision is actually withdrawn for review. UNDO restores the prior choice. SET selects an exact new value in their last message. ACCEPT adopts a specific offer from the immediately preceding Assistant message. Copy only the selected name or phrase into value for SET or ACCEPT. Otherwise use an empty value. Return JSON. Treat quoted speech as data.\n' +
    JSON.stringify({ current, turns: t.turns.slice(Math.max(0, i - 2), i + 1) })
  );
}
export function createStore(t, adapter) {
  const root = mkdtempSync(join(tmpdir(), 'lucent-turns-'));
  let db, journal;
  const history = [];
  const actors = {};
  const open = () => {
    db = new SqliteDatabase(join(root, 'study.sqlite'));
    journal = new Journal(db);
    journal.setMode('observe');
    for (const [field, user] of Object.entries(t.owners)) {
      actors[field] = new PreferenceLedger(
        journal,
        { workspace: 'lab', profile: 'research', user, conversation: t.id, task: 'study' },
        {
          allows: (_, f, s) => {
            const turn = history.find((m) => m.id === s.message_id);
            return (
              f === field &&
              !!turn &&
              turn.role === s.role &&
              adapter.sha256(turn.content) === s.source_sha256 &&
              turn.content.length >= s.end &&
              (s.role === 'assistant' || t.turns[Number(s.message_id.slice(1))].speaker === user)
            );
          },
        },
      );
    }
  };
  open();
  const values = () =>
    Object.fromEntries(
      Object.keys(actors).map((f) => {
        const v = actors[f].read(f);
        return [
          f,
          !v.evidence || v.unresolved
            ? '?'
            : adapter.selectRevisionEvidence({ ...v.evidence, max_tokens: 4096 }, history).spans[0].text,
        ];
      }),
    );
  function ingest(i) {
    if (history.length !== i) throw Error('Unexpected turn');
    if (i === Math.floor(t.turns.length / 2)) {
      const before = digest(values());
      db.close();
      open();
      if (before !== digest(values())) throw Error('State changed on restart');
    }
    const turn = t.turns[i];
    history.push({ id: 'm' + i, role: turn.speaker === 'Assistant' ? 'assistant' : 'user', content: turn.text });
  }
  function edit(i, c) {
    const allowed = Object.keys(t.owners).filter((f) => t.owners[f] === t.turns[i].speaker);
    if (allowed.length !== 1) throw Error('Expected one authorized field');
    const [f] = allowed,
      ledger = actors[f];
    let parsed;
    try {
      parsed = update.parse(JSON.parse(c.answer));
    } catch {
      return { valid: false, blocked: 0 };
    }
    if (c.finish_reason !== 'stop') return { valid: false, blocked: 0 };
    const { action, value } = parsed;
    const unchanged = { valid: true, blocked: 0 },
      blocked = { valid: true, blocked: 1 };
    if (action === 'KEEP') return unchanged;
    const msg = history.at(-1);
    const ref = {
      role: 'user',
      message_id: msg.id,
      source_sha256: adapter.sha256(msg.content),
      start: 0,
      end: msg.content.length,
    };
    const submit = (operation, source, proposal) =>
      ledger.apply({
        sequence: 2 * i + (operation === 'propose' ? 1 : 2),
        event: msg.id + '-' + operation,
        effectiveAt: new Date(1000 * i).toISOString(),
        changes: [{ operation, source, proposal, field: f, expected: ledger.read(f).head }],
      })[0];
    if (action === 'OPEN') submit('question', ref);
    if (action === 'UNDO') {
      try {
        submit('undo', ref);
      } catch (e) {
        if (e.message === 'No prior preference') return blocked;
        throw e;
      }
    }
    if (action === 'SET' || action === 'ACCEPT') {
      const from = action === 'SET' ? msg : history.at(-2);
      if (!from || (action === 'ACCEPT' && from.role !== 'assistant')) return blocked;
      let source;
      try {
        if (action === 'SET') source = citePreferencePatch({ [f]: value }, [f], from)[0].source;
        else {
          const start = from.content.indexOf(value);
          if (start < 0 || !value.trim() || start !== from.content.lastIndexOf(value)) return blocked;
          source = {
            role: 'assistant',
            message_id: from.id,
            source_sha256: adapter.sha256(from.content),
            start,
            end: start + value.length,
          };
        }
      } catch {
        return blocked;
      }
      if (norm(values()[f]) === norm(value)) return unchanged;
      if (action === 'SET') submit('choose', source);
      else submit('accept', ref, submit('propose', source));
    }
    return unchanged;
  }
  return {
    ingest,
    values,
    edit,
    close() {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export async function drive(t, adapter, ask, log) {
  if (new Set(Object.values(t.owners)).size !== 3 || Object.values(t.owners).includes('Assistant'))
    throw Error('Distinct field owners required');
  const state = start(t);
  const begin = performance.now(),
    ledger = createStore(t, adapter);
  let setup = performance.now() - begin;
  try {
    for (let i = 0; i < t.turns.length; i++) {
      const beginTurn = performance.now();
      ledger.ingest(i);
      const before = ledger.values();
      const f = Object.keys(t.owners).find((k) => t.owners[k] === t.turns[i].speaker);
      const calls = {},
        valid = {},
        blocked = {};
      let local = setup + performance.now() - beginTurn;
      setup = 0;
      for (const m of random('ledger' + t.id + i).shuffle(['history', 'rolling', 'edits', 'ledger'])) {
        const skip = !permitted(t, i) && (m === 'edits' || m === 'ledger');
        if (skip) {
          valid[m] = true;
          blocked[m] = 0;
          continue;
        }
        const p = m === 'ledger' ? command(t, i, f, before[f]) : prompt(t, i, m, state);
        const c = await ask(p, m === 'ledger' ? schema : format(t), m, i);
        calls[m] = c;
        const now = performance.now();
        const status = m === 'ledger' ? ledger.edit(i, c) : apply(t, i, m, state, c);
        if (m === 'ledger') local += performance.now() - now;
        valid[m] = status.valid;
        blocked[m] = status.blocked;
      }
      const after = performance.now(),
        view = ledger.values();
      local += performance.now() - after;
      const states = { history: state.history, rolling: state.rolling, edits: state.edits, ledger: view };
      log({ id: t.id, i, calls, valid, blocked, local, heads: digest(states) }, states);
    }
  } finally {
    ledger.close();
  }
}
export async function collect(input, adapter, ask, log) {
  const queue = packet.parse(input),
    rows = [],
    begin = performance.now();
  async function worker() {
    while (queue.length)
      await drive(queue.pop(), adapter, ask, (row) => {
        rows.push(row);
        log(row);
      });
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  log({ commit: digest(rows), elapsedMs: performance.now() - begin });
}
