import { z } from 'zod';
import { digest } from '../dist/research.js';
import { decisionField } from '../dist/decision-intent.js';
import { commitmentPrompt as decisionPrompt, commitmentFormat as decisionFormat } from '../dist/commitment.js';
export const packet = z
  .array(
    z
      .object({
        id: z.string().regex(/^[a-f0-9]{32}$/),
        spec: decisionField,
        statement: z.object({ current: z.string(), candidate: z.string(), message: z.string() }).strict(),
      })
      .strict(),
  )
  .min(1)
  .max(256);
export async function run(input, ask, log) {
  const tasks = packet.parse(input),
    rows = [],
    start = performance.now();
  async function worker() {
    while (tasks.length) {
      const t = tasks.pop(),
        call = await ask(decisionPrompt(t.spec, t.spec.owner, t.statement), decisionFormat);
      const row = { id: t.id, call };
      log(row);
      rows.push(row);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  log({ commit: digest(rows), elapsedMs: performance.now() - start });
}
