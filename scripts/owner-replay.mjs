import { pathToFileURL } from 'node:url';
import { verify, read, mark, aggregate } from './score-continuous.mjs';
import { initial, parse, permitted, norm } from './continuous.mjs';
export function ownerReplay(...args) {
  const runs = verify(...args);
  const result = {};
  for (const mode of ['speaker', 'field', 'cited']) {
    const rows = [];
    for (const { t, key, sequence } of runs) {
      const current = initial(t);
      for (const { i, calls } of sequence) {
        const before = { ...current },
          k = key.answers[i];
        const selected = permitted(t, i);
        const values = parse(t, calls.history);
        let blocked = 0;
        if (selected && values) {
          for (const [name, v] of Object.entries(values)) {
            if (norm(current[name]) === norm(v)) continue;
            if (mode !== 'speaker' && t.owners[name] !== t.turns[i].speaker) {
              blocked++;
              continue;
            }
            if (
              mode === 'cited' &&
              v !== '?' &&
              !t.turns.slice(Math.max(0, i - 2), i + 1).some((x) => norm(x.text).includes(norm(v)))
            ) {
              blocked++;
              continue;
            }
            current[name] = v;
          }
        }
        rows.push(
          mark(
            t,
            i,
            k,
            current,
            before,
            key.answers[i - 1]?.state ?? initial(t),
            selected ? [calls.history] : [],
            !selected || !!values,
            blocked,
          ),
        );
      }
    }
    result[mode] = aggregate(rows, 6);
  }
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(ownerReplay(...read(process.argv[2])), null, 2));
