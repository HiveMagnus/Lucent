# Continuity implementation plan

The goal is to preserve a speaker's actual decision while keeping a mention, a tentative alternative and an explicit withdrawal distinct. This phase implements host-callable components and tests them in isolation. The authenticated host supplies identity and access. The model can recommend a classification but cannot authorize a write.

| Phase | Owner | Deliverable | Acceptance |
|---|---|---|---|
| 1 | Lucent | Typed field registry, definition and decision owner per task | Reject unregistered fields, conflicting ownership and unauthorized speakers before inference or mutation |
| 2 | Lucent | Distinguish historical references from current requests, expose clarification on ambiguity | Recheck the historical-mention challenge on Qwen4. Report false changes and missed reinstatements separately |
| 3 | Lucent and HiveMem | Confirmed, tentative, disputed and withdrawn states with opt-in private projection | No unconfirmed value reaches current preference reads. Reopen the store and verify history, owner boundaries and supersession |
| 4 | Emberfold | Retrieve the affected field's current and superseded evidence on demand | Validate original hashes, roles, time order, dependencies and total budget. Do not include another field |
| 5 | Lucent with Emberfold and HiveMem | Detect persistent disagreement and selectively recover | Distinct discrepancies against one head trigger a bounded review. Rebuild only that field, retain traceability and require new owner evidence to correct it |

## Sequence

1. Extend the append-only preference journal using existing events. Keep older readers and confirmed projection requests compatible.
2. Expose scoped evidence selection and private status markers. Validate each component independently, then run the integrated restart and recovery scenario on disposable databases.
3. Compare decision quality and cost on the existing historical challenge and new uncertainty examples. Keep the initial score and any exploratory replays separate.
4. Review failures, controls and remaining deployment risks before any activation. This original study did not activate durable projection. The libraries and optional session adapters subsequently shipped.

## Operating boundary

Use field definitions supplied by the application. An unknown model response preserves earlier confirmed information only when the owner has not withdrawn or disputed it. A stored preference never authorizes an external action. On missing evidence, stale parents, permission loss or unresolved disagreement, request clarification and block use of the disputed decision. Keep private raw text and provider receipts out of version control.

## Delivery record

- [x] Bound each field to one owner and definition in a scoped registry. Registered field changes require a new scope. Unknown owners and cross-owner batches fail.
- [x] Separated historical intent checks from the authority to restore a preference. A six-label model probe misclassified 24/36 historical references as confirmations. A binary follow-up reduced that to 2/36 but missed six legitimate reinstatements. Treat the model as advisory.
- [x] Added explicit uncertainty and withdrawal states, with capability-gated private markers and current-head checks. Withdrawal stops prior-value restoration. Actual erasure is a separate lifecycle action.
- [x] Added two-branch evidence retrieval with a shared token budget. Both paths are checked against source permissions and hashes.
- [x] Added restart-safe disagreement tracking, a review latch and targeted journal, evidence and optional memory reconciliation. A new owner-confirmed correction leaves unrelated fields intact.
- [x] Tested a disposable, two-store deployment including replay after a lost reply, dispute, withdrawal, private history, retention and logical snapshot restore.
- [ ] Validate broader language, distinct observation independence, more than one writer service and operating outcomes before any automatic policy change.

## Product inspiration

[Claude's memory and search guide](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context) describes editable topic memories and separately visible chat search. The adapters adopt explicit topic controls and distinguish reviewing source evidence from loading current decisions. [Anthropic's agent memory analysis](https://www.anthropic.com/research/components-of-agent-memory) motivates keeping the common path small and retrieving cited sources on demand. [Managed Agents Dreams](https://platform.claude.com/docs/en/managed-agents/dreams) suggests a follow-up experiment with separate background proposals. Keep inputs read-only, reject incomplete or stale results and require confirmation before promotion. This phase does not implement background consolidation or search across chats.

## First review queue

The first phase of proposal isolation now ships as a host-driven, bounded
queue. It can run without a model and stores revision references separately
from current state. Explicit search reads the authorized field's current and
previous citations only. Recheck a draft after every head change. A canceled
or incomplete review cannot commit a decision. A periodic background model
and unrestricted cross-session search remain outside this release.
