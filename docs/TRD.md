# Technical Requirements Document

Status: implementation contract with partial implementations through P08. See [the existing-phase review](evidence/p00-p08-logic-review.md) for corrections and unmet acceptance.
Baseline date: 2026-10-07. Project name: irl.

Read [PRD](PRD.md), [architecture](ARCHITECTURE.md), [decisions](decisions/README.md), and [implementation plan](IMPLEMENTATION_PLAN.md) alongside this document. Numeric analytics definitions are authoritative in [METRICS](METRICS.md); provider access claims are authoritative in [provider capabilities](PROVIDER_CAPABILITIES.md).

## 1. Scope and interpretation

The initial system is an analytics-first, self-hosted application. It connects owned social accounts, discovers eligible posts, records actual observations, calculates deterministic analytics, and optionally generates scoped AI reports.

The accepted foundation is purpose-built TypeScript software with selected Postiz code adapted and attributed. The sibling Postiz checkout is an inspected reference, not the product runtime.

Owner decisions are binding: Google Workspace company-domain login; private personal scope after login; multiple shared workspaces; owner/admin connector management; members may request refreshes and AI reports subject to shared limits; one active installation-wide Claude or OpenAI provider/key; one owning scope per verified social profile; X first and free-first with manual fallback.

Implementation defaults below are explicit design proposals, not statements about features already built. Change a material default through a decision record and update affected documents together.

## 2. Runtime and repository contract

Target a pnpm TypeScript monorepo:

~~~text
irl/
  AGENTS.md
  docs/
  apps/
    web/                 Next.js interface
    api/                 NestJS HTTP API
    worker/              collection, retention, and AI job execution
  packages/
    domain/              identity, authorization, ownership, collection policies
    database/            Prisma schema, migrations, repositories
    collectors/          provider capabilities and read-only collection adapters
    analytics/           deterministic functions and result schemas
    ai/                  provider contract, input/output validation, templates
    contracts/           public DTOs, validation schemas, error codes
  deploy/                portable Docker deployment assets
~~~

These paths are planned, not created by the documentation task. Keep packages cohesive; do not create a package for every helper.

- Web accesses domain data through the API; it does not use provider credentials or query PostgreSQL directly.
- API owns authentication, authorization, commands, query DTOs, and job admission.
- Worker owns outbound provider/AI calls and persistence of captured observations.
- Both processes use the same domain authorization and ownership policies.
- PostgreSQL stores product data and pg-boss durable queue state. Use separate schemas/permissions where useful.
- Every application schema change is a versioned migration. Production startup does not run destructive schema synchronization.
- Pinned on 2026-10-07 after checking current npm metadata: Node engines `>=22.12.0` (validated on Node `v26.7.0`), Next.js `16.4.0`, React `19.3.0`, NestJS `12.1.2`, TypeScript `5.9.3`. Prisma `7.10.0` and pg-boss `12.37.0` are the selected GA versions for later P01 tasks. Prisma CLI `latest` was still the `8.0.0-rc.20` release candidate, so the foundation stays on the Prisma 7 GA line. The lockfile records the installed set.

Persist one InstallationConfig identity and `deploymentCutoffAt` during first installation. An environment hint initializes it once. Restarts, new scopes, and reconnects do not replace it. v1 has no cutoff override. The cutoff applies to collected posts; self-reported ones may be older ([decision 0028](decisions/0028-older-self-reported-posts.md)). At account creation, copy that instant into `ScopeAccount.eligiblePostsSince`. Compare a collected post's `publishedAt` with `eligiblePostsSince`. `trackingStartedAt` is the first real tracking time and is not a publication cutoff. Contract version: [observation-manual-stub-v1](evidence/observation-manual-stub-v1.md).

## 3. Canonical terminology and identity

**Scope** is the data ownership and authorization boundary. A Scope has kind PERSONAL or WORKSPACE.

- PERSONAL: exactly one personal owner user; no invited members or workspace roles.
- WORKSPACE: access comes from active Membership rows with OWNER, ADMIN, or MEMBER roles.
- The product calls a WORKSPACE scope a workspace. Its workspace ID is the same identifier as its scope ID; do not introduce two interchangeable IDs.
- A user's preferred scope is a navigation preference, never authorization or the destination for an OAuth callback.
- A user may have multiple workspace memberships.

