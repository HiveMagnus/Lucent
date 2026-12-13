import { z } from 'zod';
import { id, packet, message } from './intent.mjs';
import { random } from '../dist/corpus/random.js';
export const bundle = z
  .object({ tasks: packet, recall: z.record(id, z.array(z.string().min(1).max(1800)).min(3).max(40)) })
  .strict();
export const order = (t) => random('recall' + t.id).shuffle(['guided', 'state', 'recent', 'recovered']);
export function prompt(t, m, recall) {
  if (m === 'recent') return message({ ...t, turns: t.turns.slice(-3) }, 'state');
  if (m === 'recovered') return message({ ...t, turns: recall[t.id] }, 'state');
  return message(t, m);
}
