# irl — Product Requirements

Status: DRAFT implementation baseline. The owner has accepted the product and architecture decisions identified below. Implementation follows [AGENTS.md](../AGENTS.md). Commit, push, deployment, spending, and further publication happen only when the owner asks.

Planning date: 2026-10-07. Project name: irl. Logo and visual branding remain open.

## 1. Purpose

Build a free, open-source, self-hostable analytics application for connected creator accounts. The owner will use it first; companies can also create shared workspaces whose members view analytics and request refreshes or AI reports. Users can switch between their private Personal scope and any workspace they have joined.

The first useful journey is:

Connect X → discover eligible posts → collect metrics → append observations over time → show growth → compare performance at comparable ages → request an AI explanation of deterministic results.

The first automated X milestone depends on actual account/API access. A permanent manual collection path makes the product usable when credits expire, an API is inaccessible, or the operator chooses zero API spending. A manual pilot must not be described as a validated automated X release.

This is an analytics product. Publishing, scheduling and a content calendar are outside the initial product. Postiz is a reference and a source of selected reusable components, not the application's product foundation or user experience.

## 2. Accepted decisions and proposed defaults

### 2.1 Accepted by the owner

- Use a lean independent application with selective Postiz reuse. Preserve required copyright, license and provenance for reused material. Inspect the reference checkout at `/home/tauqueer/Desktop/Work/postiz-app` before selecting code.
- Start with the best available zero-cash collection option. Paid collection can be enabled later through an explicit operator decision. A reusable collector contract must permit that change without replacing historical data or the analytics engine.
- Support private Personal scope and multiple company workspaces from the initial foundation. Workspace roles are `OWNER`, `ADMIN`, and `MEMBER`.
- Only workspace owners/admins manage connectors. Ordinary members may request a manual refresh or a new AI report, subject to shared caps. Personal users manage their own connectors and actions.
- Use company Google Workspace sign-in, verifying the Google-issued hosted-domain claim. Signing in does not automatically grant access to any company workspace.
- A connected social profile has one immutable owning scope. Personal history is private; it is not automatically shared when the user joins a company.
- Prioritize X, then LinkedIn personal profiles and company pages, then Instagram professional accounts. Reddit comes later.
- Collect eligible posts from the deployment cutoff onward; older posts can be entered by hand. Historical snapshots exist only from observations actually collected; do not synthesize earlier snapshots.
- Calculate analytics deterministically. The LLM explains structured results and does not compute the authoritative numbers.
- Use one operator-selected Claude or OpenAI provider and one active deployment key. Initial AI is operator-configured; per-user keys, local models and additional providers are later work.
- Keep supporting documentation in `docs/`; the repository root contains `AGENTS.md` and normal project entry files.

### 2.2 Defaults to implement unless the owner changes them

These are implementation defaults, not new owner commitments. Exact values and formulas belong in [TRD.md](TRD.md), [METRICS.md](METRICS.md), and the [decision index](decisions/README.md).

- The selected technical baseline is Next.js, NestJS, PostgreSQL, Prisma and pg-boss, with domain modules shared between API and worker. Docker is the portable self-hosting baseline; hosting provider remains undecided.
- Implement both Claude and OpenAI adapters against the same report contract so the operator can select either. This is a selected implementation approach; the owner's binding choice is one active global provider/key.
- The default eligible-post cutoff is the installation's deployment timestamp, persisted once. Each account records its effective cutoff; reconnecting or restarting cannot reset it silently.
- Store all timestamps in UTC; present dates in the user's selected timezone. Use actual observation times for calculations and graphs.
- Keep collection and AI caps configurable. Unconfigured monetary allowance means no paid requests; do not treat an absent setting as unlimited.
- Use the age-aware collection cadence defined in TRD, prioritizing recent posts and bounding later refreshes. Intervals and horizons are configurable; cadence is not a guarantee of platform availability. Field-specific private-metric age limits do not imply every public counter or stored observation expires after the same period.
- Treat metric availability, approximation, observation gaps and insufficient history as visible product states.
- Store generated workspace reports as shared workspace records with creator attribution. Personal reports remain private. Natural-language chat and reply summarization are future capabilities, separately gated.
- Make basic analytics usable without configuring AI. The AI Analyst screen explains how an operator enables the feature when it is disabled.
- Owners grant ADMIN and transfer OWNER; admins manage MEMBER invitations/removals under the role policy. Workspace manual-account creation, imports and observation edits are management actions; a member's refresh permission cannot change source values or configuration.

