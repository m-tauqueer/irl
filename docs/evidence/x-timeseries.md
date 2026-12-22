# X time series

## Status (2026-12-22)

Result: BLOCKED. No X request was sent. The live read path exists and is off ([decision 0023](../decisions/0023-live-x-read-gate.md)). It was tested on documented shapes with an injected transport: `packages/domain/test/x-read.test.ts`, `packages/queue/test/x-live.test.ts`, `apps/web/e2e/x-login.e2e.mjs`.

| Checked on fixtures | Result |
| --- | --- |
| Saved login to two dated readings | 4 reads, 1 token renewal, 70 units; the next run asks nothing |
| Existing `.env`, built worker, everything else recorded | no request |
| Same worker with the switch on, network blocked | exactly one request tried, not repeated |
| Missing, paid, undated, expired or recharge-unchecked allowance | no request |
| Limit recorded as 100,000 | stops at 140 |
| 402 | every X allowance disabled, no further request |
| Lost answer | counted in full, nothing sent until counted by the operator |
| Answer about another account | nothing stored, reconnect required |
| Absent and unreadable counters | never zero |
| Tokens in tables, queue, logs and errors | none found |

A separate agent reviewed the change. It found no unadmitted read, repeated lost call or wrong binding. One must-fix item: the runbook did not say that a post newer than the installation's start is needed, so the test could have used its units and stored nothing. Fixed, together with a lost token renewal that left an account stuck, failed connections counted as lost calls, a second account's call during a lost one, and gaps in the runbook and the preflight.

Suite: `pnpm verify --browser` exit 0, 329 tests passed, 0 failed.

To unblock: the owner follows the operator X runbook. Record here, without names, post text or balance: scopes, the kind of identity, which counter names X returned, both observation times, the usage query and X's own usage page.

The sections below are the earlier record.

Date: 2026-10-08. Result: BLOCKED. No X request was sent.

P00.S02.T02 still has no authorized X credential and no evidenced free-credit allowance. P04.S02.T01, P04.S02.T03, and P04.S04.T04 stay blocked with that gate. The local adapter refuses `collect()` and does not enable automatic recharge. Fixture discovery and manual observations are separate and do not prove X access.

## Status (2026-12-21)

Still BLOCKED. No X request was sent and no credential was created. The local path a real check would use is ready and tested with fixtures only:

- P04.S01: transactional provider admission against operator-recorded allowances. A zero, unset, expired or paid-disabled allowance admits nothing, and nothing in the application tops up credit.
- P04.S03: the durable scheduler and collection handlers.

Production wiring resolves only `LIVE_X_COLLECTOR`. It is `available: false` and refuses every call with CAPABILITY_UNAVAILABLE, so refresh and scheduling fail closed until P00.S02.T02 passes. The scheduler records the refusal as `CAPABILITY_UNAVAILABLE`.

To unblock: the owner authorizes a real X credential and records the evidenced allowance. Then a reviewed live runtime replaces the refusing entry, and P04.S02.T01, P04.S02.T03 and P04.S04.T04 run against real data.
