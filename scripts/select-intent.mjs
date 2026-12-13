import { random } from '../dist/corpus/random.js';
import { message } from './intent.mjs';
export const order = (t) => random('select' + t.id).shuffle(['guided', 'state']);
export const prompt = message;
// Use direct history for a single named choice. Reconstruct references and competing values.
export function reconstruct(t) {
  const last =
    ' ' +
    t.turns
      .at(-1)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() +
    ' ';
  const values = new Set(
    t.options.flat().map((v) =>
      v
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim(),
    ),
  );
  return [...values].filter((v) => v && last.includes(' ' + v + ' ')).length !== 1;
}
