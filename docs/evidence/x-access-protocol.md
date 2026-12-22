# Zero-cash X validation protocol

Task: P00.S02.T01. Date: 2026-10-07. Status: accepted as a procedure. No API call was dispatched while writing it.

This protocol does not authorize a live request. P00.S02.T02 stays blocked until an operator supplies authorized credentials and shows a permitted free-credit allowance outside this document. Do not paste tokens, card numbers, or balances into chat or Markdown. Record only sanitized shapes.

Prices below are the amounts on the X pricing page re-read on 2026-10-07. They are documentation, not this account's console rate. Recheck the console before any call. Evidence: [p00-s01-t02-provider-refresh.md](p00-s01-t02-provider-refresh.md).

> 2026-12-22: the requests below are now built and off by default. The executable steps, the ceiling and the stop rules are the "Operator X runbook" in [SECURITY_AND_OPERATIONS](../SECURITY_AND_OPERATIONS.md); the gate is [decision 0023](../decisions/0023-live-x-read-gate.md). The owner stated that day that the console shows free credits with auto-recharge off. No call has been made.

## Current gate (2026-10-07)

This installation has no developer app, credential, card, free-credit balance, grant expiry, or authenticated response on record. No `.env` file in `irl` contains X credentials. Live proof cannot start.

## Operator checklist before any request

Complete every item. Stop on the first failure.

1. Confirm the Developer Console, not this document, shows a free-credit balance and an expiry that covers the test.
2. Confirm auto-recharge is off. The credits API schema does not report auto-recharge, so the console is the check.
3. Confirm no spending limit can charge a saved card during the test.
4. Confirm the authenticated user owns the developer app if the owned-read estimate is the one being used. A company member authorizing an operator-owned app does not get that rate.
5. Confirm the worst-case amount in the table below is less than the remaining free balance, with deduplication not assumed.
6. Confirm `prepaid_balance` is not negative and `total_balance` is not zero, if a balance response is already in hand. Do not call `GET /2/usage/credits` merely to learn the price of that call; its unit price was not on the pricing page.
7. Record the check as yes/no plus the date. Do not copy the raw balance payload into the repository.

Absent credentials or an unknown allowance is a hard stop. Saving a card, buying credits, enabling recharge, or making a purchase is outside this protocol.

## Read-only requests

Use user context. Read only. One pass first.

1. `GET /2/users/me` with profile `public_metrics`. One returned user is a User Read at the documented US$0.010 rate. This endpoint is not an owned-read endpoint.
2. `GET /2/users/{id}/tweets` for that same user. Set `max_results=5` (the documented minimum), `exclude=replies,retweets`, and `tweet.fields` limited to creation time, author id, and `public_metrics`. Billing follows posts actually returned.

A second observation of the same posts is a separate collection fact. UTC-day dedup may leave it unbilled, and the docs call that a soft guarantee. Do not rely on it.

Leave out of this set: post lookup of posts the timeline already returned, follower identity lists, search, counts, filtered stream, `GET /2/tweets/analytics`, writes, and direct messages. Analytics has no documented unit price.

## Resource estimate

| Case | Documented amount |
| --- | --- |
| One pass, owned-read conditions met, 5 posts | US$0.015 (1 × $0.010 user + 5 × $0.001 post) |
| One pass, owned-read conditions not met, 5 posts | US$0.035 (1 × $0.010 user + 5 × $0.005 post) |
| Two passes, dedup not assumed, owned-read met | US$0.030 |
| Two passes, dedup not assumed, standard post rate | US$0.070 |
| One pass, user has no posts | US$0.010 |

Fewer returned posts cost less. These amounts exclude an unpriced usage or analytics call. The 3 million monthly post-read cap is far above this estimate and does not replace the free-balance stop.

Use the standard post rate as the ceiling unless the console shows the authenticated user owns the app. The dashboard ceiling for an unauthorized run is US$0: do not dispatch.

## Hard stop

- No API call while eligibility, free balance, or expiry is unknown.
- No API call while auto-recharge is on or cannot be shown to be off.
- No card save, purchase, recharge, or auto-recharge enablement.
- Stop before a request whose worst documented case exceeds the remaining free balance.
- Stop if the balance is negative, zero, or the response asks for payment.
- A 429 is a rate-limit failure. It is not a reason to buy credits.
- Do not retry a timed-out call until the first attempt's usage is reconciled.

## What a later authorized run must record

Sanitized only: granted scopes, account identity shape (platform, namespace, external id, entity type), post ids' presence without private text, counter field names actually returned, `observedAt` and `collectedAt`, credit expiry, and whether the owned-read condition applied. Two dated observations of one real post are required for P00.S02.T02. One response does not pass that task.
