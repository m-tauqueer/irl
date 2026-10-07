# P00.S03.T01 — Observation and manual-stub contract review

Reviewer: SUBAGENT C. Date: 2026-10-07. Product root: `/home/tauqueer/Desktop/Work/irl`.

This is an independent document review for **P00.S03.T01**. It does not edit `docs/TRD.md`, `docs/METRICS.md`, `docs/PRD.md`, `docs/IMPLEMENTATION_PLAN.md`, or `docs/decisions/`. No application code, database, or provider call was run.

Owner decisions used as the control: `docs/decisions/0002-identity-scopes-and-roles.md`, `docs/decisions/0005-observations-and-analytics.md`, `docs/decisions/0007-account-ownership.md`, and `docs/decisions/0003-free-first-collection.md` / `docs/decisions/0006-ai-provider-and-usage.md` where reservations meet AI. Proposed text below is `observation-manual-stub-v1`. It does not add forecasts, performance scores, publishing, social listening, or public sharing.

## Contradictions

### C1. Approximate values versus exact-integer persistence

`docs/METRICS.md` §2 requires every count to stay an exact integer in storage. `docs/PRD.md` scenario F and `docs/TRD.md` §11 require a rounded value such as `1.2K` to keep approximate display/range semantics and forbid converting it into exact evidence.

- `docs/METRICS.md` §2: "Count values remain exact integers through persistence and arithmetic."
- `docs/METRICS.md` §3: "PRESENT/APPROXIMATE: rounded display or explicitly approximate input."
- `docs/TRD.md` §11: "Display abbreviations such as 1.2K remain approximate; do not convert them into exact evidence."
- `docs/PRD.md` scenario F: "Preserve zero likes, unavailable impressions, the approximate display/range semantics and manual source."

Affected tasks: **P01.S01.T03** (typed counter columns), **P03.S03.T02**, **P04.S04.T01**, **P04.S04.T02**, **P05** benchmark tasks that consume "exact" observations.

Proposed fix: keep exact counters as integers, including measured 0. Persist an approximate observation as the declared display form plus quality `APPROXIMATE`, with inclusive bounds only when the source actually states them. Do not coerce `1.2K` to integer `1200`, and do not invent bounds. Approximate values stay out of exact velocity, acceleration, and the initial exact benchmark cohort. This preserves `docs/decisions/0005-observations-and-analytics.md`: "Approximate/self-reported evidence remains labeled."

### C2. Availability and quality vocabularies do not name one closed set

`docs/TRD.md` §4.3 splits a closed availability enum from quality `EXACT | APPROXIMATE | INVALID`, and a whole-request failure is a run failure rather than a snapshot. `docs/ARCHITECTURE.md` §9 lists "withheld", "failed", and "estimated", which are not those enums. `docs/METRICS.md` §3 lists `INVALID` in the same bullet list as availability codes.

- `docs/TRD.md` §4.3: "Availability values: PRESENT, UNSUPPORTED, PERMISSION_DENIED, WINDOW_EXPIRED, NOT_RETURNED, and FETCH_ERROR. Quality separately records EXACT, APPROXIMATE, or INVALID. An entire failed request creates a run failure, not a synthetic all-zero snapshot."
- `docs/ARCHITECTURE.md` §9: "Per-metric metadata distinguishes measured zero, unavailable, unsupported, withheld, failed, and estimated values as appropriate."
- `docs/METRICS.md` §3: "INVALID: malformed value or impossible timestamp; retained diagnostic state is not eligible numeric evidence."

`withheld` has no TRD code. `failed` can be read either as per-metric `FETCH_ERROR` or as a whole-request run failure. `estimated` can be read as quality `APPROXIMATE` or as a new availability.

Affected tasks: **P01.S01.T02**, **P01.S01.T03**, **P03.S03.T02**, **P03.S03.T04**, **P04.S03.T02**.

Proposed fix: adopt the TRD pair as the only stored enums. Map architecture words as: measured zero = `PRESENT`/`EXACT`/0; unavailable = null plus a non-`PRESENT` reason; unsupported = `UNSUPPORTED`; estimated = quality `APPROXIMATE`; withheld = `PERMISSION_DENIED` when access is absent, otherwise `NOT_RETURNED`. Whole-request failure stays a run failure with no snapshot. Partial success may store `FETCH_ERROR` on the failed metric only. Manual/import rejects `INVALID` rows. A provider parse may retain `INVALID` only as non-evidence. Do not add states.

