# Temporal preference revision across Lucent, Emberfold and HiveMem

**Status** · Host-callable libraries implemented in the three local checkouts. Qwen4-only research and synthetic durable integration checks completed. The libraries shipped subsequently. Durable host integration remains opt-in and is validated separately.

## Delivered interfaces

- Lucent exports `PreferenceLedger` and `citePreferencePatch` from `./preferences`. A host must supply identity, trusted turn metadata, authorization checks, event order and field scope. Revisions and projection receipts use the existing journal events. Exact source text stays in the host's authorized history.
- Emberfold exposes `selectRevisionEvidence` in its core library. It validates source roles, hashes, offsets, order, namespace, field and dependency closure before returning a budgeted view. Callers keep the original transcript.
- HiveMem advertises `preference_revisions` via capabilities. The TypeScript SDK preflights support and checks current visibility after publishing. A private episodic slot has one successor per predecessor on the authoritative writer. The stable slot detects a conflicting retry after a service restart.
- A synthetic integration harness exercises all three with two disposable Qdrant instances. It checks lost acknowledgements, racing requests, field-specific undo, temporal visibility, expiration, deletion, owner isolation and snapshot restoration. The two writers were clients of the same server. Independent competing database writers are outside this deployment design.

## Remaining host work

An application must bind the libraries to an authenticated identity and the actual turn stream. It owns speaker verification, proposal interpretation, opt-in persistence, deletion and redaction propagation. Register no ordinary-task hook until activation is separately approved. In particular, a word appearing in a message is insufficient proof of a decision. A field marked unresolved must never be used as a commitment. A revoked source must block projection, including retry of an existing claim. Private memory may still hold an older authorized projection until the host withdraws it. Keep field reads scoped to the local head.


## Decision to support

A user asks for jazz in the den, changes the room to the kitchen, declines an offer to change genres, then asks to undo the room change. The current request should be jazz in the den. The earlier kitchen choice must remain explainable. An unrelated conversation about a venue called Kitchen should have no effect.

A user can authorize an action only through the host's existing controls. Remembering a preference grants no authority to perform an action.

## Current capabilities

| Project | Reuse | Gap to close |
|---|---|---|
| Lucent | The lineage and stale-parent checks in `src/beliefs.ts`, journal transactions and the projection outbox in `src/projection.ts` | Keep conversation preferences separate from beliefs about the agent. Distinguish user decisions from mentions, suggestions and unresolved comparisons. |
| Emberfold | `prepareContext`, `validateCheckpoint`, `resolveSources` and the correction, supersedes and resolves fields in `packages/core/src/contracts.ts` | Expose a compact view of the evidence for each requested field, with exact citations and a way to retrieve earlier revisions. |
| HiveMem | Private records, create-time supersession, idempotent creates, historical reads, graph, diff and as-of query support in `HIVEMEM_API.md` | Confirm concurrency and retention behavior for stable field identities across processes. Project only preferences the user intended to persist. |

Ardent already maps a development projection's supersession link to HiveMem's top-level `supersedes` attribute in `src/memory.ts`. Keep this existing self-knowledge path separate. An ordinary conversation preference belongs to its conversation unless the user opts into a wider scope.

## Shared contract

Use one lineage per workspace, profile, user, conversation, task and field. Give every revision an opaque ID, expected parent ID, source message references and digests, author role, operation, normalized value, decision status and effective time. Record host sequence separately from wall time. Repeated delivery of the same source event must return the same revision. Scope changes require an explicit decision.

| Event | Current field | Evidence to retain |
|---|---|---|
| Clear user selection | Append a confirmed successor | The user's statement and prior head |
| Assistant suggestion | Leave the head unchanged | Proposal ID and source, pending only |
| User accepts an unambiguous proposal | Append a successor after verifying proposal identity and parent | Proposal and acceptance together |
| Comparison or conflicting constraints | Block commitment on the affected field and retain its last confirmed value separately | Both branches and the unresolved question |
| User rejects a proposal | Close just that proposal | Rejection and proposal ID |
| User requests a scoped undo | Append a new revision restoring that field's prior value | Undo request, restored revision and superseded head |
| Ambiguous reference, missing citation or stale parent | Re-read authorized sources or ask for clarification | No inferred write |

