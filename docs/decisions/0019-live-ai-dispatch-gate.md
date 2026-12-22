# 0019 — A separate opt-in for live AI calls

Date: 2026-12-22. Status: technical decision within decision 0016 and the P07 task contracts.

## Context

Decision 0016 kept live model calls impossible until durable request, token, concurrency and monetary limits existed. They exist now. An installation may already have `AI_ENABLED=true` with a real key from earlier setup. Making calls possible must not turn that installation on by itself.

## Decision

A live call needs all of these. Each one is off, unset or zero by default:

1. `AI_ENABLED=true` with one provider, model and key.
2. `AI_LIVE_DISPATCH=true`. It is a second variable, defaults to off, and startup rejects it without `AI_ENABLED=true`.
3. A current price list for exactly that provider and model (`ai_rate_cards`): not disabled and not past `valid_until`.
4. An installation policy (`usage_policies`) with positive request, token, concurrency and money ceilings, set for that price list version.
5. Any scope or requester policy that exists also has every AI ceiling positive.

`AI_ENABLED=true` alone makes zero calls. The API refuses the request before it counts or queues anything, and the worker ends an already queued report without sending it.

Test transports are recognised by object identity. The production factory takes configuration and no transport. A test transport cannot be built or used when `NODE_ENV=production`.

The ceilings count from the installation's first call and have no monthly reset, like the existing request limits. An operator allows more by adding a policy version.

## Rejected alternatives

- Treating a stored key as permission to spend: it repeats the risk that decision 0016 closed.
- Limits in environment variables only: they cannot be checked in the same transaction as the reservations.
- Trying again after a timeout: the first call may have been charged, and neither provider documents request idempotency for it.

## Consequences

Turning live calls on is an operator action in two places, the environment and the database. The runbook is in `docs/SECURITY_AND_OPERATIONS.md`. No live call was made while building this, and this record authorizes none. Official platform data stays blocked by the input policy whatever these settings are.

Affected: AI_SPEC, SECURITY_AND_OPERATIONS, TRD, `.env.example`, P07.S02 and P07.S03.