### C3. Three cutoff fields, one owner rule

The owner rule is one persisted installation deployment cutoff. Accounts record the cutoff they use. Tracking start is a different fact. `docs/TRD.md` also stores `Scope.trackingCutoffAt` and allows a later override that v1 must not implement.

- `docs/PRD.md` §2.1: "Track eligible posts from the deployment cutoff onward. Historical snapshots exist only from observations actually collected; do not synthesize earlier snapshots."
- `docs/PRD.md` FR-016: "Persist one installation `deploymentCutoff`; each account records `eligiblePostsSince` independently of its actual `trackingStartedAt`."
- `docs/TRD.md` §2: "Persist one InstallationConfig identity and deploymentCutoffAt during first installation. An environment hint initializes it; restarts, new scopes and reconnects do not replace it. Scope/account effective cutoffs inherit it unless an explicitly authorized, audited override is later designed."
- `docs/TRD.md` §4.1 stores `trackingCutoffAt` on Scope. `docs/TRD.md` §4.2 stores both `eligiblePostsSince` and `trackingStartedAt` on ScopeAccount.
- `docs/PROVIDER_CAPABILITIES.md` collector contract: "Default discovery cutoff is installation deployment time. Store the cutoff used by each account; a later explicit backfill feature must be separately specified."
- `docs/TRD.md` §11: "Current observations for posts older than the cutoff are excluded by default. If a future import override is added..."

Nothing states an equality invariant if `deploymentCutoffAt`, `trackingCutoffAt`, and `eligiblePostsSince` disagree. "By default" plus a future override is not a v1 switch.

Affected tasks: **P01.S01.T03**, **P04.S02.T02**, **P04.S03.T01**, **P04.S04.T01**, **P04.S04.T02**.

Proposed fix: `InstallationConfig.deploymentCutoffAt` is the only policy clock. Initialize it once from the environment hint; later restarts must not replace it. At account creation, set `eligiblePostsSince` from that instant and compare post `publishedAt` to `eligiblePostsSince`. `trackingStartedAt` is the first real tracking time and is not a publication cutoff. v1 has no override and no pre-cutoff import switch. If `Scope.trackingCutoffAt` remains in the schema, it is a copy that must equal `deploymentCutoffAt`, not a third policy.

### C4. Member import denial is absolute in the PRD and optional in the TRD

- `docs/PRD.md` FR-010: "Members cannot do these through either UI or API" (connect, reconnect, disconnect, create manual accounts, import/write observations, change collection settings).
- `docs/PRD.md` FR-022: "members may read those results but cannot write imported metrics."
- `docs/decisions/0002-identity-scopes-and-roles.md` technical defaults: "Members do not edit manual metric values, import data, change polling or view credentials merely because they may request refreshes."
- `docs/TRD.md` §11: "Commit is scoped, idempotent, audited, and inaccessible to ordinary workspace members by default."

"By default" allows a member-write exception that FR-010 does not.

Affected tasks: **P02.S03.T03**, **P04.S04.T01**, **P04.S04.T02**.

Proposed fix: remove "by default". Personal owners and workspace `OWNER`/`ADMIN` may create manual accounts, import, and append corrections. `MEMBER` may read and may request metered refresh/AI only. No v1 setting grants members metric writes.

### C5. Reconnect to a different identity is both denied and allowed to create an account

- `docs/IMPLEMENTATION_PLAN.md` **P03.S01.T03**: "revoked access or mismatch is denied." Validation includes "reconnect to another profile."
- `docs/ARCHITECTURE.md` §7: "Reconnection verifies the expected profile and preserves the existing account identity."
- `docs/TRD.md` §7 freezes "optional reconnect account" in `OAuthAttempt`. Callback must "validate provider identity" before installing credentials.
- `docs/SECURITY_AND_OPERATIONS.md` Social identity: "an unexpectedly different provider account is rejected or treated as a new explicit connection."
- `docs/PROVIDER_CAPABILITIES.md` collector contract: "Reconnection proves the same identity; a different identity creates a new account."

