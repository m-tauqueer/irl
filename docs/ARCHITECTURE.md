# irl architecture

Status: target architecture with partial implementations through P08. Current corrections and unfinished acceptance are in [the existing-phase review](evidence/p00-p08-logic-review.md). The production worker has no live collection/report handlers; those sections below remain the target contract.

The application is a purpose-built, free, open-source creator analytics product.
It selectively adapts reviewed Postiz provider and OAuth components instead of retaining the scheduling application.
The initial vertical slice is X discovery, durable observations, historical growth, deterministic comparisons, and optional AI interpretation.

Related specifications:

- [Product requirements](PRD.md)
- [Technical requirements and data contracts](TRD.md)
- [Metrics and benchmarking](METRICS.md)
- [Provider capabilities and access gates](PROVIDER_CAPABILITIES.md)
- [AI specification](AI_SPEC.md)
- [Security and operations](SECURITY_AND_OPERATIONS.md)
- [Implementation phases](IMPLEMENTATION_PLAN.md)
- [Postiz source audit](POSTIZ_AUDIT.md)
- [References](REFERENCES.md)
- [Decision records](decisions/README.md)

## 1. Architectural commitments

1. Use a TypeScript modular monolith with a separate durable worker process.
2. Use Next.js for the web application, NestJS for the API, and PostgreSQL with Prisma for application persistence.
3. Use pg-boss for durable PostgreSQL-backed work; Redis and Temporal are not initial runtime dependencies.
4. Treat social account discovery and collection as read-only operations.
5. Persist observations before deriving analytics; dashboards query our database rather than fetching providers directly.
6. Calculate mathematical analytics deterministically; AI explains structured evidence.
7. Isolate personal and shared work through a single explicit Scope abstraction.
8. Keep a social profile's owning scope immutable in v1, including after disconnection.
9. Treat collector capabilities, costs, availability, and metric definitions as versioned facts.
10. Preserve upstream provenance and keep inherited code bounded and reviewable.

The application does not require ClickHouse, TimescaleDB, Elasticsearch, a publishing engine, or an agent framework for the first release.
Future adoption needs measured requirements and a decision record.

## 2. System context

```mermaid
flowchart LR
  User[Eligible Google Workspace user] --> Web[Next.js web application]
  Google[Google Workspace identity] --> Auth[Application authentication]
  Web --> API[NestJS scoped API]
  API --> Auth
  API --> DB[(PostgreSQL)]
  API --> Queue[pg-boss durable jobs]
  Queue --> Worker[Worker process]
  Worker --> Providers[Read-only social collectors]
  Providers --> X[X API]
  Providers --> Later[LinkedIn / Instagram / Reddit later]
  Worker --> DB
  DB --> Analytics[Deterministic analytics]
  Analytics --> API
  Worker --> AI[Configured Claude or OpenAI adapter]
  AI --> Worker
```

External APIs determine which data can be collected and when access is available.
The application must remain useful for stored history when a provider, promotional balance, or AI service is unavailable.
Social listening and public-account research are later product areas with separate collection and retention policies.

## 3. Runtime containers

### Web

The Next.js application renders account, post, audience, analytics, and analyst experiences.
It uses scoped application endpoints and cannot access social credentials or the global AI key.
Engram and the owner's component library inform visual conventions; they are references, not runtime dependencies.
The first growth chart validates the collection pipeline before the polished dashboard phase.

### API

NestJS authenticates requests, authorizes actions, validates contracts, serves database queries, and admits background work.
The API also coordinates scoped OAuth initiation and completion.
Manual refresh and AI generation enqueue work rather than holding an HTTP request open for the complete job.
Backend modules own domain operations; controllers do not directly mutate unrelated repositories.

### Worker

The worker uses the same domain modules and persistence contracts as the API.
It performs discovery, metric collection, token refresh, analytics materialization where useful, and AI generation.
It receives identifiers and approved job parameters, then loads current authorization-relevant state and credentials privately.
Job payloads and histories must not contain access tokens, refresh tokens, browser session secrets, or AI API keys.

### PostgreSQL

PostgreSQL stores identity, scopes, accounts, posts, observations, collection state, budgets, analyses, and queue state.
Prisma owns application schema access and versioned migrations.
pg-boss owns its queue schema and lifecycle under a controlled upgrade procedure.
Application code must not assume that queue internals are application tables.
Retention, backup, and restore procedures cover both application data and durable work.

