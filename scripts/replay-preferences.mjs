// Recheck recorded Qwen updates against the actual Lucent journal and Emberfold.
// The fixture represents the supplied starting state, never a real user profile.
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { PreferenceLedger, citePreferencePatch } from '../dist/preferences.js';
import { score, extract } from './score-natural.mjs';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest } from '../dist/research.js';
const [dir, ember] = process.argv.slice(2);
const { selectRevisionEvidence, sha256 } = await import(
  pathToFileURL(resolve(ember, 'packages/core/dist/index.js')).href
);
const read = (f) => readFileSync(join(dir, f), 'utf8');
const tasks = JSON.parse(read('questions.json')),
  keys = JSON.parse(read('keys.json')),
  lock = JSON.parse(read('lock.json'));
if (digest(tasks) !== lock.assignment || digest(keys) !== lock.labels) throw Error('Assignment mismatch');
const events = read('rows.jsonl')
  .trim()
  .split('\n')
  .map((x) => JSON.parse(x));
score(tasks, keys, events);
const db = new SqliteDatabase(':memory:');
const journal = new Journal(db);
journal.setMode('observe');
const totals = {};
try {
  for (const mode of ['history', 'compact', 'delta']) {
    let fallback = 0,
      decline = 0,
      correct = 0,
      initialCorrect = 0,
      tokens = 0,
      ms = 0,
      overhead = 0;
    for (const t of tasks) {
      const { answers } = keys.find((k) => k.id === t.id);
      const calls = events.find((r) => r.id === t.id).calls;
      const start = performance.now();
      const fields = Object.keys(t.prior);
      const history = fields.map((f, i) => ({ id: 'baseline' + i, role: 'user', content: t.prior[f] }));
      const turn = { id: 'latest', role: 'user', content: t.turns.at(-1).slice(6) };
      history.push(turn);
      const ledger = new PreferenceLedger(
        journal,
        { workspace: 'synthetic', profile: 'lab', conversation: t.id, user: 'fixture', task: mode },
        {
          allows: (_owner, _field, s) =>
            history.some((m) => m.id === s.message_id && m.role === s.role && sha256(m.content) === s.source_sha256),
        },
      );
      const effectiveAt = '2026-12-12T12:00:00Z';
      const heads = ledger.apply({
        event: 'baseline',
        sequence: 1,
        effectiveAt,
        changes: fields.map((f, i) => ({
          ...citePreferencePatch({ [f]: t.prior[f] }, fields, history[i])[0],
          operation: 'choose',
          expected: null,
        })),
      });
      let used = false;
      for (const attempt of mode === 'history' ? [mode] : [mode, 'history']) {
        if (attempt !== mode) fallback++;
        const c = calls[attempt];
        tokens += c.input + c.output;
        ms += c.ms;
        const candidate = extract(t.prior, c, attempt);
        if (!candidate) continue;
        const patch = Object.fromEntries(
          fields
            .filter((f) => candidate[f].trim().toLowerCase() !== t.prior[f].trim().toLowerCase())
            .map((f) => [f, candidate[f]]),
        );
        let refs;
        try {
          refs = citePreferencePatch(patch, fields, turn);
        } catch {
          continue;
        }
        if (refs.length)
          ledger.apply({
            event: 'update',
            sequence: 2,
            effectiveAt,
            changes: refs.map((r) => ({ ...r, expected: heads[fields.indexOf(r.field)], operation: 'choose' })),
          });
        const ok = fields.every((f) => {
          const view = ledger.read(f);
          const value = selectRevisionEvidence({ ...view.evidence, max_tokens: 2048 }, history).spans[0].text;
          const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ');
          return answers[f].some((a) => norm(a) === norm(value));
        });
        used = true;
        if (ok) {
          correct++;
          if (attempt === mode) initialCorrect++;
        }
        break;
      }
      if (!used) decline++;
      overhead += performance.now() - start;
    }
    totals[mode] = {
      correct,
      initialCorrect,
      fallback,
      decline,
      tokens,
      meanProviderMs: ms / tasks.length,
      meanLocalMs: overhead / tasks.length,
    };
  }
  console.log(JSON.stringify(totals, null, 2));
} finally {
  db.close();
}