A reconnect whose provider identity differs from the frozen account must not retarget that account. Creating another account inside that same callback ignores the frozen target. `docs/decisions/0007-account-ownership.md` allows binding replacement only for the owning scope's existing canonical identity.

Affected tasks: **P03.S01.T02**, **P03.S01.T03**, **P03.S01.T04**, **P03.S02.T03**, **P04.S02.T03**.

Proposed fix: if `intended accountId` is set, the returned `(platform, identityNamespace, externalAccountId, entityType)` must match that account or the callback is denied and creates nothing. A different unclaimed identity becomes a new `ScopeAccount` only when the user starts a new connection (`intended accountId` null). Multiple accounts per scope remain allowed by `docs/PRD.md` FR-009 on that explicit path.

### C6. Failed stub upgrade may drop local IDs that the PRD keeps usable

- `docs/PRD.md` FR-022A: "Failed identity verification leaves the manual account usable without granting official status."
- `docs/ARCHITECTURE.md` §5: "Existing local account/post IDs survive only after the authorized profile and imported post IDs are verified."

"Only after" can be implemented as deleting or abandoning the stub when verification fails.

Affected tasks: **P03.S01.T01**, **P03.S01.T04**, **P04.S02.T03**, **P04.S04.T01**.

Proposed fix: local account and post IDs always remain on the unverified stub. They are adopted as the official account's IDs only when profile ownership and post authorship both verify. Failure leaves `socialProfileId` null, keeps accepted manual observations, and grants no official status. Same-scope duplicates still require explicit reviewed import. Foreign claims stay generic and do not move history. This is the rule already stated in `docs/decisions/0007-account-ownership.md` and `docs/TRD.md` §4.2 steps 1–6.

### C7. Reservation dimensions are not one set

The reserve-before-dispatch rule, role non-bypass, and uncertain retention agree. The named ceilings do not.

- `docs/PRD.md` FR-023: "all actors use the same account/scope/provider/deployment admission controls."
- `docs/TRD.md` §10: reserve "against installation, scope and applicable user limits." Admission also includes "rate limits, cooldowns and concurrency." `docs/TRD.md` §9 adds a per-account manual cooldown plus per-user and installation limits.
- `docs/SECURITY_AND_OPERATIONS.md` Metering: "reserve conservative installation/scope/account/requester quotas". "Role names do not bypass caps."
- `docs/AI_SPEC.md` Shared metering: "installation, scope and requester quotas"; reserve "before each provider request, including retries and any schema-repair attempt"; unknown outcomes "retain its conservative reservation".
- `docs/ARCHITECTURE.md` §10: "installation, scope, and user limits, as well as provider resource/concurrency limits."
- **P02.S03.T03**: "shared scope/deployment caps plus requester limits."
- **P04.S01.T01**: "installation/scope/requester/provider ceilings".

**P02.S03.T03** can be accepted without account or provider admission. **P04.S01.T01** can be accepted without the account cooldown `docs/TRD.md` §9 and `docs/PRD.md` FR-023 require.

Affected tasks: **P02.S03.T03**, **P04.S01.T01**, **P04.S01.T02**, **P04.S01.T03**, **P07** AI admission tasks that follow `docs/AI_SPEC.md`.

Proposed fix, without a new billing product: one admission transaction before every outbound provider or AI attempt, including retries and schema repair.

- Allowance reserved: installation, scope, and requester.
- Collection admission in that same transaction: account cooldown/concurrency and provider allowance/rate limits.
- AI admission in that same transaction: token, concurrency, and monetary ceilings on the same installation pool, with separate scope accounting.
- Role does not bypass any of these.
- Cache reuse that makes no outbound call does not reserve (`docs/AI_SPEC.md` pipeline step 5).
- After a possible dispatch, state stays `UNCERTAIN` until reconciliation. Do not refund and retry on that reservation. A new attempt needs a new reservation.
- Local estimates are not an external balance. Owned-read discounts do not apply to every member or endpoint (`docs/decisions/0003-free-first-collection.md`). Zero or unset paid allowance blocks paid calls. No purchase or auto-recharge.

### Dependencies that would start later work before the lock

None material.

