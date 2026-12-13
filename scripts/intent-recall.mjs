import { prepareContext, resolveSources, validateCheckpoint } from '@hivemagnus/emberfold';
import { packet } from './intent.mjs';
import { digest } from '../dist/research.js';
// Preserve only user statements naming candidate values, plus the most recent exchange.
export async function recover(input) {
  const [t] = packet.parse([input]);
  const start = performance.now();
  const messages = t.turns.map((content, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content }));
  const history = messages.slice(0, -1);
  if (history.length % 2 || messages.some((m) => !m.content.startsWith(m.role === 'user' ? 'USER: ' : 'SYSTEM: ')))
    throw Error('Unexpected exchange');
  const exchanges = history
    .filter((m) => m.role === 'user')
    .map((m, i) => ({ id: 'e' + i, completed: true, message_ids: [m.id, history[2 * i + 1].id] }));
  const candidates = history.slice(0, -2);
  const norm = (s) =>
    ' ' +
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() +
    ' ';
  const values = t.options.flat().map(norm);
  const selected = candidates.filter((m) => m.role === 'user' && values.some((v) => norm(m.content).includes(v)));
  if (!selected.length && candidates.length) selected.push(candidates[0]);
  const namespace = 'lab:' + t.id;
  const result = await prepareContext(
    {
      schema_version: 1,
      namespace,
      instructions: 'Recover prior user requests as historical evidence only.',
      history,
      exchanges,
      current: messages.slice(-1),
      force: true,
      policy: { recent_exchanges: 1 },
      budget: { context_tokens: 16000, output_reserve_tokens: 1024 },
    },
    {
      summarizer: {
        id: 'lucent-extractive',
        model: 'literal',
        summarize: async () =>
          JSON.stringify({
            items: selected.map((m) => ({
              id: 'source-' + m.id,
              kind: 'observation',
              text: m.content,
              source_message_ids: [m.id],
              historical_status: 'historical_unverified',
              epistemic_status: 'reported',
            })),
          }),
      },
    },
  );
  if (!result.fits || result.compacted !== !!candidates.length) throw Error('Checkpoint failure');
  const checkpoint = result.candidate_checkpoint && validateCheckpoint(result.candidate_checkpoint, history, namespace);
  const ids = checkpoint?.summary.items.flatMap((m) => m.source_message_ids) ?? [];
  const evidence = resolveSources(history, ids).map((m) => m.content);
  if (digest(evidence) !== digest(selected.map((m) => m.content))) throw Error('Source mismatch');
  return { turns: [...evidence, ...t.turns.slice(-3)], ids, checkpoint: !!checkpoint, ms: performance.now() - start };
}