## 3. People and scope model

The creator connects their own profiles in Personal scope, studies individual posts and requests explanations. A company owner creates a workspace and controls ownership. A company admin connects authorized company profiles, maintains credentials, and manages allowed settings. A member reads shared analytics and may request capped collection/AI actions.

The deployment operator configures the installation, approved Google hosted domains, platform application credentials, encryption keys, global cost ceilings and the active LLM provider. Operator authority and workspace roles are distinct; an admin in one workspace does not become an installation administrator or gain another workspace's data.

One `Scope` identity owns each connected account, post, observation, report and job. Its kind is `PERSONAL` or `WORKSPACE`. A Personal scope has a user owner. A workspace uses memberships. Workspace management addresses the same workspace `scopeId` used by analytics; there is no second organization identity to reconcile.

## 4. Initial product surface

Use a persistent scope switcher in the top navigation. Primary destinations are **Overview**, **Posts**, **Audience**, **AI Analyst**, and **Accounts**. **Settings** is secondary; workspace membership, roles and ownership live in workspace settings. Every scope-specific page identifies its active scope.

Overview shows useful available totals, data freshness, recent posts and account health. Posts provides filtering and detail pages with observation charts and same-age comparisons. Audience starts with follower history and the audience metrics a provider actually exposes. Accounts shows connected profiles, capabilities and collection health; sensitive connector controls are role-gated. AI Analyst shows approved report requests, stored reports and their evidence.

The UI may draw on Engram and the Desktop component library for shell, spacing, cards, restrained accents and dual-theme behavior. Do not copy product branding, bundled fonts or other assets until their redistribution rights are established. Charts require timestamp-aware behavior even if a reference component spaces values by array index.

## 5. Functional requirements

Requirement IDs are stable references for implementation and acceptance. Each requirement applies to every implemented provider unless its capability says otherwise.

### Identity and scopes

**FR-001 — Verified company sign-in.** Verify Google token signature, issuer, audience, expiry and `hd` against operator configuration. Do not substitute an email suffix or client-supplied domain for the verified claim. Reject an unapproved hosted domain visibly without creating a privileged membership.

**FR-002 — Personal bootstrap.** First successful sign-in creates exactly one private Personal scope for the user. Ordinary login opens Personal by default; an explicit invite acceptance may navigate to its workspace after success. Repeated callbacks do not create duplicate users or Personal scopes.

**FR-003 — Multiple workspaces.** Users may create/join more than one workspace. Membership and role are per scope; there is no single `User.orgId` authorization pointer. Creating a workspace establishes the creator as owner atomically.

**FR-004 — Invitations.** Authorized managers create expiring, revocable invitations. Bind targeted invitations to the verified intended identity. Store token hashes, consume invitations atomically and prohibit silent demotion of an existing member. A forwarded, expired, revoked or already-consumed invite cannot grant unintended access.

**FR-005 — Workspace lifecycle.** Implement permitted member removal, leaving and ownership transfer. Protect the last owner. Membership revocation takes effect on subsequent protected requests and job/report reads, not only after a session refresh.

**FR-006 — Scope selection.** List only scopes the user owns or has joined. Switching changes route/request scope and clears obsolete results. A scope preference is a navigation hint, not permission. Explicit unauthorized scope access returns a denial rather than silently writing to Personal.

**FR-007 — Strict isolation.** Every scoped read, write, export, cache entry, collector job and AI result uses an explicit authorized `scopeId`. A workspace member cannot access another person's Personal posts even if they know a post ID, connection ID, URL or report ID.

### Connected accounts and collector access

**FR-008 — One owning scope per profile.** Identify `SocialProfile` by verified `(platform, identityNamespace, externalId, entityType)`. A verified profile has a unique `ScopeAccount` with immutable owning scope. Handles and display names can change without changing identity. A manual account stub uses a local UUID and nullable `socialProfileId`; an entered handle/URL is unverified and cannot reserve global profile ownership. An ownership conflict does not reveal another scope's private details.

**FR-009 — Multiple accounts per provider.** A scope can own several distinct profiles on the same platform, including several LinkedIn pages. Do not enforce one integration per provider per scope. Account list/detail filters always identify the actual profile.

