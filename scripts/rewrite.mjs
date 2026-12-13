import { message } from './ambiguity.mjs';
import { clarified } from './resolve.mjs';
import { random } from '../dist/corpus/random.js';
export const order = (t) => random('rewrite' + t.id).shuffle(['dialogue', 'compact', 'history']);
export function rewrite(t, mode) {
  if (mode === 'compact') return clarified(t);
  if (mode === 'dialogue') return message(t, 'reply');
  return message(
    {
      ...t,
      question: t.question + '\nAssistant: ' + t.clarification + '\nUser: ' + t.reply,
      clarification: undefined,
      reply: undefined,
    },
    'direct',
  );
}