Containers may share an image and be started with different commands.
Deployment topology can change without changing domain contracts.
Exact package/runtime versions and queue integration details belong in [TRD.md](TRD.md).

## 4. Module boundaries

### Identity and scopes

Owns verified Google identities, application sessions, personal scopes, shared workspaces, memberships, and invitations.
Produces an authorization context containing actor, scope, role, and permitted action.
Other modules receive this context or a verified worker equivalent; they do not trust navbar selection as authorization.

### Connections and credentials

Owns verified social profile claims, scope accounts, OAuth transactions, collector bindings, credential encryption, refresh, and disconnect state.
It is the only domain boundary that reveals plaintext credentials to authorized collector execution.
Public response models are explicitly selected safe DTOs.

### Collectors

Owns provider-specific authentication exchanges, discovery requests, counter retrieval, identity namespaces, pagination, error interpretation, and capability mapping.
It converts provider results into the ingestion contract without deciding scope ownership or benchmark mathematics.
It does not publish, edit, delete, like, or reply to social posts.

### Ingestion and collection control

Owns tracking cutoffs, discovery cursors, normalized posts, append-only observations, run checkpoints, freshness, and collection scheduling.
It coordinates generation fencing and budget admission before provider calls.
It distinguishes a successful empty discovery result from a failure or unsupported operation.

### Analytics

Owns versioned formulas, metric definitions, compatible cohorts, age-aligned comparisons, cold-start behavior, and evidence generation.
It operates on observations and post metadata from the database.
It never silently turns unavailable counters into zero or invents historical samples.

### AI analyst

Owns scope-bound evidence assembly, supported provider adapters, generation jobs, usage accounting, and stored interpretations.
It cannot retrieve credentials or issue arbitrary SQL.
Initial summaries use structured analytics; chat and comment interpretation require later scoped tool contracts.

### Operations

Owns migration procedures, health/readiness, provider diagnostics, redacted logs, deployment configuration, backup/restore, and upgrade/runbook behavior.
Operations and provenance are cross-cutting requirements from the foundation phase, not end-of-project additions.

## 5. Unified Scope and ownership

Scope has two kinds: `PERSONAL` and `WORKSPACE`.
A personal scope belongs to exactly one user and cannot have shared memberships.
Every eligible new user receives a personal scope even if they later join a company workspace.
Any eligible user may create a workspace and becomes its owner.
A user may belong to multiple workspaces, each with an independent membership role.

Workspace membership roles are `OWNER`, `ADMIN`, and `MEMBER`.
Owners/admins manage connections, workspace membership, and workspace settings within their granted policy.
Members read analytics and may initiate metered manual refresh and AI actions within shared and per-user caps.
Members cannot add, replace, reconnect, disconnect, or alter collector credentials.
Personal-scope owners have these rights only within their own personal scope.

There is no second Workspace identity duplicating Scope.
Workspace management uses the same IDs as scoped account and analytics endpoints.
For example, `/api/v1/workspaces/:scopeId` manages a `WORKSPACE` scope.
Data endpoints use `/api/v1/scopes/:scopeId/...` for both kinds.

```mermaid
erDiagram
  USER ||--|| PERSONAL_SCOPE : owns
  USER ||--o{ MEMBERSHIP : has
  WORKSPACE_SCOPE ||--o{ MEMBERSHIP : admits
  SCOPE ||--o{ SCOPE_ACCOUNT : owns
  SOCIAL_PROFILE o|--|| SCOPE_ACCOUNT : claimed_by
  SCOPE_ACCOUNT ||--o{ COLLECTOR_BINDING : uses
  COLLECTOR_BINDING ||--o{ CREDENTIAL : authorizes
  SCOPE_ACCOUNT ||--o{ POST : discovers
  SCOPE_ACCOUNT ||--o{ ACCOUNT_OBSERVATION : records
  POST ||--o{ POST_OBSERVATION : records
  SCOPE ||--o{ ANALYSIS : stores
```

`PERSONAL_SCOPE` and `WORKSPACE_SCOPE` above illustrate kinds of the same Scope entity.
The diagram describes ownership, not a duplicate-table schema or field-level migration.
Detailed relational contracts belong in [TRD.md](TRD.md).

SocialProfile identity is verified platform + identity namespace + external ID + entity type.
Account handles and display names are mutable metadata, not ownership keys.
A unique ScopeAccount claim gives each verified profile one owning scope across the installation.
Disconnection retains this claim and existing history.
The first release offers no cross-scope profile transfer or history migration.
Attempts to connect an already claimed profile must not expose the inaccessible scope's name or owner.

