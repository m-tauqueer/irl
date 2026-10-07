# 0009 — Observation and manual-stub contract lock

Status: accepted specification alignment. Date: 2026-10-07.

## Context

P00.S03.T01 found seven places where PRD, TRD, metrics, architecture, security, and task acceptance named the same owner rule differently.

## Decision

Adopt `observation-manual-stub-v1` as the v1 contract. Owner decisions 0002, 0005, and 0007 are unchanged.

- Exact counters stay integers. Approximate displays such as `1.2K` stay approximate and are excluded from exact velocity and the initial exact benchmark cohort.
- Stored availability and quality use the TRD enums only.
- `deploymentCutoffAt` is the only policy clock. Accounts copy it to `eligiblePostsSince`. v1 has no backfill switch.
- Workspace members cannot import or write metrics.
- A reconnect that names an account must match that identity or deny, without creating another account.
- Failed verification leaves the manual stub usable.
- Every outbound attempt, including retries, reserves installation, scope, and requester allowance and enforces account and provider limits, or AI ceilings, in that admission.

## Consequences

Affected sentences in the TRD, metrics, architecture, security, provider capabilities, and P02.S03.T03 / P04.S01.T01 acceptance were updated together. The worked examples remain in the review evidence.

## Evidence

[observation-manual-stub-v1](../evidence/observation-manual-stub-v1.md) and [p00-s03-t01-contract-review](../evidence/p00-s03-t01-contract-review.md).
