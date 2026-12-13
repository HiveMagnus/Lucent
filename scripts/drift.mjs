import { read } from './score-continuous.mjs';
import { replay } from './score-endurance.mjs';
import { exactMcNemar } from '../dist/stats.js';
import { pathToFileURL } from 'node:url';
const count = (a, f) => a.filter(f).length;
export function runs(rows) {
  const lengths = [];
  let wrong = 0;
  for (const r of rows) {
    if (!r.ok) wrong++;
    else if (wrong) {
      lengths.push(wrong);
      wrong = 0;
    }
  }
  if (wrong) lengths.push(wrong);
  return {
    longest: Math.max(0, ...lengths),
    episodes: lengths.length,
    terminalRun: wrong,
    wrongTurnsInLongRuns: lengths.filter((x) => x >= 3).reduce((x, y) => x + y, 0),
  };
}
export function compare(a, b) {
  if (a.length !== b.length || a.some((r, i) => r.id !== b[i].id || r.i !== b[i].i)) throw Error('Mismatched steps');
  const before = Object.groupBy(a, (r) => r.id),
    after = Object.groupBy(b, (r) => r.id);
  const byConversation = Object.entries(before).map(([id, g]) => count(after[id], (r) => r.ok) - count(g, (r) => r.ok));
  const wins = count(byConversation, (x) => x > 0),
    losses = count(byConversation, (x) => x < 0);
  return {
    wins,
    losses,
    ties: byConversation.length - wins - losses,
    p: exactMcNemar(wins, losses),
    byConversation,
    repairs: count(a, (r, i) => !r.ok && b[i].ok),
    harms: count(a, (r, i) => r.ok && !b[i].ok),
  };
}
export function drift(...args) {
  const { marks } = replay(...args);
  const report = {};
  for (const [m, a] of Object.entries(marks)) {
    const stats = Object.values(Object.groupBy(a, (r) => r.id)).map(runs);
    const sum = (k) => stats.reduce((s, r) => s + r[k], 0);
    report[m] = {
      longest: Math.max(...stats.map((r) => r.longest)),
      episodes: sum('episodes'),
      wrongTurnsInLongRuns: sum('wrongTurnsInLongRuns'),
      terminalErrors: count(stats, (r) => r.terminalRun > 0),
      terminalRunTotal: sum('terminalRun'),
    };
  }
  const filter = (m, k) => marks[m].filter((r) => ((r.i + 1) % 6 === 0) === k);
  return {
    runs: report,
    rollingToPeriodic: compare(marks.rolling, marks.periodic),
    rollingToFull: compare(marks.rolling, marks.history),
    refresh: compare(filter('rolling', true), filter('periodic', true)),
    between: compare(filter('rolling', false), filter('periodic', false)),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(drift(...read(process.argv[2])), null, 2));
