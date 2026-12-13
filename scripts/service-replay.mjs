import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { read } from './score-continuous.mjs';
import { replay } from './score-endurance.mjs';
import { norm } from './continuous.mjs';
import { blank, parse } from './endurance.mjs';
const dir = process.argv[2];
const data = read(dir);
replay(...data);
const [tasks, keys, events] = data;
const routes = z
  .record(z.string(), z.array(z.array(z.string())))
  .parse(JSON.parse(readFileSync(join(dir, 'routes.json'), 'utf8')));
const policies = {};
for (const mode of ['route', 'retain', 'routeRetain']) {
  const rows = [];
  for (const t of tasks) {
    const gold = keys.find((k) => k.id === t.id).states;
    const saved = blank(t);
    const turns = events.filter((r) => r.id === t.id);
    if (routes[t.id]?.length !== turns.length) throw Error('Wrong routes');
    for (const { i, calls, refs } of turns) {
      const active = routes[t.id][i];
      const allowed = t.fields.filter((f) => mode === 'retain' || active.includes(f.split('__')[0]));
      const call = allowed.length ? calls[refs.history] : null;
      const values = call ? parse({ owners: saved }, call) : null;
      if (values) for (const f of allowed) if (mode === 'route' || values[f] !== '?') saved[f] = values[f];
      const right = t.fields.filter((f) => gold[i][f].map(norm).includes(norm(saved[f]))).length;
      rows.push({
        id: t.id,
        ok: right === 3 && (!call || !!values),
        right,
        known: t.fields.every((f) => !gold[i][f].includes('?')),
        last: i === turns.length - 1,
        call,
      });
    }
  }
  const calls = rows.flatMap((r) => (r.call ? [r.call] : []));
  policies[mode] = {
    turns: rows.length,
    correct: rows.filter((r) => r.ok).length,
    known: rows.filter((r) => r.known && r.ok).length,
    last: rows.filter((r) => r.last && r.ok).length,
    calls: calls.length,
    tokens: calls.reduce((n, c) => n + c.input + c.output, 0),
    ms: calls.reduce((n, c) => n + c.ms, 0),
  };
}
console.log(JSON.stringify(policies, null, 2));
