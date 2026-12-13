import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { read, mark, aggregate } from './score-continuous.mjs';
import { initial, norm } from './continuous.mjs';
import { score } from './score-ledger.mjs';
import { compare, runs } from './drift.mjs';
export async function testDisagreement(data, adapter) {
  const a = [],
    base = [],
    policy = [],
    edits = [];
  let display, prior, priorEdit;
  const flags = { ownerTurns: 0, wrong: 0, flagged: 0, flaggedWrong: 0, changed: 0, repairs: 0, harms: 0 };
  await score(...data, adapter, (t, answers, r, s) => {
    const i = r.i,
      k = answers[i],
      f = Object.keys(t.owners).find((f) => t.owners[f] === t.turns[i].speaker);
    if (i === 0) {
      display = initial(t);
      prior = initial(t);
      priorEdit = initial(t);
    }
    const previous = { ...display };
    const path = [];
    if (f) {
      const a = norm(s.ledger[f]),
        b = norm(s.edits[f]),
        truth = norm(k.state[f]);
      flags.ownerTurns++;
      flags.wrong += Number(a !== truth);
      path.push(r.calls.ledger, r.calls.edits);
      display[f] = s.ledger[f];
      if (a !== b) {
        flags.flagged++;
        flags.flaggedWrong += Number(a !== truth);
        path.push(r.calls.history);
        if (r.valid.history && r.valid.edits && norm(s.history[f]) === b) {
          display[f] = s.edits[f];
          flags.changed++;
          flags.repairs += Number(b === truth);
          flags.harms += Number(a === truth);
        }
      }
    }
    const prevGold = answers[i - 1]?.state ?? initial(t);
    const result = mark(
      t,
      i,
      k,
      display,
      previous,
      prevGold,
      path,
      r.valid.ledger || (f && display[f] !== s.ledger[f]),
    );
    result.ms += r.local;
    policy.push(result);
    base.push(mark(t, i, k, s.ledger, prior, prevGold, [], r.valid.ledger));
    edits.push(mark(t, i, k, s.edits, priorEdit, prevGold, [], r.valid.edits));
    prior = s.ledger;
    priorEdit = s.edits;
    a.push({
      id: t.id,
      i,
      ok: r.valid.history && Object.keys(k.state).every((x) => norm(k.state[x]) === norm(s.history[x])),
    });
  });
  const streaks = (rows) => Object.values(Object.groupBy(rows, (r) => r.id)).map(runs);
  return {
    flags,
    summary: aggregate(policy, 8),
    versusLedger: compare(base, policy),
    historyToLedger: compare(a, base),
    editsToLedger: compare(edits, base),
    streaks: { history: streaks(a), ledger: streaks(base), edits: streaks(edits), combined: streaks(policy) },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(
    JSON.stringify(
      await testDisagreement(read(process.argv[2]), await import(pathToFileURL(resolve(process.argv[3])).href)),
      null,
      2,
    ),
  );