**SocialProfile** is a verified provider identity, independent of the collector. Its unique key is platform, identity namespace, external account ID, and entity type. The namespace accommodates genuinely app-scoped provider IDs; handles are not identity.

**ScopeAccount** owns tracking history. It references one scope and, after verification, one SocialProfile. A globally unique SocialProfile reference enforces one owning scope at a time. Disconnect retains this ownership in v1. No personal-to-workspace transfer or automatic cross-scope sharing exists.

**CollectorBinding** is a replaceable source/authentication binding for that account. Replacing it must not replace canonical post IDs or delete observations.

## 4. Data model and invariants

The following is a logical schema, not generated Prisma code. Implement equivalent database constraints and repository guards. Use UUIDs for local IDs, UTC TIMESTAMPTZ for instants, and BIGINT for integer counters. Serialize counters as decimal strings when passing through JSON to avoid JavaScript precision loss.

### 4.1 Identity and access

- User: id; unique Google issuer and subject; verified email; verified hosted domain; ACTIVE/DEACTIVATED status; createdAt; lastLoginAt.
- Scope: id; kind; personalOwnerUserId nullable and unique; workspaceName nullable; ACTIVE/DELETING/DELETED lifecycle; createdAt. A scope-level cutoff copy, if stored, must equal `InstallationConfig.deploymentCutoffAt`. It is not a second policy clock.
- Membership: scopeId; userId; role; ACTIVE/REMOVED status; joinedAt; changedAt; unique scope/user.
- Session: id; unique opaque token hash; userId; issuedAt; idleExpiresAt; absoluteExpiresAt; revokedAt; authentication domain.
- Invite: id; workspace scopeId; tokenHash unique; intended verified email; role; invitedByUserId; expiresAt; revokedAt; acceptedAt; acceptedByUserId.
- AuditEvent: id; actor or worker identity; scopeId optional for installation actions; action; target IDs; redacted metadata; timestamp.

Scope requires exactly the valid kind/owner combination. Membership and Invite refer only to workspace scopes. A workspace always has at least one active owner until explicit deletion. Lock workspace membership state when changing owners to prevent concurrent last-owner removal.

A personal scope is provisioned atomically on first valid Google login, including concurrent first-login requests. Workspace creation and its owner membership are one transaction.

An admin may invite/manage MEMBERs. Granting ADMIN or transferring OWNER is an OWNER action by proposed default. Invite acceptance does not silently demote an existing membership.

### 4.2 Accounts and credentials

- SocialProfile: id; platform; identityNamespace; externalAccountId; entityType; verifiedAt; unique identity tuple.
- ScopeAccount: id; scopeId; socialProfileId nullable and globally unique; platform; display metadata; identityStatus UNVERIFIED/VERIFIED; connectionStatus; generation; eligiblePostsSince; trackingStartedAt; discoveryCheckpoint; createdAt.
- CollectorBinding: id; scopeId; accountId; sourceKind OFFICIAL_API/MANUAL/IMPORT; adapterVersion; capabilityVersion; status; authenticationPrincipal; createdAt; supersededAt.
- Credential: id; scopeId; bindingId; encrypted access/refresh material; encryptionKeyVersion; credentialVersion; expiresAt; refreshLeaseOwner; refreshLeaseEpoch; refreshLeaseUntil; revocation state.
- CredentialRefreshAttempt: id; credentialId; accountId; scopeId; credentialVersion; accountGeneration; leaseOwner/epoch; dispatchedAt; outcome; recovery state. No plaintext token material is logged.
- OAuthAttempt: id; hashed state; actorUserId; sessionId; scopeId; provider; intended accountId nullable; encrypted PKCE verifier where applicable; expiresAt; consumedAt.

ScopeAccount connection states include MANUAL_ONLY, ACTIVE, PAUSED, REAUTH_REQUIRED, BUDGET_PAUSED, DISCONNECTED, and DELETING. A failed run alone does not imply DISCONNECTED. Capabilities and health provide the reason independently.

