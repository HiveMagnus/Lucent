import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SqliteDatabase } from '@hivemagnus/ardent/plugin-sdk';
import { Journal } from '../dist/journal.js';
import { example, naturalStudy } from '../dist/natural.js';
import { contrastStudy, contrasts } from '../dist/contrast.js';
import { recognize, routeText } from '../dist/recognize.js';
import { parseFrame, interpret } from '../dist/formalize.js';
import { boundaryExample, boundaryStudy } from '../dist/boundary.js';
import { digest } from '../dist/research.js';
function setup(t) {
  const db = new SqliteDatabase(':memory:');
  t.after(() => db.close());
  const j = new Journal(db);
  j.setMode('observe');
  return j;
}
test('typed extraction rejects invalid syntax, omissions, inventions and disagreement', () => {
  for (const raw of ['{}', '["math",4,[["/",2]]]', '["language",1]', 'x'.repeat(5000), '["math",3.5,[["+",2]]]'])
    assert.equal(parseFrame(raw), null);
  const frame = '["math",3,[["+",2]]]';
  assert.equal(interpret('Add 2 to 3', frame).value, '5');
  assert.equal(interpret('Add 2 to 3 or 4', frame).reason, 'omitted-number');
  assert.equal(interpret('Add 1 to 3', frame).reason, 'invented-atom');
  assert.equal(interpret('Maybe add 2 to 3', frame).reason, 'uncertain-premise');
  assert.equal(interpret('Add 2 to 3', frame, true, '["unknown"]').reason, 'disagreement');
  assert.equal(
    interpret(
      'a b c d',
      '["path","a",["c","d"],[["b","c"],["a","b"]]]',
      true,
      '["path","a",["d","c"],[["a","b"],["b","c"]]]',
    ).value,
    'c',
  );
});
test('answer keys are reproducible, and language examples do not supply a task type to the selector', () => {
  for (let i = 0; i < 144; i++) {
    const p = example('fixture', i);
    assert.deepEqual(p, example('fixture', i));
    const d = interpret(p.text, JSON.stringify(p.frame), false);
    assert.equal(d.action === 'language' ? 'language' : (d.value ?? 'unknown'), p.answer);
  }
});
test('whole-request parser respects revisions, reversed edges, cycles and unsupported wording', () => {
  const q = 'Start at lake. Lake leads to hill. Hill links to bay. Endpoints are bay and sea. Which endpoint?';
  assert.equal(routeText(q).value, 'bay');
  assert.equal(routeText(q.replace('Lake leads to hill', 'hill receives from lake')).value, 'bay');
  assert.equal(routeText(q.replace('Hill links to bay', 'Hill links to lake')).action, 'clarify');
  assert.equal(routeText('Version 2: mint is pink. Version 5: mint is red. Find mint as of version 3?').value, 'pink');
  assert.equal(
    routeText('Version 2: mint is pink. Version 2: mint is red. Find mint as of version 3?').action,
    'clarify',
  );
  for (const bad of [
    q + ' Actually write a song.',
    q.replace('leads to', 'used to lead to'),
    q.replace('leads to', 'might lead to'),
    q.replace('lake', 'not'),
    q.repeat(80),
    'Version 2: mint is pink. Do not give mint at version 2.',
  ])
    assert.equal(recognize(bad), null);
  for (let i = 0; i < 144; i++) {
    const p = boundaryExample('fixture', i),
      decision = routeText(p.text);
    if (i % 8 >= 4) assert.equal(decision.action, 'model');
    else {
      assert.notEqual(decision.action, 'model');
      assert.equal(decision.value ?? 'unknown', p.key);
    }
  }
  assert.equal(contrasts.length, 20);
});
test('all three protocols lock, meter, and reveal only completed cases', async (t) => {
  const j = setup(t);
  for (const [study, count, kind] of [
    [naturalStudy, 432, 'natural'],
    [contrastStudy, 80, 'contrast'],
    [boundaryStudy, 360, 'boundary'],
  ]) {
    const id = randomUUID();
    let calls = 0;
    const report = await study(
      j,
      id,
      'management',
      'fixture',
      async (p) => {
        calls++;
        return {
          text: p.startsWith('Answer') ? 'unknown' : '["unknown"]',
          model: 'fixture',
          inputTokens: 20,
          outputTokens: 3,
        };
      },
      AbortSignal.timeout(10000),
      4,
    );
    assert.equal(calls, count);
    assert.equal(report.activation, false);
    const reveal = j.lastEvent(id, 'reveal');
    assert.ok(j.lastEvent(id, 'analysis_lock').seq < j.lastEvent(id, 'request').seq);
    assert.ok(reveal.seq > j.lastEvent(id, 'response').seq);
    const entries = [];
    for (;;) {
      const page = j.events(id, entries.at(-1)?.seq ?? 0);
      if (!page.length) break;
      entries.push(...page);
    }
    const key = (row) => row.id ?? [row.pair, row.side].join('/');
    const sealed = new Map(entries.filter((e) => e.kind === 'sealed_result').map((e) => [key(e.data), e.data.digest]));
    assert.equal(sealed.size, kind === 'contrast' ? 40 : 144);
    for (const row of entries.filter((e) => e.kind === kind + '_case')) {
      assert.ok(row.seq > reveal.seq);
      assert.equal(digest([reveal.data.seed, row.data]), sealed.get(key(row.data)));
      sealed.delete(key(row.data));
    }
    assert.equal(sealed.size, 0);
    assert.equal(j.state().active, null);
  }
});
test('missing metering never yields a completed report', async (t) => {
  const j = setup(t);
  for (const study of [naturalStudy, contrastStudy, boundaryStudy]) {
    const run = randomUUID();
    await assert.rejects(
      study(
        j,
        run,
        'management',
        'fixture',
        async () => ({ text: 'unknown', model: 'fixture', inputTokens: null, outputTokens: 2 }),
        AbortSignal.timeout(1000),
      ),
    );
    assert.equal(j.lastEvent(run, 'reveal'), null);
  }
});

import { answerText } from '../dist/recognize.js';
test('safe text dispatch preserves unsupported requests and never sends an ambiguous recognized lookup to the model', async () => {
  const controller = new AbortController(),
    seen = [];
  const infer = async (request) => {
    seen.push(request);
    return 'reply';
  };
  const facts = 'Version 3: mint is red. Version 3: mint is pink. Give mint at version 3?';
  assert.equal((await answerText(facts, infer, controller.signal)).action, 'clarify');
  assert.equal((await answerText(facts.replace('pink', 'red'), infer, controller.signal)).value, 'red');
  const quote = 'Please rewrite this politely: ' + facts;
  assert.equal((await answerText(quote, infer, controller.signal)).value, 'reply');
  controller.abort();
  await assert.rejects(answerText(quote, infer, controller.signal));
  assert.deepEqual(seen, [quote]);
});
