# 0016 — Review corrections and truthful dispatch gates

Date: 2026-10-09. Status: technical correction within the owner-requested review of existing phases.

The P00–P08 review found that fixture completion had been recorded as full task completion even where required execution, metering, lifecycle or manual acceptance was absent. Requirements are unchanged; task states now distinguish implementation from acceptance.

- Production rejects the development-only Google wildcard domain.
- X login consumes state before exchange, reauthorizes before saving, and checks the account generation. Saving a login does not verify its profile. Pending logins can be disconnected and manual entry remains usable.
- Expired, uncertain or rejected refresh leases cannot redispatch an old token. Captured responses may be persisted under the original fences; otherwise reconnect.
- Refresh endpoints return `CAPABILITY_UNAVAILABLE` without reserving usage until a collector job can actually run. Live AI transport is also unavailable until durable token, concurrency and versioned monetary admission exists. Setting a provider/key alone cannot enable it. Fixture transports remain testable.
- Manual/import observations persist every accepted metric, use scoped event identities, preserve actual ingestion time and keep imports labeled `IMPORT`. Corrections only supersede self-reported observations for the same post and measured instant.
- Analytics uses `analytics-v2` for corrected revision selection, compatible source segments and exact large-counter subtraction. Saved reports retain their previous version and output.

No live social/model request, deployment, commit, purchase or phase advancement is authorized by this review. Outstanding product requirements remain in the implementation plan.

Evidence: [P00–P08 review](../evidence/p00-p08-logic-review.md). Affected contracts: PRD, TRD, METRICS, AI_SPEC, SECURITY_AND_OPERATIONS and the implementation/task records.