Manual account registration does not prove identity. A handle/URL entered by a user must not reserve a globally exclusive SocialProfile. Keep an unverified local account UUID until authenticated provider identity is checked.

When promoting a manual account to an official binding:

1. Resolve the authenticated canonical profile.
2. Atomically check/claim verified ownership.
3. Confirm imported post IDs belong to that profile before treating them as official posts.
4. Preserve all accepted manual observations with their original provenance.
5. If the profile belongs elsewhere, return a generic ownership conflict without naming the other scope.
6. If a same-scope account already owns it, require explicit reviewed import into that account; do not silently merge histories.

Credential access never returns through public DTOs. Jobs contain credential IDs, not token plaintext.

### 4.3 Posts and observations

- Post: id; scopeId; accountId; canonical externalPostId nullable until verified; canonical URL; publishedAt; discoveredAt; content/type metadata; replyTo/quoted/root external IDs where available; deletion state; metadata source.
- PostSnapshot: id; scopeId; accountId; postId; bindingId; collectionRunId; observationKey; observedAt; collectedAt; providerMeasuredAt optional; measurementKind; periodStart/periodEnd optional; sourceVersion; metricSchemaVersion; quality.
- AccountSnapshot: equivalent observation header for a ScopeAccount, with follower/following/post totals where available.
- CollectionRun: id; scopeId; accountId; trigger; actorUserId nullable; idempotencyKey; generation; state; checkpoints; startedAt/finishedAt; result counts; redacted failure reason.
- RequestAttempt: runId; endpoint family; attempt identity; dispatchedAt; outcome; resource estimate; rate-limit metadata; budget reservation IDs; reconciliation state.

Post uniqueness is accountId plus verified externalPostId. Add a separate local deduplication key for manual posts, unique among the account's active posts; do not invent official IDs from arbitrary text.

Common cumulative PostSnapshot columns are nullable: impressions, views, reach, likes, replies, comments, reposts, quotes, bookmarks, shares, saves, clicks, and profileVisits. AccountSnapshot common columns are nullable followers, following, and totalPosts.

Use versioned JSONB for additional provider metrics and per-metric metadata. Metadata specifies availability, measurement semantics, unit, provider field, approximation, and policy classification. Typed columns and metadata must agree: exact measured zero is 0 with PRESENT; unavailable is NULL with a reason, never 0.

Availability values: PRESENT, UNSUPPORTED, PERMISSION_DENIED, WINDOW_EXPIRED, NOT_RETURNED, and FETCH_ERROR. Quality separately records EXACT, APPROXIMATE, or INVALID. These two enums are the only stored states. Exact present values are integers, including 0. Approximate values keep the declared display form, such as `1.2K`, and only bounds the source states. They are not coerced into exact integers. An entire failed request creates a run failure, not a synthetic all-zero snapshot. A partial response may mark only the failed metric `FETCH_ERROR` or `INVALID`. `INVALID` is not numeric evidence. See [observation-manual-stub-v1](evidence/observation-manual-stub-v1.md).

Lifetime counters, interval aggregates, and point-in-time account values are distinct measurement kinds. An interval summary requires periodStart and periodEnd. Never mix an interval insight with a lifetime counter in a growth curve.

observationKey is unique for the captured resource and response event. Retrying database persistence reuses it. A new provider fetch is a new event even if its counters happen to equal the previous event.

Manual corrections append a same-subject replacement with supersedesSnapshotId and audit attribution; they never update the original counter in place. Only permitted manual/import observations can be corrected by a user. Analytics selects the effective revision known at knowledgeCutoffAt, so original report replays keep their original evidence. A withdrawal is a replacement with `withdrawn` set and no values; analytics then uses neither row. AccountSnapshot has the same two columns. Provider counter decreases at a later time remain independent measured observations, not manual revisions.

All scoped children carry scopeId. Enforce composite foreign keys such as (postId, scopeId) and (accountId, scopeId), backed by unique parent keys. Provider payloads cannot choose a different scope. Use raw SQL migrations for constraints Prisma cannot express.