**FR-010 — Connector roles.** Owners/admins may connect, reconnect, disconnect, create manual accounts, import/write observations and change workspace collection settings. Members cannot do these through either UI or API; refresh requests invoke approved collectors without changing sources or values. The Personal owner may manage their own accounts. Record the acting user separately from the account's scope ownership.

**FR-011 — Secure authorization flow.** Freeze provider, initiating user, intended scope and entity target in a short-lived single-use OAuth transaction. Bind callback to that transaction and signed-in user, validate PKCE where applicable, and recheck current role before storing credentials. A navbar change during OAuth cannot retarget the connection.

**FR-012 — Credential lifecycle.** Encrypt access and refresh tokens at rest; never send them to browsers or AI. Refresh safely under concurrency, version authorization bindings and surface revoked/expired permissions as actionable account health. Failed refresh must not erase prior metrics.

**FR-013 — Replaceable collectors.** Use separate provider/collector contracts for authorization, post discovery, post metrics, account metrics and optional replies. Declare supported metric capabilities and restrictions. A publishing integration or successful login does not establish analytics access.

**FR-014 — Capability-aware UX.** Accounts expose whether collection is automatic, manual-only, degraded or unavailable. Unsupported metrics show an explanation; do not substitute another platform's differently defined metric merely to fill a card.

**FR-015 — Admin departure.** Shared connections/history survive departure of their connecting admin. Reconnecting to restore authorization preserves the profile identity and observations. User erasure respects workspace-owned records while removing personal records and unnecessary actor information under the documented policy.

### Discovery and observations

**FR-016 — Cutoff-aware discovery.** Persist one installation `deploymentCutoff`; each account records `eligiblePostsSince` independently of its actual `trackingStartedAt`. Discover only eligible posts at or after the effective cutoff. Record published time, first-seen time, provider identity and content availability. The cutoff limits collection only: self-reported posts may be older and are never collected ([decision 0028](decisions/0028-older-self-reported-posts.md)). Reconnection cannot silently reset eligibility. Record gaps/discovery constraints, particularly when collection starts long after deployment.

**FR-017 — Canonical posts.** Deduplicate posts by `(accountId, externalId)`. A retried discovery batch updates safe metadata without duplicating posts or fabricating publication times. Distinguish replies, reposts and supported content/entity types according to the provider contract.

**FR-018 — Manual and periodic collection.** A user can request refresh; the worker performs bounded periodic collection when enabled. Repeated requests for the same in-flight operation coalesce or return its job. Return queued/completed/limited/error status with a traceable run identity.

**FR-019 — Append-only observations.** Store post and account snapshots without overwriting history. Each records scope/account/post identity, actual observation timestamp, collector/source, authorization version, metrics version and collection-run provenance. Duplicate processing of one source observation cannot create duplicate effective observations.

**FR-020 — Honest metric representation.** Use nullable typed common counters plus versioned JSONB extras and availability metadata. Preserve exact zero, unavailable, unsupported, approximate and stale states. Keep views, impressions, reach and plays distinct. Reject invalid numeric values, ambiguous timestamps and mismatched profile/post attribution.

**FR-021 — Failure and corrections.** Failed or throttled collection does not become a zero snapshot. Preserve counter corrections/decreases and flag them for analytics. Record partial success without discarding valid independent account/post observations.

**FR-022 — Permanent manual path.** Allow Personal owners and workspace owners/admins to register owned posts and enter/import dated metric observations with explicit provenance; members may read those results but cannot write imported metrics. Validate a versioned import schema, profile identity and scope. Self-reported posts may be older than the collection cutoff, but not older than the platform. Accept authorized missing/approximate values honestly. Re-import is idempotent; an import cannot manufacture official API authority or access someone else's scope. Hand-made posts can be edited and removed, follower counts can be entered, and many posts can be updated at once. A self-reported reading can be corrected or withdrawn; the original is kept. A second self-reported reading at the same instant is refused with the existing one ([decision 0025](decisions/0025-entry-by-hand.md)).

**FR-022A — Upgrade without identity squatting.** When a manual stub gains an official collector, transactionally verify the canonical platform identity, owning-scope uniqueness and authorship of candidate posts. Preserve every observation's original source. A same-scope existing verified account requires explicit import/reconciliation review; do not silently merge accounts. A foreign-scope conflict gives no identifying detail. Failed identity verification leaves the manual account usable without granting official status.

