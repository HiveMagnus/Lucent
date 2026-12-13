import { z } from 'zod';
import type { Journal } from './journal.js';

const authorization = z.object({
  owner: z.string(),
  model: z.string(),
  authored: z.string(),
  expires: z.number().int(),
  generation: z.number().int(),
});
const week = 7 * 24 * 3600 * 1000;

/** Only an already promoted local policy can be trialled. No report import or text admission. */
export function authorizeTrial(j: Journal, revision: string, owner: string, model: string, now: number) {
  return j.db.transaction(() => {
    const state = j.state(),
      policy = j.policy(revision);
    if (
      state.active !== revision ||
      state.mode !== 'automatic-within-policy' ||
      !policy?.authored ||
      policy.scope !== 'conversation-style' ||
      policy.owner !== owner ||
      policy.model !== model ||
      !j.strategyEligibility(policy.authored).eligible ||
      j.lastEvent(revision, 'trial_authorized')
    )
      throw Error('No eligible local policy');
    const receipt = { owner, model, authored: policy.authored, expires: now + week, generation: state.generation };
    j.append(revision, 'trial_authorized', receipt);
    return receipt;
  })();
}
export function suspendTrial(j: Journal, revision: string, reason: string) {
  return j.db.transaction(() => {
    if (
      j.state().active !== revision ||
      !j.lastEvent(revision, 'trial_authorized') ||
      j.lastEvent(revision, 'trial_closed')
    )
      return false;
    j.append(revision, 'trial_closed', { reason });
    j.rollback(revision);
    if (j.state().mode !== 'off') j.setMode('observe');
    return true;
  })();
}
export function checkTrial(j: Journal, model: string, now: number) {
  const state = j.state();
  if (!state.active) return null;
  const revision = state.active,
    event = j.lastEvent(revision, 'trial_authorized');
  if (!event || j.lastEvent(revision, 'trial_closed')) return null;
  const receipt = authorization.parse(event.data);
  const reason =
    now >= receipt.expires
      ? 'expired'
      : model !== receipt.model
        ? 'model-changed'
        : state.mode !== 'automatic-within-policy' || state.generation !== receipt.generation
          ? 'mode-changed'
          : !j.strategyEligibility(receipt.authored).eligible
            ? 'ineligible'
            : null;
  if (reason) {
    suspendTrial(j, revision, reason);
    return null;
  }
  return { revision, ...receipt };
}
export function reserveTrial(j: Journal, model: string, owner: string, task: string, now: number) {
  return j.db.transaction(() => {
    const trial = checkTrial(j, model, now);
    if (!trial || trial.owner !== owner) return null;
    const { revision, authored } = trial;
    const strategy = j.strategy(authored),
      screen = j.screenFor(authored);
    if (
      !strategy ||
      !screen ||
      strategy.owner !== owner ||
      strategy.model !== model ||
      strategy.scope !== 'conversation-style'
    )
      return null;
    const rows = z
      .array(z.object({ task: z.string() }))
      .parse(
        j.db
          .prepare(
            "SELECT json_extract(payload,'$.task') task FROM lucent_events_v1 WHERE run=? AND kind='trial_admission' LIMIT 20",
          )
          .all(revision),
      );
    if (rows.length >= 20 || rows.some((row) => row.task === task)) return null;
    j.append(revision, 'trial_admission', { task, number: rows.length + 1 });
    if (rows.length === 19) suspendTrial(j, revision, 'limit');
    return {
      strategy: 'authored' as const,
      revision,
      text: strategy.text,
      screened: true as const,
      screenReceipt: screen.id,
    };
  })();
}
