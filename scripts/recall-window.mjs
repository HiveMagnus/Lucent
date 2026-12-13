import { resolveSources } from '@hivemagnus/emberfold';
import { recover } from './intent-recall.mjs';
import { packet } from './intent.mjs';
export async function windowed(input) {
  const [t] = packet.parse([input]);
  const start = performance.now();
  const recovered = await recover(t);
  const ids = new Set();
  for (const id of recovered.ids) {
    const index = Number(id.slice(1));
    for (const i of [index - 1, index, index + 1]) if (i >= 0 && i < t.turns.length - 3) ids.add(i);
  }
  const history = t.turns.map((content, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content }));
  const before = resolveSources(
    history,
    [...ids].sort((a, b) => a - b).map((i) => 'm' + i),
  );
  return { turns: [...before.map((m) => m.content), ...t.turns.slice(-3)], ms: performance.now() - start };
}
