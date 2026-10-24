# X time series

Date: 2026-10-08. Result: BLOCKED. No X request was sent.

P00.S02.T02 still has no authorized X credential and no evidenced free-credit allowance. P04.S02.T01, P04.S02.T03, and P04.S04.T04 stay blocked with that gate. The local adapter refuses `collect()` and does not enable automatic recharge. Fixture discovery and manual observations are separate and do not prove X access.

## Status (2026-12-21)

Still BLOCKED. No X request was sent and no credential was created. The local path a real check would use is ready and tested with fixtures only:

- P04.S01: transactional provider admission against operator-recorded allowances. A zero, unset, expired or paid-disabled allowance admits nothing, and nothing in the application tops up credit.
- P04.S03: the durable scheduler and collection handlers.

Production wiring resolves only `LIVE_X_COLLECTOR`. It is `available: false` and refuses every call with CAPABILITY_UNAVAILABLE, so refresh and scheduling fail closed until P00.S02.T02 passes. The scheduler records the refusal as `CAPABILITY_UNAVAILABLE`.

To unblock: the owner authorizes a real X credential and records the evidenced allowance. Then a reviewed live runtime replaces the refusing entry, and P04.S02.T01, P04.S02.T03 and P04.S04.T04 run against real data.
