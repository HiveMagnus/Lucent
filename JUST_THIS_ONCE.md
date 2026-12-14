# Just this once

The owner saves the den for jazz, chooses the patio for one conversation and asks again in a new chat. Withdrawing the saved choice makes Ardent ask instead of assuming. A second save is deliberately interrupted before dispatch. The owner sees “Not saved yet” until retry succeeds.

This is a scripted owner demonstration with real Ardent sessions and a disposable HiveMem store. It does not infer consent from casual conversation. The test translates the fixed examples into explicit authenticated management actions. The saved room is scoped to jazz. A separate classical music lookup must have no saved room. The listening conversation never reads the management transcript. No audio or inference service is required.

With the existing stack test dependencies and built sibling checkouts, run from Lucent in a disposable workspace.

```bash
set -o pipefail
npm run build
LUCENT_ONCE_DEMO=1 bash scripts/check-stack.sh ../Emberfold ../HiveMem | node scripts/render-once.mjs > just-this-once.html
```

Open the resulting HTML locally. The walkthrough replays the synthetic messages verified in Ardent's session store. Next and Back move through the decisions. Show all displays the full exchange.

The management-only `saved` read uses the same authenticated owner binding. It skips temporary overrides, requires an acknowledged current saved revision and verifies the original source plus the remote value. A local change, dispute, withdrawal or pending delivery prevents an old choice from returning. A new chat uses the saved view. An override is tied to the listening session and the simulated local day. A host restart may also end the temporary override. Withdrawal stops future use. It does not claim that every historical record is erased.

The test separately simulates a lost acknowledgement after a successful write. In that case the owner route reports pending delivery until reconciliation. An unconfirmed value must never drive playback.
