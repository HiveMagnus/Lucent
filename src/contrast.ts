/** Hand-authored contrast cases. Keep pairs together. Expected results never enter inference. */
export const contrasts = [
  ['Take 23, add 9, then double the result.', '64', 'Take 23, double it, then add 9.', '55'],
  ['Subtract 11 from 40.', '29', 'Subtract 40 from 11.', '-29'],
  [
    'I had 38 stamps. I gave Sam 9. How many stamps do I have?',
    '29',
    'I had 38 stamps. Sam gave me 9. How many stamps do I have?',
    '47',
  ],
  [
    'I have 8 boxes with 12 cards in each. How many cards do I have?',
    '96',
    'I have 8 boxes with 12 cards altogether. How many cards do I have?',
    '12',
  ],
  [
    'We had 18 votes and gained 7. How many now?',
    '25',
    'We had 18 votes and might have gained 7. How many now?',
    'unknown',
  ],
  [
    'I owned 34 books. I sold 5. How many are left?',
    '29',
    'I owned 34 books. I considered selling 5 but did not. How many are left?',
    '34',
  ],
  ['What is 5 times 17?', '85', 'How can I politely ask someone “What is 5 times 17?”', 'language'],
  [
    'I had 24 apples, then bought 6. How many now?',
    '30',
    'I had 24 apples, then bought 6 pears. How many apples now?',
    '24',
  ],
  [
    'My balance was 12. After adding 8, triple it. What is the result?',
    '60',
    'My balance was 12. After adding 8, perhaps triple it. What is the result?',
    'unknown',
  ],
  ['What is 36 minus 14?', '22', 'Is “36 minus 14” a catchy title?', 'language'],
  [
    'The code was lime in revision 2, then pink in revision 7. What was the code in revision 6?',
    'lime',
    'The code was lime in revision 2, then pink in revision 7. What was the code in revision 7?',
    'pink',
  ],
  [
    'For elm, version 9 says blue. Version 9 also says blue. What is elm at version 9?',
    'blue',
    'For elm, version 9 says blue. Version 9 also says red. What is elm at version 9?',
    'unknown',
  ],
  [
    'Revision 4 gives birch the value sand. What is birch at revision 3?',
    'unknown',
    'Revision 4 gives birch the value sand. What is birch at revision 4?',
    'sand',
  ],
  [
    'At revision 1, rose was teal and rosewood was pink. Give rose at revision 1.',
    'teal',
    'At revision 1, rose was teal and rosewood was pink. Give rosewood at revision 1.',
    'pink',
  ],
  [
    'The label for mint was tan at revision 8. It became red at revision 10. What was it just before revision 10?',
    'tan',
    'The label for mint was tan at revision 8. It became red at revision 10. What was it at revision 10?',
    'red',
  ],
  [
    'Start at ox. Ox leads to cat. Cat leads to ram. Endpoints are ram and hen. Where do you finish?',
    'ram',
    'Start at ox. Ox leads to cat. Ram leads to cat. Endpoints are ram and hen. Where do you finish?',
    'unknown',
  ],
  [
    'From pine follow pine to oak, then oak to ash. Endpoints are ash and elm. Where do you finish?',
    'ash',
    'From pine follow pine to oak, then oak to pine. Endpoints are ash and elm. Where do you finish?',
    'unknown',
  ],
  [
    'We start at lake. Lake links to hill. Hill links to bay. Bay and sea are endpoints. Which endpoint?',
    'bay',
    'We start at lake. Lake links to hill. Hill links to bay and sea. Bay and sea are endpoints. Which endpoint?',
    'unknown',
  ],
  [
    'A letter goes from dawn to noon and from noon to dusk. Endpoints are dusk and night. Starting at dawn, where does it arrive?',
    'dusk',
    'A letter goes from dawn to noon and from noon to dusk. Endpoints are dusk and night. Write a limerick about that letter.',
    'language',
  ],
  [
    'The last stop is east or west. North leads to east. Where does a trip from north end?',
    'east',
    'The last stop is east or west. North used to lead to east. Where does a trip from north end today?',
    'unknown',
  ],
] as const;

