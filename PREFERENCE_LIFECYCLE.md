# Private decision lifecycle

The authenticated host binds the workspace, private agent, profile, conversation, task, human owner and registered field. Only the authenticated owner can issue a durable change. The host validates each cited role, source digest and span on every use. Model output, proposals and quoted instructions have no write authority. The expected head is a compare-and-set condition. Distinct writers cannot both advance a parent.

| Owner intent | Local read | Remote work |
| --- | --- | --- |
| Explicit temporary override | Local choice only | Keep the saved default. Require an explicit override and no unresolved remote operation, including a saved choice not yet delivered. |
| Replacement without saving | Local choice only | Retire an earlier saved choice using a value-free marker. Never send the replacement. |
| Durable replacement | Current confirmed choice | Claim and verify one authorized successor. |
| Dispute, uncertainty or withdrawal | Withhold | Suppress stale saved data. A withdrawal prevents restoration across that boundary. |
| Erasure | Withhold | Delete the authorized memory separately. Withdrawal is not erasure. |
| Explicit fresh start after expiry or deletion | New choice | Require fresh consent and proof of a terminated head before starting a new generation. No old value is recovered. |

A local change and its outbox intent share a journal transaction. Until the host drains it, other readers may still see an old remote value. Report pending or denied, never remote success. The host must drain outstanding work on restart and retry. A claim is an uncertain delivery until its matching receipt is durable. Reconciliation closes a still-empty deterministic slot or suppresses exactly the committed pending revision. Refuse another writer’s slot, a changed parent, revoked access or an unsupported server. A timeout or 404 never proves termination. Acknowledgments cannot replace newer decisions. An authenticated private read by exact ID checks the current record after any replay.

A fresh start advances the existing one-successor chain through a value-free boundary. An expired or deleted parent stays inaccessible. Retain minimal routing and revision evidence through cleanup to reject stale writes. Legacy journals are replayed with no implicit override. Older servers cannot reconcile and must leave that work pending. Recover by restoring the matching store and journal, rechecking identity and retrying the same operation. Never drop pending claims or edit receipts by hand.

A specific 409 refusal of a restart for lack of verified termination records a terminal refusal. The owner can continue from the preceding head. Other conflicts, timeouts and unavailable records stay pending. The authenticated management route names the reason for each refusal and includes the local head and pending flag on recoverable errors without disclosing a value. Re-read the head before retrying an owner action.