Scope equality alone is insufficient: a snapshot for Post A cannot reference Account B merely because both belong to the workspace. Enforce (postId, accountId, scopeId) consistency. Binding, credential and run references must agree on accountId and scopeId through composite keys or equivalently strong transactional validation. Include same-scope wrong-account/binding/run fixtures.

Useful indexes: account/scope; post(accountId,publishedAt,id); snapshots(postId,observedAt,id); account snapshots(accountId,observedAt,id); run(accountId,state,createdAt); analyses(scopeId,subjectId,createdAt). Index observedAt before considering partitioning. No TimescaleDB/ClickHouse requirement in v1.

### 4.4 Budgets and AI

- UsagePolicy: installation and optionally scope/user limits; enabled collectors; manual cooldown; separate refresh request and AI request/token limits; effective version.
- BudgetReservation: request identity; scope/account/actor; allowance type; conservative reserved quantity; PENDING/CONFIRMED/UNCERTAIN/RELEASED state; estimate version; timestamps.
- UsageLedgerEntry: attempt; reservation; estimated/observed usage; source of evidence; reconciliation details.
- AiRateCard: operator-recorded price list per provider, model and version, with an end date. UsagePolicy also holds AI concurrency and money ceilings and the price list version they were set for.
- ReportRequest: scope, requester, subject, immutable evidence and hash, account generation, cache key, provider/model, state, failure code and the resulting report. Each provider call is a BudgetReservation of type `ai_attempt` with reserved tokens and cost (decision 0019).
- AnalysisReport: id; scopeId; subject type/id; requestedBy; facts schema/version; algorithm version; snapshot/evidence IDs; provider/model; template version; input hash; createdAt; state; validated output; usage.

AnalysisReport/fact bundles also record asOf and knowledgeCutoffAt. Measurement time and the ingestion knowledge boundary are distinct. Replaying an earlier report retains both cutoffs and exact evidence IDs; a later backdated import cannot enter its historical cohort.

Saved facts/results may have provider-derived retention restrictions. Deleting source data must also address derived reports and caches according to the policy mapping.

## 5. Authentication and sessions

Google is the only initial application login provider. Do not add password login or assume an email suffix proves company membership.

Validate signed Google tokens against Google's published JWKS using the standards-based `jose` verifier: signature, issuer, audience, expiry, stable subject, verified email, and verified hosted-domain hd against the installation allowlist. Bind the chosen login flow to server-verified state/nonce and CSRF protection. The frontend hd hint is not enforcement.

Use opaque, revocable server sessions with Secure, HttpOnly cookies and appropriate SameSite protection. All mutation routes require origin/CSRF protection. Proposed defaults are seven-day absolute lifetime and twelve-hour idle lifetime; document the actual configured values at implementation.

Every protected API request checks current User status, allowed domain policy, and current membership. Removing membership or locally deactivating a user takes effect immediately on the next request. Session state must not embed permanently authoritative workspace roles.

Google Workspace offboarding is not automatically synchronized merely by checking hd at login. Until a Directory integration is explicitly built, local deactivation/session revocation and reauthentication are the offboarding mechanisms; document that operational boundary.

## 6. Authorization and API contract

API prefix: /api/v1. Every analytics route includes explicit scopeId.

Representative routes:

~~~text
GET    /me
GET    /scopes
POST   /workspaces
GET    /workspaces/:scopeId/members
POST   /workspaces/:scopeId/invites
POST   /invites/:token/accept
GET    /scopes/:scopeId/overview
GET    /scopes/:scopeId/accounts
POST   /scopes/:scopeId/accounts/manual
POST   /scopes/:scopeId/accounts/connect/:provider
POST   /scopes/:scopeId/accounts/:accountId/disconnect
POST   /scopes/:scopeId/accounts/:accountId/refresh
GET    /scopes/:scopeId/posts
GET    /scopes/:scopeId/posts/:postId
GET    /scopes/:scopeId/posts/:postId/snapshots
GET    /scopes/:scopeId/posts/:postId/analytics
POST   /scopes/:scopeId/imports/preview
POST   /scopes/:scopeId/imports/:importId/commit
POST   /scopes/:scopeId/accounts/:accountId/export-files/inspect
POST   /scopes/:scopeId/accounts/:accountId/export-files/preview
POST   /scopes/:scopeId/export-files/:importId/commit
POST   /scopes/:scopeId/analyses
GET    /scopes/:scopeId/analyses/:analysisId
GET    /scopes/:scopeId/collection-runs/:runId
~~~