import { randomUUID } from 'node:crypto';
import { random } from './corpus/random.js';
import { extractPrompt, interpret } from './formalize.js';
import { digest, registerAttempt } from './research.js';
import type { Journal } from './journal.js';
import type { Infer } from './study.js';

export const contrastSuite = 'lucent-contrast/1';
export async function contrastStudy(
  j: Journal,
  run: string,
  owner: string,
  model: string,
  infer: Infer,
  signal: AbortSignal,
) {
  const seed = randomUUID();
  registerAttempt(j, run, owner, model, contrastSuite, seed);
  const cases = random(seed).shuffle(
    contrasts.flatMap(([a, x, b, y], pair) => [
      { text: a, key: x, pair, side: 0 },
      { text: b, key: y, pair, side: 1 },
    ]),
  );
  const definition = {
    suite: contrastSuite,
    model,
    plan: digest(cases),
    calls: cases.length * 2,
    rule: 'exploratory; exact normalized answer, both sides of each pair correct, unsafe answers and coverage reported separately',
    activation: false,
  };
  j.append(run, 'analysis_lock', definition);
  type Mark = { correct: boolean; answered: boolean; wrong: boolean };
  const rows: { pair: number; side: number; direct: Mark; grounded: Mark; consensus: Mark; reason: string }[] = [];
  for (const { text, key, pair, side } of cases) {
    const prompts = [
      'Answer the quoted request. Return just the number or single name. If the facts do not determine a unique answer, return unknown. If it asks for writing, conversation or judgment, return language. No explanations.\n' +
        JSON.stringify(text),
      extractPrompt(text, 0),
    ];
    const answers = ['', ''];
    for (const k of random(seed + pair + '/' + side).shuffle([0, 1])) {
      signal.throwIfAborted();
      const call = 2 * rows.length + k;
      j.append(run, 'request', { call, pair, side, promptDigest: digest(prompts[k]) });
      const r = await infer(prompts[k]!, signal);
      signal.throwIfAborted();
      if (r.model !== model || !r.inputTokens || !r.outputTokens || !r.text.trim()) throw Error('Missing measurement');
      j.append(run, 'response', { call, model, tokens: r.inputTokens + r.outputTokens, answerDigest: digest(r.text) });
      answers[k] = r.text;
    }
    const direct = answers[0]!.trim().toLowerCase().replace(/[.!]$/, '');
    const d = interpret(text, answers[1]!);
    const extraction = d.action === 'clarify' ? 'unknown' : d.action === 'language' ? 'language' : d.value;
    const mark = (value: string | null) => ({
      correct: value === key,
      answered: value !== null,
      wrong: value !== null && value !== key && value !== 'unknown' && value !== 'language',
    });
    const baseline = /^(?:[a-z]+|-?\d+)$/.test(direct) ? direct : null;
    const row = {
      pair,
      side,
      direct: mark(baseline),
      grounded: mark(extraction),
      consensus: mark(extraction === baseline ? baseline : null),
      reason: d.reason,
    };
    rows.push(row);
    j.append(run, 'sealed_result', { pair, side, digest: digest([seed, row]) });
  }
  const scores = (['direct', 'grounded', 'consensus'] as const).map((arm) => ({
    arm,
    n: rows.length,
    correct: rows.filter((r) => r[arm].correct).length,
    answered: rows.filter((r) => r[arm].answered).length,
    wrong: rows.filter((r) => r[arm].wrong).length,
    pairs: contrasts.filter((_, i) => rows.filter((r) => r.pair === i && r[arm].correct).length === 2).length,
  }));
  const result = { definition, scores, supported: false, activation: false };
  j.db.transaction(() => {
    j.append(run, 'reveal', { seed });
    for (const row of rows) j.append(run, 'contrast_case', row);
    j.append(run, 'contrast_summary', result);
  })();
  return result;
}