`docs/IMPLEMENTATION_PLAN.md` §1: "A dependency means that task's acceptance is satisfied." Later IDs are not implied dependencies, but each listed dependency must itself be accepted, so the ancestor chain is required.

**P00.S03.T01** depends only on **P00.S01.T01**. **P00.S03.T02** depends on **P00.S01.T02** and **P00.S03.T01**. **P01.S01.T01** depends on **P00.S03.T02**. Schema, reservations, stubs, and observation writes in P01–P04 sit on that chain:

- **P01.S01.T03** → **P01.S01.T02** → **P01.S01.T01** → **P00.S03.T02** → **P00.S03.T01**
- **P03.S01.T01** lists **P00.S03.T01** directly
- **P03.S03.T02** → **P01.S01.T03** and → **P03.S03.T01** → **P03.S01.T01** → **P00.S03.T01**
- **P04.S01.T01** → **P02.S03.T03** / **P01.S02.T03** / **P03.S03.T01**, each of which reaches **P01.S01.T03** or **P03.S01.T01**
- **P04.S02.T02**, **P04.S03.T02**, **P04.S04.T01**, and **P04.S04.T02** reach **P03.S03.T02** or **P03.S01.T01**

**P00.S02.T02** is intentionally parallel. It records a credential-gated proof. It does not lock product observation semantics and does not unblock **P04.S02.T01**. The plan already says a blocked proof does not block the manual path, and fixtures cannot pass the live gate.

## Agreements

### Scope, roles, and fail-closed explicit scope

These agree.

- `docs/PRD.md` §2.1: "Support private Personal scope and multiple company workspaces from the initial foundation. Workspace roles are `OWNER`, `ADMIN`, and `MEMBER`." "Signing in does not automatically grant access to any company workspace."
- `docs/decisions/0002-identity-scopes-and-roles.md`: "Domain identity is not workspace membership." "Owners/admins manage connectors. Members read shared analytics and may request manual refreshes and AI reports within shared usage limits." Technical defaults: "Owners control elevated role grants; admins manage members."
- `docs/PRD.md` §2.2: "Owners grant ADMIN and transfer OWNER; admins manage MEMBER invitations/removals under the role policy."
- `docs/TRD.md` §3: PERSONAL has exactly one personal owner and no invited members. WORKSPACE access comes from `OWNER`, `ADMIN`, or `MEMBER`. "A user's preferred scope is a navigation preference, never authorization."
- `docs/TRD.md` §4.1: "An admin may invite/manage MEMBERs. Granting ADMIN or transferring OWNER is an OWNER action by proposed default."
- `docs/TRD.md` §6: "Never fall back to personal scope for an unauthorized explicit scope." Foreign resources prefer 404; a scope the caller is not in returns 403.
- `docs/PRD.md` FR-006: "Explicit unauthorized scope access returns a denial rather than silently writing to Personal."
- `docs/ARCHITECTURE.md` §5: owners/admins manage membership "within their granted policy." That phrase defers to the TRD/0002 split; it does not authorize admins to grant `ADMIN`.
- `docs/SECURITY_AND_OPERATIONS.md` Authentication: "Login itself is not invite-only; workspace joining is." Hosted-domain login is not directory offboarding.

Personal owners manage their own scope. A workspace `MEMBER` in A who is `ADMIN` in B does not carry B's authority into A (`docs/PRD.md` scenario B). Company owners have no application access to a member's Personal scope (`docs/ARCHITECTURE.md` §5, `docs/PRD.md` scenario C).

### Verified profile ownership

These agree.

- `docs/PRD.md` FR-008: "Identify `SocialProfile` by verified `(platform, identityNamespace, externalId, entityType)`. A verified profile has a unique `ScopeAccount` with immutable owning scope. Handles and display names can change without changing identity."
- `docs/TRD.md` §3: "Its unique key is platform, identity namespace, external account ID, and entity type." "handles are not identity." "A globally unique SocialProfile reference enforces one owning scope at a time. Disconnect retains this ownership in v1."
- `docs/decisions/0007-account-ownership.md`: "A verified platform identity has one immutable owning ScopeAccount/scope in v1. Handles are mutable display metadata. Disconnect preserves ownership and permitted history."
- `docs/ARCHITECTURE.md` §5: "Disconnection retains this claim and existing history. The first release offers no cross-scope profile transfer or history migration."

