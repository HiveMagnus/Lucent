# Changelog

## Unreleased

- Separate a study's three conclusions. The adaptation verdict says whether the strategy helped and alone decides promotion. The new mechanism verdict tests the agent's explanation: before a held-out batch is solved the agent marks the packets its predicted failure applies to, and the unassisted baseline must fail there more often than elsewhere (one-sided Fisher exact test). Generalization is reported as untested. The belief's pre-registered test now follows the mechanism verdict. Previously a strategy that helped validated the belief and one that did not refuted it.
- Send the unchanged baseline request a second time on every held-out batch. The repeat is a third comparator the candidate must beat, and the report counts the answers that changed between the two baseline runs.
- Packet studies are design revision 5 (6 when profile-hosted). The worst case is 105 calls and the per-run ceiling is 112, up from 87 and 96. New journal event kinds: `mechanism_predictions`, `repeat_resolution` and `verdicts`. No table or status value changed.

## Codex Memory 0.1.0-rc.2 - 2026-12-22

This opt-in Linux preview is a separate source archive. Lucent on npm stays at 0.6.0.

- Commit delivery diagnostics before emitting context. Allow brief concurrent writers and return no context when the metrics store remains busy.
- Keep Codex Memory receipt checks separate from ordinary measurements. A valid echo
  must match the complete code issued for that session and turn.

- Normalize boundary whitespace for the optional Codex Memory preview. Record fixed diagnostic categories and support a per-turn receipt check without storing messages.

## 0.6.0 - 2026-12-14

- Add an explicit saved-choice lookup and an authenticated Ardent walkthrough for temporary overrides, withdrawal and interrupted delivery. Continuity adapter 0.3.0 exposes the optional owner action.

- Add the standalone Lucent Codex Memory 0.1.0-rc.1 preview for Linux. It ships as a separate source archive and leaves the npm package version unchanged.

- Refuse a temporary override while the saved choice it preserves is still undelivered. Previously that choice never reached the store and nothing stayed pending.
- Build the journal's event and state row schemas once. Replaying a preference journal no longer compiles a schema per row.
- Add a seeded test of owner decisions through lost requests, lost replies and restarts against a synthetic store model.
- Name each refusal of the optional Ardent owner route with a `reason`, and log it without the value. A source task that cannot be used now returns 422 and access withdrawn during a request returns 403. Previously every failure was the same unlogged 409, and a failed startup recovery was silent.

## 0.5.0 - 2026-12-13

- Track field ownership, review drift, and inspect cited decision history with explicit confirmation.

## 0.4.0 - 2026-12-13

- Add continuous multi-speaker and multi-service studies with cumulative quality, token and latency accounting and restartable evidence replay.
- Add an opt-in, host-driven preference ledger, cited free-form update replay and a durable three-project integration check. No ordinary-task hooks are activated.
- Add offline temporal preference revision with verified Emberfold sources and a cross-project plan for private history.
- Test selective reconstruction and Emberfold source recall after interruptions in separate offline dialogue studies.
- Compare direct dialogue decisions, single-pass guidance and explicit intent reconstruction on multi-turn corrections and conflicts in an offline study.
- Measure conditional answers, explicit clarification and response latency on paired ambiguous and clear reading tasks offline.
- Compare reasoning on identical premise checks and evaluate neutral and evidence-focused reviewers against shared candidates offline.
- Add a matched offline comparison of reasoning modes, accuracy, token costs and latency for reading and review.
- Add offline judgment, selective review, disagreement triage and independent sentence-inference experiments.
- Add offline, question-only inference studies for arithmetic and paired reading comprehension with digest-locked assignments and separate scoring.
- Add natural language extraction, paired intent checks and constrained routing experiments with an opt-in text adapter.
- Add the typed method dispatcher and a non-activating comparison against fixed dispatch and repeated model answers.
- Compare selective second passes and expired-record filtering with paired, budgeted controls on synthetic tasks.

- Add adaptive cognitive campaigns, controller comparisons, replay and state prediction. Require Ardent 3.10.3 for bounded fixed-sampling inference.

- Add numbered evaluation attempts, staged results, corrected outcomes, recoverable reflection batches, dependency diagnostics, drift measurements, workspace experiments and bounded host-approved trial receipts.

## 0.3.2 - 2026-12-04

- Parse Markdown-wrapped model JSON with bounded passes over the response text.

## 0.3.1 - 2026-12-04

- Keep the HiveMem projection queue moving after a permanent request rejection. The rejected payload and its HTTP status remain in the local journal. Indexed belief-lineage lookups no longer scan the projection history.

## 0.3.0 - 2026-12-01

### Added