All users can manage resources in their own personal scope. Workspace members can read analytics/reports and request metered refreshes/AI. Owners/admins manage account connections, credential changes, manual-account creation, imports/manual metric writes, collection configuration, and scope limits bounded by installation policy.

Members' refresh requests enqueue approved collectors; they do not let members change sources, credentials, account ownership, observation values, or polling settings. Saved report deletion and retention configuration are management actions.

Authorize scope/action first, then query resources with both resourceId and scopeId. Prefer a generic 404 for foreign scoped resources; a requested scope without membership returns 403. Never fall back to personal scope for an unauthorized explicit scope.

Metered requests require an idempotency key and return 202 with job/run/report ID, or a reusable existing job ID after coalescing. Same key and different body is a conflict. A browser retry cannot create duplicate chargeable work.

List endpoints use stable cursor pagination with a fixed sort tie-breaker. Charts accept validated time ranges and resolution. Responses include observedAt, collectedAt, freshness, availability, semantic definition/version, and units.

Public errors include UNAUTHENTICATED, FORBIDDEN_SCOPE, INSUFFICIENT_ROLE, ACCOUNT_OWNERSHIP_CONFLICT, REAUTH_REQUIRED, CAPABILITY_UNAVAILABLE, COOLDOWN_ACTIVE, BUDGET_EXHAUSTED, PROVIDER_RATE_LIMITED, BASELINE_INSUFFICIENT, and IMPORT_INVALID. Do not expose tokens, foreign-scope identities, or complete provider response bodies in errors.

## 7. OAuth, refresh and disconnection

OAuthAttempt freezes actor, session, target scope, provider, optional reconnect account, verifier, and expiry. State is unpredictable, stored hashed, short-lived, and atomically one-use. Proposed TTL: ten minutes.

At callback, verify the initiating session and unconsumed state, recheck active owner/admin permission, validate provider identity, and enforce ownership uniqueness before installing credentials. The currently selected navbar scope is irrelevant. If the attempt freezes an account id, the returned `(platform, identityNamespace, externalAccountId, entityType)` must match that account. A mismatch is denied and creates nothing. A different unclaimed identity becomes a new account only when the user starts a new connection with no frozen account id.

Use authenticated encryption such as AES-256-GCM with random nonces, versioned keys, and a dedicated installation encryption secret. Encrypt PKCE/token-secret material where stored. Keep secrets out of queue payloads, URLs, errors, reports, and logs.

Token refresh is serialized with a per-credential lease. Install refreshed material only if credentialVersion and account generation still match the values read before refresh. A stale response cannot overwrite a replacement credential or reactivate a disconnected account.

Each refresh lease also has a unique owner and monotonically increasing epoch. Heartbeat/installation checks the live owner/epoch; a previous lease holder cannot commit after takeover. Record dispatch before calling the provider.

A refresh timeout/crash may already have rotated a one-use refresh token. Mark that outcome UNCERTAIN and do not blindly resend the old token after lease expiry. Use only documented provider-specific recovery; otherwise require reconnection. If a response was captured but persistence failed, retry storing the captured encrypted result under the same fences instead of calling refresh again. Do not invalidate a newer credential when an old uncertain attempt later reports failure.

Disconnect increments generation and stops admission of new work. In-flight responses check generation again before commit. Retain history and owning scope subject to provider retention/deletion requirements; erase/revoke credential material when appropriate.

Implemented 2026-12-22: whole-scope erasure through `erase_scope`, content-free tombstones, retained usage totals, and an installation-wide outbound hold (decision 0020). Erasing a single account is not implemented.

Account deletion is distinct from disconnect. It pauses and fences work, applies source/derived deletion rules, and leaves only a minimal non-content tombstone if legally and technically permitted. A deletion does not silently transfer history. Any later reassignment requires a separately designed ownership/deletion policy.