A manual-only account is an unverified local stub, identified by its local account ID.
Its `socialProfileId` remains null until official OAuth/API identity proof succeeds.
Entering a handle, profile URL, or imported file cannot reserve a global social profile claim.
Manual-only state is independent of a future collector binding and must be visible to users.
Creating or authorizing a new account follows connector-management permission.

An upgrade claims the verified profile atomically under the same global uniqueness rule.
Local account and post IDs remain on the unverified stub. They become the official account's IDs only when profile ownership and post authorship both verify. Failed verification leaves the stub usable, with `socialProfileId` null and no official status.
An already claimed profile yields a generic conflict; it does not trigger history movement.
Duplicate manual stubs in one scope require an explicit audited import into the existing account, not automatic identity merging.
Until verified, manual attribution and observations retain declared provenance and cannot be presented as API-confirmed facts.
Import permission, deduplication, validation, and upgrade transactions are specified in [TRD.md](TRD.md).

Every scope-owned relation must enforce consistent ownership, including composite parent references where needed.
Repository queries constrain both scope ID and resource ID.
Scopes remain independent even when users share Google domains or workspace membership.
Company owners/admins have no application-level access to a member's personal scope.
Infrastructure operators with database/key access remain a separate operational trust boundary.

## 6. Authentication and invitation flow

Application sign-in uses Google OAuth/OIDC for installation-allowed Google Workspace domains.
Each self-hosted installation supplies its own OAuth client credentials and domain configuration.
Validate the signed token's issuer, audience, expiry, nonce, verified identity, and approved `hd` claim.
An email suffix or client-supplied domain is not sufficient proof.
Google subject and issuer form the login identity; email is contact and invitation-matching metadata.
Social account authorization is a separate flow from application sign-in.

Joining an existing workspace requires an owner/admin-issued invitation link.
An invitation binds workspace, intended verified email, assigned role, expiry, and single-use acceptance state.
Its bearer token is stored as a hash and is consumed atomically.
Authenticated acceptance rechecks installation eligibility and the intended recipient.
Invitation possession cannot authorize access to any personal scope.
Session, domain-change, owner-transfer, and administrative membership policies are specified in [SECURITY_AND_OPERATIONS.md](SECURITY_AND_OPERATIONS.md).

## 7. Scoped connector lifecycle

```mermaid
sequenceDiagram
  participant U as Owner or admin
  participant A as Scoped API
  participant D as PostgreSQL
  participant P as Social platform
  U->>A: Initiate account connection in scope
  A->>A: Verify connector permission
  A->>D: Save one-use OAuth transaction
  A-->>U: Platform authorization URL
  U->>P: Authorize read access
  P-->>A: Callback code and state
  A->>D: Atomically consume state
  A->>A: Recheck actor and scope permission
  A->>P: Exchange code and verify profile
  A->>D: Claim profile and encrypt credentials
  A->>D: Admit initial discovery job
  A-->>U: Safe account status
```

OAuth state freezes initiating actor, scope, provider, expiry, verifier, and intended reconnect target.
The callback cannot choose the current UI scope or silently use a different provider.
Reconnection verifies the expected profile and preserves the existing account identity.
Credential replacement increments connection generation so stale workers cannot commit against the old binding.

Credential encryption uses authenticated encryption, a random nonce, key version, and a dedicated installation encryption secret.
The encryption secret is distinct from application session signing material.
Token refresh is serialized with a credential lease and version check.
Refreshed tokens install only if the credential version and account generation still match.
Disconnect increments generation, revokes or removes usable credentials as supported, and cancels future collection eligibility.
Historical observations remain readable within their original scope.

## 8. Collector interchangeability

Each binding reports capabilities for discovery, account counters, post counters, replies, historical intervals, and identity semantics.
Capabilities include required permissions, metric definitions, availability constraints, and source version.
Read-only authentication should request only the permissions needed for supported collection features.
Postiz publishing permissions are not copied as a default.

X begins with verified eligible promotional API credits, with automatic recharge disabled.
This is a finite budgeted access mode, not a promise of a permanent free X API.
Manual/import fallback and a later paid collector reuse logical profile/post identity.
Paid-source adoption must preserve provenance of earlier observations.
Missing capabilities degrade individual features without manufacturing values.