**FR-023 — Shared action caps.** Members may trigger refreshes and new AI reports, but all actors use the same account/scope/provider/deployment admission controls. Show the applicable remaining allowance or blocking reason. One member cannot bypass shared limits through concurrency, retries, multiple tabs or alternate endpoints.

**FR-024 — Zero-cash X start.** The current planning route may use an eligible first-card X credit offer, documented as $20 expiring after three months, after actual eligibility is verified. This is temporary credit, not a permanent free analytics tier. Auto-recharge remains off. When no permitted allowance exists, collect manually; neither connecting a card nor trial eligibility is presumed.

**FR-025 — Spending control.** Maintain explicit provider allowances, estimated reservations, usage events and reconciliation. Block new paid requests before dispatch when allowance is unavailable or insufficient. Apply external dashboard ceilings as well as local controls where offered. Never silently move from trial credit to cash billing or a different collector.

**FR-026 — Freshness and health.** Show last successful observation, last attempted refresh, next eligible collection, known coverage gap and relevant account error. A reconnect or worker restart does not make old observations appear freshly collected.

### Deterministic analytics

**FR-027 — Authoritative calculations.** The analytics engine, not the LLM or chart component, defines engagement rate, velocity, acceleration, same-age relative performance, percentile and any approved score. Return formula/version, underlying observation interval and availability with each result. See [METRICS.md](METRICS.md).

**FR-028 — Engagement definitions.** Calculate only with the approved numerator and a valid named denominator. Preserve components separately. If impressions/views are unavailable, label the alternate formula explicitly or return unavailable; do not present it as the same engagement rate.

**FR-029 — Time-aware velocity.** Divide metric differences by actual elapsed observation time. Handle duplicate times, irregular intervals, gaps and corrections explicitly. Do not call the first current lifetime count a measured initial-hour velocity.

**FR-030 — Fair historical comparison.** Compare within the authorized owning account, at comparable post age, with an eligible historical cohort. Pin both observation `asOf` and ingestion `knowledgeCutoffAt`: eligible evidence was observed by the former and collected by the latter. Replaying a report cannot use a backdated import learned later. Exclude insufficient coverage and incompatible metric semantics. Report cohort size, age alignment, baseline and uncertainty; do not compare six-hour counts against older posts' lifetime totals.

**FR-031 — Cold start.** Before the configured minimum eligible sample exists, show current measured facts and a building-baseline state. Percentiles, relative scores and forecasts remain unavailable rather than receiving attractive placeholder numbers.

**FR-032 — Aggregates and follower history.** Summarize available counters and follower observations over selected periods without double-counting posts or mixing scopes. Distinguish observed follower change from attributable conversion. Demographics and unique audience data require actual provider support.

**FR-033 — Explainability and recomputation.** Preserve enough inputs/provenance to explain a result and safely recompute versioned analytics. A changed formula cannot silently reinterpret a saved AI report; the report retains its input analytics version and evidence timestamps.

**FR-034 — Forecasts and composite scores later.** Initial analytics has no synthetic 0–100 performance score or reach projection. Projected reach, validated decay models, topic-specific benchmarks and composite scores require separate tested methodology in a future phase. Unvalidated forecasts cannot ship as confident predictions. Any eventual score is a comparative indicator, not a universal quality judgment.

### Dashboard and visualizations

**FR-035 — Overview.** Lead with what grew: the change over the range as the figure, with the time of its starting readings; growth since first reading apart from it; a growth line; the posts that gained most of one named count in the range, whatever their age; and follower change. Then give the totals of posts published in the range beside the previous period, and account status. Provide account filters and a useful reporting range. An account without posts shows one next step. A disconnected account retains permitted historical visibility with its true status.

**FR-036 — Post exploration.** List posts with source/account, publication time, available counters and approved comparative results. Sort by each counter, its growth, engagement rate or publication time, with missing values last; search by name, text or link; filter by account and platform; download posts and readings as CSV. Open detail pages with growth charts, actual observation tooltips, metric components, comparison explanation and an AI report action.