## 8. Collector interface

Collectors are read-only adapters. They do not depend on editor, publishing, billing, or scheduler DTOs.

~~~typescript
interface CollectorCapabilities {
  provider: string;
  version: string;
  identityNamespace: string;
  postDiscovery: CapabilityState;
  postMetrics: CapabilityState;
  accountMetrics: CapabilityState;
  comments: CapabilityState;
  metrics: MetricCapability[];
}

interface ReadOnlyCollector {
  capabilities(context: CollectorContext): Promise<CollectorCapabilities>;
  resolveIdentity(context: CollectorContext): Promise<VerifiedIdentity>;
  discoverPosts(input: DiscoveryInput): Promise<DiscoveryPage>;
  collectPostMetrics(input: PostMetricsInput): Promise<CapturedPostMetrics[]>;
  collectAccountMetrics(input: AccountMetricsInput): Promise<CapturedAccountMetrics>;
}
~~~

OAuth/refresh is a separate authentication contract because manual/import sources have no OAuth. CapabilityState includes SUPPORTED, UNAVAILABLE, APPROVAL_PENDING, and UNVERIFIED; successful login is not evidence that discovery or metrics works.

CollectorContext is server-created, contains scoped identifiers and access to a credential service, and cannot be model/client supplied. HTTP transport routes every provider request through rate-limit and budget admission.

Discovery pages return canonical identity, post timestamps/type/relationships, next cursor, and completion evidence. A successful page checkpoint is committed with accepted post records. A failed page does not advance the checkpoint.

Use provider batch limits and bounded paging; do not send every stored post ID in one lookup. Tag original posts, quotes, replies/thread children and reposts separately. Track authored thread children explicitly; pure repost eligibility is a versioned account setting.

The initial eligible publication cutoff is installation deployment time, inherited into accounts unless a later authorized override is recorded. Connecting later can discover eligible posts since that cutoff within provider limits, but cannot create observations for time before first capture.

## 9. Durable job and snapshot behavior

Use pg-boss with at-least-once application assumptions. Claims/leases do not replace idempotent application writes.

Job kinds: DISCOVER_POSTS, COLLECT_POST_METRICS, COLLECT_ACCOUNT_METRICS, REFRESH_CREDENTIAL, IMPORT_COMMIT, GENERATE_ANALYSIS, and RETENTION_SWEEP.

Queue payloads contain scopeId, account/subject IDs, generation, runId, and command identity. Worker execution validates account/scope/generation and configured capability before making calls and again before persistence.

User-requested jobs also recheck the requester's current action permission before dispatch and commit; role removal/deactivation cancels stale authority. Scheduled jobs use an explicit scoped system principal. If a request was already dispatched before cancellation, keep its possibly billed usage reservation rather than treating cancellation as a refund.

Proposed collection cadence: hourly during a post's first 24 hours, every four hours through day seven, daily through day thirty, then weekly for still-available compatible public metrics. These are configurable target frequencies, not delivery guarantees or a promise of free reads. Discovery and follower count schedules are separate to avoid collecting all old posts on every tick.

One active account collection lease prevents overlapping scans. Coalesce scheduled/manual requests where their requested capability is compatible. Proposed manual cooldown: fifteen minutes per account, with additional per-user and installation admission limits.

Capture results before persistence retries. Commit accepted observations and run checkpoints transactionally. A database timeout after a successful provider response must not immediately repeat the provider call.

Retry transient network/5xx/429 errors with bounded exponential backoff and jitter. Respect provider reset headers and stop on credential revocation or insufficient credits. Permanent failures enter a visible failed/dead-job state with redacted operator evidence.

Do not invent observations for missed jobs, downtime, or failures. A repeated identical counter at a new real observation is valid and may imply zero net velocity.

## 10. Usage and cost admission

Before every outbound provider or AI request, including retries and schema repair, atomically reserve conservative installation, scope, and requester allowance. In that same admission, enforce collection account cooldown and concurrency plus provider allowance, or AI token, concurrency, and monetary ceilings. Membership role does not bypass any of these. Cache reuse that makes no outbound call does not reserve. Admission includes outstanding reservations.