LinkedIn personal profiles and company pages are separate entity/capability paths.
Instagram professional accounts require verified current authentication paths and media-specific insights handling.
Reddit is a later collector, not a dependency of the initial X pipeline.
Provider admission gates and retention constraints belong in [PROVIDER_CAPABILITIES.md](PROVIDER_CAPABILITIES.md).

## 9. Discovery and observation model

Persist an installation posting cutoff representing its initial deployment tracking start.
Default discovery includes eligible posts published from that cutoff onward.
Restart, upgrade, restore, or reconnection must not silently advance or reset it.
Connecting an account later may discover qualifying posts whose early growth was never observed.
Collection history starts at the first real observation; publication time does not imply a zero-valued sample.

Posts are unique by account and external post ID.
Discovery records cursor checkpoints only with corresponding normalized results or recoverable run state.
Thread/reply relationships and format classification must remain platform-aware.
Provider deletion, visibility loss, and revoked permission are distinct from zero metrics.

Snapshots have typed nullable common counters plus versioned JSONB provider extras.
Per-metric metadata uses the TRD availability and quality enums. Measured zero is `PRESENT`/`EXACT`/`0`. Missing is null plus a non-`PRESENT` reason. Estimated values are quality `APPROXIMATE`. A withheld value is `PERMISSION_DENIED` or `NOT_RETURNED`. A whole-request failure writes no snapshot.
Definitions distinguish lifetime counters from interval totals, rates, unique reach, and impressions.
Observations carry source/binding version, collection run, observed time, collected time, and optional provider measurement time/period.
Raw payload retention is optional and bounded by provider policy; it is not assumed indefinite.
Do not create a universal arbitrary metric row-per-value schema without demonstrated need.

Observations are append-only and use stable idempotency identities for run/resource/schema results.
Database retries reuse a captured result; a new external fetch represents a new observation.
Downward counter corrections are preserved and annotated by analytics rather than forced into positive growth.
Numbers must survive provider counter size and serialization without unsafe integer truncation.

## 10. Durable work, fencing, and budgets

All manual/scheduled discovery, metric retrieval, and AI generation goes through durable admission.
Jobs are at-least-once work; run checkpoints and observation uniqueness provide application idempotency.
Queue leases and account-level collection coordination avoid incompatible overlapping work.
The worker rechecks scope ownership, account state, generation, and applicable budgets before each external call and before committing data.
User-initiated work also rechecks that its actor still has permission to perform the action in that scope.
Scheduled collection uses a scoped system execution context and an active authorized schedule, not a stale user session.

Run creation and durable dispatch must be recoverable together.
The pg-boss integration must prove transaction/failure behavior during the foundation phase.
If queue insertion cannot share an application transaction, use a transactional dispatch record and recoverable relay.
Do not acknowledge an accepted refresh that can silently disappear between two unrelated writes.

Before every outbound metered request, reserve a conservative allowance atomically.
Budgets cover installation, scope, and user limits, as well as provider resource/concurrency limits.
A member's request uses the same shared pool and admission checks as an owner's request.
Manual refresh is not a budget bypass.
Persist request-attempt state before dispatch; reconcile completed usage using available provider evidence.
Timeouts/crashes after dispatch retain an uncertain reservation rather than immediately refunding potentially spent credit.
Retry admission accounts for the possibility that the previous request already executed.

Local cost estimates are not an authoritative X credit balance.
Promotional balance eligibility, deduplication, pricing, and expiry must be verified for the actual developer app and endpoints.
Do not promise exact external-dollar ceilings without sufficiently authoritative provider telemetry.
Exhaustion pauses collection with a visible reason while preserving stored analytics.
Cadence is configurable and bounded; fresh posts can receive more frequent observations than old posts within available budgets.
The exact scheduling policy and safe defaults belong in [TRD.md](TRD.md).

## 11. Deterministic analytics and charts

The analytics engine consumes stored observations, compatible definitions, and true elapsed time.
Initial outputs include engagement rate, counter velocity, relative performance, age-aligned historical comparison, and follower growth where supported.
Zero or unavailable denominators yield an explicit unavailable result rather than infinity or fabricated zero.
Acceleration requires adequate consecutive intervals and quality checks.

Compare posts at comparable ages and with compatible metric/source semantics.
Report cohort size, age tolerance, observation coverage, baseline definition, and algorithm version.
Sparse or late-start histories cannot supply invented early-life benchmarks.
Cold-start experiences show what is measured and why a comparison is unavailable.
Opaque performance scores, reach projection, and topic cohorts require later validation and explicit definitions.