On expiry, deletion, loss of permission or redaction, suppress inaccessible historical content and invalidate derived views. A rollback must never revive erased or expired data.

## Implementation order and verification

1. **Lucent, isolated event reducer.** Start with the offline operations in `scripts/temporal.mjs`. Replace the lab's matching of literal option text with typed events grounded in user turns. Resolve the intended field before applying undo. Track multiple pending proposals and reject stale replies. In a transaction compare the expected parent, append the event, advance only that field and enqueue eligible projections. Rebuild the same state from ordered events after restart. Test duplicate delivery, out-of-order updates, multi-field turns, repeated corrections and concurrent changes. Keep evidence and candidate state out of normal logs.
2. **Emberfold, evidence selection.** Consume Lucent's revision references through an optional storage-independent adapter. Preserve exact source spans for the winning decision, unresolved alternatives and any acceptance pair. Retrieve superseded evidence only when needed for undo or explanation. Preserve original message order, protected passages and complete tool transactions. Treat all checkpoint content as historical and unverified. Verify source hashes, field ownership, causal links, budget accounting and behavior when a required source disappears. Existing callers must continue to receive the same result when the adapter is absent.
3. **HiveMem, optional private persistence.** Start with an isolated contract test against the existing create, supersede and historical read APIs. Use a stable revision idempotency key and a private owner-scoped namespace. Verify two writers racing on one parent, retry after a lost acknowledgement, read-your-writes, as-of history, expiration, deletion and restoration from backup on the durable backend. Add a conditional expected-head write only if the current durable path cannot enforce one successor. Preserve the current API for existing callers. On projection lag, read the local journal head and never re-promote a stale memory.
4. **Integration, offline replay then observation.** Compare full history, evidence only, normalized field summaries and operation-based updates. Include cases where multiple fields change, an older change is explicitly undone, suggestions overlap, and the user declines an unrelated proposal. Use independently authored conversations with Qwen4. A second model is outside the current study. Keep unresolved choices, false interruptions, wrong fields and lost context separate. Measure prompt and generation tokens, checkpoint and lookup overhead, median and P95 time, fallback frequency and complete conversations. Include every retry. Do not count a fallback repair as a successful primary decision.

## Release decision

The initial tests are constrained, single-model, simulated decisions. Require a fresh test showing benefits on settled requests and no increase in premature actions before proposing activation. Keep each project's release independent and preserve old readers. Disable the optional adapter and return to ordinary full-history handling if checkpoint validation or projection consistency fails. Preserve authorized audit history while stopping new writes. An operating trial remains a separate approval, limited to one approved caller and casual replies, returning to Observe after 20 eligible replies or seven days, whichever occurs first.

## Implementation checklist

- [x] Replay corrections with Emberfold source verification, field-specific parents and stale-parent rejection in an isolated Lucent harness.
- [x] Compare global undo, model-selected fields, deterministic field resolution and full-history reconstruction on separate source dialogues. Preserve fallback failures and all costs in the reports.
- [x] Exercise private supersession, undo, idempotent retry and owner isolation on an in-memory HiveMem server with synthetic records.
- [x] Add typed operation outputs and measure rejected output, conflicting references and fallbacks against the frozen parser. Both confirmation errors used unrecognized Markdown headings.
- [x] Add a deterministic language-only baseline and original free-form changes across multiple services, including simultaneous edits. Replay with and without annotated prior values.
- [x] Cover repeated revisions, distinct tasks, multiple proposals, retraction, stale events and explicit consent with synthetic tests.
- [ ] Obtain independently authored long sequences with multiple speakers, at least three revisions to one field, ambiguous pronouns and retracted proposals. Measure premature changes and unnecessary interruptions. The original two-field corpus cannot answer all of these questions.
- [x] Build and test the scoped event reducer, optional evidence adapter and durable projection contract in the order above. Require zero unauthorized writes and no resurrected deleted records on all integration fixtures. Compare decision quality and interruption rates separately from persistence success.
- [ ] Review the replication and durable integration evidence before a separate activation decision. The offline scorer must never change operating mode.