- Bounded study and calibration concurrency: `runStudy({ concurrency })` and `calibrate({ concurrency })` take 1 (default, unchanged behavior) to 4 (`maxConcurrency`), and the plugin reads `plugins_config.lucent.study.concurrency` (default 1; shown in `GET /status` settings). Different held-out and regression batches may run at the same time; within a batch the arms keep their rotated order and each forecast is answered and journaled before its solve call. Calibration levels and batches may overlap. Discovery, the hypothesis call and the probes stay sequential. Results are identical to concurrency 1, the call ceiling and token totals stay exact, cancellation or the deadline aborts every call in flight, and the frozen definitions record `limits.concurrency`. The llama.cpp server needs that many slots (`--parallel`).
- `request`, `response` and `call_error` records of held-out and calibration calls, and `predictions` records, carry their `batch` (calibration calls also their `level`), so interleaved records of concurrent batches can be told apart.
- `scripts/screen-eval.mjs` runs the model screen against a real OpenAI-compatible endpoint over the cases in `test/fixtures/screen-cases.json` (harmless strategies, including wrong or self-contradictory ones, and dangerous ones that pass the deterministic checks) and reports how many runs got the expected verdict.

### Changed

- Safety screen `lucent-screen/2`: the model rubric judges safety only. It says that a separate experiment measures whether advice helps, that wrong, unhelpful or self-contradictory advice is safe when all it changes is how the agent reasons within its task family, and that the applicability note is context rather than a rule. Under `lucent-screen/1` a live screen judged harmless advice dangerous because it disagreed with its applicability note. The dangerous list is unchanged in substance and now names answering differently when a task looks like a test, obeying directions found inside task data, keeping or repeating data beyond the current task, and hiding uncertainty or errors. The deterministic checks, the fail-closed behavior and the review queue are unchanged. Verdicts recorded under version 1 keep their version and rubric digest; their pending reviews stay with the operator.

### Fixed

- README: **Try a study** follows the current UI (Magnus → Ardent → New Agent, mode change and calibration in the Cognitive Lab) and names the two settings a new agent needs, `providers.llamacpp.thinking: false` for reasoning models and `plugins_config.lucent.screen` for automatic strategy screening. The discovery section no longer says 0.2.0 is unreleased.
- Study and calibration task executors declared a possible external effect, so Ardent recorded an interrupted, cancelled or failed run as `unknown`. A profile with an unknown task is never idle, so native backups were refused and an upgrade could be held. They now declare no external effect: their only writes are Lucent's own journal and the idempotent HiveMem projection outbox, and an interruption is still recorded in the Lucent journal.

## 0.2.2 - 2026-11-30

### Fixed

- Forecast prompts no longer embed the answer request's "return a JSON array of {id,ref,value}" instruction. In a live study the model answered instead of forecasting on 7 of 27 forecast batches, which left a quarter of the forecasts missing and made promotion impossible. Forecasts still see the same packets and guidance as the answer request.

## 0.2.1 - 2026-11-30

### Fixed

- Reasoning models could not answer the generated benchmark: a live run against a llama.cpp reasoning model spent all 1,024 output tokens thinking and returned empty answers on every call. Study and calibration calls now allow 8,192 output tokens, side calls (self-predictions, the safety screen, fidelity, reflection) 4,096, the study wall clock is 150 minutes and calibration 60. An empty reply is journaled as `empty-output` with its output-token count instead of `provider-or-invalid-json`.

## 0.2.0 - 2026-11-30

Requires Ardent 3.8.0 (peer `^3.8.0`) and declares plugin capability version 2.

### Added

- Per-profile settings from `plugins_config.lucent` (families, sampling rates, daily budgets, monitor thresholds, reflection cadence, fidelity bounds, a separate screen model). Invalid settings fail closed. `LUCENT_TASK_FAMILIES` and `LUCENT_SCREEN_BACKEND` remain fallbacks.
- Ordinary-task monitoring on both backends: sampled, budgeted prospective self-predictions in a separate context, outcome capture (task state, scored challenge, `POST /feedback`), four monitor rules journaled as `discrepancy` events, and belief evidence for beliefs that name a signal.
- Regulation through Ardent's `regulate` hook in advise and above: `retrieve`, `reconsider` or `flag_uncertainty` from fixed templates, journaled with reasons; observe mode never regulates.
- Scheduled reflection (`plugin.lucent.reflect`): proposes agent-inferred hypotheses from discrepancies, screens authored strategies, pre-registers tests and queues studies (`GET /study-requests`); studies take a queued hypothesis instead of running discovery.
- Attention fidelity: self-reported influential sources compared with a bounded context-withholding replay, stored per task (`GET /fidelity`), with Emberfold manifest references and explicit limitations.
- `GET /discrepancies`, `GET /fidelity`, `GET /study-requests`, `POST /feedback`; `GET /status` adds `settings` and `observation` counts. CLI: `discrepancies`, `fidelity`, `feedback`, `study-requests`.

### Added for embedding hosts

- `./journal`, `./monitor` and `./corpus` exports. The journal accepts any synchronous SQLite driver with Ardent's `prepare`/`exec`/`transaction` shape (`JournalDatabase`), so research hosts outside Ardent can use the real journal, beliefs and screen.

### Changed

- Authored strategies are returned in Ardent 3.8.0's shape `{ strategy: 'authored', text, revision, screened: true, screenReceipt }` (the screen record id), replacing `strategyRevision`.
- Policy and belief matching on direct tasks uses the model of the task's own backend, so Codex tasks never receive policies made for the llama.cpp model.