Charts use an actual time axis, show observation gaps, and identify stale collection.
Client query keys include scope, account/post selection, metric, range, and compatible options.
Scope switching clears/cancels obsolete work; multi-tab behavior cannot change server authorization or callback ownership.
Detailed formulas, interpolation policy, and benchmark acceptance criteria belong in [METRICS.md](METRICS.md).

## 12. AI interpretation

The instance operator configures one active Claude or OpenAI provider/API key serving every scope.
Both adapters implement a common narrow generation contract; users do not supply alternate keys in v1.
AI is optional and analytics works when it is disabled or unavailable.
The global key is available only to authorized backend/worker execution.

Members may request AI analysis within per-user, per-scope, and installation caps.
Payloads contain only authorized scope data and the minimum evidence needed for the requested interpretation.
Provider policy checks must also permit sending each included field to an external model.
Successful API retrieval and scope membership do not override provider restrictions on retention or AI processing.
Store analytics/model/prompt versions, source observation references, coverage, and available usage accounting with results.
The model must distinguish measured evidence from hypotheses about why content performed a certain way.
Initial summaries do not authorize publishing or unsupported causal claims.
Chat, comment analysis, and listening are later features with separate scoped retrieval and prompt-injection controls.
Full AI behavior belongs in [AI_SPEC.md](AI_SPEC.md).

## 13. Reuse strategy and alternatives

Selective reuse preserves reviewed OAuth exchange, token lifecycle, page selection, provider error knowledge, and endpoint mappings.
Adapted code receives local contracts, minimal dependencies, attribution, and focused verification.
Do not import Postiz's full provider base class, global service module, scheduling schema, permission/billing system, or scheduling AI agent unchanged.
The source audit explains these boundaries with immutable references in [POSTIZ_AUDIT.md](POSTIZ_AUDIT.md).

A full scheduling fork would supply an existing login/team/calendar shell but still require new discovery, snapshots, analytics, isolation, and AI behavior.
It would additionally retain broad publishing, billing, media, and Temporal coupling until explicitly removed.
The selected lean application avoids those runtime dependencies while preserving useful audited provider knowledge.

PostgreSQL serves initial observations and jobs without an additional data service.
Dedicated analytics storage, streaming, or distributed workflows may be reconsidered after measured volume or workflow complexity requires them.
Such changes must preserve scope isolation, source provenance, canonical identity, and existing observation contracts.

## 14. Operational acceptance and unresolved access gates

Versioned migrations, CI, redacted logging, readiness, key configuration, and recoverable durable work start before collecting production data.
Backup and restore validation begins with persistent observations; later deployment work rehearses upgrades and recovery.
Retain source origins and notices when importing code; release documentation must accurately describe inherited components.
The project retains the intended AGPL-3.0 open-source direction without presenting inherited code as newly authored.

The architecture is accepted when a real X profile is authorized in a scope, qualifying native posts are discovered, and two real observations survive worker/API restart.
A member can view those charts and request budgeted refresh/AI; the same member cannot mutate credentials or connect another account.
Another scope cannot retrieve the posts, observations, analyses, jobs, or connection metadata.
Concurrent claims, stale refresh, disconnection during collection, duplicate delivery, and uncertain metering have defined safe outcomes.

Access proof must precede X implementation promises: promotional eligibility, native discovery, required permissions, actual metrics, and two snapshots are verified with the chosen developer app.
LinkedIn personal/page discovery and analytics access, provider-specific storage restrictions, and Instagram professional/media capabilities remain explicit later gates.
No integration is marked available solely because Postiz implements publishing authentication.
Acceptance tests and phase dependencies are detailed in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) and [TRD.md](TRD.md).


## Phase 2 transport and authorization correction

See [decision 0011](decisions/0011-phase2-review-boundaries.md). Browsers use the web origin for API requests and Google callbacks. Next forwards `/api/v1/...` to the operator's server-only `API_INTERNAL_URL`; cookies and invitation links therefore work without exposing an internal Docker hostname. Scope routes and navigation derive current roles from authorized server responses; no selected-scope cookie changes another tab.

Scope-changing operations serialize on the workspace row before authorization. Protected reads and worker commit checks hold authorization locks through their transaction. Queue insertion and application acknowledgement are atomic, and queue identities include scope. Phase 2 request admission is a foundation for P04/P07 outbound metering, with all unavailable collectors failing closed.
