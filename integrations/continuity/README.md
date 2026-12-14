# Optional session adapters

Stage from the Lucent root with the build and check commands in the main README.
Use Node 24.22.3 or later in the supported release line. Install only into the
intended profile and verify the candidate on a disposable home first. Preserve
configuration, plug-ins and an exact rollback copy. Do not replace the host runtime.

The Ardent entry is the staged absolute path to `ardent.mjs`. It only observes
completed direct tasks with session IDs. It cannot change replies or publish
memories. Inspect aggregate counters and synthetic checks at the authenticated
plugin routes `/api/v1/plugins/lucent-continuity/status` and
`/api/v1/plugins/lucent-continuity/self-test`. CLI command `lucent-continuity`
also checks the isolated adapter. No transcript content appears in counters.

The Hermes entry is a user plugin named `lucent-continuity`. Its pre-inference
hook runs only on explicit decision commands. It requires a session, a turn or
task ID and a sender identity (or local CLI), skips subagents, and checks the
active home. The helper receives no provider credentials. It returns a short
data-only record for the requesting turn. The model renders the response.
It has no authority to act and no persistent store. Do not put secrets in
commands. Use a private conversation because the response can quote the record.

Examples, each sent as a separate message:

```text
decision define room = Listening room
decision set room = den
decision set room = kitchen
decision history room
decision check room = den
decision check room = den
decision undo room
decision show room
decision use room = Which room did we agree on?
decision tentative room
decision dispute room
decision withdraw room
decision pause
decision resume
decision forget room
decision forget all
```

Check reports a separate observation. An unresolved review withholds the current
value. History retrieves only the current and previous evidence and their
dependencies. Undo appends a new choice. Forget removes the field's session
cache, leaving ordinary host transcript retention unchanged. The cache holds
up to 32 session/sender pairs and 64 explicit events per pair, in memory only.
Entries expire on access after one idle hour or on plugin reload. Hermes also
clears the session on end, reset and deletion events. No automatic profiling,
full-history search, provider changes or HiveMem writes are enabled.

Use `decision topics` for a field-name index and `decision search room = den`
to search the current and selected prior evidence of that field only. Two
separate mismatches stage a candidate if a verified predecessor exists.
Inspect `decision review room` and explicitly send `decision approve room = ID`
or `decision dismiss room = ID` with the returned identifier. Approval appends
a new owner revision. Dismissal leaves a disputed value withheld. A fresh
decision supersedes the draft. This is a session cache with no cross-chat search.

Adapter 0.2.1 marks a conflict as `unresolved review` and keeps both alternatives
out of ordinary replies. Inspect `decision history room` for the two citations
before requesting an approval identifier with `decision review room`.

## Optional Ardent management binding

The passive observer remains separate. To authorize explicit decisions in one profile, supply a
private profile plugin factory returning `managedPreferences(binding, client, authorized)`
from the staged `managed.mjs`. Bind one field to one existing direct session. The binding
includes `profile`, `workspace`, authenticated human `owner`, private HiveMem `agent`,
`session`, `task`, `field` and `definition`. Use a durable HiveMem client supporting
reconciliation. The synchronous authorization callback must recheck access, consent and
source retention for the binding. A revoked or redacted source must deny access. Never
derive this callback or binding from a model response.

The route requires Lucent advise mode, the Ardent management bearer and a separate
owner credential of at least 32 characters in the protected environment variable
`LUCENT_PREFERENCE_OWNER_TOKEN`. Authenticate the owner outside the model and pass the
matching credential in `X-Preference-Owner`. Never place credentials in task text.
Adapter 0.3.0 adds an explicit `{"action":"saved"}` lookup on the same owner endpoint.
It skips temporary overrides, checks the acknowledged source against the store and
returns no saved value after withdrawal or an unsaved replacement. Pending delivery
requires recovery first. See [the disposable walkthrough](../../JUST_THIS_ONCE.md).

POST to `/api/v1/plugins/lucent-preferences/owner` with `{"action":"read"}` or
`{"action":"retry"}`. A write takes `action` equal to `apply`, the current `expected`
head (initially null), and `taskId` of a completed, direct, matching user task.
Only the original prompt is read. The result or assistant text cannot authorize changes.

| Original task | Owner intent |
| --- | --- |
| `decision save room = den` | Save or correct a private choice |
| `decision temporary room = den` | Override locally while keeping a saved default |
| `decision local room = den` | Retire a saved choice without saving the replacement |
| `decision withdraw room` | Withhold the old choice |
| `decision erase room` | Withdraw and soft-delete the remote field history |
| `decision restart room = den` | Fresh consent after authoritative remote deletion or expiry |

A request that does not return a verified result carries a fixed `reason`, and the
profile log gets one line with the same word. Neither contains a value or a prompt.

| Status | `reason` | Meaning | Next step |
| --- | --- | --- | --- |
| 403 | `mode` | Lucent is not in advise mode | Set the mode |
| 403 | `authorization` | The authorization callback denied the binding | Restore access or consent |
| 422 | `source_unavailable` | `taskId` is not a completed direct task of the owner in the bound session | Send the right task |
| 422 | `source_invalid` | The task's prompt is not one of the commands above for the bound field | Send a valid command |
| 409 | `stale_head` | `expected` is not the current head | Read, then apply with the returned head |
| 409 | `change_refused` | The ledger does not allow this command in the current state | Read the state and choose another command |
| 409 | `delivery_pending` | The change is journaled and the store has not confirmed it | Check the store, then `retry` |
| 409 | `restart_refused` | The store did not verify that the old record ended. The previous choice stands | Continue from the returned head |
| 409 | `projection_unverified` | The store did not confirm the saved choice: it is unreachable, or the record was deleted or expired | Check the store. If the record is gone, send a `decision restart` task |
| 409 | `stale_response` | The field changed during the request | Read again |
| 409 | `unverified` | Anything else. Logged at error level | Read the profile log |

A missing or wrong owner credential returns 403 `denied` with no reason and no log line.
A 409 or 422 also returns `verified: false` with the local `head` and `pending` flag while
access holds. A temporary override is refused with `change_refused` until the saved choice
it preserves is delivered. The log line adds the stage, the error class, a store status code
where there is one, and the ledger's own fixed wording for a local refusal. Text returned by
the store is never logged. Startup attempts recovery only while the binding is authorized,
and logs a recovery it had to defer.
An unavailable store cannot produce a confirmed success. The host keeps its own task
transcript under its retention policy. To roll back, remove the optional binding and
restart the profile, preserving its journal, source tasks and the matching pinned code.
Restore that binding before retrying pending work. Do not downgrade a writer over outstanding
work. The management adapter never changes the caller's reply.

A host can install the staged modules by importing `managedPreferences` from
`./managed.mjs` in a private Ardent plugin factory and returning its result.
The factory supplies the authenticated SDK client and the access callback.
See `scripts/check-preference-host.mjs` for an executable disposable profile.
The profile must keep its own source-retention, secret-management and per-session
revocation policy. Do not register the test harness as a live plugin.