Local cost estimates are not an authoritative X credit balance. Record endpoint, resource count, pricing version, ownership eligibility, and evidence. Do not apply owner-discount assumptions to every company member or endpoint, and do not assume billing deduplication makes repeated requests free.

Persist a RequestAttempt before dispatch. Confirm/reconcile usage when evidence is available. If dispatch may have occurred before timeout/crash, keep its reservation UNCERTAIN; do not immediately refund and retry without another allowance.

No application function purchases credits or enables automatic recharge. Credit exhaustion/expiry pauses collection visibly and preserves the manual path. Configuration defaults refuse paid collection unless the operator explicitly changes the policy later.

AI admission reserves request/output-token allowances and considers input size before dispatch. Members share scope/installation limits with admins; role does not bypass metering. Cache/reuse reports by authorized scope plus identical facts/template/provider/model policy, never globally across scopes.

## 11. Manual observations and imports

Provide a preview/commit flow with bounded file size, row count, encoding and allowed columns. Reject malformed dates, negative absolute counts, non-finite numbers, unsupported fields and mismatched subject identity. Distinguish blank from exact zero.

Required input identity: local account/post or verified external post reference; observedAt; source; metric columns; optional approximation and provider definition. ImportedAt is the ingestion time. publishedAt is not an observation timestamp.

An unknown observation time is a preview warning/exclusion, not an invented timestamp. Commit a time-series row only after a valid declared observation time is provided; retain that declaration's source/trust. The export's generation time alone is not proof that every counter was observed then.

Display abbreviations such as 1.2K remain approximate; do not convert them into exact evidence or invent numeric bounds. Exact user-entered integers are labeled self-reported rather than API-verified. Manual and import writers cannot set `OFFICIAL_API` or `API_VERIFIED`.

Duplicates use import identity plus row hash/observation key. Preview reports additions, duplicates, excluded rows and ownership conflicts. Commit is scoped, idempotent, and audited. Personal owners and workspace `OWNER`/`ADMIN` may create manual accounts, import, and append corrections. A workspace `MEMBER` cannot. No v1 setting grants members metric writes.

Collected observations for posts older than `eligiblePostsSince` are excluded; self-reported ones are accepted (decision 0028). A post published at the cutoff instant is eligible. Unknown `publishedAt` is excluded. Commit a series row only when `observedAt >= publishedAt` for post metrics and `collectedAt >= observedAt`.

Treat post text/comments as untrusted content. Escape rendering; do not execute imported formulas or HTML.

Files exported by a platform follow [decision 0027](decisions/0027-platform-export-files.md): the person confirms the download time, a different account is refused, and the post number in the file is kept in `posts.reported_post_id` as a claim.

## 12. Analytics, chart and AI integration

Analytics consumes stored, semantically compatible observations. It never fetches live provider data as a side effect of a dashboard query. See [METRICS](METRICS.md) for formulas, benchmark eligibility, missingness, signed corrections and examples.

Return algorithmVersion, metricDefinitionVersion, evidence snapshot IDs, asOf time, denominator, cohort selection, sample count, age tolerance and quality. Baseline insufficiency is an expected result state.

Chart x positions use actual timestamps, with visible collection gaps and source changes. Query cache keys and route context include scopeId. Cancel obsolete requests after switching scope; support two tabs using different scopes without a shared mutable cookie deciding authorization.

AI accepts server-built structured facts permitted by provider policy. Both Claude and OpenAI adapters implement the same validated report contract; only one is active/configured initially. Arithmetic and benchmark calculation are outside the model. See [AI specification](AI_SPEC.md).

## 13. Performance and lifecycle targets

Initial scale envelope for validation: one internal company installation, tens of users, tens of connected profiles, and tens of thousands of posts/observations, with a growth fixture of at least one million observations to check indexes before claiming wider scale.

Proposed service targets: paginated stored-data queries under one second at p95 on documented reference hardware; queued metered requests acknowledge without waiting for providers; bounded chart payloads; no full-table scan per dashboard. Measure rather than claim these targets as achieved.