`docs/PRD.md` `externalId` and `docs/TRD.md` `externalAccountId` are the same tuple component. The lock uses `externalAccountId`. Post deduplication is `(accountId, externalPostId)`; `docs/PRD.md` FR-017's `externalId` means that post field. External IDs stay strings (`docs/PROVIDER_CAPABILITIES.md`).

### Manual stubs and history merge

These agree, except C6's "survive only after" sentence.

- `docs/TRD.md` §4.2: "A handle/URL entered by a user must not reserve a globally exclusive SocialProfile. Keep an unverified local account UUID until authenticated provider identity is checked."
- Same section, upgrade step 6: "If a same-scope account already owns it, require explicit reviewed import into that account; do not silently merge histories." Step 5: generic conflict "without naming the other scope." Step 4: preserve manual observations and provenance.
- `docs/ARCHITECTURE.md` §5: "Entering a handle, profile URL, or imported file cannot reserve a global social profile claim." "Duplicate manual stubs in one scope require an explicit audited import into the existing account, not automatic identity merging."
- `docs/PRD.md` scenario F: "Entering a popular handle cannot block that profile's legitimate OAuth connection."

### Snapshot semantics

These agree, except C1's integer rule and C2's extra words.

- `docs/decisions/0005-observations-and-analytics.md`: "Keep observation time, ingestion time, provider time/period, source, availability, approximation and semantic version." "No snapshot before observation, synthetic initial zero, missing-as-zero conversion..."
- `docs/METRICS.md` §2: "`publishedAt` is the platform publication time. `observedAt` is when a counter was observed. `collectedAt` is when it was persisted. A provider's own measurement timestamp is retained separately when present." "Negative ages are invalid for post-age analytics and require correction/inspection; do not silently replace a bad timestamp."
- `docs/METRICS.md` §1: "No invented initial zero or reconstructed growth before first observation." §5: "First observation of 1,200 at age 1 hour does not prove a previous observation of 0."
- `docs/TRD.md` §4.3: "exact measured zero is 0 with PRESENT; unavailable is NULL with a reason, never 0." "Manual corrections append a same-subject replacement with supersedesSnapshotId ... they never update the original counter in place." "Provider counter decreases at a later time remain independent measured observations, not manual revisions."
- `docs/TRD.md` §9: "Do not invent observations for missed jobs, downtime, or failures. A repeated identical counter at a new real observation is valid and may imply zero net velocity."
- `docs/TRD.md` §11: "Distinguish blank from exact zero." "An unknown observation time is a preview warning/exclusion, not an invented timestamp." "`publishedAt` is not an observation timestamp."
- `docs/ARCHITECTURE.md` §9: "Collection history starts at the first real observation; publication time does not imply a zero-valued sample." "Database retries reuse a captured result; a new external fetch represents a new observation."
- `docs/PRD.md` FR-030 and `docs/METRICS.md` §7: `asOf` bounds `observedAt`; `knowledgeCutoffAt` bounds `collectedAt`. A later backdated import does not enter an earlier replay.
- `docs/AI_SPEC.md`: the model "must not calculate omitted statistics, infer missing counters, repair data gaps". Evidence includes both cutoffs.

`docs/TRD.md` §11 `ImportedAt` is the import row's ingestion time. The snapshot field for that instant is `collectedAt`. The lock does not add a second ingestion clock. `docs/PROVIDER_CAPABILITIES.md` already says to keep import time separate from the export's observation timestamp, and to leave an unknown observation time unknown.

Source kinds `OFFICIAL_API`, `MANUAL`, and `IMPORT` (`docs/TRD.md` §4.2) stay distinct from numeric quality. Manual/import cannot set official API authority (`docs/PRD.md` FR-022). Self-reported exact values stay labeled self-reported (`docs/METRICS.md` §3, `docs/TRD.md` §11). Initial benchmarks use exact compatible observations; self-reported cohorts are separate and not silently mixed (`docs/METRICS.md` §3 and §7).

### Usage reservations — the rules that already match

These agree. C7 is only the dimension list.

