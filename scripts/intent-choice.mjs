import { random } from '../dist/corpus/random.js';
import { message } from './intent.mjs';
export const choiceOrder = (t) => random('choice' + t.id).shuffle(['history', 'guided']);
export function choice(t, m) {
  return message(t, m).replace(
    'If a choice is unresolved or information is missing reply ASK. Reply only A, B, C, D or ASK.',
    'Option E means ask the user to clarify. Choose E if a choice is unresolved or information is missing. Return only the single letter A, B, C, D or E.',
  );
}
