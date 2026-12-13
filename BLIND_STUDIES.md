# Independent language studies

These are offline experiments with one local llama.cpp model. They do not change a profile or grant any power to a model. The original Lucent study generators are outside the data preparation path.

## Sources

Download the three public upstream data files into a private directory outside version control. Use the current scripts with the exact file digests they check. Review upstream terms before redistributing any material.

| File | Original source | Evaluation |
|---|---|---|
| `svamp.json` | [SVAMP](https://raw.githubusercontent.com/arkilpatel/SVAMP/main/SVAMP.json) | Short arithmetic word problems |
| `gsm.jsonl` | [GSM8K test split](https://raw.githubusercontent.com/openai/grade-school-math/master/grade_school_math/data/test.jsonl) | Multiple-step arithmetic |
| `squad.json` | [SQuAD 2.0 development split](https://rajpurkar.github.io/SQuAD-explorer/dataset/dev-v2.0.json) | Answers and unsupported questions about a supplied paragraph |

External authors wrote the tasks before this work. The model may have encountered public examples in training. This procedure blinds inference to the label files. It does not guarantee uncontaminated training or independent human adjudication of new answers.

## Workflow

Use the repository Node version and run `npm ci` and `npm run build`. Set `B` to an empty private campaign directory containing the three source files. Create the main study before the follow-ups. Keep the same directory for exclusions. Each lock creates a new directory exclusively. Retain the directory of every failure. Reusing a scored study as fresh evidence is invalid.

```sh
node scripts/blind-study.mjs lock "$B" "$B/first"
node scripts/blind-pairs.mjs lock "$B/squad.json" "$B/first/questions.json" "$B/pairs"
node scripts/blind-replication.mjs lock "$B/gsm.jsonl" "$B/first/questions.json" "$B/retest"
node scripts/blind-review.mjs lock "$B/squad.json" "$B" "$B/review"
```

Each evaluator lock records the random seed, corpus checksum, assignment and label commitments, analysis rule, and a code digest. Keep the source, lock, exclusions, answer keys and reports on the evaluator host. Transfer only each opaque questions file, independently of its key file, to an isolated inference environment containing the built package and Ardent SDK. Use an approved local model endpoint and process environment for credentials. No tool, retrieval, prior response history or delivery capability is needed. Set `STUDY` to first, pairs, retest or review.

```sh
umask 077
node scripts/blind-infer.mjs "$STUDY" questions.json receipts.jsonl
```

This command uses fixed sampling, thinking disabled, four workers, a maximum of 96 inference calls per batch, one request attempt, and a 15-minute deadline per run. The math replication allows 192 output tokens per call. The remaining studies allow 96. Inference rejects labeled inputs. It writes one exclusive output file and commits the measurement sequence only after the run completes. The measurement files may contain short answers and are private. Never publish a raw receipt file.

Return each committed file to its own study directory before scoring. The commands below open the labels after checking the frozen files and receipt commitments. The audit recomputes reports and checks disjoint question IDs, repeated passages, prompt hashes, and request accounting.

```sh
node scripts/blind-study.mjs score "$B" "$B/first"
node scripts/blind-pairs.mjs score "$B/squad.json" "$B/first/questions.json" "$B/pairs"
node scripts/blind-replication.mjs score "$B/gsm.jsonl" "$B/first/questions.json" "$B/retest"
node scripts/blind-review.mjs score "$B/squad.json" "$B" "$B/review"
node scripts/audit-blind.mjs "$B"
```

These are local integrity checks, not cryptographic proof of independent custody or a public preregistration. Code or data changes require a new protocol revision. Keep the original checkout for exact reanalysis. Never edit a locked digest to make an old study score under new rules.

## Comparisons and limits

- **First study.** Score a direct answer, an isolated repeat and an equation prompt. Compare the model's stated result with deterministic evaluation of that same equation. The calculator accepts a bounded expression grammar and cannot execute code. This separates expression generation from arithmetic execution. A valid expression can still represent the wrong problem. The general language recognizer runs separately to measure coverage.
- **Arithmetic replication.** Use a disjoint question set with numeric-template duplicate suppression and a stronger control asking for short calculations. Retain the numeric result and bounded expression, without intermediate prose. Report strict and relaxed scoring separately. The chosen primary rule requires success against every control.
- **Reading pairs.** Keep one answerable and one unanswerable question per passage. A pair passes only when both answers are correct. Compare direct response, a literal span check, and targeted verification over a candidate span. A correct answer must match an annotated span after normalization. The primary and transfer sets use different articles.
- **Reading replication.** Exclude previously sampled passages. Use six new pairs per article. Both reviewers receive the same candidate and passage in separate contexts, in randomized order. Require YES to retain the candidate. Invalid verdicts block support. Compare article-level gains with an exact sign test excluding ties. Reuse of the same 35 topics limits generalization.

Token costs are measured on the configured provider. Sharing a first response across arms allows paired comparisons while avoiding redundant work. Do not sum overlapping arm costs to estimate the observed total.

Relevant prior work includes [GSM8K verification](https://arxiv.org/abs/2110.14168), [PAL](https://arxiv.org/abs/2211.10435), [Program of Thoughts](https://arxiv.org/abs/2211.12588), [SVAMP](https://aclanthology.org/2021.naacl-main.168/), and [SQuAD 2.0](https://aclanthology.org/P18-2124/). Calculator use and evidence checking are established research ideas. Any novelty claim needs separate review.

## Judgment and selective review

These five offline studies use the same isolated worker. Keep every output in its original directory. Use the same `B` root as above. Run the first four studies before adding these, because the new samples exclude those original passages or examples. Transfer only the opaque input packet. In the reading studies this also contains numerical coefficients learned from earlier examples, with no test labels. Use the study name shown below as the worker's first argument. Return a complete receipt file from the worker before scoring.

### Reading

```sh
node scripts/blind-judgment.mjs lock "$B/squad.json" "$B" "$B/judgment"
node scripts/blind-disagreement.mjs lock "$B/squad.json" "$B" "$B/disagreement"
node scripts/blind-triage.mjs lock "$B/squad.json" "$B" "$B/triage"
```

Use the same commands with `score` in place of `lock` after inference. The risk scorer fits a regularized logistic model on 700 questions from the previous pairs and review studies. Its inputs include question terms absent from the passage, best sentence overlap, negation and qualifiers. It fixes the threshold at the median risk among literal candidates in the earlier review sample. Predictions are recorded before either answer call. The model estimates the chance a question is unsupported under balanced sampling. It has no estimator for the probability a reviewer can correct a given mistake.

- **judgment** uses four new pairs per article. A neutral reviewer receives every answer that occurs in the passage. The policies select from these shared observations. Compare with reviewing a seeded random subset of equal size, checking all literal candidates, or asking a more skeptical question from the start. Invalid verdicts leave the original answer intact.
- **disagreement** uses three more pairs per article. Flag a literal answer only if the independent premise prompt returns UNKNOWN. Review only the flagged candidates in the simulated policy. Include the cost of obtaining the independent premise response for every literal candidate. The screening statistic uses the exact upper tail for drawing at least as many repairs uniformly without replacement.
- **triage** tests the same flag against the original human unanswerability labels independently of the model reviewer. Use four new pairs from each of 32 articles with enough remaining material. An unsupported answer here is a concrete literal candidate to a question that the annotators determined could not be answered from the passage. A flagged answer to an answerable question counts against precision even if its exact span is wrong. The predeclared sign test counts article differences against the within-article random expectation. Because the sign of a deviation from a discrete expectation need not be equiprobable, also run `node scripts/audit-triage.mjs "$B/triage"` for the secondary exact conditional randomization analysis.

The first judgment run serialized fields in a different order before and after input validation. Its original file, code and output commitments were checked independently and both object representations were compared by deep equality. The archived run retains both digests. Subsequent locks serialize the validated representation consistently. Do not change an old lock to fit current code.

### Sentence inference

Use the [Stanford Natural Language Inference corpus](https://nlp.stanford.edu/projects/snli/) through the [pinned test split](https://huggingface.co/datasets/stanfordnlp/snli/blob/cdb5c3d5eed6ead6e5a341c8e56e669bb666725b/plain_text/test-00000-of-00001.parquet). Convert the original test Parquet to newline-delimited JSON by selecting premise, hypothesis and label in source order with DuckDB 1.4.3. The scripts check the resulting digest and exclude rows without one of the three accepted labels.

```sh
node scripts/blind-relations.mjs lock "$B/snli.jsonl" "$B/relations"
node scripts/blind-meaning.mjs lock "$B/snli.jsonl" "$B/meaning"
```

Run `relations` and `meaning` with the isolated worker, then score as above. Each study selects 72 complete premise groups with one independently presented hypothesis of each class. All three must be classified correctly for the premise group to count. In the second study, exclude the earlier premises and hypotheses, randomize the order of three answer letters for each example, and use the same order in both conditions. Score both semantic first labels and exact formatting. The first study permits 16 output tokens per inference and the second permits 64. All runs use the same model in separate contexts. Independent prompts are not independent models.

The updated audit checks all study directories with locks. It rejects missing reports, mismatched article groups, overlapping test passages, altered risk weights and thresholds, out-of-order predictions, prompt mismatches and missing measurements. Neither a flag nor a successful study can trigger a live action.

## Reasoning budget replay

Re-use a complete triage assignment to measure the same questions under two inference settings. Run the original audit first. Keep the original locks and receipts intact. This replay is a matched follow-up on known examples. It cannot establish generalization to unseen passages.

On an isolated lab worker, provide the same model base URL ending in `/v1` and key through `LUCENT_LAB_MODEL_URL` and `LUCENT_LAB_API_KEY`. Transfer only the original triage question packet, the built modules, dependencies and inference scripts. The fixed-sampling Ardent path in the original study always disables thinking. This worker sends the equivalent request directly to the lab chat completions endpoint with an explicit thinking switch, a shared 1,024-token ceiling, temperature zero, top-p one and seed zero. It uses four workers and a randomized, reproducible order per question. Each context contains one question. Neither mode sees the other mode's answer. Only the neutral reviewer sees its own mode's candidate. Store the presence of a reasoning response and discard its text.

```sh
umask 077
node scripts/blind-budget.mjs infer questions.json rows.jsonl
```

Move the new receipt file to a separate private directory on the evaluator. The scorer verifies the assignment and labels against the original lock, the measurement digest, mode order, model, response metadata, prompt hashes and coverage. Every enabled call must show a reasoning response and every disabled call must lack one. A local digest checks consistency only. Preserve the exact worker, evaluator and inputs alongside the study.

```sh
node scripts/blind-budget.mjs score "$B/triage" "$B/budget/rows.jsonl" > "$B/budget/report.json"
```

Report both questions correct per passage as the primary score. Also separate correct answer spans and correct refusals. A truncated or empty initial answer fails. A failed premise check does not trigger review. An incomplete or ambiguous review preserves the candidate. The span policy maps a completed answer absent from the passage to UNKNOWN. Full review sends each literal candidate to the neutral reviewer. Selective review asks for a premise check on each literal candidate and calls the reviewer only for a disagreement. The exploratory retry policy uses the reasoning-disabled selective path and substitutes a fresh reasoning-enabled direct response for the final review on disagreement. An incomplete retry retains the candidate.

Token totals include the provider's full completion count. Generated tokens include the final answer and any deliberation. For each question sum elapsed request times along the selected serial path before calculating mean, median and 95th percentile. Only count calls that policy uses. Shared measurements make these estimates of policy costs under mixed load. Cache reuse and contention can affect latency. Check the direct timing split by which mode ran first. Never sum overlapping policies to estimate total cost. Article sign tests on pair-count differences are descriptive and unadjusted for multiple comparisons.

## Fixed-candidate premise checks

This follow-up isolates the reasoning switch on the premise check. Keep the original budget replay and all prior studies intact. From the built checkout, select up to five unused paired passages per article, excluding previous reading passages and questions. The pinned SQuAD file, earlier assignments and evaluator labels stay on the evaluator host.

```sh
umask 077
node scripts/lock-premise.mjs "$B"
```

Transfer only the new `premise/questions.json` packet, the built package, dependencies and the worker scripts `blind-budget.mjs`, `budget.mjs` and `premise.mjs` to an isolated lab worker. Use the URL and key variables from the budget replay. Preserve the script paths.

```sh
node scripts/blind-budget.mjs premise questions.json rows.jsonl
```

The worker asks for one direct answer with reasoning disabled. For a literal candidate, it randomizes the order of four independent follow-ups. Both premise checks receive the same question and passage without the candidate. One uses reasoning. Both reviewers receive the identical candidate with reasoning off. One requests a neutral verdict and the other explicitly tests whether the evidence supports the exact question. No reviewer sees the flags. All calls use the budget replay settings and ceiling. A missing or incomplete verdict cannot overturn the answer.

Return the completed receipt file to `$B/premise/rows.jsonl`. Score separately from the original archive audit.

```sh
node scripts/score-premise.mjs "$B" > "$B/premise/report.json"
```

The evaluator checks the original assignment and exclusions, worker digests, receipt commitment, prompt identity, reasoning presence, order and pair integrity. It scores UNKNOWN flags against human unanswerability labels. False alarms include all flagged answerable questions, even when the proposed span missed the gold answer. The paired tests compare discordant flags separately for answerable and unanswerable candidates. They do not directly test precision. Topic reuse and multiple comparisons limit interpretation.

Policies use the literal baseline and replace an answer with UNKNOWN only after a complete NO verdict. Count repairs and harms relative to literal screening. Full review checks every literal candidate. Selective review checks only flagged answers. The exploratory two-check policy runs the disabled check first and requests the enabled check only after a flag, then reviews only if both flag. Report serial-path costs under the mixed four-worker load. All conditions share model weights. Human labels do not imply independent human adjudication of the model's responses.

### Confirmation on unused passages

The three `_decline` policies were added after the first premise study. On that study they are exploratory. The confirmation uses the same worker on 128 new pairs, sampling from remaining articles in rounds and excluding all prior reading assignments. The local lock includes the analysis and worker digests. Keep the first study and its original report. Write any extended reanalysis to a separate file.

```sh
node scripts/lock-confirm.mjs "$B"
# On the isolated worker use only the new confirm/questions.json as questions.json
node scripts/blind-budget.mjs premise questions.json rows.jsonl
# After returning rows.jsonl to the evaluator's confirm directory
node scripts/score-premise.mjs "$B" confirm > "$B/confirm/report.json"
```

The primary comparison measures complete pairs against literal screening with a two-sided article sign test. Simulate an abstention only when both premise checks independently return UNKNOWN. The serial policy runs the off check first and pays for reasoning only on its flags. Report correct answers lost as well as unsupported answers removed. The single-check versions are secondary. These policies only rescore frozen outputs offline. They cannot withhold a live answer.

## Ambiguity and clarification

Use paired questions with two distinct readings supported by one passage. Each group contains a shortened question and one original clear question. The pilot uses manually shortened requests derived from the [SQuAD 2.0 training split](https://rajpurkar.github.io/SQuAD-explorer/dataset/train-v2.0.json). It tests controlled ambiguity. It cannot estimate how often users naturally ask ambiguous questions. The model may have seen the source material during training.

In a new private directory, prepare a shuffled `questions.json` array with an opaque 32-character lowercase hexadecimal id, passage and question per item. Keep `keys.json` on the evaluator. Each entry contains the matching id, a common group digest, a boolean clear flag, the chosen clear interpretation index (0 or 1), two cues and two corresponding answer spans. Commit the digests of the question and key arrays as assignment and labels in `lock.json`, plus the digest of the UTF-8 contents of `scripts/ambiguity.mjs` as worker. Use the JSON digest function from the built research module. Keep the scoring plan and source provenance with that lock.

Use the same lab model URL, key and settings as the budget replay. Transfer only the named inference packet for each stage, the built modules, dependencies, and scripts `ambiguity.mjs`, `infer-ambiguity.mjs` and `budget.mjs`. The first worker receives no answer choices, labels or group IDs. Return each committed receipt file before proceeding.

```sh
# Worker with initial packet
node scripts/infer-ambiguity.mjs initial questions.json rows.jsonl
# Evaluator after collecting rows.jsonl
node scripts/score-ambiguity.mjs prepare "$B/ambiguity"
# Fresh worker with only the generated replies.json packet
node scripts/infer-ambiguity.mjs reply replies.json follow.jsonl
# Evaluator after collecting follow.jsonl
node scripts/score-ambiguity.mjs score "$B/ambiguity" > "$B/ambiguity/report.json"
```

The first stage compares a direct span, a request for clarification and a conditional two-line answer with reasoning off and on. A qualifying clarification must end with a question mark and name both reference cues. The second stage presents each simulated reply separately alongside the original request and clarification. The reply supplies a cue only. A complete resolution requires the correct normalized answer for both replies or both correctly associated labels and spans in the conditional answer. Exact cue matching can miss paraphrases. Generic questions, extra alternatives and free-form prose can be useful even when the strict score misses them. A clear control requires its single normalized answer in the first turn.

Count each topic once when comparing complete groups. A user would supply only one of the replies. For cost, average the corresponding two paths with equal weights. Report input and generated tokens separately, and sum measured elapsed request times in a path. User response time is excluded. The aggregate physical request count includes both branches. Four concurrent workers can affect latency. No experiment changes live behavior.

### Premise check and exploratory refinements

The premise comparison uses a separate run over the original unlabeled questions. The scorer replays the conditional answer only when the initial premise check or direct answer returned UNKNOWN. Incomplete output never triggers a second call. Preserve the original reports.

```sh
# Worker
node scripts/ambiguity-gate.mjs questions.json gate.jsonl
# Evaluator after returning gate.jsonl
node scripts/score-gate.mjs "$B/ambiguity" > "$B/ambiguity/gate-report.json"
```

The exploratory classifier and reply rewrite reuse the same sample after examining errors. Run the two workers separately with the indicated packet. Install the same scripts as for initial inference plus the named worker and `resolve.mjs`.

```sh
node scripts/infer-resolve.mjs questions.json classify.jsonl classify
node scripts/infer-resolve.mjs replies.json clarified.jsonl clarified
# Evaluator after returning both receipt files
node scripts/score-resolve.mjs "$B/ambiguity" > "$B/ambiguity/resolve-report.json"
```

The classifier selects conditional answers on AMBIGUOUS and direct answers otherwise. The reply rewrite appends just the simulated user's cue to the question and runs ordinary extractive answering. The input clarification is excluded from that prompt. For a separate presentation check, remove the label when a response contains a single labeled answer. The additional-options analysis tests whether any two distinct lines map both intended readings exactly. It cannot verify the correctness of extra claims. Use these measures for diagnosis only. Recheck on fresh data before adopting any strategy.

### Matched test after clarification

The reply-only comparison uses fresh topics and two simulated cues per question. Prepare the same reply packet schema, including a fixed clarification naming both options. Store the assignment digest of that packet in the lock and the labels digest of the private array with id, group and expected answer for each cue. On the isolated worker include `rewrite.mjs` alongside the resolve worker dependencies. The evaluator receives the completed file.

```sh
node scripts/infer-resolve.mjs replies.json rows.jsonl rewrite
node scripts/score-rewrite.mjs "$B/rewrite" > "$B/rewrite/report.json"
```

For each cue, randomize the order of three calls without reasoning. Compare the dedicated dialogue prompt, ordinary direct extraction with a short conversation embedded in the question field, and direct extraction with just the cue appended. The primary endpoint is exact normalized extraction on both cues for a topic. Compare the compact question to the dialogue prompt with a two-sided paired sign test. The conversation control separates the extraction instruction from removing the earlier turn. Merely containing an answer is diagnostic and can coexist with contradictory claims. Costs cover the answer after a reply only. There is no opportunity to measure whether a user would respond or whether the model would ask a good question in this test.

## Multi-turn intent reconstruction

This is an offline decision test. It sends no service requests beyond the approved lab model, executes no bookings and stores no memory between cases. The source conversations are from the [Schema-Guided Dialogue test split](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue/tree/master/test). Keep the source, seed, labels and reports private. The source annotations provide a changed field and another field that should persist. Three controlled follow-ups per original dialogue test recovery from an incorrect assistant suggestion, recognition of an explicitly unresolved choice and interpretation of a subsequent reference to the former or latter option. The follow-ups are constructed. Each case replays a separate transcript prefix in a fresh context.

The evaluator selects one example per single-service dialogue. Require an old and a replacement value explicitly mentioned by the user, disjoint annotation values before and after the change, and a retained field mentioned earlier but absent from the update. Exclude dates, lengths, digit-bearing values and overlapping alternatives. Choose a distractor for the retained field from the same service and field, absent from the transcript. Form the four combinations of old/new and retained/distractor, shuffle their order independently, and randomize field order per group. Balance whether the final clarification selects the old or new value. These options limit generalization to open-ended dialogue.

Supply a private directory with three JSON files. Use SHA-256 over compact JSON with UTF-8 characters preserved, as in the built research digest helper.

- `questions.json` is a shuffled array of tasks with opaque 32-character hexadecimal id, two field names in fields, role-prefixed strings in turns and four pairs of values in options.
- `keys.json` contains id, a 64-character group digest, service, kind (original, repair, conflict or resolved), changed (index of the updated field), retained (earlier value of the other field) and target (current value, null for conflict).
- `lock.json` stores assignment and labels digests, source checksums, seed and the analysis plan. Keep the exact selector and worker with the archive. Never ship keys or the lock to the worker.

Run the worker in the same isolated lab as the budget study with the same URL and credential environment variables. Use only the questions packet, built modules, dependencies and the intent and budget scripts. Copy the completed receipt file back to the evaluator before scoring.

```sh
umask 077
node scripts/intent.mjs questions.json rows.jsonl
# On the evaluator
node scripts/score-intent.mjs "$B/intent" > "$B/intent/report.json"
```

Every mode sees the two field names. The latest-message control intentionally omits prior evidence. History uses the complete transcript. Guided adds instructions to preserve unchanged constraints, distinguish suggestions from decisions and resolve references. State applies the same guidance to a separate summary without options. A fresh decision call receives only that summary (at most 512 characters), the fields and options. Count both calls. All model requests use the same fixed sampling, reasoning off, four workers and a 1,024-token output ceiling. The worker randomizes strategy order by item ID. The summary is rebuilt from the prefix each time. This experiment does not measure incremental memory updates.

Score an exact A, B, C, D or ASK after trimming, case folding and removing a terminal period or exclamation mark. Incomplete calls fail. ASK is correct only during conflict. A wrong choice can both revert an update and lose a retained constraint. Invalid answers count separately. The primary endpoint is all four decisions correct for a source dialogue, comparing reconstruction with history by two-sided paired sign test. Report original decisions separately. Compare guidance as a secondary control. Mean and 95th percentile latency use the sum of elapsed request times on each serial path under mixed load. Recheck the receipt digest, prompt hashes, request order, complete groups, shared options and label commitments before interpreting scores.

### Intent format controls

The initial run produced frequent Markdown-wrapped letters. Keep its original scores. The post hoc comparison accepts an isolated first-line choice in plain text, bold or inline code, optionally followed by a period or exclamation mark. It ignores following lines, so it can overlook a later qualification. A separate worker reruns both full-history prompts with E explicitly assigned to clarification. Use the same questions and environment and include the intent, intent-choice, intent-control and budget scripts. Return the new file alongside the original receipts before scoring.

```sh
node scripts/intent-control.mjs questions.json control.jsonl
node scripts/intent-diagnostics.mjs "$B/intent" > "$B/intent/diagnostics.json"
```

The diagnostic report additionally matches both reconstructed field values directly to options after case and whitespace normalization. UNDECIDED requests clarification. Invalid summaries and missing matches fail. That policy charges for just the summary call. For each policy the per-kind order is original update, recovery from an assistant error, unresolved conflict and final clarification. The controls reuse examples and observations. They are exploratory and cannot confirm an improvement on unseen conversations.

The extended diagnostic report includes a fallback policy. Use the literal summary match when possible, including ASK for explicit uncertainty. Only if the output cannot be parsed or matched, substitute the guided full-history decision and charge for both requests. This policy was developed after reviewing the first sample. The follow-up used 14 other eligible dialogues with the same tasks and prompts. Its lock covers the extended scorer and both workers. Compare complete dialogue groups against both guided history and two-stage inference. Reuse the original and control worker commands in separate directories. For the original sample, preserve the first diagnostic report and write the extended run to a new file. Neither comparison is a live routing change.

## Selective reconstruction and source recall

Use the [Schema-Guided Dialogue development split](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue/tree/master/dev) for these two follow-ups. Keep the source files, exact sample generator, per-file checksums, seed, private keys, prompt code hashes and receipts together in the private archive. The local runs used development shards 001 through 012 and separate sets of 24 single-service dialogues. Each group uses the multi-turn packet schema above with six kinds instead of four.

- `original` tests the current update. In the recall study this request resumes after an unrelated exchange.
- `tentative` reopens a choice and asks for comparison before committing. The action target is ASK.
- `conflict` presents incompatible requirements without a priority. The action target is ASK.
- `undo` retracts the last change without repeating the old value.
- `reject` declines an assistant proposal to change the retained field.
- `resolved` chooses by position after two options were presented in randomized order.

ASK means delay a decision. The test does not score the content of a comparison or a follow-up question. All continuations are constructed. Use the same model settings, worker credentials, assignment and label digests as the preceding intent study. Off-profile requests have no tool access. One pass receives the guided full history and four choices. The other reconstructs the current fields without showing the choices. Apply direct matching, with guided full history fallback only for missing or unmatched output. An explicit UNDECIDED field yields ASK. Recognize isolated first-line choices with simple Markdown formatting. Count invalid decisions as errors. A stale choice and a lost retained field may coincide.

### Selective reconstruction

Run both calls for each task in randomized order. The selective policy uses guided history when exactly one distinct offered field value is present as a whole phrase in the final user turn. Otherwise it reconstructs first. This simple test uses the options but no answer key. Compute serial costs from the calls each policy would use. Transfer the built dependencies and only the questions packet to the worker, then return the committed receipts to the evaluator.

```sh
umask 077
# Worker
node scripts/select-worker.mjs questions.json rows.jsonl
# Evaluator
node scripts/score-select.mjs "$B/subtle" > "$B/subtle/report.json"
```

### Interrupted conversations

Start from other source dialogues. Insert a side exchange before returning to the original task. Use alternating USER and SYSTEM lines with the latter representing the conversational assistant. The evaluator invokes the locked local Emberfold library through the installed Ardent dependency. It forces a checkpoint of earlier completed exchanges and retains one recent exchange plus the current turn. A deterministic Lucent adapter cites older user lines that name any offered value, with the first user line as fallback if no value matches. This adapter can see all choices but has no labels. It makes no inference requests. Validate the checkpoint and resolve each citation back to its exact original text. Supply only those lines and the recent window to the recovered summary call. No generated summary or checkpoint metadata goes into the model prompt.

```sh
# Evaluator
node scripts/score-recall.mjs prepare "$B/recall"
# Worker with packet.json only
node scripts/recall-worker.mjs packet.json rows.jsonl
# Evaluator after collecting rows.jsonl
node scripts/score-recall.mjs score "$B/recall" > "$B/recall/report.json"
```

The four shared calls are guided full history and field reconstruction from full history, recent messages or recovered evidence. Each reconstruction policy can fall back to the same guided call. The recent policy therefore can access history when parsing fails. The selective policy reuses the full-history calls. Compare recovered evidence with full and recent reconstruction on this same sample. Include the measured evaluator preparation time in recovered latency. This is a forced checkpoint test of Lucent's source selection with Emberfold. It does not establish performance for default compaction, model-generated summaries or open-ended retrieval.

On reanalysis the evaluator regenerates and checks the recalled packet, source IDs and checkpoint statuses. Verify the stored manifests separately. The primary accuracy measures are individual decisions and complete groups. Paired tests use complete groups as the unit, with ties removed. Multiple comparisons and shared continuation templates limit inference. Nothing can activate a policy.

### Exploratory recall window

After scoring the interrupted study, replay the same tasks and restore the messages immediately before and after each older cited user statement. Resolve these neighbors from the same history, deduplicate them and preserve source order. Keep the recent window intact. The extra worker takes only the new packet. It measures one new summary per task. The evaluator verifies the extra receipts and reconstructs the policy using the original full-history fallback observations.

```sh
node scripts/score-window.mjs prepare "$B/recall"
# Worker
node scripts/window-worker.mjs window.json window.jsonl
# Evaluator
node scripts/score-window.mjs score "$B/recall" > "$B/recall/window-report.json"
```

Use separate files for each study. This follow-up is exploratory on the same examples. Latency is especially sensitive to the separate inference batch. Report the recovered evidence and the wider window separately.

## Temporal preference revision

The lab asks whether changing one field at a time helps after a user returns to an interrupted conversation. Each decision starts from a separate prefix. Use the same packet format, model and credentials as the selective reconstruction experiments. This is a replay of prefixes, not a durable memory service. The model never executes an action.

The evaluator calls `recover` from the interrupted study. Emberfold validates the old transcript and resolves cited user lines. Lucent scans these and the preceding user turn in order for complete phrases in the known option vocabulary. It appends a candidate revision for a single changed value per field, ignoring repeats and some comparison cues. Each entry has a local source ID, field, value, operation and parent digest. The last two turns remain separate. Earlier mentions are an imperfect proxy for decisions. The lab has no entity linker and assumes a closed set of two possible values per field. This can fail on paraphrases, negation and duplicate names.

The operation prompt can keep a choice, defer a decision, undo the most recent change, accept a single suggestion, select by position or set an explicitly named value. The reducer appends a successor only if it can resolve the target. A separate prompt returns both fields from the same ordered value lists. Both paths use guided history on invalid output or mapping failure. A carry-forward control ignores the last turn. It measures the bias from unchanged answers and consumes no model tokens when matching succeeds.

Keep the original interrupted archive and duplicate just its assignment, labels and lock in a new temporal directory for the development replay. The fresh transfer uses different conversations from the [Schema-Guided Dialogue training split](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue/tree/master/train), with paired acceptance and rejection of the same proposal. The resolved case in this sample means acceptance. Prior model exposure is possible.

```sh
umask 077
# Evaluator, once per new directory
node scripts/prepare-temporal.mjs "$B/temporal" replay
node scripts/prepare-temporal.mjs "$B/temporal-transfer" transfer
# Isolated worker, separately for each payload
node scripts/temporal-worker.mjs payload.json rows.jsonl
# Evaluator, after each corresponding receipt file has returned
node scripts/score-temporal.mjs "$B/temporal" "$B/recall" > "$B/temporal/report.json"
node scripts/score-temporal.mjs "$B/temporal-transfer" > "$B/temporal-transfer/report.json"
```

Transfer only the unlabeled payload and built worker dependencies. Keep keys, metadata, source checksums and manifests on the evaluator. The evaluator recomputes the revision digests and prompt inputs. The replay reuses guided and full-state calls from the interrupted study. Transfer randomizes all four calls per case. Count preparation time, input and completion tokens and the serial time of actual calls needed by each policy. Do not sum overlapping policy costs. The top-level newCalls and newTokens fields exclude reused observations. Evaluate every group on all six cases and compare groups by paired two-sided sign tests. No score triggers a release.

### Two changes and a scoped reversal

On a third, disjoint set, use 24 source dialogues and add an explicit update to the other field before an unrelated exchange. Each group has five cases. Ask for undo of the earlier or later change, leave the intended field open, reject a proposed reversal or accept it. Vary the undo reference by field name, changed value or position. Keys carry the expected pair of field values in displayed field order (null for open), group digest, service, kind and reference form. The paired endpoint requires both reversal directions correct.

The scoped prompt gets field histories and the order in which changed fields appeared. It must name the field to restore. A successful undo appends the prior value with the current head as its parent. All other fields remain untouched. The baseline undo applies to the last field changed. Both paths fall back to the full guided choice if a response cannot be applied. The scoped prompt also changes wording. This compares complete strategies, not the isolated contribution of one instruction.

```sh
node scripts/prepare-scoped.mjs "$B/temporal-scope"
# Isolated worker with payload.json only
node scripts/scoped-worker.mjs payload.json rows.jsonl
# Evaluator
node scripts/score-scoped.mjs "$B/temporal-scope" > "$B/temporal-scope/report.json"
```

### Exploratory correction parser

Previously a user line naming both alternatives left the field unchanged. The replay recognizes two narrow explicit contrast forms, including a positive choice followed by a negated one. It excludes questions and several types of comparison. This is a heuristic, unfit for acting on arbitrary user text. Keep the original scoring files. Recompute every ledger and replay only records with a changed input. Verify both original and additional receipt commitments. If there are no changes, skip this worker.

```sh
node scripts/contrast-study.mjs prepare "$B/temporal-scope"
# Fresh worker with only the revised packet
node scripts/scoped-worker.mjs contrast.json contrast.jsonl
# Evaluator
node scripts/contrast-study.mjs score "$B/temporal-scope" > "$B/temporal-scope/contrast-report.json"
```

The additional replay is post hoc and shares all other measurements. Changes in latency include batch effects. Preparation times in this harness cover the per-item evidence and revision pass. They exclude offline corpus preparation, duplicate integrity passes, serialization, and queueing outside the provider calls. No historical preferences or model-derived choices from these studies are written to durable memory.

### Resolving undo references after classification

For the exploratory replay, keep the original unpatched histories and operation calls. When the result is UNDO, identify the field from an exact field name, an option value or a chronological reference. If no unique target exists, ask. Use the field-specific parent even if another field was changed later. Preserve the other fields. The original model-directed scope prompt and the unscoped operation are controls. This resolver is for the two-change study only. References to earlier changes within a longer chain require more context.

Use the scoped preparation and worker commands on a separate directory for the fresh confirmation. Freeze the resolver before inference. Run the commands below with the appropriate directory for each study. The second scorer verifies the first scorer's input and compares the paired outcomes. No extra model calls are required to rescore.

```sh
node scripts/score-scoped.mjs "$B/temporal-confirm" > "$B/temporal-confirm/report.json"
node scripts/score-undo.mjs "$B/temporal-confirm" > "$B/temporal-confirm/undo.json"
```

### Private persistence contract check

The optional local check starts a disposable loopback server from a trusted HiveMem build and uses its in-memory store with synthetic data. It reconstructs a correction through Emberfold, performs an undo with the Lucent lab reducer, stores private episodic revisions, retries identical creates and checks live versus historical visibility and owner isolation. It has no configured remote endpoint. The built HiveMem library must be available locally.

```sh
node scripts/check-temporal-memory.mjs ../HiveMem/ts-core/dist/src/index.js
```

The check covers neither durable storage nor concurrent writers. The research worker and ordinary Lucent profile never send dialogue data to this server. See the [cross-project plan](TEMPORAL_REVISION_PLAN.md).

## Original multi-service conversations

The Qwen4-only study uses 123 distinct multi-service conversations in the [Schema-Guided Dialogue test split](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue/tree/master/test). These are original human-written turns in a task-oriented corpus. No Lucent follow-up templates or answer options are added. Cases have at least seven turns and an explicit nonnumeric value change. Use one eligible prefix per dialogue, two annotated fields for the active service and a prior snapshot taken before the last turn. Nine cases change both fields. For other cases the second field is retained. The field selection and requirement of an explicit change condition the task. Do not extrapolate to arbitrary user dialogue.

Prepare a private, shuffled `questions.json` array with opaque ID, service, two prior field values and role-prefixed turns. Keep separate `keys.json` entries with id, changed field names and arrays of valid aliases per field in answers. Record assignment, labels and source file SHA-256 checksums, selector, seed and scoring decision in the private lock. Retain the source selection and hashes with the run. Use the budget worker settings without reasoning. Randomize three independent prompts per conversation. The language-only control uses fixed phrase patterns and the same prior state. It has no model cost. Its CPU time is unmeasured.

Run separate workers with the same input. Return receipts to their corresponding evaluator directories. Never transfer keys or source annotations for the final turn.

```sh
# Separate workers, same questions, distinct output files
node scripts/natural-worker.mjs questions.json rows.jsonl
node scripts/natural-worker.mjs questions.json rows.jsonl typed
# Evaluator
node scripts/score-natural.mjs "$B/natural"
node scripts/score-natural.mjs "$B/natural-typed"
node scripts/replay-preferences.mjs "$B/natural-typed" ../Emberfold
```

History uses the entire prefix. Compact uses only the previous assistant and final user turn. Both must return both values. Delta uses the same short prefix and emits only changed fields. Scoring merges the patch into the supplied prior values. The typed replay uses provider JSON schema with arbitrary string values. It does not supply answers. Score both fields against aliases after case and whitespace normalization. Missing required keys, extra fields, malformed JSON and incomplete output fail. The replay through the preference ledger validates unique whole-phrase citations in the last user message. On failure a compact method uses the measured full-history call once. Charge both calls and record deferrals separately. The prior values in this replay are labeled starting fixtures. This does not demonstrate autonomous earlier extraction.

To test typed operation codes on the earlier two-change confirmation archive, transfer only its unlabeled payload and worker dependencies to a fresh worker. Compare the typed result to the frozen classifier without changing the original receipts.

```sh
node scripts/typed-action.mjs payload.json typed.jsonl
node scripts/score-typed-action.mjs "$B/temporal-confirm"
```

### Journal, evidence and durable memory

Build the three checkouts and the HiveMem TypeScript SDK locally. To exercise the product libraries together, provide an empty, disposable loopback Qdrant instance and optionally a second empty instance for snapshot restore. The harness refuses populated stores. It creates synthetic private records, reopens Lucent and HiveMem after a lost reply, races two clients, verifies a scoped undo, tests historical reads and owner checks, and verifies expiration and deletion after reopening. Dispose of both lab instances when finished.

```sh
node scripts/check-preference-stack.mjs ../Emberfold ../HiveMem "$TEST_PORT" "$RESTORE_PORT"
```

This checks the single authoritative writer with concurrent requests. The restore is a round trip of the store's logical snapshot. The harness does not invoke deployment backup tooling or run a live Senti trial.

### Remove the annotated starting state

The additional replay uses the same conversations and field names. Strip all prior values
from the worker packet. Each item has only id, service, fields and turns. Keep the keys
in the original evaluator directory and lock both digests. The direct call reads the full
conversation. The two-stage method first predicts the two fields from the prefix before
the final exchange and then applies that exchange with the compact prompt. A malformed
initial state becomes two UNKNOWN values. Both stages use typed JSON. Score both final
fields against the same aliases. The incremental cost assumes an existing prediction.
Use the combined figures when constructing it for this decision.

```sh
node scripts/unseeded-worker.mjs questions.json rows.jsonl typed
node scripts/score-unseeded.mjs "$B/unseeded" "$B/natural/keys.json"
```

## Continuous dialogue

Use the Qwen4 lab endpoint, credentials and fixed sampling from the budget study. Every completion in this series uses schema-constrained JSON, reasoning off, a 128-token output limit, one attempt and four workers. Workers process separate conversations concurrently. Turns within a conversation are strictly sequential. Each policy sees only the prefix through the current turn, its own predictions where applicable, and the declared task. There are no answer-key resets.

For each study, use an empty private directory, save a shuffled or preassigned `questions.json` array and the evaluator-only `keys.json` array, and record their JSON digests as assignment and labels in `lock.json`. Preserve the exact generator, selection rule and a file-hash manifest. Never send the keys, lock or generator to the worker. Only transfer the packet, built dependencies and worker code. A local commitment verifies integrity, not independent custody. Verify the original manifests before scoring. In the following commands `$B` is the private study root. Each worker runs in its own isolated directory.

### Controlled speaker changes

Each item contains a 32-character hexadecimal ID, subject, map of three field names to authorized speakers and an ordered list of speaker/text turns. The owner map is supplied by the host. These experiments do not authenticate people or infer who has authority. Each key supplies a matching ID and the target state and turn kind for every step. Initialize all fields to UNKNOWN (encoded as a question mark). Score exact agreement on all fields after trimming, collapsing whitespace and case folding.

```sh
umask 077
# Worker, first study
node scripts/continuous.mjs questions.json rows.jsonl
# Evaluator after retrieving receipts
node scripts/score-continuous.mjs "$B/long" > "$B/long/report.json"
node scripts/owner-replay.mjs "$B/long" > "$B/long/replay.json"
```

The full-history arm reconstructs three fields from scratch after every turn. Rolling supplies its own last prediction and up to three recent turns. The edit policy skips speakers who own no field. Otherwise it asks for per-field changes and can retain, reopen, restore the previous value or apply a cited phrase. It blocks attempts to edit another speaker's field. For this first pilot, a case-insensitive substring in the last three messages is sufficient to pass the phrase check. This is a weak evidence filter. An undo pops the latest choice on its field stack. The stack is a research control. The separate product-ledger experiment appends a successor on undo.

The exploratory owner replay rescores the independent full-history calls. The speaker gate skips observers. The field gate also holds a field unchanged unless its owner is speaking. The citation gate additionally requires a recent matching phrase. This replay is possible because the full-history prompts are independent of earlier outputs. Do not substitute old calls into a changed rolling history.

### Natural topic changes

The longitudinal sample uses original exchanges from the [Schema-Guided Dialogue test split](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue/tree/master/test). Exclude the 123 source dialogues in the earlier free-form study. Restrict selection to multi-service conversations with at least 34 messages. Choose three nonnumeric field names across services and phases, requiring recurring annotations. The local study takes the 12 longest eligible dialogues after a seeded shuffle. Verify alternating user and assistant roles. The model receives the requested field names from the start. It receives no annotated values. No speaker labels or corrections were added to these transcripts.

Each packet entry supplies id, fields and an array of utterances starting with a user. Each key supplies id and states, one map of accepted aliases per user turn. Retain the last observed eligible annotation for each field across service changes. Before the first observation the reference is UNKNOWN. An absent field or an excluded annotation such as dontcare leaves the previous value in place. This measures last-observed values, not the status of a live reservation or an inferred permanent preference. Report all-known cases separately because early unknowns can be easy.

```sh
# Worker, second study
node scripts/endurance-worker.mjs questions.json rows.jsonl
# Evaluator
node scripts/score-endurance.mjs "$B/endurance" > "$B/endurance/report.json"
```

Score after each user message. Full history gets the entire prefix. Rolling gets the preceding assistant and current user plus its previous three values. Periodic uses rolling except on every sixth user message, when it substitutes a full reconstruction. At each step, byte-identical prompts within that conversation share one recorded inference. Each policy is charged the full cost of the calls it would make. The physical run totals count those calls once.

### Measurement

Scoring verifies every prompt digest against reconstructed policy state, disallows missing or duplicated observations, and checks provider identity, sampling mode metadata and response commitments. Record exact joint accuracy, field accuracy, accuracy on changed fields, previously correct fields lost while unchanged, wrong values carried forward while unchanged and recovery. A malformed response fails its turn and retains the previous state for the next inference. A joint turn score is one trial even if three fields change. Repeated turns are correlated. Compare whole trajectories and terminal outcomes rather than treating turns as independent replications.

The reports provide cumulative accuracy, input and generated tokens and elapsed request milliseconds after each step across conversations. Cumulative entries sum through that step, including all completed shorter conversations. Total time sums individual requests across parallel workers. It differs from wall-clock runtime. A skipped inference costs zero provider time. The first study groups six turns per block. The natural study reports thirds by conversation length. Token charges include schema-constrained outputs as reported by the provider. No user think time, financial cost or production speed is estimated.

### Five-speaker journal experiment

Use different subjects and names. Three people each own one field. A fourth person is an observer. The assistant can suggest an alternative. Only the field owner can accept it. Each of eight 48-turn scripts includes an unrelated discussion, an apparent takeover, comparisons, withdrawn choices, conflicting reports, prior decisions restored by reference and an assistant proposal affecting multiple fields.

Run the three original policies unchanged and add a fourth with a separate journal. Build Emberfold locally. Supply the trusted absolute path of its built core entry module or an equivalent local adapter exporting `sha256` and `selectRevisionEvidence`. Keep identical adapter versions at inference and evaluation. The worker also needs the Ardent SQLite SDK, Lucent's built journal and preference modules, and the continuity scripts. The evaluator regenerates every transition and checks the hash of the four states at every turn.

```sh
# Isolated worker, separately from all previous studies
node scripts/ledger-worker.mjs questions.json rows.jsonl "$EMBERFOLD_MODULE"
# Evaluator
node scripts/score-ledger.mjs "$B/continuity" "$EMBERFOLD_MODULE" > "$B/continuity/report.json"
node scripts/continuity-disagreement.mjs "$B/continuity" "$EMBERFOLD_MODULE" > "$B/continuity/disagreement.json"
node scripts/drift.mjs "$B/endurance" > "$B/endurance/drift.json"
node scripts/continuity-report.mjs "$B"
```

The ledger sees a field owner's current value and the last three turns. It receives an action and string value. KEEP does nothing, OPEN defers a choice, UNDO appends the previous confirmed value, SET requires an exact phrase in the last user message, and ACCEPT requires a unique span from the immediately preceding assistant proposal. Unsupported commands are blocked. The ledger uses Lucent's existing SQLite journal in Observe mode in a disposable directory. The worker shuts and reopens the database at midpoint, checks the recovered state, and discards the temporary database after the conversation. The host transcript remains available to verify citations. There are no writes to operating memory. Timings include local ledger initialization, validation, updates, reads and midpoint restart. Other arms include provider time only. This is a comparison of entire strategies, including different prompt formats and evidence requirements.

The field-filtered history control reuses full-prefix calls only on authorized turns and updates only the speaker's field. The separate disagreement replay runs both incremental policies independently. On each owner turn when they differ about the authorized field, it checks the full-prefix response. It uses the other tracker's value only if full history agrees. The change applies just to the displayed result. It never feeds either tracker. Charge the serial sum of both trackers and all conditional checks. Diagnostic simulations are separate from the physical request count.

The viewer and CSV are generated locally from aggregate measures across the studies. The viewer does not include source utterances or model responses. Retain both with the private reports.

### 60-turn transfer

The final controlled set uses six new subjects with three rounds of changes. Each round rotates the owner asked to undo a decision, reconsider a choice or respond to a proposal. It changes the positions of values in a list and includes acceptance, rejection, a misleading quotation, another project, observer instructions and a gap before undo. The cases are authored for this lab. The 18 rounds share their design and are not 18 independent samples.

Keep the original methods and the conditional reread rule fixed. Add a focused ledger with the same journal rules and a revised prompt stressing the difference between discussing an alternative and withdrawing a decision. Require SET to name a value in the current user turn and ACCEPT to cite the preceding assistant. The two ledger calls run in randomized order for each authorized turn. The independent journals reopen after turn 30. No projected memory or other external effect is enabled.

```sh
node scripts/transfer-worker.mjs questions.json rows.jsonl "$EMBERFOLD_MODULE"
node scripts/score-transfer-long.mjs "$B/transfer-long" "$EMBERFOLD_MODULE" > "$B/transfer-long/report.json"
node scripts/continuity-report.mjs "$B"
```

The ledger scores include the local initialization and opening of the database, source verification, revision writes and reads. The owner-filtered and disagreement rows reuse observations. The disagreement path runs both incremental trackers for every authorized turn and additionally reads the full transcript when their predictions for the affected field differ. Its serial cost includes all three calls on those turns. No simulated repair modifies either underlying trajectory.

The natural dialogue worker originally used a parser for field names without digits. That rejected service keys such as `Rooms_2__location` and prevented rolling feedback. Discard the entire affected run, preserve its receipts separately, and rerun from the start with the service-key parser. The 48-turn generator originally hashed its assignment before schema validation reordered properties. Its scorer verifies both the exact pre-validation digest and the validated packet representation while rejecting unknown properties. The 60-turn lock hashes the validated representation.

### Service definitions and known routing

The 12 original conversations form a development sample. The next 12 longest eligible conversations in the same seeded ordering supply a separate transfer sample. Keep these sets disjoint, store the original source digest list, and use the [published service definitions](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue/blob/master/test/schema.json). Neither split shares conversations with the 123-case update study. Transfer is within one public corpus. It cannot rule out model exposure during training.

Prepare `payload.json` using the natural study format plus definitions keyed by field name and one list of currently active service identifiers per user turn. Store labels privately with an additional split field. Include service names only from current and previous turn annotations, never the labeled values. Do not send the evaluator keys or split membership. Full history, full history with definitions, and service-scoped prompts run separately. The first two never receive routing annotations. The third uses the current service identifiers supplied by the benchmark, requests only matching fields, and reads only earlier exchanges assigned to that service. It skips unrelated turns. It keeps values for all inactive fields.

```sh
# Evaluator, exploratory filtering of the development sample, requires routes.json
node scripts/service-replay.mjs "$B/endurance"
# Isolated worker, definition and routing comparison
node scripts/service-worker.mjs payload.json rows.jsonl
# Evaluator for both splits
node scripts/score-service-context.mjs "$B/services" > "$B/services/report.json"
node scripts/continuity-report.mjs "$B"
```

Retaining an earlier nonmissing value when a response is UNKNOWN is an exploratory output policy. It shares the inference path because previous outputs do not influence the prompt in these arms. The last-observed annotation rule favors retention. Never apply this to a user explicitly withdrawing or erasing a preference. A host without trustworthy routing information cannot assume the same cost or quality. The study does not include the cost of predicting a service name.

The final viewer has separate tabs for each study, including the service transfer sample. Hover the plot or adjust the turn slider to compare cumulative values. Select a method in the legend to highlight its line. The CSV includes the method and study identifiers, observations, correct decisions and fields, request counts, input/output tokens, total provider or ledger time, median and P95.

### Describing old choices versus reinstating them

The 60-turn scripts exposed a repeatedly mishandled quotation. To investigate its mechanism we wrote 36 new minimal pairs. Both speakers in a pair are the same authorized person with a known current and earlier value. One utterance refers to the earlier choice without making it current. The other brings it back. The wording, subject and values are evaluator-authored. There is no random sample of real user intentions.

Each private task supplies an opaque ID, subject, field, current and old values, and three messages. Keep pair identity and the change label only in the evaluator keys. The worker runs a focused ledger action prompt without a separate old-value hint and a targeted YES/NO check with the old value identified. The check has more explicit context and a simpler job. It is only applicable when a historical candidate is known.

```sh
node scripts/reaffirm-worker.mjs questions.json rows.jsonl
node scripts/score-reaffirm.mjs "$B/reaffirm" > "$B/reaffirm/report.json"
```

Treat KEEP as no change. UNDO or SET of the named previous value proposes restoration. Mark everything else as an unusable response. The simulated selective path requests confirmation only upon proposed restoration. Measure both correct per pair, false restorations, true reversals preserved and the cost of serial confirmation. Invalid results fail. This is a diagnostic branch without live approval or execution authority. Do not retrospectively substitute these calls into the earlier 60-turn trajectories.

The service report also includes a post hoc full-history control with the same retention rule and no field definitions. The original score file is retained separately. Do not infer that retaining an older value is appropriate when the user has explicitly withdrawn it.

### Advisory historical-reference checks

The decision study reuses the historical-reference pairs and adds four probes each
for tentative, disputed, withdrawn and ambiguous language. Supply a private packet
with opaque id, owner-bound field definition and statement containing current value,
candidate and message. Only the evaluator holds the labels. The second test
asks only whether the earlier candidate was recommitted. The binary NO category
collapses all other outcomes. Compare false confirmations and missed legitimate
choices instead of comparing raw accuracy across different classification tasks.

```sh
# Isolated workers with their own packets and receipts
node scripts/decision-worker.mjs questions.json rows.jsonl
node scripts/commitment-worker.mjs questions.json rows.jsonl
# Evaluator
node scripts/score-decision.mjs "$B/decision"
node scripts/score-decision.mjs "$B/commitment" binary
```

Both tests are diagnostic. The six-way prompt is outside the operating path.
The binary helper cannot write a revision or grant permission. No trial was
promoted from these results.
