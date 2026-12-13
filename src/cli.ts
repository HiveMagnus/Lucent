import { z } from 'zod';
import type { ArdentCliCommand } from '@hivemagnus/ardent/plugin-sdk';
import { futureDatePacket } from './challenge.js';
import { modeSchema } from './engine.js';
import { reviewStatusSchema } from './journal.js';

export const lucentCommand: ArdentCliCommand = {
  description:
    'Lucent cognitive, campaigns, replay, pause, resume, cancel-campaign, promote-controller, status, mode, calibrate, study, cancel, evidence, episode, approve-trial, suspend-trial, beliefs, strategies, review, discrepancies, fidelity, feedback, study-requests and rollback (JSON)',
  async run({ config, env, words, print }) {
    const token = env[config.api.token_env];
    if (!token) throw Error('Management token is unavailable');
    const [action = 'status', arg, extra] = words;
    const id = () => z.string().uuid().parse(arg);
    const api = '/api/v1/',
      plugin = api + 'plugins/lucent/';
    let method = 'GET',
      path = plugin + 'status',
      body: object | undefined;
    if (
      ['interventions', 'controllers', 'decisions', 'effectiveness', 'failures', 'simulations', 'replays'].includes(
        action,
      )
    )
      path = plugin + action;
    else if (action === 'campaigns') path = plugin + 'campaigns' + (arg ? '/' + id() : '');
    else if (action === 'cognitive') {
      const study = z
        .enum(['pilot', 'full', 'simulation', 'selective', 'filtering', 'routing', 'natural', 'contrast', 'boundary'])
        .parse(arg);
      method = 'POST';
      path = api + 'tasks';
      body = { prompt: '/lucent cognitive ' + study, idempotency_key: crypto.randomUUID() };
    } else if (['pause', 'cancel-campaign', 'resume'].includes(action)) {
      method = 'POST';
      path = plugin + 'campaigns/' + id() + '/' + (action === 'cancel-campaign' ? 'cancel' : action);
      body = {};
    } else if (action === 'replay') {
      method = 'POST';
      path = plugin + 'replays';
      body = { campaign: id(), caseId: extra, request: crypto.randomUUID() };
    } else if (action === 'promote-controller') {
      method = 'POST';
      path = plugin + 'controllers/' + id() + '/promote';
      body = { generation: z.coerce.number().int().nonnegative().parse(extra) };
    } else if (action === 'suspend-trial') {
      method = 'POST';
      path = plugin + 'trials/' + id() + '/suspend';
      body = {};
    } else if (action === 'approve-trial') {
      method = 'POST';
      path = plugin + 'trials';
      body = {
        revision: id(),
        owner: z.string().min(1).parse(extra),
        model: z.string().min(1).parse(words[3]),
        approve: true,
      };
    } else if (action === 'episode')
      path =
        plugin +
        'episodes/' +
        id() +
        '?after=' +
        z.coerce
          .number()
          .int()
          .nonnegative()
          .parse(extra ?? 0);
    else if (action === 'mode') {
      method = 'PUT';
      path = plugin + 'mode';
      body = { mode: modeSchema.parse(arg) };
    } else if (action === 'study') {
      method = 'POST';
      path = api + 'tasks';
      body = {
        prompt: arg === 'workspace' ? '/lucent study workspace' : '/lucent study evidence-selection',
        idempotency_key: crypto.randomUUID(),
      };
    } else if (action === 'calibrate') {
      method = 'POST';
      path = api + 'tasks';
      body = { prompt: '/lucent calibrate evidence-selection', idempotency_key: crypto.randomUUID() };
    } else if (action === 'challenge') {
      method = 'POST';
      path = api + 'tasks';
      body = { prompt: futureDatePacket, idempotency_key: crypto.randomUUID() };
    } else if (action === 'resolve') {
      method = 'POST';
      path = plugin + 'challenges';
      body = { task: id(), revision: z.string().uuid().parse(extra) };
    } else if (action === 'cancel') {
      method = 'POST';
      path = api + 'tasks/' + id() + '/cancel';
    } else if (action === 'evidence') {
      path =
        plugin +
        'runs/' +
        id() +
        '?after=' +
        z.coerce
          .number()
          .int()
          .nonnegative()
          .parse(extra ?? 0);
    } else if (action === 'memory') {
      path = plugin + 'projections/' + id();
    } else if (action === 'retry-memory') {
      method = 'POST';
      path = plugin + 'projections/retry';
    } else if (action === 'rollback') {
      method = 'POST';
      path = plugin + 'rollback';
      body = { revision: id() };
    } else if (action === 'beliefs') {
      path = plugin + 'beliefs' + (arg ? '/' + encodeURIComponent(z.string().min(1).max(128).parse(arg)) : '');
    } else if (action === 'discrepancies') {
      path =
        plugin +
        'discrepancies' +
        (arg
          ? '?family=' +
            encodeURIComponent(
              z
                .string()
                .regex(/^[a-z][a-z0-9-]{0,63}$/u)
                .parse(arg),
            )
          : '');
    } else if (action === 'fidelity') {
      path = plugin + 'fidelity';
    } else if (action === 'study-requests') {
      path = plugin + 'study-requests';
    } else if (action === 'feedback') {
      // lucent feedback <task-id> correct|incorrect [note...]
      method = 'POST';
      path = plugin + 'feedback';
      const verdict = z.enum(['correct', 'incorrect']).parse(extra);
      const note = words.slice(3).join(' ').slice(0, 500);
      body = { task: id(), correct: verdict === 'correct', ...(note ? { note } : {}) };
    } else if (action === 'strategies') {
      path = plugin + 'strategies';
    } else if (action === 'review') {
      // lucent review [list [pending|approved|rejected|superseded]] | approve <id> [note...] | reject <id> [note...]
      const sub = arg ?? 'list';
      if (sub === 'list') {
        path = plugin + 'reviews' + (extra ? '?status=' + reviewStatusSchema.parse(extra) : '');
      } else if (sub === 'approve' || sub === 'reject') {
        method = 'POST';
        path = plugin + 'reviews/' + z.string().uuid().parse(extra);
        body = { decision: sub, note: words.slice(3).join(' ').slice(0, 1000) };
      } else throw Error('Use lucent review list [status]|approve <id> [note]|reject <id> [note]');
    } else if (action !== 'status')
      throw Error(
        'Use lucent status|mode|calibrate|study|challenge|resolve|cancel|evidence|episode|approve-trial|suspend-trial|beliefs|strategies|review|discrepancies|fidelity|feedback|study-requests|rollback',
      );
    const response = await fetch(new URL(path, 'http://127.0.0.1:' + config.api.port), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      const message = z.object({ error: z.string().max(200) }).safeParse(detail);
      throw Error('Lucent management HTTP ' + response.status + (message.success ? ': ' + message.data.error : ''));
    }
    print(await response.json());
  },
};
