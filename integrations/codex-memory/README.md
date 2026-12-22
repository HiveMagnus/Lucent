# Lucent Codex Memory
## 0.1.0-rc.1 · Linux preview

This local Codex hook supplies a short, cited fact when you ask about a supported public Hive release or package. It leaves your conversation intact. It sends no requests to a separate AI provider. Codex still sends your normal conversation and any added context to its configured model.

This preview uses a random, stable 50/50 split per session. Stock sessions get no added context. In treatment sessions a repeat request can reuse an earlier delivery. Unrelated or unsupported requests receive no fact. No private repository indexing, live status, release authority or background syncing is included.

### Verify before use

Use x86-64 Linux, system Python 3.12 at /usr/bin/python3.12, bubblewrap at /usr/bin/bwrap with unprivileged user namespaces available, and Codex with hook support. Tested with Codex CLI 0.177.4. Keep sandbox restrictions enabled. If the checks fail, do not install.

Compare the archive SHA-256 with a digest obtained from the sender via a trusted channel. A checksum alone cannot authenticate the author. From the extracted directory run

```sh
sha256sum -c SHA256SUMS
/usr/bin/python3.12 -ISB check.py
```

The checks run in temporary directories without credentials or model calls. Review the bundled code. Use a dedicated Codex profile with no other hooks. The installer respects CODEX_HOME, defaulting to ~/.codex. It refuses to replace an existing hooks.json. Keep the same profile for all commands.

```sh
/usr/bin/python3.12 -ISB trial.py stage
```

Inspect the generated hooks.json in the printed directory. If you choose to proceed, run

```sh
/usr/bin/python3.12 -ISB trial.py enable
```

In a fresh Codex session review each command using /hooks. Expect SessionStart, UserPromptSubmit, PostModelRequest, Stop and Interrupt. Only trust the commands you reviewed. The installer leaves trust settings alone. See the [Codex hook guide](https://learn.chatgpt.com/docs/hooks).

Try “Which package versions do Lucent and HiveMem list in their manifests?” and ask again. Use “skip memory” to suppress a lookup. A stock session, an unsupported phrase or an expired extension can all produce no added context. Start a new conversation to clear earlier context.

### Sources, scope and retention

Hive 4.0.12 compatibility and upgrade facts are historical. See [the pinned compatibility table](https://github.com/HiveMagnus/Hive/blob/2a4c13447537d9cf99134d32adf22148f6e08a6b/docs/COMPATIBILITY.md) and [upgrade notes](https://github.com/HiveMagnus/Hive/blob/2a4c13447537d9cf99134d32adf22148f6e08a6b/UPGRADING.md). The opt-in trial also includes fixed Lucent, Emberfold and HiveMem manifest versions and changelog dates in tools/facts.json for seven days from staging. Multi-project requests must start with Lucent. The original Hive reader and observer continue until disabled. No automatic refresh occurs.

The hook processes submissions and completion events locally inside a network-isolated namespace. It saves numeric counters, timings, keyed identifiers and optional grades in the trial directory. The key stays local. It never saves prompt, response, transcript or repository contents. Codex has its own retention settings. Rows age out on subsequent submissions after 30 days. Delete the trial directory after disabling to erase the local database and key.

Eligibility is checked every time. A completed metered turn with a nonempty reply is a proxy for delivery. Reuse requires the same session, working directory and exact approved packet within one hour. Interrupts, opt-outs, unrelated requests, missing usage, resume, fork and compaction invalidate reuse. Reuse can save context, but cannot guarantee recall, citation quality or cost reductions. Changing user or access should always start a fresh conversation.

### Report and remove

```sh
/usr/bin/python3.12 -ISB trial.py report
/usr/bin/python3.12 -ISB trial.py disable
```

The report separates emissions, confirmations and reuse. A version match is a limited proxy for accuracy. Disable renames the reader so loaded commands also stop working. It only removes a byte-identical hooks.json. If you changed that file, remove only this trial's entries yourself. Check /hooks and start a fresh session. The remaining directory named lucent-revision-trial contains only this installation and can be removed after you finish reviewing the reports.

### Checking integration delivery

The submit handler trims surrounding ASCII spaces, tabs and line endings before
selection. It rejects embedded lines, control characters and structured prompt
values. It never looks for a question inside additional instructions. The same
selection runs for both session arms. Only the prefetch arm can emit evidence.

For an explicit acceptance check, submit the following as plain text.

    Which version of Magnus does Hive pin? Include the retrieval receipt if supplied.

Only this exact diagnostic question requests a per-turn receipt. The handler
checks the final message for a complete, session-specific receipt and stores a boolean.
The ordinary stock and prefetch totals exclude these probes. The separate
diagnostic counts show how often a receipt was emitted and echoed. A probe
cannot receive a manual rating.
The report separates eligible lookups, writes to stdout, completed metered
turns, reuse and proof echoes. A completed turn alone cannot prove that the
model read the evidence. A missing echo is inconclusive. Exclude acceptance
tests from estimates of ordinary use.

New diagnostic rows follow the existing 30-day turn retention. They contain
fixed categories and counts, including a client label when the event provides
one. Unknown clients stay unknown. Handler time excludes sandbox startup.
Failures before Python starts or while the database is unavailable cannot
self-report. Existing rows without diagnostics remain intact. After changing
hook commands, review the new commands in /hooks before testing them.
