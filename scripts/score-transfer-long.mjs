import { z } from 'zod';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { initial, packet } from './continuous.mjs';
import { read, aggregate, mark } from './score-continuous.mjs';
import { score } from './score-ledger.mjs';
import { testDisagreement } from './continuity-disagreement.mjs';
import { compare } from './drift.mjs';
import { model } from './budget.mjs';
import { digest } from '../dist/research.js';
import { driveTransfer } from './continuity-transfer.mjs';
const call = z
  .object({
    model: z.literal(model),
    input: z.int().positive(),
    output: z.int().positive().max(128),
    answer: z.string().max(4096),
    ms: z.int().positive(),
    prompt: z.string().length(64),
    thinking: z.literal(false),
    reasoned: z.literal(false),
    finish_reason: z.enum(['stop', 'length']),
  })
  .strict();
export async function scoreTransfer([input, labels, events], adapter) {
  const tasks = packet.parse(input);
  const rows = events.slice(0, -1);
  if (digest(rows) !== events.at(-1)?.commit) throw Error('Receipt mismatch');
  const original = rows.map((r) => r.base);
  const base = [input, labels, [...original, { commit: digest(original), elapsedMs: events.at(-1).elapsedMs }]];
  // Validate the original arms independently before comparing the new one.
  const report = await score(...base, adapter);
  const disagreement = await testDisagreement(base, adapter);
  const focused = [],
    ledger = [];
  let extraCalls = 0,
    extraTokens = 0,
    local = 0;
  for (const t of tasks) {
    const seq = rows.filter((r) => r.base.id === t.id);
    const answers = labels.find((k) => k.id === t.id).answers;
    let prior = initial(t),
      other = initial(t);
    await driveTransfer(
      t,
      adapter,
      async (p, _, m, i) => {
        const r = seq[i];
        const c = call.parse(m === 'focused' ? r.extra.call : r.base.calls[m]);
        if (c.prompt !== digest(p)) throw Error('Prompt mismatch');
        return c;
      },
      ({ base, extra }, states, view) => {
        const { i } = base,
          r = seq[i];
        const elapsed = z.number().nonnegative().parse(r.extra.local);
        if (
          !isDeepStrictEqual({ ...extra, local: elapsed }, r.extra) ||
          !isDeepStrictEqual({ ...base, local: r.base.local }, r.base)
        )
          throw Error('State mismatch');
        const prev = answers[i - 1]?.state ?? initial(t);
        const m = mark(
          t,
          i,
          answers[i],
          view,
          prior,
          prev,
          extra.call ? [extra.call] : [],
          extra.status.valid,
          extra.status.blocked,
        );
        m.ms += elapsed;
        local += elapsed;
        if (extra.call) {
          extraCalls++;
          extraTokens += m.input + m.output;
        }
        focused.push(m);
        ledger.push(mark(t, i, answers[i], states.ledger, other, prev, [], base.valid.ledger));
        prior = view;
        other = { ...states.ledger };
      },
    );
  }
  return {
    ...report,
    calls: report.calls + extraCalls,
    tokens: report.tokens + extraTokens,
    focusedLocalMs: local,
    focusedVsLedger: compare(ledger, focused),
    disagreement: { flags: disagreement.flags, versusLedger: disagreement.versusLedger },
    policies: { ...report.policies, combined: disagreement.summary, focused: aggregate(focused, 8) },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(
    JSON.stringify(
      await scoreTransfer(read(process.argv[2]), await import(pathToFileURL(resolve(process.argv[3])).href)),
      null,
      2,
    ),
  );