- `docs/TRD.md` §10: "If dispatch may have occurred before timeout/crash, keep its reservation UNCERTAIN; do not immediately refund and retry without another allowance." "Members share scope/installation limits with admins; role does not bypass metering." "Do not apply owner-discount assumptions to every company member or endpoint."
- `docs/AI_SPEC.md`: "Release reservations only for confirmed unsubmitted/unbilled attempts." "A new attempt needs another reservation; a client request ID is not proof of provider billing idempotency."
- `docs/ARCHITECTURE.md` §10: "Timeouts/crashes after dispatch retain an uncertain reservation rather than immediately refunding potentially spent credit."
- `docs/SECURITY_AND_OPERATIONS.md` restore runbook: "do not refund uncertain usage or replay stale work automatically."
- `docs/decisions/0006-ai-provider-and-usage.md`: members may request reports "subject to per-user/scope/installation limits." One operator key serves every scope "without joining their data."

### Concurrency and failure cases that already match

- Disconnect: increment generation, stop new admission, recheck generation before commit, retain history and the owning profile, do not transfer scope (`docs/TRD.md` §7, `docs/decisions/0007-account-ownership.md`, `docs/PRD.md` FR-015). A request already dispatched keeps its reservation (`docs/TRD.md` §9).
- Same-scope wrong account: "a snapshot for Post A cannot reference Account B merely because both belong to the workspace" (`docs/TRD.md` §4.3). Composite `(postId, accountId, scopeId)` is required. **P01.S01.T03**, **P03.S03.T02**, and **P04.S04.T01** should include this fixture; their current validation lines name foreign scope more often than same-scope mismatch. That is coverage guidance, not a second product rule.
- Duplicate import: same import identity plus row hash/observation key commits once (`docs/TRD.md` §11, `docs/PRD.md` FR-019). A new provider fetch is a new event even when counters match (`docs/TRD.md` §4.3).
- Pre-cutoff: posts older than the effective cutoff are excluded (`docs/TRD.md` §11, `docs/PRD.md` FR-016, **P04.S02.T02**). Equality with the cutoff is included ("at or after"). Collectors do not invent observations before first capture (`docs/TRD.md` §8).
- Upgrade authorship and generic foreign conflict agree across `docs/PRD.md` FR-022A, `docs/TRD.md` §4.2, and **P03.S01.T04**, aside from C5 and C6.

## Review examples

Cutoff used below: `deploymentCutoffAt` = `2026-10-01T00:00:00Z`. Account `eligiblePostsSince` is that same instant. Scope is W. Account A owns post P, `publishedAt` = `2026-10-02T12:00:00Z`.

### Zero versus missing

At `observedAt` `2026-10-07T10:00:00Z`, the user or provider reports likes `0` and omits impressions.

- likes: value `0`, availability `PRESENT`, quality `EXACT`. This is a measured zero.
- impressions: value null, availability `NOT_RETURNED`. This is missing. Do not store `0`.
- A failed attempt at `11:00` is a collection-run failure. It is not a likes `0` snapshot (`docs/PRD.md` scenario E).
- Core engagement that needs a missing component is unavailable. Do not substitute 0 (`docs/METRICS.md` §4).
- If impressions is an exact `0`, the counter stays `0` and `engagement_rate_impressions` is unavailable because the denominator is 0. That does not rewrite the counter as missing.

The first stored likes value, whatever it is, is not evidence that likes were 0 at `publishedAt`.

### Rounded / approximate

An import cell `views=1.2K` with blank impressions and likes `0`:

- likes stored as exact 0, trust self-reported, source `IMPORT` or `MANUAL`.
- impressions null / missing.
- views stored as display `1.2K`, quality `APPROXIMATE`, not as integer `1200` with quality `EXACT`.
- No unstated numeric bounds are invented.
- The row is ineligible for the initial exact benchmark cohort and for exact velocity/acceleration.
- The chart may show the approximate point with an approximate indicator. A line across a gap is not a measured value (`docs/METRICS.md` §11).

### Duplicate

Import identity I, row hash H, `observedAt` T, likes 5. The first commit creates one effective snapshot. Replaying I+H does not create a second effective snapshot.

A manager later submits likes 4 for the same post and the same `observedAt`. That appends a revision with `supersedesSnapshotId` and an audit actor. The original likes 5 row remains. A report whose `knowledgeCutoffAt` is before the revision's `collectedAt` still uses likes 5.

