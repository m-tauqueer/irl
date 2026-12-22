# 0023 — The gate for reading X

Date: 2026-12-22. Status: owner statement on credits; technical decision on the gate.

## Context

Until now nothing in irl could read X. The owner stated on 2026-12-22 that the X developer console shows free credits with auto-recharge off, and that their own profile and posts may be read with free credits only, once they have connected X in the app. irl has not seen the console and cannot check it. No balance is recorded.

## Decision

**Two requests only.** `GET /2/users/me` and `GET /2/users/{id}/tweets`, for the login's own account, with the fields of the [access protocol](../evidence/x-access-protocol.md). No write, search, lookup or follower list.

**A read needs all of these.** Each is off, unset or zero by default:

1. `X_LIVE_READS=true`, a second variable next to the X app's id and secret. Startup refuses it without them, and next to `PAID_COLLECTION_ENABLED=true`.
2. A recorded allowance that is a free grant, has an expiry in the future, says when auto-recharge was last seen off, and names the current price list.
3. An installation unit limit above 0. One unit is US$0.001 at X's published standard price.
4. A login that X has said belongs to the account.

An existing `.env` makes no read.

**A ceiling in the code.** The runbook records 70 units: two passes of the protocol, US$0.07. Whatever is recorded, the code reads the limit as at most 140 units, for one reconnect or lost answer. One pass is one page of the five newest posts since tracking began. The discounted price for an app owner's own posts is not assumed.

**One way through.** The login check, discovery and follower counts all take the same steps: admission, a mark that the call was sent, one call, one settlement. Post counts come with the list, so there is no separate counts request.

**What stops it.**

- X asks for payment or reports its cap: every X allowance is disabled at once.
- An answer is lost: it counts in full, and no further X call is made in the installation until the operator has counted it. Nothing is repeated blindly.
- An answer names another account or author: nothing is stored, the call counts, and the account asks to be connected again.

**Reconnecting.** A new login on a verified account is only saved. The account becomes active again when X names exactly the profile it already owns.

**AI.** Official X data stays blocked from every model. An account that X has been asked about is refused as a whole, its hand-entered posts included.

## Rejected alternatives

- Treating a saved X login as permission to read: it would turn on every installation that has one.
- Looking up posts by id for later readings: a third endpoint, and the list already carries the counts.
- Marking a post as deleted when the list no longer has it: the list holds five posts, so absence proves nothing.
- Retrying a lost call: it may have been charged, and X documents no idempotency.

## Consequences

- The ceiling counts what the database knows. A restored backup forgets later calls, so the runbook asks the operator to stop the allowance first.
- Erasing a scope with a lost call lifts the stop; its units stay counted.
- Only the five newest posts are followed. An older one gets no further readings. More pages or a higher ceiling is a reviewed change after real evidence.
- After the test, reading stops because the limit is used up. That is intended.
- The live tasks stay BLOCKED until real evidence exists. Building this path sent nothing to X.

Runbook: "Operator X runbook" in [SECURITY_AND_OPERATIONS](../SECURITY_AND_OPERATIONS.md). Affected: `.env.example`, Compose, TRD, PROVIDER_CAPABILITIES, P00.S02.T02, P04.S02, P04.S04.T04, P08.S01. This replaces the note in decision 0015 that a later check would be needed: this is that check.