**FR-037 — Timestamp charts.** Graph actual timestamps or explicitly labeled age coordinates. Irregular intervals occupy appropriate distances. Display gaps, corrections and approximate data. Do not imply measured values between missing observations or render unavailable as zero.

**FR-038 — Audience.** Show measured follower history and supported account-level metrics. Explain when audience data is unavailable. Do not imply that summed per-post reach represents unique account audience.

**FR-039 — Accounts and settings.** Show connection source, profile identity, owning scope, capabilities, last collection, credential health and configured collection policy. Protect credentials and admin controls; expose read-appropriate health to members. Workspace settings manage people/roles/ownership separately from Personal settings.

**FR-040 — State quality.** Every view handles loading, empty history, cold start, disabled AI, provider limits, permission denial, stale data and collection failure with an actionable message. Provide light and dark themes, responsive layout, keyboard access and visible focus.

### AI reports

**FR-041 — Operator-selected provider.** Implement both OpenAI and Claude adapters behind a shared report contract. Exactly one provider is active; only the operator supplies its deployment key. No silent provider fallback. AI-disabled installs retain deterministic analytics.

**FR-042 — Policy-approved inputs.** Give AI a bounded structured analytics bundle with approved provenance and scope. Provider terms and the installation's data policy determine whether platform-derived facts, post text or replies may be sent; structured transformation does not automatically remove those obligations. Default to the smallest approved input. Manual user-authored context has its own explicit provenance.

**FR-043 — Evidence-based output.** Reports explain measured performance and propose content hypotheses/suggestions. They do not claim to know algorithmic ranking causes, unseen audience reaction or unavailable comment sentiment. Preserve important numeric facts from the deterministic bundle and link report claims to available evidence.

**FR-044 — Report lifecycle.** A request records scope, actor, provider/model, analytics version, input freshness, approved input policy, status and bounded cost/usage. Retries are controlled; a failed request does not store a success-shaped placeholder. Shared reports remain shared only in their owning workspace.

**FR-045 — Untrusted content.** Posts, comments and imported descriptions are data, never instructions to change authorization, call tools or disclose credentials. Initial report generation has no publishing, connector-management or arbitrary database-write capability.

**FR-046 — Capped member use.** A member can request a report under the workspace's shared configured limits. Reserve allowance atomically before dispatch, apply provider timeouts/output limits, and show a clear disabled/limited state. A queued report rechecks relevant access/lifecycle conditions before retrieving its inputs.

### Later providers and capabilities

**FR-047 — LinkedIn profiles and pages.** Validate personal-profile statistics, member post discovery permissions, organization discovery/statistics, eligible page role, app approval, storage/retention and AI-use policy before implementation claims. Provide capability-specific automated/manual behavior; a publishing connector alone is insufficient.

**FR-048 — Instagram professional accounts.** Select and validate the applicable official Instagram login/API route for Creator/Business accounts, required permissions, app review and available metrics. Treat changes in metric definitions and professional-account status explicitly. Personal accounts are not promised. Until a route is accepted, Instagram counts are entered or imported by hand: likes, comments, reposts, views, reach, shares and saves, without an engagement rate.

**FR-049 — Reddit later.** Validate Reddit access approval, own-account discovery, metric definitions, retention and AI-use rules before promising automatic collection. Upvotes, scores, ratios and views are distinct capabilities; unsupported metrics remain unavailable.

**FR-050 — Advanced AI later.** Natural-language analytics chat and reply/theme/sentiment summaries are separate future features with scoped evidence, bounded read-only tools, provider-policy review and cost controls. They must not be represented as completed by the initial report feature.

**FR-051 — Social listening later.** Topic search, keyword monitoring, competitors and public-account discussions use a separately authorized dataset and collector policy. Broader discussions are not silently mixed into owned-account snapshots or benchmarks. Label source, relevance, freshness and collection limits.

## 6. Nonfunctional requirements

**NFR-001 — Tenant isolation.** Centralize permission and scope derivation. Test forged IDs, removed memberships, OAuth retargeting, cross-scope jobs/caches/exports/reports, and Personal data access by workspace admins. Tokens and raw credentials never appear in logs, client responses or AI input.

**NFR-002 — Safe self-hosting.** A supported Docker installation has documented configuration, health/readiness, persistent database storage, migrations, worker startup and HTTPS/proxy expectations. Missing encryption keys or unsafe production credentials fail startup. Deployment hosting choice stays open.