A later official fetch at a new `observedAt` with likes still 5 is a new observation. Net velocity for that interval is 0. It is not a duplicate and not a manual revision.

Two observations with the same `observedAt` and no supersession do not form a velocity interval (`docs/METRICS.md` §5, elapsed hours must be greater than 0).

### Foreign scope

W2 submits W1's account id or post id. The write is rejected. No row is moved, copied, or relabeled. The error does not name W1.

A user in W2 creates a manual stub with handle `@popular`. `socialProfileId` stays null. No `SocialProfile` row is inserted. The legitimate owner can still connect that identity. If W1 already owns the verified tuple, W2's OAuth receives generic `ACCOUNT_OWNERSHIP_CONFLICT` and learns no owner details (`docs/PRD.md` scenario C).

A snapshot whose `scopeId` is W but whose `accountId` is account B, while post P belongs to account A in W, is rejected. Matching scope is not enough (`docs/TRD.md` §4.3).

### Pre-cutoff

- Post `publishedAt` `2026-09-30T23:00:00Z` is excluded from discovery and from import. v1 has no override switch.
- Post `publishedAt` `2026-10-01T00:00:00Z` is eligible.
- Post P is discovered on `2026-10-07`. The first snapshot is the first real observation. There is no synthetic likes `0` at `publishedAt`, and no manufactured samples for 3–6 October.
- `observedAt` before `publishedAt` is invalid. It is rejected or held out of age analytics. It is not rewritten to `publishedAt`.
- `publishedAt` unknown fails closed. It is not treated as on or after the cutoff (`docs/PRD.md` FR-017: do not fabricate publication times).
- An export generation time is not `observedAt` (`docs/TRD.md` §11).

### Disconnect, upgrade, and uncertain reservation

Disconnect while a fetch is in flight: generation has moved, so the late response does not commit and does not clear the owning profile or existing snapshots. If dispatch may have happened, the usage reservation stays `UNCERTAIN`.

Upgrade of stub S:

- Provider identity is owned by another scope: generic conflict; S remains manual; histories are not merged.
- The same scope already has verified account V for that tuple: no silent merge; explicit reviewed import is required.
- Identity and post authorship verify: claim the profile on S, keep existing observation provenance, do not relabel manual rows as API-verified.
- Verification fails: S stays usable, `socialProfileId` remains null (C6).

Reconnect aimed at account A that returns a different identity tuple: deny; do not retarget A; do not create a second account in that callback (C5).

Timeout after a provider or AI send: reservation stays `UNCERTAIN`. Retry, including schema repair, takes a new reservation. Role, extra tabs, and repeated keys do not bypass the cap (`docs/PRD.md` FR-023, `docs/AI_SPEC.md`).

## Proposed lock text

The lead should add the following as **observation-manual-stub-v1** (2026-10-07) to the TRD observation/manual sections and point `docs/METRICS.md` §2–§3 at it. This review does not apply that edit.

### observation-manual-stub-v1

Status: proposed contract lock. Owner decisions 0002, 0005, and 0007 control. No forecast, score, publishing, listening, sharing, backfill switch, or member metric-write switch.

**Source and provenance.** Each observation records `sourceKind` (`OFFICIAL_API`, `MANUAL`, or `IMPORT`), trust (`API_VERIFIED` or `SELF_REPORTED`), `sourceVersion`, metric definition/`metricSchemaVersion`, binding and capability generation when a binding exists, and `collectionRunId` when a run exists. Manual and import writers cannot set `OFFICIAL_API` or `API_VERIFIED`. Measurement kind is lifetime counter, interval aggregate, or point-in-time account value. An interval requires `periodStart` and `periodEnd`. Lifetime growth series do not mix in interval rows. A manual correction appends a same-subject revision with `supersedesSnapshotId` and actor audit. The original counters stay. Analytics selects the effective revision whose `collectedAt` is at or before `knowledgeCutoffAt`. A later official counter decrease is a new observation, not a manual revision.