Measured on 2026-10-07 against local PostgreSQL 18.6, not under concurrent load: inserting 20,000 audit rows took 541 ms, and the first page of 50 rows for one scope returned in 17 ms. That does not establish the one-million-row index target or a p95 service target.

The baseline migration is forward-only. Restarting a container does not undo it. Recovery requires a PostgreSQL backup of both the application tables and the `pgboss` schema, plus the credential-encryption key stored outside that backup. A database restore without the matching key recovers history and leaves connectors unreadable.

Keep read paths available when collectors or AI are down. Expose liveness/readiness separately. Worker health includes last job success, overdue work, retry/dead-job count and active pause reasons.

Raw provider payload retention is disabled by default. Store only necessary fields. Provider-specific retention overrides generic app defaults and applies to derived reports/caches/backups as required. LinkedIn and Meta capabilities remain gated until classifications are verified.

## 14. Required verification

- Two users, multiple scopes and different roles: forged IDs, cross-scope URLs, session revocation, role changes, and private personal data.
- Concurrent invite consumption, last-owner mutations, and profile ownership claims.
- Role removal during OAuth; disconnect/replacement during token refresh and collection.
- Duplicate job delivery; crash before/after dispatch and before/after persistence; uncertain usage reservations.
- Provider pagination/429/revoked credentials; exhausted/expired credits; manual refresh coalescing.
- Import preview/commit retries, approximate counts, blanks/zero, wrong authors and manual-to-verified identity upgrades.
- Irregular timestamps, missing denominator, counter decreases, duplicate times, and insufficient benchmark samples.
- Both AI adapters against a common schema; rejected hallucinated evidence; scope isolation and report reuse rules.
- Fresh deployment, migration, backup plus encryption-key restore, paused collectors, and generation-safe recovery.

Use fixtures and meaningful integration tests for these contracts. An external API live test is separate evidence and runs only with authorized credentials/allowance. A passing mock test never establishes provider entitlement.

## 15. Open implementation gates

No current application behavior, authenticated X capability, promotional eligibility, LinkedIn approval, or current Meta Insights response has been verified.

Before live automation: record X credentials/entitlements, endpoint-specific billing, available fields, and two real observations. Before LinkedIn/Instagram: validate the access, retention and permitted AI mappings documented in [provider capabilities](PROVIDER_CAPABILITIES.md).

Before public distribution: validate the developer-app ownership/use-case model, attribution/license materials, redistribution rights for copied UI assets, installation configuration, and self-host lifecycle. Internal usefulness and public integration approval are separate milestones.


## P02 review implementation boundaries (2026-10-07)

[Decision 0011](decisions/0011-phase2-review-boundaries.md) records the corrected implementation. Browser calls use same-origin `/api/v1/...` transport through Next to `API_INTERNAL_URL`; Google callbacks use `APP_BASE_URL/api/v1/auth/google/callback`. `API_BASE_URL` remains a local/server transport fallback. Login attempts hash state/nonce, encrypt PKCE verifier and optional invitation return path, expire after ten minutes, and are consumed once before token exchange. Google ID tokens require RS256, issuer, audience, subject, issued-at, expiry, nonce, verified email and hosted domain; validate `azp` when present and normalize both documented Google issuer spellings to one principal.

The current command-admission foundation counts active reservation quantities across installation/scope/requester policies, uses separate refresh and AI request counters, and binds idempotency to actor/action. It has no billing-period reset or external dispatch authority. Account cooldowns, provider and AI token/cost/concurrency limits, uncertain dispatch and reconciliation remain P04/P07 work. Until those handlers/gates exist, refresh returns `CAPABILITY_UNAVAILABLE` without reserving or queuing a command.

## Existing-phase review correction (2026-10-09)

Decision 0016 preserves the contracts above. Production rejects wildcard Google login. Unverified X login can be disconnected without claiming a social identity; manual collection remains usable. Expired refresh leases cannot redispatch tokens. Refresh and live AI return unavailable before reservation while durable handlers and complete outbound metering are missing. Manual imports preserve ingestion time; effective revisions use `analytics-v2`. Fixture implementation is not full P03–P08 acceptance.
