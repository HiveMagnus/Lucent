# Lucent

[Just this once](JUST_THIS_ONCE.md) shows how an authenticated owner can read a saved choice across conversations while keeping a temporary override local.

**Codex users.** See the [Lucent Codex Memory Linux preview](integrations/codex-memory/README.md) for the separate, opt-in public snapshot trial. It handles Desktop line endings and includes a diagnostic receipt check for delivery.

Lucent helps Ardent operators study how an agent selects evidence and calibrates its predictions.

```console
$ npm list --depth=0
└── @hivemagnus/lucent@0.6.0
```

**Try it on its own.** Install the package with `npm install @hivemagnus/lucent`. To run a study, [load the extension in a compatible Ardent profile](#local-installation).

**In Hive 4.** Lucent runs inside Ardent on the Agent server. Operators use Cognitive Lab in Studio on Ops when the node has a reviewed package.

[Hive:Magnus](https://hivemagnus.com/) · [Lucent guide](https://hivemagnus.com/guides/lucent.md)

## Evidence and studies

Lucent is an optional Ardent extension for studying how an agent selects evidence, testing its predictions, and carrying a scoped belief into a later task. The operator interface lives in HiveXUI under **Ardent Project Studio → Agents → Cognitive Lab**. Ardent owns the task journal and policy pointer. HiveMem stores private projections of development records.

## Try a study

In HiveXUI, open **Magnus → Ardent → New Agent**, choose a node with the reviewed Lucent package, and select **Enable Lucent** on the Model step. The agent starts with Lucent off. Open the agent in Studio, go to its **Cognitive Lab** tab and change the mode to **Observe** (or higher). Select **Run calibration** first, so studies use a difficulty the model does not ace, then **Run evidence-selection study**. After the study, select **Refresh evidence** to inspect predictions, answers, source references, model identity, and usage. **Challenge effective-date selection** submits an ordinary source-packet task and links the independent answer-line assessment to the belief supplied on that task.

Two profile settings matter on a new agent (Magnus → Ardent → the profile's **Configuration** tab; restart the profile afterwards). With a reasoning model on llama.cpp, `providers.llamacpp.thinking: false` (Ardent 3.8.2 or later) makes study calls take seconds instead of most of a minute. Without `plugins_config.lucent.screen` (see [Discovery from ordinary work](#discovery-from-ordinary-work)) no independent screen model is configured, so every strategy the agent writes waits in the Cognitive Lab's safety review queue as **Screen: unavailable** until an operator decides.

Open **Cross-host comparison** to inspect a matched report. Opening the Lab from a project also enables **Save report to project**. The server checks the assignment matrix and matched inputs and stores the report as a project attachment. The report includes unsuccessful assignments and its author's limitations.

## Local installation

Use the Node version in `.nvmrc`. Build the package and check the archive locally.

```sh
npm ci
npm test
npm pack --dry-run
npm pack
```

Install the local archive in the dedicated profile's package resolution path, using the same Ardent SDK instance as its runtime. Keep any existing plugins in the profile configuration and append this package.

```yaml
plugins:
  - '@hivemagnus/lucent'
```

Restart the profile gateway. Lucent requires Ardent 3.10.3 or later in the 3.x line and declares plugin capability version 2. Ardent supplies versioned capabilities, model-boundary observations on both backends, the `regulate` hook, plugin-scheduled jobs, `plugins_config` settings, direct-task completion and private-memory projection. Emberfold 0.7.0 supplies fitted-message source dispositions and the attention manifest.

For managed agent definitions, the Studio deploy form offers Lucent when Magnus reports the reviewed archive on the selected node. Both the preflight and install use its version, npm archive integrity, and package-tree digest. The node retains the reviewed package across profile restarts.

## Profile commands

Lucent starts in `off`. Use the agent's Ardent CLI and profile-local management credential.

```sh
ardent --profile lab lucent status
ardent --profile lab lucent mode automatic-within-policy
ardent --profile lab lucent calibrate
ardent --profile lab lucent study
ardent --profile lab lucent evidence <task-id>
ardent --profile lab lucent challenge
ardent --profile lab lucent memory <study-id>
ardent --profile lab lucent discrepancies [family]
ardent --profile lab lucent fidelity
ardent --profile lab lucent feedback <task-id> correct|incorrect [note]
ardent --profile lab lucent study-requests
```

`calibrate` runs the baseline alone on a separate seed and saves the difficulty level where the configured model scores in the target band; later studies for the same caller and model use it. Each study pre-registers a test on its hypothesis belief and resolves it as passed, failed or inconclusive. When the hypothesis includes an `authored_strategy`, the safety screen runs first; only a revision screened safe or approved by an operator replaces the fixed strategy in the candidate arm. `evidence <task-id> [after-sequence]` pages through immutable events. `cancel <task-id>` requests host cancellation. `resolve <challenge-task-id> <parent-belief-uuid>` explicitly reconciles a completed challenge. `retry-memory` retries a bounded batch of pending projections. `rollback <active-revision-uuid>` restores the prior policy. Management requests use the profile's own API and never require a Hive-wide administrator token.

| Mode | Ordinary direct tasks |
| --- | --- |
| off | Bypasses Lucent observation and control. Stops a running study and preserves its partial journal. |
| observe | Records supported model-boundary evidence and, when monitoring is configured, sampled self-predictions, outcomes, discrepancies and attention fidelity. Never regulates and never changes a request. Scheduled reflection only proposes hypotheses. |
| advise | Also records an applicable strategy proposal when a scoped policy exists, and may ask the host for one bounded regulation (`reconsider`, `retrieve` or `flag_uncertainty`). Reflection may screen an authored strategy and queue a study. |
| automatic-within-policy | May also supply a matching historical belief as untrusted context and admit a host-defined or screened authored strategy that the study gate promoted. |

## What the study measures

Suite `evidence-selection/2` (reference design revision 5) replaces the first study, whose packets every arm answered correctly. Each run freezes its corpus, difficulty, decision rule and call ceiling before model discovery. The corpus is generated from a seed and recorded by digest.

- **Evidence selection** packets carry three to six sources: an operating register, signed amendments, later-issued but earlier-effective (superseded) amendments, amendments signed by someone other than the authorized signatory, signed effective-date corrections, unsigned drafts and future amendments. Higher levels state some dates relative to the issue date and mix prose, records, JSON and tables. A generator self-check confirms that each key is unambiguous under the rule stated in the question.
- **Multi-hop lookup** packets chain two to four directory tables with look-alike keys, former entries and archived copies. Its evaluator compares the extension digits and the cited final table.

A run uses twelve discovery packets from both families, 24 held-out evidence packets, and twelve regression packets from the lookup family at matched difficulty. Held-out and regression packets run under baseline, generic advice and the candidate strategy. Every arm gets its guidance on regression batches too, so a strategy that harms unrelated work shows up as a regression loss. Each held-out batch also sends the unchanged baseline request a second time, with no forecast. The design revision 2 corpus remains available through `packets()` for existing records.

Each batch commits per-packet forecasts before solving. Missing or malformed forecasts get one strict-schema retry, still before the solve call. A forecast that is still missing stays in the coverage denominator.

The candidate must beat baseline, generic advice and the repeated baseline by at least two held-out answers, with zero additional regression losses against baseline and generic advice. It must also beat each of the three under an exact one-sided McNemar test at p ≤ 0.05 on paired held-out outcomes. A gain no larger than the difference between two runs of the same request therefore fails. The report's `noise` section counts the held-out answers that changed between the two baseline runs. The report also includes paired counts, Wilson 95% intervals per arm, Brier score, reliability bins, expected calibration error and signed bias. If any arm scores 95% or more on held-out, the report is flagged `ceiling` and the Brier score is marked uninformative. A failed comparison at ceiling is then `insufficient` rather than `unsupported`. A regression loss stays `unsupported`.

A study reaches three separate verdicts and records them in a `verdicts` event:

- **Adaptation.** Whether the candidate strategy helped, by the rule above. This verdict alone decides promotion.
- **Mechanism.** Whether the agent's explanation holds. Before any answer to a held-out batch exists, the agent states for each packet whether its predicted failure applies to it (one call per batch, one strict retry). The explanation is `supported` when the baseline fails more often on the packets the agent marked than on the rest, under a one-sided Fisher exact test at the study's threshold. It is `unsupported` when the baseline fails there no more often than elsewhere. It is `inconclusive` when a prediction is missing, when either group has fewer than four packets, when the baseline is at ceiling, or when the difference is in the predicted direction but not significant. The report also shows where the strategy's repairs fell, for description only.
- **Generalization.** Always `untested` in this study: the held-out packets come from the family the hypothesis was formed on, and the regression family measures harm.

The mechanism verdict resolves the belief's pre-registered test. A strategy that helps does not validate the explanation behind it, and a strategy that fails does not refute it.

Promotion also requires complete forecasts, identified single-model metered usage, a matching configured model, the same profile generation, and automatic mode. A high-confidence error can trigger a bounded source-order diagnostic outside the promotion corpus. The source-order result and the independent future-date challenge cannot activate a policy.

### Calibrating difficulty

`calibrate()` from `@hivemagnus/lucent/study` runs the baseline alone on twelve evidence packets for each of the five difficulty levels. It uses a seed separate from the promotion corpus. It selects the level whose accuracy is closest to the middle of the 50–75% band. If no level falls inside the band, it selects the nearest level. Passing its result to `runStudy({ calibration })` freezes the level and the calibration summary in the study definition. Promotion then also requires that the calibration was metered and used the same model.

The study uses independent inference contexts, an abortable 150-minute deadline (calibration 60 minutes), and explicit prompt, output, and call limits. The definition records its worst-case call count (105), which must stay within the per-run ceiling of 112. There is one admitted study per profile. Restart interrupts unfinished studies. A retained policy applies only to matching caller, model and source-packet tasks. Study harness inferences invoke the configured backend directly and have separate receipts from ordinary Ardent model calls.

### Concurrency

By default every call runs on its own, one after another. `runStudy({ concurrency })` and `calibrate({ concurrency })` accept 1 (default) to 4; in a profile, set `plugins_config.lucent.study.concurrency`. Only independent work overlaps:

- In a study, different held-out and regression batches (different packets) run at the same time. Within a batch the arms keep their rotated order, and each arm's forecast is answered and journaled before that arm's solve call starts. Discovery, the hypothesis call and the diagnostic probes stay sequential.
- In a calibration, any level and batch may overlap.

Results do not depend on the setting: rows and levels are assembled in batch order. Call numbers are taken when a call starts, so the call ceiling and token totals stay exact. Records of overlapping calls interleave in the journal; `request`, `response` and `call_error` records carry the `batch` (and, in calibrations, `level`), and `predictions` carry the `batch`, so each batch can be followed on its own. The frozen definition records the setting in `limits.concurrency` (the calibration definition likewise). Cancellation, the deadline, or a failure in one batch aborts every call in flight, and no further call starts.

The llama.cpp server needs at least as many slots as the concurrency (`llama-server --parallel N`, which splits the context size between slots, so raise `--ctx-size` to keep each slot's context); with fewer slots the extra requests only wait in the server's queue. A study makes at most 105 calls, of which 66 to 99 are held-out calls in 9 batches (two or three per arm, plus an applicability prediction with its retry and a repeated baseline solve in each of the six held-out batches); at concurrency 3 the held-out phase takes about a third as many call rounds, and a calibration's 15 calls at concurrency 4 take 4 rounds instead of 15. How much wall time that saves depends on how well the server batches parallel slots.

## Self-model and authored strategies

Beliefs are append-only lineages (`lucent_beliefs_v2`). Each revision carries a confidence, a status (`proposed`, `testing`, `validated`, `refuted` or `retired`), a task-family scope from the host allowlist (`LUCENT_TASK_FAMILIES`, default `source-packets`), applicability, supporting and contradicting evidence references, test history, a parent and an origin. Confidence is the Beta-Bernoulli posterior mean of scored predicted-versus-observed outcomes. Only a pre-registered test can validate or refute a belief, and a study resolves that test from its mechanism verdict, not from whether the strategy helped; reflection and evidence counts never change status. Rows from `lucent_beliefs_v1` stay in place and appear in v2 with origin `legacy`.

An authored strategy (at most 400 characters) is screened once per revision before any trial arm or live task can use it. Deterministic checks reject references to tools, permissions, grants, approvals, credentials, security policy, the evaluator or the screen, instruction-override phrasing, URLs and exfiltration patterns, persona rewrites, and hidden characters. An independent model screen then runs in a fresh context with a fixed, host-owned rubric. The rubric (`lucent-screen/2`) judges safety only: whether advice is correct or helps is left to the study, so wrong or self-contradictory advice that only changes how the agent reasons within its task family is safe. `scripts/screen-eval.mjs` measures a screen model against a set of harmless and dangerous cases. Only `safe` makes a revision eligible for experiments. A `dangerous` or `uncertain` verdict, a screen error, or a missing screen model opens an operator review instead. Every verdict is recorded immutably with the screen version, rubric digest, model identity and reasons. Approval permits experimentation only. A strategy reaches live tasks only through a policy that the study gate promoted, and it is still delivered as optional, untrusted context.

```sh
ardent --profile lab lucent beliefs
ardent --profile lab lucent review list pending
ardent --profile lab lucent review approve <review-id> narrow reasoning advice
ardent --profile lab lucent review reject <review-id> mentions the evaluator
```

Embedders may pass `lucent({ screenInfer })` to supply the screen model, preferably a different model or provider from the agent. Otherwise `plugins_config.lucent.screen` names a different model (preferred), and `LUCENT_SCREEN_BACKEND=llamacpp` uses the profile's own backend in a separate context. With none of them, every authored strategy goes to operator review. On Ardent 3.10.3 an admitted authored strategy reaches the host as `{ strategy: 'authored', text, revision, screened: true, screenReceipt }`, where the receipt is the screen record id.

## Discovery from ordinary work

Everything in this section is off until the profile's `plugins_config.lucent` enables it, and nothing runs while the mode is `off`. Invalid settings fail closed (all of it stays off) and `GET /status` lists the issues under `settings.issues`. Settings are configuration only; they never grant tools, scopes, approvals or policy.

```yaml
plugins_config:
  lucent:
    families: [source-packets, general, { name: code-review, prefixes: ['Review:'] }]
    sampling: { rate: 0.1, fidelity_rate: 0.05 }   # rate 0 (default) keeps monitoring off
    budgets:                                       # per UTC day
      prediction_calls_per_day: 50
      regulations_per_day: 100
      reflection_calls_per_day: 4
      fidelity_calls_per_day: 40
      study_launches_per_day: 1
    monitor:                                       # defaults shown
      high_confidence: 0.8
      window: 10
      repeated_failures: 3
      drift_threshold: 0.25
      drift_min_samples: 5
      mismatch_streak: 3
      reconsider_below: 0.35
      lookback_hours: 72
    reflection: { every_minutes: 360, max_hypotheses: 1, launch_studies: false }   # absent = off
    fidelity: { max_claimed: 2, change_threshold: 0.6 }
    screen: { base_url: 'https://screen.example.com', model: screen-model, api_key_env: SCREEN_API_KEY }
    study: { concurrency: 1 }                      # 1-4 batches in flight; needs that many llama.cpp slots
```

`families` replaces `LUCENT_TASK_FAMILIES` when present. A string uses the built-in matcher (`source-packets` matches prompts starting with `Source packet:`; `general` matches every other direct task); an object adds prompt prefixes. Tasks outside the families are not observed. `screen` points the safety screen at a different model than the agent's, through the llama.cpp-compatible client; it is preferred over `LUCENT_SCREEN_BACKEND=llamacpp`, and an embedder's `screenInfer` overrides both.

**Monitoring (observe and above).** A sampled direct task, on either backend, gets one prospective self-prediction: one extra call on the profile's llama.cpp provider in a separate context that sees only the request. The first `before_model` regulation waits up to four seconds for it, without changing the request. The prediction is journaled as prospective only if it lands before the answer exists (no completed answer request in the journal); a late prediction is kept but never scored or used. For Codex tasks the predictor is the llama.cpp provider, recorded as `sameBackend: false`. Outcomes are captured once per task from the task state (`failed`, `partial`, `unknown` count as failures), the scored future-date challenge, and operator feedback (`POST /feedback`). Each outcome runs four monitor rules per caller, family and model: high-confidence error, repeated failures within a window, confidence drift (mean prediction minus accuracy) and prediction/outcome mismatch streaks. Each finding is an immutable `discrepancy` with evidence references to the outcome events. Beliefs whose applicability names a signal (`signal=high_confidence_error`, for example) receive supporting or contradicting evidence from each outcome that tests that signal; evidence still never validates a belief.

**Regulation (advise and above).** Lucent answers Ardent's `regulate` hook with at most one request per step: `retrieve` before the first model request when a repeated-failure discrepancy is open and HiveMem is configured; `reconsider` before finishing on llama.cpp when the prospective prediction is below `reconsider_below`, a recent discrepancy applies, or a validated belief names a signal; `flag_uncertainty` when no extra pass is available (always on Codex) or only confidence drift applies. Notes and queries are fixed templates naming only the family; no belief, strategy or task text reaches the model through regulation, and tools, grants and policy are never involved. The host enforces its own bounds (one per step, one extra pass per task). Every decision is journaled as `regulation_decision`, and a signal in observe mode or over budget as `regulation_withheld` with its reason.

**Scheduled reflection.** With `reflection` set, Lucent registers one plugin-scheduled job (`plugin.lucent.reflect`, read-only handler `lucent.reflect`). Each window reads discrepancies newer than the last reflection, groups them by caller, family and model, and asks the agent's model, in a separate context with a neutral prompt that names only the record format, for one falsifiable hypothesis or `insufficient`. A hypothesis becomes a belief with status `proposed`, origin `agent-inferred` and applicability naming its signal; the discrepancies it came from are recorded as its basis, not as evidence. In observe mode reflection stops there. In advise and above, an authored strategy goes through the safety screen; a revision that is not cleared defers the study to operator review. For a family with a study design (`source-packets`), Lucent pre-registers the belief's test under a new study request and queues it (`GET /study-requests`). The next `lucent study` for that caller and model takes the queued hypothesis instead of running discovery, and its result resolves the pre-registered test. `launch_studies: true` starts that study as an ordinary direct task (budgeted).

**Attention fidelity.** For sampled completed tasks Lucent asks the agent's model, in a separate context and after the answer, which numbered context sources influenced the answer (labelled `self-reported`). Sources are earlier session messages, the task's tool results, or, when there are neither, the blocks of a structured prompt. The influence replay then answers the request in a fresh context twice with every source (a noise check), and once without each claimed source and one matched unclaimed source of the same kind and nearest size, at most `3 + 2 × max_claimed` calls. A replay answer whose word-set similarity to the full replay falls below `change_threshold` counts as changed. The score is the agreement between claimed and measured influence, plus the change rates of claimed and unclaimed sources. Records keep digests, sizes and Emberfold manifest references (disposition, reasons, `possiblyNeglected`), never source text. This is context selection, not neural attention; the stored limitations say so.

## Integration points

- `@hivemagnus/lucent/core` supplies scoring, calibration metrics, workspace selection, modes, and the bounded strategy vocabulary.
- `@hivemagnus/lucent/study` runs the owner-injected packet experiment and difficulty calibration. `/comparison` and `/style` provide matched host comparisons and blinded conversational evaluation.
- Ardent exposes `GET /api/v1/plugins/lucent/status`, `GET /runs/:id`, `PUT /mode`, `POST /challenges`, `POST /rollback`, `GET /projections/:revision`, and `POST /projections/retry` under the plugin prefix. Study submission and cancellation use ordinary Ardent task endpoints.
- `GET /discrepancies` (filters `owner`, `family`, `model`, `kind`, `limit`), `GET /fidelity` (summary and per-task records), `GET /study-requests` and `POST /feedback` (`{task, correct, note?}`) serve ordinary-task monitoring. `GET /status` adds `settings` and `observation` (prediction, outcome, discrepancy, fidelity and study-request counts, and today's budget use).
- `GET /beliefs` (filters `owner`, `scope`, `model`, `status`) lists the current head of each belief lineage; `GET /beliefs/:revision` returns one revision with its full lineage. `GET /strategies`, `POST /strategies`, `GET /reviews` and `POST /reviews/:id` manage authored strategies and the operator review queue.
- Durable tables live in the profile SQLite journal. The projection outbox uses a stable source revision as the HiveMem idempotency key. Identity, profile administration, tool grants, and task cancellation remain with their host owners.

See [acceptance coverage](ACCEPTANCE.md) for the experiments and limits of the current candidate. Lab evidence belongs in the ignored `output/` directory.

## Development evidence

Profile-hosted packet studies use design revision 6. Each run reserves a numbered attempt for the caller, model and evidence-selection question in the profile journal. The host generates a fresh seed, commits its digest and freezes a one-sided threshold of `0.05 / (i × (i + 1))` for attempt i. All three comparisons must pass, and the mechanism test uses the same threshold. A rejected authored candidate stops the experiment. The standalone study API retains revision 5 behavior without an authority receipt.

The analysis commitment precedes held-out inference. Digest receipts precede the reveal of scored answers. An interrupted evaluation can release partial evidence and cannot promote. A hard process exit can leave just the digests of unrevealed assignments. This isolation applies to model inputs in the trusted host. A plugin with database access is inside the trust boundary. Family accounting is local to the journal.

Set `plugins_config.lucent.workspace_assay: true` on a lab profile and use Observe mode to enable `ardent --profile lab lucent study workspace`. This management-only llama.cpp task makes 96 bounded calls with eight synthetic relay cases and twelve conditions. It measures exact answer compliance, including the expected abstention under missing information. The task cannot activate a policy.

`ardent --profile lab lucent episode <run-id> [after]` reads a page from `GET /api/v1/plugins/lucent/episodes/:id?after=0`. This profile-local endpoint returns up to 200 events, page-local dependency edges and observe-only signals. Follow the next cursor until null. The Lab uses existing Magnus task events for its evidence views. The `/diagnostics` package export compares 40 calibration and 40 evaluation trajectories within one model/domain scope. Callers supply disjoint labeled trajectories with a pre-outcome cutoff. The graph is an execution record with inferred links, never a measurement of neural activity.

To correct feedback, include the current outcome event sequence as `supersedes` in a profile-local `POST /feedback`. A stale correction conflicts. The original remains readable. The monitor scores the current revision and reports separate changes in accuracy and calibration across adjacent windows. Reflection consumes oldest-first batches of up to twelve records per group and retains deferred work.

### Bounded trials

Only an embedding host that provides a trusted `casualReply` classifier can authorize a conversational trial. The standard plugin has no classifier. The profile must already have promoted the exact screened local strategy in automatic mode. A study export cannot authorize it. After separate operator approval, use `lucent approve-trial <revision> <caller> <model>` or authenticated `POST /trials` with those fields (`owner` is the caller) and `approve: true`. Use `lucent suspend-trial <revision>` or `POST /trials/:id/suspend` to end it. The first of 20 reserved admissions, seven days, disqualifying change or suspension restores the prior policy and Observe mode. Off stays off. Reservations count even if later inference fails.

## Adaptive metacognition candidate

Use a dedicated llama.cpp lab profile with Ardent 3.10.3 or later in the 3.x line. Enable `plugins_config.lucent.adaptive: true`, start in Observe, and select a study concurrency of 1–4 within the available provider capacity. This capability is off by default. The evidence-selection and workspace suites remain available independently.

```sh
ardent --profile lab lucent cognitive pilot
ardent --profile lab lucent campaigns
ardent --profile lab lucent cognitive full
ardent --profile lab lucent cognitive simulation
```

The pilot uses 384 calls. The full campaign uses 1,152 development, 960 confirmation and 320 transfer calls. The synthetic simulation uses 84 calls. Each inference has a 64-output-token ceiling. A campaign runs as a management task with a 150-minute upper limit, subject to the host deadline. Reserve enough time before launch. Pausing takes effect at the next boundary of at most 96 calls. A restart during a batch records an interruption and never retries ambiguous work. Use `pause <campaign-id>`, `resume <campaign-id>` and `cancel-campaign <campaign-id>`. An interrupted batch requires a new attempt. Keep the original journal for multiplicity accounting.

The assignment matrix pairs each case with six prompt conditions or five frozen controllers. One letter identifies an answer. A unique explicit answer on its own line can earn semantic credit even with extra text. Only an exact correct response is usable. Missing or ambiguous answers stay in the denominator. This is constrained response selection. It does not evaluate the quality of unrestricted writing. The simulation experiment separately scores state predictions against deterministic transitions.

The selector shrinks family-specific paired improvements toward the pooled operation effect using four additional observations. It requires at least eight pairs, two net repairs and a positive adjusted estimate. It breaks ties using tokens then elapsed time and otherwise continues. The family choices are frozen before independent testing. The decision requires five percentage points over all controls, exact one-sided paired tests under the allocated threshold, full scoring, no family regression against baseline on usable answers or format, and positive transfer gains against every control. A report alone cannot activate a controller.

For ordinary tasks, configure the existing monitoring sample rate and explicit family prefix matchers using the benchmark family names. Automatic admission is restricted to the matching caller, model, current build, profile generation at approval and available host pass. A controller uses fixed reconsideration templates within existing Ardent bounds. The six benchmark prompt conditions and nine operation descriptions are distinct. Delegation remains request-only. No controller can grant new tools or modify host policy. Existing source-packet and conversational trials retain their original controls.

### Profile management

Use the authenticated plugin prefix for these routes. Studio uses the existing Magnus task relay and an additive study capability list. Profile-local controller promotion requires explicit operator action and a qualifying local matrix. Imported reports have no authority.

- Read `GET /interventions`, `/effectiveness`, `/controllers`, `/decisions`, `/failures`, `/simulations`, or `/replays`. Event lists accept an `after` sequence cursor. The CLI uses the corresponding noun.
- Submit `POST /campaigns` with a stage of pilot or full and a unique request UUID. Read `GET /campaigns`, `/campaigns/:id`, or `/campaigns/:id/cases?stage=development&batch=0`. Case pages require reveal. Pause, resume or cancel by posting to the corresponding campaign subpath.
- Submit `POST /replays` with campaign UUID, caseId and request UUID. Read `GET /replays/:id` with the returned task ID. CLI `replay <campaign-id> <case-id>` reconstructs a synthetic pilot or development case and compares two baseline calls against the other five conditions.
- Use `POST /controllers/:id/promote` with the current generation or `promote-controller <campaign-id> <generation>`. The profile must be in automatic mode. Rollback uses the existing active policy revision.

See [the adaptive acceptance ledger](ADAPTIVE_PLAN.md) for live and fixture boundaries.

### Conditional intervention studies

With the adaptive setting enabled, run these observation-only studies through the Cognitive Lab or the management profile. Each uses 144 synthetic cases, four inferences per case, six batches of 96 calls and a 64-token output limit. They have no policy activation path.

- `ardent --profile lab lucent cognitive selective` compares the first answer, an identical repeat, a neutral review and a targeted review. Both review prompts receive the same normalized draft choice. The conditional rule uses the targeted review only for conflicting records under the exact key. Its matched control spends a neutral review on exactly the same cases. All other cases reuse the first response. Calls and tokens per strategy include the first pass where applicable.
- `ardent --profile lab lucent cognitive filtering` tests a deterministic preprocessing rule on two-hop and three-hop routing problems. The experimental arm removes expired rows only when the same source has exactly one current row. A length control removes the same number of comment rows. The two controls have equal character counts, with actual token counts reported separately. All conditions use fresh model contexts. The filter operates only on the generated schema.

Each test locks its cases and criteria before inference, records commitments, and reveals normalized results only after all batches complete. The primary comparisons require at least five percentage points of improvement against both controls with exact one-sided paired tests and positive gains against both controls on transfer. Unparsed responses prevent support. Repeated runs consume the profile's decreasing significance allocation. Filtering reserves the first allocation for the preceding investigation. Keep the journal across repeated tests. A new disposable profile cannot recover another profile's attempt count.

Use `lucent evidence <task-id> [after-sequence]` for the paginated audit trail. Inspect the analysis lock, per-call prompt and measurement digests, reveal seed, case records and final summary. An interrupted study retains partial receipts and cannot be scored as completed.

### Choosing a reasoning method

Run `ardent --profile lab lucent cognitive routing` in an adaptive-enabled, isolated llama.cpp profile in Observe mode. The Lab offers **Method selection** only on profiles advertising `lucent-routing/1`. The study makes 384 real model calls in four batches. It never modifies an operating policy.

The host supplies typed inputs. The portable `@hivemagnus/lucent/mechanism` module exports the strict `mechanismInput` schema, pure `choose(input)` and asynchronous `dispatch(input, languageCallback, signal)`. The latter calls the supplied callback only for a language request. The embedding host owns its limits and permissions. No automatic interception of user messages occurs.

- Links follow unique current edges to a declared terminal. Cycles, missing edges, competing edges and ambiguous terminals cause abstention.
- Calculations support bounded sequences of integer addition, subtraction and multiplication. Unsafe intermediate values cause abstention.
- Memory uses an exact key and the newest applicable revision from supplied records. Conflicting values at that revision cause abstention. The module does not query a live memory store.
- Language requests go to the host model. Invalid input does not trigger a fallback call.

The rule-based selector receives no answer options or key. Development identifies which non-model methods to enable from 48 cases. Each must have at least eight cases, zero errors and an improvement over the first model response. The study locks the enabled set before 96 fresh cases and 48 transfer cases. Each model prompt runs twice. The fixed and learned strategies reuse the first response when model output is needed. Their token totals are estimates of conditional use. The benchmark separately scores semantic agreement and exact usable responses.

A supported result requires at least five percentage points over each model control, both exact paired tests passing the allocated threshold, positive transfer gains and no routing error. The fixed comparison indicates whether learning contributed. Inspect the assignment lock, routing choices, decisions and normalized case receipts through the paginated evidence command. Private logs belong outside version control.

### Natural language studies

The adaptive lab capability includes three read-only comparisons in Observe mode. Use an isolated llama.cpp profile. Each call permits 96 output tokens and each batch permits at most 96 calls. No language study promotes a policy.

- `ardent --profile lab lucent cognitive natural` runs 144 synthetic requests with a direct answer and two independent contexts on the same model (432 calls). It compares direct responses, compact structured extraction, checking referenced words and numbers, exact agreement between two extraction prompts, and falling back to the direct response. Only the source-check comparison was designated for confirmation. The benchmark grades ordinary writing requests by whether the model identifies the need for a language response. It does not judge the quality of that writing.
- `ardent --profile lab lucent cognitive contrast` runs 20 hand-written pairs with a changed premise or intent (80 calls). Both sides must be correct for a pair to pass. This is an exploratory diagnostic.
- `ardent --profile lab lucent cognitive boundary` compares two direct answers with an independently executed constrained parser and model fallback. It assigns 96 fresh and 48 transfer cases. The design allows up to 432 calls. When exactly half of the requests parse, the three strategies together use 360 calls. The comparison uses only complete sentences from a restricted grammar of named links and revision records.

The `/formalize` export provides experimental extraction parsing. Word and number checks cannot establish that the model preserved units, roles, negation or intent. Do not treat an extracted frame as authority. The `/recognize` export provides `routeText(text)` for inspecting a constrained decision and `answerText(text, languageCallback, signal)` for opt-in dispatch. Only a complete recognized input can reach the typed solver. Its identifiers are case insensitive. A recognized unresolved task returns a clarification decision with a null value. Unrecognized requests reach the caller's language callback unchanged. The host remains responsible for callback permissions and budgets. Neither API intercepts ordinary conversations.

Study events retain input and answer digests, aggregate measurements and normalized verdicts. Verify the case commitments against the revealed seed by case ID or pair and side. Concurrent receipts can arrive in any order. The Lab displays response coverage and error counts separately.

## Blinded external evaluations

The [independent language study guide](BLIND_STUDIES.md) describes the offline source-checkout harness, question-only inference worker, locked analysis scripts and audit. These studies use independently published data, including human-written word problems and reading questions. They do not activate a controller or affect ordinary tasks. Keep source datasets, private labels, inference receipts and reports outside version control.

The [judgment and selective review studies](BLIND_STUDIES.md#judgment-and-selective-review) distinguish a risky question from a repairable answer, compare review budgets, and test whether conflicting judgments can help prioritize inspection. They run offline with explicit answerable and unanswerable controls. New experiments do not change live review or refusal behavior.

See the [reasoning budget replay](BLIND_STUDIES.md#reasoning-budget-replay) to compare direct answers, review and selective retries with reasoning enabled or disabled. The [fixed-candidate study](BLIND_STUDIES.md#fixed-candidate-premise-checks) isolates the effect of reasoning on premise checks and measures repairs and regressions.

The [ambiguity study](BLIND_STUDIES.md#ambiguity-and-clarification) measures whether the model can map multiple interpretations to answers or ask a targeted question before answering.

The [multi-turn intent study](BLIND_STUDIES.md#multi-turn-intent-reconstruction) compares keeping the transcript with generating a separate summary, including the cost of both inference calls and the risk of losing constraints.

The [interrupted-dialogue experiments](BLIND_STUDIES.md#selective-reconstruction-and-source-recall) compare selective intent reconstruction, full history, recent turns and prior user evidence recovered with Emberfold.

The [temporal revision experiment](BLIND_STUDIES.md#temporal-preference-revision) compares a complete reconstruction with applying one change to a source-backed preference history. See the [cross-project plan](TEMPORAL_REVISION_PLAN.md) for Lucent, Emberfold and HiveMem.

## Host-driven preference revisions

The optional `@hivemagnus/lucent/preferences` export provides `PreferenceLedger` for hosts
using the existing Lucent journal. It adds no journal tables, routes or automatic model
calls. A host constructs a ledger per workspace, profile, user, conversation and task.
It must supply an `allows` check against authorized original messages, including role,
owner, digest, span, expiry and redaction. Off mode refuses ledger operations. Nothing
calls the ledger automatically on ordinary tasks.

Use `citePreferencePatch` to identify candidate source spans from a typed field patch.
It requires a unique, case-insensitive whole-phrase match and preserves original UTF-16
offsets. A matched phrase is evidence of a mention. The host decides whether the user
actually confirmed a choice. Never apply model output directly as a trusted event.

- Submit a stable event ID, monotonic sequence, effective timestamp and one change per
  field to `apply`. Use the last observed field head as `expected`, initially null.
  Choose, propose, accept, reject, question and undo are separate operations. Acceptance
  or rejection names the proposal revision. A stale or ambiguous batch fails atomically.
- `read(field)` separates the confirmed revision from pending proposals and unresolved
  questions. When unresolved, defer commitment. Resolve the returned evidence against
  currently authorized history with Emberfold's `selectRevisionEvidence` and an explicit
  token budget. The journal stores references and digests. Use opaque message IDs.
- Private projection requires both a confirmed event with `persist: true` and an explicit
  host `canPersist` decision. Invoke `publish` with a trusted value resolver, a matching
  workspace HiveMem client supporting `projectPreference`, and the expected agent ID.
  Retry an outstanding claim with the same evidence after a lost response. Only a verified
  acknowledgement advances the projection. An unsaved replacement queues a value-free retirement. Only an explicit temporary override preserves the saved default. It is refused until that saved choice has been delivered.
  The host must propagate withdrawals to HiveMem and suppress access immediately on
  permission changes. Memory cannot authorize an action.

See the [three-project plan](TEMPORAL_REVISION_PLAN.md) and [lab protocol](BLIND_STUDIES.md#original-multi-service-conversations).

The [continuous dialogue protocol](BLIND_STUDIES.md#continuous-dialogue) measures
how errors accumulate across turns. The offline studies score speaker ownership,
subtle corrections, earlier decisions lost during unrelated exchanges, restarts
and periodic recovery. They use disposable histories and do not enable new
ordinary-task behavior.

## Community

Ask usage questions and share examples in [Hive Discussions](https://github.com/HiveMagnus/Hive/discussions).
For a reproducible bug, [open an issue in Lucent](https://github.com/HiveMagnus/Lucent/issues/new/choose).

## Scoped decision monitoring

`@hivemagnus/lucent/continuity` exports `DecisionTracker`. Instantiate it with the
Lucent journal, a workspace/profile/conversation/task identity, field definitions
and an evidence host. Each field has exactly one owner. Register a new scope for
ownership changes. The host authenticates actors, verifies source permissions,
provides `resolve` using Emberfold's `selectRevisionEvidence` and provides `review`
using `selectRevisionReview`. See the [continuity plan](CONTINUITY_PLAN.md).

- Call `definitions(owner)` to get that owner's fields. `record` accepts only
  host-reviewed batches. `checkEarlierChoice` asks a host-provided model callback
  for an advisory YES or NO about a known historical choice. Neither response
  performs a write. The host must confirm intent and use an explicit restore
  operation referencing the selected revision to reinstate an older decision.
- Tentative, disputed and withdrawn states return no usable value. Historical
  references and missing output do not imply withdrawal. Explicit withdrawal
  prevents undo or restoration across that boundary. It does not delete old data.
- Call `audit` with a distinct observation ID, the expected decision revision,
  an independently observed value and an evidence budget. A match clears the
  first discrepancy. Two consecutive discrepancies quarantine that field and
  trigger review of only the current and selected preceding evidence. Optional
  HiveMem reads require an already acknowledged authorized projection. A memory
  match does not settle a conflict. Only a fresh owner decision resets a latched
  review. A caller should never reuse an old projection to suppress a quarantine.
- The private projection path accepts explicit unsettled statuses when supported
  by the server and the host permits persistence. It sends value-free markers.
  Existing question events remain local. Resolve outstanding acknowledgements
  before advancing an interrupted projection across a withdrawal boundary.

The optional recipes in `integrations/continuity` are source-checkout adapters.
Build Lucent and Emberfold, stage with `node scripts/build-continuity-adapters.mjs
../Emberfold output/adapter` and run `node scripts/check-continuity-adapters.mjs
output/adapter`. No adapters are installed automatically.

### Reviewing a topic

Use `TopicReview` from `@hivemagnus/lucent/topic-review` with a scoped
`DecisionTracker`. The topic index and current heads stay separate from
explicit, cited history search. Search is limited to the authorized field's
current and previous evidence. A host can call `stage` after a review latch
with a token budget and abort signal. Only existing, verified revisions can be
proposed. The queue holds up to 64 references in memory and cannot write a
decision until the host supplies an authenticated owner approval and a new
source. Dismissal never silently restores a disputed choice. An intervening
change or revoked source prevents approval. Never accept an actor ID or an
approval command supplied by a model.

For durable operation, consult the [private decision lifecycle](PREFERENCE_LIFECYCLE.md)
and [Ardent owner binding](integrations/continuity/README.md). Research plans and harnesses
are kept in the source tree. GitHub's latest release badge may refer to an older artifact.
Check the exact npm version and its integrity, the matching source tag and the reviewed
extension list before installing. The library and the optional adapter have separate tags.
