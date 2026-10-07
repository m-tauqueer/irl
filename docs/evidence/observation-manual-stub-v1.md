# observation-manual-stub-v1

Status: accepted contract lock for P00.S03.T01. Date: 2026-10-07.

Owner decisions 0002, 0005, and 0007 control. This lock adds no forecast, score, publishing, listening, sharing, backfill switch, or member metric-write switch. Review evidence and worked examples: [p00-s03-t01-contract-review.md](p00-s03-t01-contract-review.md).

## Source and provenance

Each observation records `sourceKind` (`OFFICIAL_API`, `MANUAL`, or `IMPORT`), trust (`API_VERIFIED` or `SELF_REPORTED`), `sourceVersion`, metric definition/`metricSchemaVersion`, binding and capability generation when a binding exists, and `collectionRunId` when a run exists. Manual and import writers cannot set `OFFICIAL_API` or `API_VERIFIED`.

Measurement kind is lifetime counter, interval aggregate, or point-in-time account value. An interval requires `periodStart` and `periodEnd`. Lifetime growth series do not mix in interval rows.

A manual correction appends a same-subject revision with `supersedesSnapshotId` and actor audit. The original counters stay. Analytics selects the effective revision whose `collectedAt` is at or before `knowledgeCutoffAt`. A later official counter decrease is a new observation, not a manual revision.

## Exact, missing, and approximate

Availability is `PRESENT`, `UNSUPPORTED`, `PERMISSION_DENIED`, `WINDOW_EXPIRED`, `NOT_RETURNED`, or `FETCH_ERROR`. Quality is `EXACT`, `APPROXIMATE`, or `INVALID`.

Exact present values are integers, including 0, and are decimal strings in JSON. Missing is null plus a non-`PRESENT` reason, never 0. Approximate values keep the declared display form and only those bounds the source states. They are not stored as exact integers and are excluded from exact velocity, acceleration, and the initial exact benchmark cohort.

`INVALID` is not numeric evidence. Manual and import reject invalid numbers and timestamps. A partial provider response may retain `INVALID` or `FETCH_ERROR` on the bad metric and still store sibling valid metrics. A whole-request failure is a run failure and writes no snapshot.

## Persisted cutoff

`InstallationConfig.deploymentCutoffAt` is set once from the environment hint and is not replaced by restart, new scope, or reconnect. v1 has no audited override. `ScopeAccount.eligiblePostsSince` is copied from it at account creation and is the publication comparison. `trackingStartedAt` is not that comparison. A scope-level cutoff copy, if stored, must equal `deploymentCutoffAt`.

Posts with `publishedAt` earlier than `eligiblePostsSince` are excluded. `publishedAt` equal to the cutoff is eligible. Unknown `publishedAt` is excluded. Collectors do not create observations for times before the first real capture.

## Timestamps

Instants are UTC. `publishedAt` is not an observation time. `observedAt` is required before a series row commits. An unknown observation time is excluded, not invented. `collectedAt` is persistence time, including import ingestion. `providerMeasuredAt` and period bounds are optional and do not replace `observedAt`.

Commit requires `observedAt >= publishedAt` for post metrics and `collectedAt >= observedAt`. Negative age is rejected for age analytics and is not rewritten. `asOf` filters `observedAt`. `knowledgeCutoffAt` filters `collectedAt`.

## Unverified manual accounts

A manual stub is a local UUID with `socialProfileId` null and identity status unverified. Handles, URLs, and files are display metadata. They do not insert a `SocialProfile` and do not block a later OAuth claim.

The verified unique key is `(platform, identityNamespace, externalAccountId, entityType)`. One verified profile has one owning scope. Disconnect keeps that ownership. Failed verification leaves the stub and its observations usable and unofficial. Same-scope verified duplicates require explicit reviewed import. A foreign owner returns a generic conflict with no other-scope details.

Reconnect with a frozen account id must match that tuple or deny without creating an account. A different unclaimed identity becomes a new account only when the user starts a new connection with no frozen account id.

## Reservations

Before every outbound provider or AI request, including retries and schema repair, atomically reserve conservative installation, scope, and requester allowance, and enforce collection account cooldown and concurrency plus provider allowance, or AI token, concurrency, and monetary ceilings, in that same admission.

Membership role does not bypass. Possible dispatch leaves the reservation `UNCERTAIN` until reconciliation. A retry needs a new reservation. Local estimates are not external balances. Owned-read discounts do not apply to every member or endpoint. Unset or zero paid allowance blocks paid calls. Cache reuse that makes no outbound call does not reserve.

## Scope

Every read, write, job, cache, export, and model input uses an explicit authorized `scopeId`. An unauthorized explicit scope is denied. There is no silent Personal fallback. A foreign resource returns a generic 404. Missing membership returns 403. Same-scope account, post, binding, and run references must match.

## Manual import rules

Preview, then commit. Bound file size, row count, encoding, and columns. Reject malformed dates, negative absolute counts, non-finite numbers, unsupported fields, and mismatched subject identity. Distinguish blank from exact zero.

Required identity: local account or post, or a verified external post reference; `observedAt`; source; metric columns; optional approximation. `publishedAt` is not `observedAt`. An export generation time is not an observation time.

Duplicates use import identity plus row hash. Replay of the same identity and hash does not create a second effective snapshot. A later correction of the same subject appends a revision.

Personal owners and workspace `OWNER`/`ADMIN` may commit. Workspace `MEMBER` cannot. Treat post text as untrusted content.
