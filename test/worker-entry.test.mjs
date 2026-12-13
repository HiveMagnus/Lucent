import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWorker } from '../scripts/worker-entry.mjs';
import { model, measurement, request } from '../scripts/budget.mjs';
const fixture = {
  model,
  usage: { prompt_tokens: 7, completion_tokens: 2 },
  choices: [{ finish_reason: 'stop', message: { content: ' ok ' } }],
};
const env = { LUCENT_LAB_MODEL_URL: 'https://example.com/v1', LUCENT_LAB_API_KEY: 'fixture-token' };
function files(t) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const args = [join(dir, 'input'), join(dir, 'result'), 'typed'];
  writeFileSync(args[0], JSON.stringify(['fixture']));
  return args;
}
const run = async ([input], ask, log, typed) => {
  assert.equal(typed, true);
  log(await ask(input, { type: 'json_object' }));
  log({ commit: 'done' });
};
test('worker preserves the frozen request, usage and private write-once result', async (t) => {
  for (const limited of [true, false]) {
    const args = files(t);
    const send = async (url, opt) => {
      assert.equal(url.pathname, '/v1/chat/completions');
      assert.equal(opt.redirect, 'error');
      assert.deepEqual(JSON.parse(opt.body), {
        ...request('fixture', false),
        ...(limited ? { max_tokens: 128 } : {}),
        response_format: { type: 'json_object' },
      });
      return Response.json(fixture);
    };
    await runWorker(run, { limited, args, send, env });
    const [r, done] = readFileSync(args[1], 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    assert.deepEqual(r, measurement(fixture, 'fixture', false, r.ms));
    assert.equal(done.commit, 'done');
    assert.equal(statSync(args[1]).mode & 0o077, 0);
    await assert.rejects(runWorker(run, { args, send, env }), /EEXIST/);
  }
});
test('invalid, interrupted and timed out calls never commit or silently retry', async (t) => {
  for (const fail of [
    async () => Response.json({}),
    async () => new Response('', { status: 503 }),
    async () => {
      throw new Error('interrupted');
    },
    async (_, opt) => {
      await new Promise((r) => setTimeout(r, 15));
      opt.signal.throwIfAborted();
    },
  ]) {
    let calls = 0;
    const args = files(t);
    await assert.rejects(
      runWorker(run, {
        args,
        env,
        timeout: 2,
        send: (...a) => {
          calls++;
          return fail(...a);
        },
      }),
    );
    assert.equal(calls, 1);
    assert.equal(readFileSync(args[1], 'utf8'), '');
  }
});
test('the shared runner loads each retained command without starting a provider', async () => {
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(new URL('../scripts/', import.meta.url)).filter((s) => s.endsWith('-worker.mjs'));
  assert.ok(files.length >= 14);
  for (const f of files) await import('../scripts/' + f);
});