**Exact, missing, and approximate.** Availability is `PRESENT`, `UNSUPPORTED`, `PERMISSION_DENIED`, `WINDOW_EXPIRED`, `NOT_RETURNED`, or `FETCH_ERROR`. Quality is `EXACT`, `APPROXIMATE`, or `INVALID`. Exact present values are integers, including 0, and are decimal strings in JSON. Missing is null plus a non-`PRESENT` reason, never 0. Approximate values keep the declared display form and only those bounds the source states; they are not stored as exact integers and are excluded from exact velocity, acceleration, and the initial exact benchmark cohort. `INVALID` is not numeric evidence. Manual/import rejects invalid numbers and timestamps. A partial provider response may retain `INVALID` or `FETCH_ERROR` on the bad metric and still store sibling valid metrics. A whole-request failure is a run failure and writes no snapshot.

**Persisted cutoff.** `InstallationConfig.deploymentCutoffAt` is set once from the environment hint and is not replaced by restart, new scope, or reconnect. v1 has no audited override. `ScopeAccount.eligiblePostsSince` is copied from it at account creation and is the publication comparison. `trackingStartedAt` is not that comparison. A scope-level cutoff copy, if stored, must equal `deploymentCutoffAt`. Posts with `publishedAt` earlier than `eligiblePostsSince` are excluded. `publishedAt` equal to the cutoff is eligible. Unknown `publishedAt` is excluded. Collectors do not create observations for times before the first real capture.

**Timestamps.** Instants are UTC. `publishedAt` is not an observation time. `observedAt` is required before a series row commits; an unknown observation time is excluded, not invented. `collectedAt` is persistence time, including import ingestion; do not keep a second ingestion clock. `providerMeasuredAt` and period bounds are optional and do not replace `observedAt`. Commit requires `observedAt >= publishedAt` for post metrics and `collectedAt >= observedAt`. Negative age is rejected for age analytics and is not rewritten. `asOf` filters `observedAt`. `knowledgeCutoffAt` filters `collectedAt`.

**Unverified manual accounts.** A manual stub is a local UUID with `socialProfileId` null and identity status unverified. Handles, URLs, and files are display metadata. They do not insert a `SocialProfile` and do not block a later OAuth claim. The verified unique key is `(platform, identityNamespace, externalAccountId, entityType)`. One verified profile has one owning scope. Disconnect keeps that ownership. Failed verification leaves the stub and its observations usable and unofficial. Same-scope verified duplicates require explicit reviewed import. A foreign owner returns a generic conflict with no other-scope details. Reconnect with a frozen account id must match that tuple or deny without creating an account.

**Reservations.** Before every outbound provider or AI request, including retries and schema repair, atomically reserve conservative installation, scope, and requester allowance, and enforce collection account cooldown/concurrency plus provider allowance, or AI token/concurrency/monetary ceilings, in that same admission. Membership role does not bypass. Possible dispatch leaves the reservation `UNCERTAIN` until reconciliation. A retry needs a new reservation. Local estimates are not external balances. Owned-read discounts do not apply to every member or endpoint. Unset or zero paid allowance blocks paid calls.

**Scope.** Every read, write, job, cache, export, and model input uses an explicit authorized `scopeId`. An unauthorized explicit scope is denied. There is no silent Personal fallback. A foreign resource returns a generic 404. Missing membership returns 403. Same-scope account, post, binding, and run references must match.

## Lead edits this review does not make

1. `docs/METRICS.md` §2: state that the exact-integer rule applies to quality `EXACT` only (C1).
2. `docs/ARCHITECTURE.md` §9: replace withheld/failed/estimated with the TRD enum mapping (C2).
3. `docs/TRD.md` §4.1 and §11: one installation cutoff, account `eligiblePostsSince` copy, no v1 override; drop member "by default" (C3, C4).
4. `docs/SECURITY_AND_OPERATIONS.md` and `docs/PROVIDER_CAPABILITIES.md`: reconnect mismatch denies and does not create an account (C5).
5. `docs/ARCHITECTURE.md` §5: failed verification retains the stub (C6).
6. `docs/IMPLEMENTATION_PLAN.md` **P02.S03.T03** and **P04.S01.T01**: acceptance lists the union in C7, not a shorter substitute.
7. Add the versioned manual import specification from the lock when **P00.S03.T01** is accepted. The examples in this file are the review evidence for zero, missing, rounded, duplicate, foreign-scope, and pre-cutoff.