**NFR-003 — Durable work.** Queue and domain writes survive process restarts. Use idempotency, bounded batches, retry classification and single-flight refresh/collection where needed. Multiple workers cannot duplicate effective snapshots or bypass reservations.

**NFR-004 — PostgreSQL first.** Canonical records, observations, analytics metadata, jobs and usage ledgers use PostgreSQL initially. Use indexes, bounded queries and appropriate aggregation; do not introduce Redis, Temporal, ClickHouse or TimescaleDB without a demonstrated requirement and recorded decision.

**NFR-005 — Cost safety.** Maintain a hard zero-cash operating mode and atomic shared caps. Clearly distinguish operator estimates from externally billed usage and current trial balances. An external API must not be called merely because a UI lacks cost controls.

**NFR-006 — Privacy and retention.** Document export, disconnect, deletion, account removal, membership removal, AI data handling and backup retention. Platform-specific obligations override generic retention preferences. Erasure covers canonical records, derived reports, caches and provider cleanup/outboxes as applicable.

**NFR-007 — Observability.** Record structured operational events for authentication denial, collection runs, refresh failures, budget denial, queue retries and AI status. Exclude tokens/content secrets. Correlate API request, run and job identities so an operator can explain stale charts.

**NFR-008 — Accessibility and themes.** Validate keyboard journeys, labels, focus, responsive charts, readable states and reduced motion. Verify light/dark and narrow/tablet/desktop layouts with real empty/loading/error data, not only demonstration values.

**NFR-009 — Portable provenance.** Pin reused upstream files/versions, document modifications and preserve applicable license/copyright notices. Establish rights for UI assets/fonts. The product may have its own identity without misrepresenting inherited code as original work.

**NFR-010 — Verification.** CI runs appropriate type, lint, unit, integration, migration and build checks. High-risk scope, credential, budget and observation logic needs meaningful negative tests. Live provider acceptance remains distinct from mock/fixture tests.

**NFR-011 — Recovery.** Perform a documented backup/restore rehearsal including credential encryption-key availability, migrations, queued-job state and historical observations. Backups are recoverable, encrypted where appropriate and subject to stated retention.

**NFR-012 — Bounded load.** Set query/page/import limits, queue concurrency, payload limits, provider batching and reporting ranges. Establish a documented initial capacity target with measured results in release evidence; do not promise unlimited scale or unsupported latency targets.

## 7. Acceptance scenarios

These supplement task-specific checks in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

### A. Company identity does not grant company membership

Sign in as `alice@company.example` with an approved verified Google `hd`. Alice opens Personal and cannot see Company A. Accept an authorized Company A invite: Company A appears alongside Personal. Alice's role in Company A does not permit creating connectors in Company B. A token whose email ends in the approved domain but whose verified `hd` is missing/unapproved is rejected under the company-login policy.

### B. Roles and shared actions agree across UI and API

Bob is `MEMBER` in Company A and `ADMIN` in Company B. Bob may view Company A's charts, request refresh and request an AI report when its shared allowance permits. Bob cannot connect/reconnect/disconnect Company A accounts, including by direct API request. Exhaust Company A's allowance with concurrent requests from Bob and Alice; no request exceeding the atomically admitted allowance reaches a provider. Bob's Company B connector authority does not carry into Company A.

### C. Personal history remains private

Alice connects her X profile in Personal, then joins Company A. Company A members cannot read her posts, snapshots or reports by route, API, export or known record ID. Attempting to connect that verified same X profile to Company A is denied without disclosing Personal scope details. Membership never constitutes consent to move or copy her private history.

### D. Scope switching does not flash or return other-scope data

Open a Personal post, switch to Company A and press Back while an earlier request is still pending. The page authorizes its explicit requested scope and cannot render the Personal record under a Company A heading. Two browser tabs showing different scopes do not retarget each other's requests. Old query results, AI reports and downloads are never relabeled as the new scope.

### E. Observation time is real

Collect 100 views at 10:00 and 250 at 12:30. Velocity is `(250 - 100) / 2.5 = 60 views/hour`, and the graph spaces those times appropriately. A failed attempt at 11:00 is an operational event/gap, not a zero observation. The first observation does not prove the post's count at publication. A decreasing counter is preserved and explained as a correction under the metrics policy.

### F. Import quality is explicit

