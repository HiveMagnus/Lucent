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