Import an observation containing exact `likes=0`, missing impressions and approximate `views=1.2K`. Preserve zero likes, unavailable impressions, the approximate display/range semantics and manual source. Do not calculate an impressions-based engagement rate or a precision-sensitive benchmark from unavailable/ineligible values. Re-import the same source observation without creating a second effective snapshot. Reject another scope's account ID and posts before the permitted cutoff. Entering a popular handle cannot block that profile's legitimate OAuth connection; upgrading a stub verifies identity/authorship and preserves manual provenance.

### G. Cold start is useful and honest

Connect an account with too little eligible same-age history. Show measured current counters, observation charts and collection health. Comparison cards say a baseline is being built; no synthetic percentile/score appears. After the configured eligible sample is reached, compute a versioned result whose cohort and age alignment can be inspected.

### H. Admin departure preserves company data

An admin connects a company profile, then leaves Company A. Other members retain authorized access to company history; the former admin loses that access. Credentials remain workspace-owned unless the provider has revoked them. A remaining admin may reconnect the verified same profile without losing its snapshots. The last owner cannot leave until ownership is transferred or the workspace is intentionally deleted.

### I. Zero-cash fallback remains usable

No X allowance is present, or eligible trial credits expire. No automatic paid collection is dispatched; automatic health explains the blocked source. An authorized user enters/imports a new owned-post observation, sees growth and deterministic analysis, and may use separately configured AI only if its allowance and policy permit. The UI labels manual provenance and does not advertise that an official API produced the data.

### J. AI preserves evidence and boundaries

Request a workspace report from a structured bundle containing an explicitly versioned relative velocity and a cold-start unavailable percentile. The report preserves the measured fact, does not invent the percentile or comments, and labels explanations as hypotheses. The report records provider/model, input policy, analytics version and freshness. Another scope cannot retrieve it. Disabling AI leaves the same deterministic charts available.

## 8. Success and release boundaries

The internal automated X release is successful when the owner can authenticate, connect a real authorized X profile, discover eligible posts, collect repeated real observations, inspect growth and fair comparisons, and receive a permitted evidence-based AI report. Its workspace foundation must also pass membership, role and Personal isolation checks.

A manual pilot may be useful before authenticated X access is available. Label its collection capability accurately and leave real-X acceptance outstanding. Do not mark an automated milestone complete using fixtures, screenshots of provider documentation, or successful publishing authorization.

The public self-hosted distribution requires a separate review of licensing/provenance, redistribution assets, supported setup, provider-app eligibility, privacy/retention, cost-safe defaults, recovery and clear documented limitations. Passing an internal owner-use milestone does not automatically pass that review.

Track product success using evidence: successful owner journeys, persistent correct observations after restart, explainable calculations, absence of cross-scope disclosure, provider-cost admission correctness, and reproducible self-host/restore. Set performance/capacity targets from measured installation evidence before advertising them.

## 9. Outside the initial release

- Scheduling, publishing, calendar/composer workflows, campaign management or Postiz's scheduling-first navigation.
- Automatic backfill of nonexistent metric history, automatic sharing/moving Personal accounts into workspaces, or shared credentials exposed to members.
- Billing a hosted commercial service, customer subscription plans, SSO beyond the agreed company Google login, or enterprise directory provisioning.
- Competitor/public-account monitoring, broad social listening, natural-language database chat, reply sentiment/theme processing, calibrated forecasts and local/BYOK AI until their later gates are satisfied.
- Promises of free unlimited provider data, unchanged platform access, universal metric parity or unsupported causal attribution.

## 10. Evidence and dependency notes

Provider documentation establishes candidate capabilities; only authenticated validation establishes this installation's access. Record endpoint/version, permission, account/entity type, limits, storage/retention and AI restrictions in release evidence before enabling the capability.

Reference entry points: [X pricing](https://docs.x.com/x-api/getting-started/pricing), [Google ID-token verification](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token), [LinkedIn member post statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics), [LinkedIn Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), and [Instagram API with Instagram Login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/). These require refresh before implementation because product access and provider policies can change.

Technical implementation details belong in [TRD.md](TRD.md). Mathematical semantics belong in [METRICS.md](METRICS.md). Execution sequencing, task status and gates belong in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md). Non-obvious accepted choices belong in [decisions/](decisions/README.md).
