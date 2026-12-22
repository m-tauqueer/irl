# irl — Implementation Plan

Status: implementation started 2026-10-07. P00 evidence tasks are in progress. Remaining tasks stay `NOT_STARTED` until their acceptance is recorded. Documentation and the reference checkout are planning inputs, not completion evidence.

Planning date: 2026-10-07. Accepted owner decisions are recorded in [PRD.md](PRD.md) and [decisions/README.md](decisions/README.md). Technical contracts live in [TRD.md](TRD.md), [ARCHITECTURE.md](ARCHITECTURE.md), [METRICS.md](METRICS.md), [PROVIDER_CAPABILITIES.md](PROVIDER_CAPABILITIES.md), [AI_SPEC.md](AI_SPEC.md), and [POSTIZ_AUDIT.md](POSTIZ_AUDIT.md).

## Review status correction — 2026-10-09

[Existing-phase review](evidence/p00-p08-logic-review.md) supersedes earlier DONE claims where full task acceptance was not demonstrated. Historical Result paragraphs describe what was tested on their dates; they do not close outstanding requirements. P06 screen code existed without recorded acceptance; it was accepted on 2026-12-22 (see P06). Live X, live AI and public distribution remain blocked. This review opens no new phase.

## 1. Execution rules

- Begin implementation when the owner requests it. Within the authorized scope, proceed through unblocked tasks without requiring a new approval for every phase. Keep each task reviewable and report actual validation, unresolved concerns and document changes at handoff. No commit without explicit owner instruction.
- Use the task IDs as stable references. Do not renumber completed or referenced tasks. New necessary work receives a new ID with explicit dependencies.
- A dependency means that task's acceptance is satisfied. Dependencies below point only to earlier IDs; they do not implicitly require every preceding phase to close.
- Do not mark a live-provider task complete from fixtures. Record blocked credentials, app approval, promotion eligibility, provider-policy permission or billing allowance as an external gate with evidence. Never resolve one by spending, registering a card or enabling recharge without authorization.
- A task's **Accept** field states its completion contract; **Validate** states required checks/evidence; **Artifacts** identifies its deliverables. Proposed source paths and evidence files are implementation outputs, not files claimed to exist now.
- Task states: `NOT_STARTED`, `IN_PROGRESS`, `BLOCKED`, `READY_FOR_OWNER_QA`, `DONE`. Keep precise partial progress in evidence; a blocked live check does not make unfinished acceptance done.
- Automated checks must suit the risk: isolated mathematical units, real PostgreSQL transaction/migration tests, scoped API integration tests, selected browser journeys and provider contract fixtures. Do not call tests run or passing until their commands and results are recorded.
- Phase close requires its task acceptances, owner-facing journey checks and a logic review against the PRD. Public distribution and deployment are separate explicitly authorized actions.
- Maintain status/evidence in this document and `docs/evidence/`; implementation can introduce `docs/progress.md` as the concise live tracker. Record actual commands, fixture/live distinction, environment, provider/API version and missing checks. Never store secrets or raw tokens in evidence.

## 2. Gates and useful parallel progress

The verified X gate is **P00.S02.T02**. It establishes this installation's available credit/access, native eligible-post discovery, required metrics and two real observations. Reference documentation does not pass it. If it remains blocked, the schema, scopes, collector contracts, manual data path, calculations and UI can proceed through their listed dependencies. **P04.S02.T01** cannot enable live X without it. The manual pilot remains explicitly manual.

The first automated X release closes at P08 only after real X validation. The public self-host distribution gate is separate, **P08.S03.T02**. LinkedIn, Instagram, Reddit, comments/advanced AI and social listening each require their own capability, retention and AI-policy validation before feature implementation claims.

Numbers such as polling cadence, collection horizons, shared caps and baseline thresholds are proposed defaults or operator configuration. Resolve them in the referenced contracts before activating external requests. Initial analytics has no arbitrary 0–100 score or reach projection.

## P00 — Feasibility, source access and provenance

Status: specification review accepted 2026-10-07. P00.S02.T02 remains blocked on authorized X credentials and a permitted allowance. Goal: establish what can legally and technically work, select reusable code, and leave a viable manual route independent of provider credentials. Relevant requirements: FR-008, FR-013–014, FR-020, FR-022–025, FR-042, NFR-005/009.

### P00.S01 — Pinned reference and capability review

**P00.S01.T01 — Pin and inspect Postiz reuse [DONE]**
- Dependencies: none.
- Accept: record upstream commit/license, inspect provider/auth/schema/worker seams, select candidate files and rejected scheduling dependencies; the lean foundation remains independent.
- Validate: read actual pinned code and license; distinguish working implementations from placeholders. Artifacts: updated `POSTIZ_AUDIT.md`, provenance inventory and reuse boundaries.
- Result (2026-10-07): accepted. Checkout remains clean, shallow, and detached at `22c034188092be11576190a05a82563a53efed9a` under AGPL-3.0. X `refreshToken` is a placeholder; account analytics uses a constant percentage. No code copied. Evidence: `docs/evidence/p00-s01-t01-postiz-review.md`, `POSTIZ_AUDIT.md` section 12, `SOURCE_PROVENANCE.md`. Live provider access was not tested.

**P00.S01.T02 — Refresh provider and policy matrix [DONE]**
- Dependencies: P00.S01.T01.
- Accept: document candidate endpoints, account types, permissions, discovery limits, pricing, storage/retention and external-AI constraints for X, LinkedIn and Instagram; mark authenticated access unverified.
- Validate: primary-source links, dated versions and explicit unresolved gates. Artifacts: `PROVIDER_CAPABILITIES.md`, evidence source register and provider-policy records.
- Result (2026-10-07): accepted from primary pages re-read the same day. X remains pay-per-use, with owned reads at US$0.001 only when the authenticated user owns the app. This installation has no credit, entitlement, or authenticated evidence. LinkedIn approval, discovery, retention, and AI gates stay open. Instagram Insights pages returned HTTP 400 or 404, so those gates stay unverified. Evidence: `docs/evidence/p00-s01-t02-provider-refresh.md`. No live API call was made.

### P00.S02 — Credential-gated X proof

**P00.S02.T01 — Prepare a zero-cash validation protocol [DONE]**
- Dependencies: P00.S01.T02.
- Accept: define read-only test requests and resource estimate, eligibility checks, dashboard ceiling, auto-recharge-off verification and a hard stop before any unapproved cash usage.
- Validate: review protocol without dispatching paid calls; absent credentials/eligible allowance yields a documented gate. Artifacts: `docs/evidence/x-access-protocol.md` and sanitized operator checklist.
- Result (2026-10-07): accepted. The protocol lists the two read-only calls, documented cost cases from US$0.010 to US$0.070, console checks for free balance and auto-recharge off, and a hard stop. No call was dispatched. No X credentials are present in `irl`.

**P00.S02.T02 — Prove real own-account discovery and metrics [BLOCKED]**
- Dependencies: P00.S02.T01.
- Accept: with authorized credentials and verified allowed allowance, fetch the authenticated identity, discover eligible own posts and capture two dated observations for a real post; record actual exposed counters and usage. Otherwise remain blocked.
- Validate: sanitized request/response shape, scopes, account identity, timestamps, credit expiry and billing evidence; no token dumps or assumed free tier. Artifacts: `docs/evidence/x-access.md`, capability corrections and go/no-go finding.
- Blocker (2026-10-07): no authorized X credentials and no evidenced free-credit allowance or expiry. Missing evidence is the operator console check in `docs/evidence/x-access-protocol.md`. Foundation and manual-mode work continue. Do not treat documentation prices as a passed live test.
- Result (2026-12-22): still BLOCKED, no X request was sent. The owner stated that the console shows free credits with auto-recharge off. The read path, its gate, a preflight command and the runbook are built and tested on fixtures. Gate and owner steps: decision 0023 and the operator X runbook in `docs/SECURITY_AND_OPERATIONS.md`. Evidence: `docs/evidence/x-timeseries.md`.

### P00.S03 — Manual route and specification readiness

**P00.S03.T01 — Lock observation and manual-stub contracts [DONE]**
- Dependencies: P00.S01.T01.
- Accept: define source/provenance, exact/missing/approximate states, persisted cutoff, timestamp validation and unverified local manual accounts that cannot reserve global social identities.
- Validate: review zero, missing, rounded, duplicate, foreign-scope and pre-cutoff examples. Artifacts: updated TRD/METRICS contracts and versioned manual import specification.
- Result (2026-10-07): accepted as `observation-manual-stub-v1`. Seven contradictions were aligned in the TRD, metrics, architecture, security, provider capabilities, and the P02/P04 admission tasks. Evidence: `docs/evidence/observation-manual-stub-v1.md` and `docs/evidence/p00-s03-t01-contract-review.md`. Decision 0009 records the alignment.

**P00.S03.T02 — Review implementation baseline and gate ownership [DONE]**
- Dependencies: P00.S01.T02, P00.S03.T01.
- Accept: review accepted decisions/defaults against current owner instructions, release boundaries and responsibility for credentials/policy/cost gates; flag only unresolved owner choices that affect execution. Manual implementation may proceed while P00.S02.T02 is blocked.
- Validate: trace requirements to phases and record unresolved configuration without falsely checking live capabilities. Artifacts: reviewed PRD/plan/ADRs and gate register.
- Result (2026-10-07): accepted. Owner instructions still match the decisions after the contract lock. Live X, Google client, AI key, and hosting remain operator gates. They do not block the foundation or manual path. Evidence: `docs/evidence/p00-s03-t02-gate-register.md`.

Verification (2026-12-21, decision 0017): P00.S01, P00.S02.T01 and P00.S03 evidence files exist and match their Accept fields; P00.S02.T02 stays BLOCKED on the X console check. P00 closes its feasibility review when specification tasks are accepted; its X proof can remain outstanding with the automated-release gate visibly open. Do not label X integration feasible for this installation until that proof succeeds.

## P01 — Foundation, runtime, migrations and verification

Status: ACCEPTED under decision 0017 (2026-12-21). P01.S01 through P01.S03 passed their automated checks on 2026-10-07, and the full suite passed again on 2026-12-21 after the dependency security refresh (P01.S03.T04). Open owner checks: the first GitHub Actions run needs an authorized push. Goal: establish a small portable app with one database and durable workers. Relevant requirements: FR-007/019/025, NFR-001–005/007/010–012. Authenticated X access is not a dependency.

### P01.S01 — Application and canonical schema

**P01.S01.T01 — Create lean application boundaries [DONE]**
- Dependencies: P00.S03.T02.
- Accept: scaffold Next.js UI, NestJS API and worker with shared domain/contracts; no Postiz scheduling app, duplicated business service or UI credential handling.
- Validate: clean install, typecheck and minimal application build with pinned runtime/toolchain. Artifacts: application/package skeleton and local-development commands.
- Result (2026-10-07): accepted. `pnpm install`, `pnpm typecheck`, and `pnpm build` exited 0 on Node v26.7.0. `GET /api/v1/health` returned 200. Evidence: `docs/evidence/p01-s01-t01.md`. No browser session was run.

**P01.S01.T02 — Define shared contract and configuration boundaries [DONE]**
- Dependencies: P01.S01.T01.
- Accept: validate environment, identifiers, API errors, pagination, metric availability and version envelopes; distinguish operator configuration from workspace settings.
- Validate: invalid/absent critical configuration fails closed and contract fixtures serialize consistently. Artifacts: shared contracts/config modules and sanitized `.env.example` files.
- Result (2026-10-07): accepted. `pnpm test`, `pnpm typecheck`, and `pnpm build` exited 0. Thirteen contract and configuration tests passed. Empty environment startup exited 1 without printing secret values. Logic review moved shape errors off `IMPORT_INVALID` and kept configuration errors out of the public API list. Evidence: `docs/evidence/p01-s01-t02.md`.

**P01.S01.T03 — Implement canonical baseline migrations [DONE]**
- Dependencies: P01.S01.T02.
- Accept: migrations create unified Scope, memberships/invites, verified profiles, nullable manual-account identity, accounts/posts, versioned credentials, observations, jobs/audit/usage structures and required constraints/indexes.
- Validate: migrate empty PostgreSQL and an earlier fixture; test scope/account/post constraints, null identity and unique verified claims. Artifacts: Prisma schema, migration history and database integration fixtures.
- Result (2026-10-07): accepted on PostgreSQL 18.6. Empty and earlier-empty databases migrated, and the empty database accepted the migration again. Constraint tests passed for scope shape, manual null identity, unique verified claims, wrong-account snapshots, exact zero, missing-not-zero, approximate display, pre-cutoff posts, and last-owner removal. Evidence: `docs/evidence/p01-s01-t03.md`.

### P01.S02 — Durable runtime and installation

**P01.S02.T01 — Establish pg-boss API/worker lifecycle [DONE]**
- Dependencies: P01.S01.T03.
- Accept: worker claims durable bounded jobs, retries classified failures, preserves operation identity and shuts down safely; use pg-boss in PostgreSQL, without an extra queue service.
- Validate: restart during a fixture job and run two workers; no lost accepted work or duplicate effective domain result. Artifacts: queue adapter, worker bootstrap and lifecycle integration checks.
- Result (2026-10-07): accepted. Two workers and a replacement worker left one `application_jobs` row per operation. Evidence: `docs/evidence/p01-s02-t01.md`.

**P01.S02.T02 — Add Docker and startup/migration behavior [DONE]**
- Dependencies: P01.S02.T01.
- Accept: documented containers start web/API/worker/PostgreSQL with persistent storage, explicit migration execution, readiness and required secrets; production misconfiguration fails safely.
- Validate: fresh supported Docker setup and restart preserve fixture data; readiness stays false before dependencies/migrations are ready. Artifacts: Docker files/compose, startup scripts and setup draft.
- Result (2026-10-07): accepted. Compose migrated PostgreSQL before the API became healthy. Readiness was false on an empty database and true after migration. A restarted database kept the inserted user. Production startup without required settings exited 1. Evidence: `docs/evidence/p01-s02-t02.md`.

**P01.S02.T03 — Add database transaction and event utilities [DONE]**
- Dependencies: P01.S02.T01.
- Accept: shared utilities support scoped transactions, operation IDs, bounded pagination, audit records and reservation/job atomicity without API/worker logic divergence.
- Validate: rollback/failure/concurrent-claim integration cases in real PostgreSQL. Artifacts: shared persistence utilities and transaction fixtures.
- Result (2026-10-07): accepted. Rollback removed the audit row, concurrent claims kept one reservation, and pagination rejected a limit above 100. The queue worker uses the same transaction helper. Evidence: `docs/evidence/p01-s02-t03.md`.

### P01.S03 — CI and operational visibility

**P01.S03.T01 — Establish automated verification gates [DONE]**
- Dependencies: P01.S02.T02, P01.S02.T03.
- Accept: CI installs pinned dependencies, checks types/lint/tests/migrations/build and runs core integration tests without live external credentials.
- Validate: green clean checkout plus intentionally failing representative test/schema fixture; secrets are absent from output. Artifacts: CI workflow and test registry.
- Result (2026-10-07): accepted locally. `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, and `pnpm verify:gate` exited 0. The red fixture failed and printed no secrets. GitHub Actions has not run. Evidence: `docs/evidence/p01-s03-t01.md`.

**P01.S03.T02 — Add structured logs and health signals [DONE]**
- Dependencies: P01.S03.T01.
- Accept: correlate API operation, queue run and worker outcome; expose dependency/queue health and error classes without credentials/content leakage.
- Validate: injected timeout, retry and startup failure produce useful sanitized evidence. Artifacts: logging/health modules and operator diagnostics instructions.
- Result (2026-10-07): accepted. Timeout, transient, and startup classes are tested. A database URL and bearer token were removed from the formatted log. Evidence: `docs/evidence/p01-s03-t02.md`.

**P01.S03.T03 — Record foundation capacity and recovery assumptions [DONE]**
- Dependencies: P01.S03.T02.
- Accept: define initial expected accounts/posts/snapshots and bounded defaults, identify backup surfaces/keys and migration rollback limits; no unlimited-scale promises.
- Validate: measured seed/query baseline and reviewed recovery checklist. Artifacts: foundation evidence and proposed operational configuration in TRD.
- Result (2026-10-07): accepted as a baseline. 20,000 audit rows seeded in 541 ms and a 50-row page returned in 17 ms on local PostgreSQL 18.6. This is not the one-million-row or p95 claim. Evidence: `docs/evidence/p01-s03-t03.md`.

**P01.S03.T04 — Refresh vulnerable dependencies [DONE]**
- Dependencies: P01.S03.T01.
- Accept: no known advisories in the installed dependency tree; patch or same-major upgrades only; full suite green.
- Validate: `pnpm audit`, the full verification suite and a first-run production build. Artifacts: updated manifests, lockfile, workspace overrides and evidence.
- Result (2026-12-21): Next.js 16.4.6, NestJS 12.7.3 and Prisma 7.10.1, plus same-major overrides for six transitive packages. `pnpm audit` found no known vulnerabilities. 102/102 tests passed and the build passed on its first run. Evidence: `docs/evidence/p01-s03-t04.md`.

## P02 — Company identity, Personal scope and workspaces

Status: DONE for fixture and browser acceptance. On 2026-10-07 the full local suite and the two-user browser journey passed. Live Google sign-in remains an operator acceptance gate in the recorded evidence; that gate does not block P03. See `docs/evidence/p02-logic-review.md` and decision 0011. Goal: establish correct identity and isolation before collecting anyone's data. Relevant requirements: FR-001–007/010/015/023, NFR-001/005/006.

### P02.S01 — Company sign-in and session lifecycle

**P02.S01.T01 — Implement verified Google Workspace sign-in [DONE]**
- Dependencies: P01.S01.T03, P01.S03.T01.
- Accept: validate issuer/audience/signature/expiry and approved `hd`; bind state/nonce and reject email-domain-only claims or invalid callbacks.
- Validate: mocked cryptographic/token fixtures plus a credential-gated live company sign-in; missing live credentials remains explicit. Artifacts: identity/OIDC adapter, callback endpoints and auth evidence.
- Result (2026-10-07): fixture evidence accepted. Signed tokens, bad signatures, expiry, audience, nonce, and missing or foreign hosted domains were tested. Live Google sign-in was not run because the client id is still a placeholder. Evidence: `docs/evidence/p02-s01.md`.

**P02.S01.T02 — Bootstrap user and Personal scope atomically [DONE]**
- Dependencies: P02.S01.T01.
- Accept: one identity creates one private Personal scope; repeated callbacks are idempotent and company domain creates no team membership.
- Validate: simultaneous first-login transactions, repeated callback and approved-domain user without invitations. Artifacts: shared identity bootstrap and PostgreSQL uniqueness checks.
- Result (2026-10-07): accepted. Two concurrent bootstraps created one user, one personal scope, and no membership. Evidence: `docs/evidence/p02-s01.md`.

**P02.S01.T03 — Implement sessions, logout and revocation [DONE]**
- Dependencies: P02.S01.T02.
- Accept: secure session lifecycle, appropriate CSRF protection, expiry/logout and deployment revocation; session identity cannot supply unchecked workspace roles.
- Validate: expired/revoked session, logout replay, cross-site mutation and role-change cases. Artifacts: session/guard modules and negative API tests.
- Result (2026-10-07): accepted for revocation, logout replay, and cross-site origin rejection. The session cookie does not carry a role. Evidence: `docs/evidence/p02-s01.md`.

**P02.S01.T04 — Deliver minimal login and Personal entry UX [DONE]**
- Dependencies: P02.S01.T03.
- Accept: company sign-in success opens Personal; rejected domain/error states are understandable; no private data renders before authorization.
- Validate: browser sign-in/error/logout journey using fixture identity and gated real sign-in. Artifacts: login/bootstrap pages and journey evidence.
- Result (2026-10-07): pages build at `/login`, `/login/error`, and `/personal`. The clicked fixture journey showed the unsigned personal page, the approved-domain error, the signed-in personal scope, and logout. Live Google sign-in was not run. Evidence: `docs/evidence/p02-logic-review.md`.

### P02.S02 — Workspace membership and ownership

**P02.S02.T01 — Implement scoped workspace creation and roles [DONE]**
- Dependencies: P02.S01.T03.
- Accept: workspace creation atomically establishes OWNER on the same Scope identity; one user can join multiple workspaces with independent roles.
- Validate: multiple memberships, create race and MEMBER-in-A/ADMIN-in-B authorization fixtures. Artifacts: workspace domain/API and role-policy checks.
- Result (2026-10-07): accepted. Two workspaces were created together, and one user held different roles in each. Evidence: `docs/evidence/p02-s02.md`.

**P02.S02.T02 — Implement invitation creation and preview [DONE]**
- Dependencies: P02.S02.T01.
- Accept: authorized managers mint hashed, expiring, revocable invites with allowed role/recipient; previews disclose only approved minimal metadata.
- Validate: member denial, unauthorized role escalation, expiry and revoked-token preview. Artifacts: invite endpoints/storage and audit events.
- Result (2026-10-07): accepted. Admin invite escalation and member invite denial were tested. Preview returns only name, role, and expiry. Evidence: `docs/evidence/p02-s02.md`.

**P02.S02.T03 — Implement atomic invite acceptance [DONE]**
- Dependencies: P02.S02.T02.
- Accept: acceptance validates identity and consumes once in the membership transaction; cannot demote existing members or create a membership after revoke/expiry.
- Validate: concurrent users, concurrent revoke/accept, intended-recipient mismatch and existing-owner acceptance. Artifacts: acceptance transaction and integration race tests.
- Result (2026-10-07): accepted. Overlapping accepts produced one membership. A mismatched email was refused. An owner who accepted a member invite stayed owner. Evidence: `docs/evidence/p02-s02.md`.

**P02.S02.T04 — Implement removal, leave and owner transfer [DONE]**
- Dependencies: P02.S02.T03.
- Accept: role hierarchy governs removals; last owner is protected; explicit transfer is atomic; departed users lose access while team-owned accounts survive.
- Validate: simultaneous owner operations, stale sessions, removed-member requests and Personal privacy after joining/leaving. Artifacts: lifecycle endpoints, audit and boundary tests.
- Result (2026-10-07): accepted. The last owner cannot leave. Transfer changes roles and keeps the account. A removed member is denied. Evidence: `docs/evidence/p02-s02.md`.

### P02.S03 — Explicit scope routing and action permission

**P02.S03.T01 — Enforce shared scope authorization in API/worker [DONE]**
- Dependencies: P02.S02.T04, P01.S02.T03.
- Accept: `/api/v1/scopes/:scopeId/...` and workspace-management requests resolve explicit scope/membership; repositories require scope; no silent Personal downgrade for mutations.
- Validate: forged IDs, scope/post mismatch, unknown Personal scope, removed member and job ownership cases. Artifacts: authorization context, scoped repositories and negative suite.
- Result (2026-10-07): accepted. A wrong-scope post is not found. Another person's personal scope is denied. Queued commands that name an actor use the same check. Evidence: `docs/evidence/p02-s03.md`.

**P02.S03.T02 — Implement navigation switching and cache separation [DONE]**
- Dependencies: P02.S03.T01, P02.S01.T04.
- Accept: switcher lists authorized Personal/workspaces, routes carry scope, query keys include it, obsolete work is canceled and multi-tab navigation is independent.
- Validate: delayed old response, Back/Forward and two-tab scope journeys; no other-scope flashes or relabeling. Artifacts: app context/navigation foundation and browser checks.
- Result (2026-10-07): routes `/scopes` and `/scopes/[scopeId]` build. The clicked two-tab check kept Personal and Beta independent, including after the other personal scope was rejected. Evidence: `docs/evidence/p02-logic-review.md`.

**P02.S03.T03 — Define role/action policies and shared caps [DONE]**
- Dependencies: P02.S03.T01.
- Accept: OWNER/ADMIN connector mutations and MEMBER refresh/AI requests use distinct policies. Command admission reserves installation, scope, and requester request allowance atomically; zero/unset limits deny all roles. Members cannot import or write metrics. Specify account cooldown, provider/retry/billing and AI token/concurrency/cost gates for implementation before real dispatch in P04/P07. No Phase 2 command acknowledgement may claim an unavailable collector ran or was queued.
- Validate: direct endpoint calls and simultaneous actors with zero/unset allowances. Artifacts: action policies, cap configuration and admission contract.
- Review result (2026-10-07): action-specific installation/scope/requester command limits and idempotency were corrected. The later full suite ran those PostgreSQL cases. Outbound P04/P07 controls remain unimplemented. Evidence: `docs/evidence/p02-logic-review.md`.

**P02.S03.T04 — Deliver workspace member/settings journey [DONE]**
- Dependencies: P02.S03.T02, P02.S03.T03.
- Accept: create/invite/join/list/leave/transfer flows reflect actual per-scope roles; restricted controls and server denials agree.
- Validate: two-user/two-workspace browser journey including last owner and a Personal known-record denial. Artifacts: workspace settings UI and owner QA evidence.
- Result (2026-10-07): the clicked two-user journey created two workspaces, accepted member and admin invites, compared their controls, removed and reinvited, transferred ownership, and protected the last owner. Evidence: `docs/evidence/p02-logic-review.md`.

## P03 — Account ownership, OAuth and collector contracts

Status: accepted under decision 0017 on 2026-12-21 (local PostgreSQL and fixture collectors; 109/109 automated tests after review fixes). All twelve tasks are DONE locally. Open owner checks: browser review of `/scopes/[scopeId]/accounts` (mode, credential health, member vs admin actions); once, after pulling, run `pnpm --filter @ca/worker credentials:reencrypt` with the owner's own environment (or reconnect X) so a previously saved X login is moved to the bound envelope. Open external gates: live X token exchange and the live identity-evidence adapter used by the stub upgrade (P00.S02.T02); no HTTP route exposes the upgrade or review decision until that adapter exists. Previous status: partial implementation with corrected OAuth/refresh behavior and outstanding security/upgrade acceptance. Goal: secure reusable collection seams, not a publishing integration. Relevant requirements: FR-008–015/017/019–021/022A, NFR-001/003/006/009.

### P03.S01 — Account model and authorization transaction

**P03.S01.T01 — Implement verified profile claims and manual stubs [DONE]**
- Dependencies: P02.S03.T01, P00.S03.T01.
- Accept: verified identity tuple uniquely maps to an immutable owning ScopeAccount; manual stubs have local UUID/null identity; multiple provider accounts per scope work.
- Validate: concurrent cross-scope claims, handle rename, page/profile namespaces and manual handle squatting. Artifacts: account domain/repository and transactional ownership tests.
- Result (2026-10-07): manual stubs keep a null profile, the same handle can be entered twice, and one verified tuple has one owner across concurrent scopes. Disconnect keeps that owner. Evidence: `docs/evidence/p03-s01.md`.

**P03.S01.T02 — Implement OAuth initiation and one-use state [DONE]**
- Dependencies: P03.S01.T01, P02.S03.T03.
- Accept: authorized initiation freezes user/scope/provider/reconnect target, expiry, nonce and PKCE material; safe return destinations only.
- Validate: member initiation denial, altered state, scope change, expired/reused state and malicious return URL. Artifacts: OAuth transaction endpoints/storage and unit/integration checks.
- Result (2026-10-07): start stores a hashed state, hashed nonce, encrypted PKCE verifier, actor, session, scope, and return path. Members and external return URLs are denied. Evidence: `docs/evidence/p03-s01.md`.

**P03.S01.T03 — Implement callback reauthorization and identity binding [DONE]**
- Dependencies: P03.S01.T02.
- Accept: callback binds initiating user, consumes transaction, rechecks scope role and verified external identity before claiming/storing; revoked access or mismatch is denied.
- Validate: actor/session swap, removed admin, simultaneous callbacks and reconnect to another profile. Artifacts: callback orchestration and provider-neutral contract tests.
- Result (2026-10-07): the orchestration consumes one attempt, rechecks the actor and role, and refuses a different profile on a frozen account. The HTTP callback returns CAPABILITY_UNAVAILABLE because no provider exchange is registered. Evidence: `docs/evidence/p03-s01.md`.

**P03.S01.T04 — Implement reviewed stub-to-official upgrade [DONE]**
- Dependencies: P03.S01.T03.
- Accept: transaction verifies profile claim/post authorship and preserves manual lineage; same-scope duplicates require explicit review; foreign ownership returns generic conflict.
- Validate: invalid declared author, competing verified claim, same-scope duplicate, rollback and accepted matching-post import. Artifacts: upgrade/reconciliation workflow and auditable identity evidence.
- Result (2026-10-07): a failed upgrade leaves the stub unverified. A matching post keeps its manual source. A same-scope duplicate is not merged. Evidence: `docs/evidence/p03-s01.md`.
- Result (2026-12-21): the upgrade no longer trusts caller-declared ids. The server opens the stub's own saved provider login and asks a provider-neutral `IdentityEvidenceCollector` for the authenticated profile and the author of each declared post. A wrong author or an unreturned post is rejected and recorded as evidence. A foreign owner gets the generic conflict. A same-scope owner opens a PENDING review; an owner/admin approves (copies verified posts with their self-reported observations and lineage) or rejects. Accepted on a fixture collector in PostgreSQL; a live X evidence adapter is still behind P00.S02.T02. Review fixes (same day): approval merges into an existing same-key manual post, or returns CONFLICT if that post has another provider id. Either decision retires the stub's provider login. Production refuses fixture evidence by object identity. Evidence: `docs/evidence/p03-s01.md`.

### P03.S02 — Credential refresh and connector lifecycle

**P03.S02.T01 — Implement encrypted credential bindings [DONE]**
- Dependencies: P03.S01.T03, P01.S01.T02.
- Accept: versioned bindings encrypt secrets, require production key, restrict decryption to trusted collectors and store granting actor independently of scope ownership.
- Validate: wrong/tampered key, secret redaction, version read and user deletion without team-credential cascade. Artifacts: credential vault/binding module and crypto tests.
- Result (2026-10-08): secrets are ciphertext. A wrong or tampered key fails closed. Deleting the granting user keeps the credential. Evidence: `docs/evidence/p03-s02.md`.
- Result (2026-12-21): credentials use envelope v2: a key id header and AES-256-GCM with associated data binding scope, account, credential id, provider, credential version and field. A keyring (`CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS`) lets old keys decrypt while the active key encrypts. `pnpm --filter @ca/worker credentials:reencrypt` re-encrypts and reports `remaining`. Legacy unbound rows (migration `20261221110000_credential_envelope`) are readable only by that command. Seal/open are not exported from `@ca/identity`. Production still requires the key, and the key must differ from the session secret. Evidence: `docs/evidence/p03-s02.md`.

**P03.S02.T02 — Implement concurrency-safe token refresh [DONE]**
- Dependencies: P03.S02.T01, P01.S02.T03.
- Accept: lease-owner/epoch, credential-version and account-generation checks prevent stale overwrite; uncertain refresh outcomes use documented provider recovery or reconnection instead of blindly replaying a possibly rotated one-use token.
- Validate: two workers, reconnect during refresh, expired lease holder, timeout after token rotation, captured-response persistence retry and provider rejection. Artifacts: refresh domain, race tests and status mapping.
- Result (2026-10-08): one lease holder wins. An expired holder cannot overwrite. Uncertain and rejected refreshes keep the previous token and require reauthorization. A captured token can be persisted once without another provider call. Evidence: `docs/evidence/p03-s02.md`.

**P03.S02.T03 — Implement reconnect, disconnect and generation fences [DONE]**
- Dependencies: P03.S02.T02, P02.S02.T04.
- Accept: admin-only lifecycle increments relevant generations, stops new work and prevents late responses resurrecting disconnected/deleted bindings; historical data follows retention policy.
- Validate: in-flight request followed by disconnect/delete/reconnect, old callback and departed admin. Artifacts: lifecycle domain/API and fence integration suite.
- Result (2026-10-08): disconnect revokes credentials, supersedes bindings, and keeps posts. A late refresh cannot revive the connection. A removed admin cannot store a credential. Evidence: `docs/evidence/p03-s02.md`.

**P03.S02.T04 — Expose safe account health and capability responses [DONE]**
- Dependencies: P03.S02.T03.
- Accept: members receive profile/collection/permission health without secrets; Personal and workspace controls expose correct allowed actions and manual/automatic status.
- Validate: serialization/role tests and no credentials in response/log snapshots. Artifacts: account DTOs/endpoints and minimal management views.
- Result (2026-10-08): account health lists mode, connection, and credential state without ciphertext or tokens. Members do not receive connector actions. The accounts page is at `/scopes/[scopeId]/accounts`. Evidence: `docs/evidence/p03-s02.md`.

### P03.S03 — Provider-neutral ingestion contracts

**P03.S03.T01 — Define collector registry and capability versions [DONE]**
- Dependencies: P03.S02.T02, P00.S01.T02.
- Accept: separate authorization, discovery, post/account metrics and optional reply methods; declare source semantics, permissions, batching/limits and policy versions.
- Validate: fixture collectors lacking impressions or discovery never appear fully capable; no publishing dependency. Artifacts: provider interfaces/registry and capability fixtures.
- Result (2026-10-08): fixture collectors without impressions or discovery are not fully capable. The registry has no publishing method. Evidence: `docs/evidence/p03-s03.md`.

**P03.S03.T02 — Implement normalized observations and provenance [DONE]**
- Dependencies: P03.S03.T01, P01.S01.T03.
- Accept: typed nullable counters/extras/availability retain metric semantics, actual observation time, run/source/binding generation and precision; reject invalid attribution.
- Validate: missing vs zero, approximate counts, partial responses, correction and timestamp cases. Artifacts: ingestion mappers/contracts and validation suite.
- Result (2026-10-08): exact zero stays zero, missing stays null, and `1.2K` stays a display. A correction appends a snapshot and leaves the original counter. A manual writer cannot claim official provenance. Evidence: `docs/evidence/p03-s03.md`.

**P03.S03.T03 — Implement idempotent persistence and discovery checkpoints [DONE]**
- Dependencies: P03.S03.T02, P01.S02.T03.
- Accept: canonical posts/observations and checkpoints commit consistently; retry cannot duplicate effective observations or skip uncommitted discovery pages.
- Validate: fail between page fetch/write/checkpoint, replay batches, duplicate source keys and out-of-order provider results. Artifacts: ingestion transactions and PostgreSQL replay tests.
- Result (2026-10-08): a failure before the checkpoint rolls the page back. A repeated observation key does not create a second snapshot. A cursor that skips ahead is rejected. Evidence: `docs/evidence/p03-s03.md`.
- Result (2026-12-21): PostgreSQL replay tests exposed and fixed four defects:
  - Provider observation keys were stored raw in a globally unique column, so an equal key from another account or scope was silently dropped. They are now hashed with scope and account.
  - A reused key with different content was silently ignored; it now fails the page with CONFLICT.
  - An older result arriving later did not move `discovered_at` back. It now keeps the earliest time, and a provider publication time replaces a self-reported one without a missing time ever erasing it.
  - A pre-cutoff result raised a raw trigger error that wedged the page. It is now skipped and counted in `result_counts`.
  A cursor that loops back to a committed page returns CONFLICT. Review fixes (same day):
  - Migration `20261221120000_official_observation_keys` rewrites raw official keys to the hashed form.
  - Results for DELETED/MERGED posts are counted as `skippedInactive` and get no snapshot.
  - A provider publication time never moves past a stored observation.
  - `resetDiscoveryCheckpoint` starts a new pass in the same generation; scheduling it is left to P04.
  Evidence: `docs/evidence/p03-s03.md`.

**P03.S03.T04 — Classify provider failures and bounded retries [DONE]**
- Dependencies: P03.S03.T03, P03.S02.T03.
- Accept: distinguish throttle/transient/permission/deletion/unsupported responses; obey retry-after, timeouts and lifecycle fences; failed collection never stores zeros.
- Validate: contract fixtures for 429/5xx/permission denial/partial data and restart recovery. Artifacts: collector error policy and sanitized run-status evidence.
- Result (2026-10-08): 429 keeps retry-after and writes no snapshot. 404 marks the post deleted. 403 requires reauthorization. A disconnected account rejects a late failure. Evidence: `docs/evidence/p03-s03.md`.

## P04 — X collection, snapshots, budgets and first growth chart

Status (2026-12-21): accepted under decision 0017 for the local/manual-pilot scope. S01 (admission, refresh, reconciliation), S02.T02, S03 (scheduler, durable collection, run health) and S04.T01–T03 are DONE. Commits: 8794038 (S01), 182a252 (S03), 265c1b2 (S04.T02). Live X activation (S02.T01), real discovery (S02.T03) and repeated real collection (S04.T04) stay BLOCKED on P00.S02.T02. Production wiring resolves only the refusing live X collector. Open owner checks:
- the import screen and the accounts and posts pages in a browser;
- the X credential and an evidenced allowance for P00.S02.T02;
- recording an operator provider allowance (none exists, so automation plans nothing);
- whether imports and manual entries should be allowed into accounts that also have an official binding (they are allowed today and stay labelled SELF_REPORTED).

Previously: partial fixture/manual implementation; complete metering, scheduling and import acceptance remains open. Live X activation, real discovery, and repeated real collection stay blocked on P00.S02.T02. Goal: deliver real X time-series when permitted and a permanent honest manual route. Relevant requirements: FR-016–026/035–037, NFR-003/005. Manual tasks deliberately do not depend on the real-X gate.

### P04.S01 — Cost admission and manual refresh

**P04.S01.T01 — Implement atomic shared reservations and usage ledger [DONE]**
- Dependencies: P02.S03.T03, P01.S02.T03, P03.S03.T01.
- Accept: before every outbound attempt, including retries, reserve installation, scope, and requester allowance and enforce account cooldown/concurrency plus provider allowance in that same admission; zero/unset paid allowance blocks paid calls; uncertain dispatch stays reserved until reconciliation; report external vs estimated usage separately.
- Validate: concurrent requests, nested caps, rollback and provider price/capability changes with real PostgreSQL fixtures. Artifacts: budget domain/ledger and admission race tests.
- Result (2026-10-08): one request identity reserves once. Paid calls are blocked while paid collection is off. Uncertain usage stays reserved, then confirms once. Evidence: `docs/evidence/p04-s01.md`.
- Result (2026-12-21): `admitProviderAttempt` now enforces, in one transaction, every check before an outbound attempt, retries included: installation, scope and requester provider-unit caps; account retry-after, one-in-flight and per-purpose cooldown; and a fundable, unexpired provider allowance. Zero or unset allowance admits nothing, and paid allowance needs paid collection switched on. Price, capability and generation changes are conflicts. `markReservationDispatched` re-checks them all before the call. The ledger keeps estimated and provider-reported usage apart. Tests on real PostgreSQL cover concurrent admissions (12 against a cap of 5 gives 5; 6 on one account gives 1), nested caps, rollback, and price and capability changes. Evidence: `docs/evidence/p04-s01.md`.

**P04.S01.T02 — Admit/coalesce user refresh requests [DONE]**
- Dependencies: P04.S01.T01, P03.S03.T04, P01.S02.T01.
- Accept: Personal owners and workspace members may request refresh under shared limits; identical in-flight work coalesces, unauthorized connector changes remain denied.
- Validate: two members/tabs, stale membership, replay operation and zero allowance without external calls. Artifacts: refresh endpoints/job acknowledgments and admission integration checks.
- Result (2026-10-08): a second request for the same identity coalesces. The admission result says it was not dispatched. Zero allowance creates no reservation. Evidence: `docs/evidence/p04-s01.md`.
- Result (2026-12-21): `POST /scopes/:scopeId/accounts/:accountId/refresh` admits a member or Personal-owner refresh under shared limits. It queues one job, and identical in-flight work coalesces. A dead queue job frees the slot, and a replay returns the same operation. Unavailable collectors, holds, zero limits and exhausted or expired allowances are refused before anything is counted or queued. Production can only resolve the refusing live X collector, so the route returns CAPABILITY_UNAVAILABLE until the real X gate passes. Tests cover two members and two tabs, stale membership, replay and zero allowance, with no outbound call. Evidence: `docs/evidence/p04-s01.md`.

**P04.S01.T03 — Reconcile retry, credit expiry and uncertain requests [DONE]**
- Dependencies: P04.S01.T02.
- Accept: usage reconciliation handles known success/failure and uncertain remote outcomes conservatively; retries receive admission; expiry/exhaustion stops automation without auto-recharge or collector substitution.
- Validate: timeout after dispatch, retry-after, expired allowance and multiple worker races; no double release of reservations. Artifacts: reconciliation/recovery policy and budget evidence.
- Result (2026-10-08): confirming a reservation twice is rejected. A released or confirmed reservation cannot be released again. Evidence: `docs/evidence/p04-s01.md`.
- Result (2026-12-21, admission layer): these are covered: a timeout after dispatch stays UNCERTAIN; a retry needs new admission and cannot resume a sent attempt; a 429 releases with provider evidence and its hold blocks retries; an expired allowance admits and dispatches nothing; concurrent settlements and recovery sweeps change each row once. Worker wiring is completed and verified in P04.S03. Evidence: `docs/evidence/p04-s01.md`.
- Result (2026-12-21, worker): the durable handlers admit every attempt, retries included, through `admitProviderAttempt`. Behaviour:
  - a timeout or 5xx after dispatch stays UNCERTAIN;
  - a 429 releases the reservation with provider evidence and holds the account;
  - a dead delivery's sent attempt becomes UNCERTAIN only after its lease lapses;
  - an expired or exhausted allowance stops scheduled and requested collection, with no other collector and no recharge.
  Evidence: `docs/evidence/p04-s03.md`.

### P04.S02 — Official X activation and discovery

**P04.S02.T01 — Activate authorized zero-cash X binding [BLOCKED]**
- Dependencies: P00.S02.T02, P03.S03.T04, P02.S03.T03, P04.S01.T03.
- Accept: reviewed X adapter connects verified identity with minimal read permissions, confirms allowable metrics/allowance and keeps auto-recharge off; no unapproved cash calls.
- Validate: owner-authorized real connection and sanitized permission/billing evidence; verify adapter differs from publishing-first Postiz behavior. Artifacts: X binding/adapter and updated access evidence.
- Result (2026-10-08): the read adapter has no publishing method and refuses a live call. Auto-recharge stays off. Real authorization remains blocked. Evidence: `docs/evidence/x-timeseries.md`.
- Blocker (2026-12-21): still BLOCKED on P00.S02.T02, which needs a real authorized X credential and evidenced allowance. Local prerequisites are ready:
  - P04.S01.T03 admission and reconciliation;
  - provider allowances recorded by the operator (no purchase, no recharge);
  - the collector registry, where `LIVE_X_COLLECTOR` is the only production entry and is `available: false`.
  Activation needs a reviewed live runtime with credential access through the server-created context, and an operator-recorded allowance. Evidence: `docs/evidence/x-timeseries.md`.
- Result (2026-12-22): still BLOCKED, no X request was sent. The live runtime exists, is off by default, and reads only the login's own profile and newest posts. The blocker text above on `LIVE_X_COLLECTOR` describes the state while the switch is off. Gate and owner steps: decision 0023 and the operator X runbook in `docs/SECURITY_AND_OPERATIONS.md`. Evidence: `docs/evidence/x-timeseries.md`.

**P04.S02.T02 — Implement bounded eligible-post discovery [DONE]**
- Dependencies: P03.S03.T03.
- Accept: X discovery handles pagination, published/cutoff times, authored-post types, delayed discovery and checkpoint restart without pre-cutoff backfill or missing-page advancement.
- Validate: deterministic pagination/cutoff/replay fixtures; real discovery check runs only after P04.S02.T01. Artifacts: X discovery mapper/service and contract tests.
- Result (2026-10-08): posts before the cutoff, replies, and unknown times are excluded. An incomplete page does not advance the cursor. Evidence: `docs/evidence/p04-s02.md`.

**P04.S02.T03 — Validate real discovery and identity upgrade [BLOCKED]**
- Dependencies: P04.S02.T01, P04.S02.T02, P03.S01.T04.
- Accept: real own posts persist with verified account authorship; any prior manual stub upgrades only through reviewed identity reconciliation and preserves manual observations.
- Validate: real eligible post sample, retry/reconnect and source-lineage inspection. Artifacts: real-X discovery/upgrade evidence and capability corrections.
- Result (2026-10-08): blocked with P00.S02.T02. No live posts were requested. Evidence: `docs/evidence/x-timeseries.md`.
- Blocker (2026-12-21): still BLOCKED on P04.S02.T01 / P00.S02.T02. The scheduler, the one-page-per-job discovery handler, pass restarts and the reviewed stub upgrade (P03.S01.T04) are ready and fixture-tested. Evidence: `docs/evidence/p04-s03.md`.
- Result (2026-12-22): still BLOCKED, no X request was sent. The login check, the same-scope review and reconnecting a verified account have routes and screens, tested on fixtures. Gate and owner steps: decision 0023 and the operator X runbook in `docs/SECURITY_AND_OPERATIONS.md`. Evidence: `docs/evidence/x-timeseries.md`.

### P04.S03 — Durable collection and observation lifecycle

**P04.S03.T01 — Implement bounded age-aware polling schedule [DONE]**
- Dependencies: P03.S03.T04, P01.S02.T01, P04.S01.T03.
- Accept: configured every-few-hours cadence prioritizes eligible post ages, bounds old-post work and avoids overlapping collection; restart retains next work and cutoff.
- Validate: clock-controlled jobs, two schedulers, missed run, old posts and disabled source using fixtures. Artifacts: scheduler policy and queue integration tests.
- Result (2026-10-08): younger posts are chosen first. In-flight posts and posts older than the age bound are skipped. A second scheduler does not start during the cadence. Evidence: `docs/evidence/p04-s03.md`.
- Result (2026-12-21): the worker now starts a database-backed scheduler.
  - Posts are polled hourly to 1 day old, every 4 h to 7 days, daily to 30 days, then weekly up to 90 days; older posts are never polled. Discovery and followers run on their own cadences.
  - Work is bounded per tick, with one purpose per account per tick and no overlap with in-flight work.
  - A second scheduler does nothing, a restart resumes, and a missed run is planned once.
  - Disabled sources, unavailable collectors, paused budgets and holds plan nothing.
  - The scheduler starts each new discovery pass and restarts a stuck one.
  Tests are clock-controlled, with two schedulers and a real worker crash and restart. Evidence: `docs/evidence/p04-s03.md`.

**P04.S03.T02 — Persist post/account snapshots and run health [DONE]**
- Dependencies: P04.S03.T01, P03.S03.T03.
- Accept: observations append with real time; partial/failure/correction states remain truthful; follower snapshots are separate, freshness distinguishes attempts from success, and private-field age limits do not stop otherwise available public counters.
- Validate: repeated runs, field-specific age boundary, timeout/partial responses, clock ordering and worker crash tests; live observations remain gated. Artifacts: snapshot collection domain and run/status APIs.
- Result (2026-10-08): stored observations stay in observed-time order. A failed run between them adds no zero. Live X snapshots were not collected. Evidence: `docs/evidence/p04-s03.md`.
- Result (2026-12-21): durable handlers persist post and follower snapshots separately, at the provider's observation time.
  - Partial, failed, empty and unstorable responses are recorded truthfully, never as zero.
  - Private fields older than 30 days are recorded as `WINDOW_EXPIRED` while public counters continue.
  - Captured responses are never re-fetched.
  - `GET /scopes/:scopeId/collection-status` reports last attempt separately from last success, along with holds, next runs, in-flight work and usage.
  Fixture collectors are injected through the registry; production can only resolve the refusing live X collector. Evidence: `docs/evidence/p04-s03.md`.

### P04.S04 — Permanent manual ingestion and minimal chart

**P04.S04.T01 — Implement scoped manual posts and observation form [DONE]**
- Dependencies: P03.S01.T01, P03.S03.T02, P02.S03.T03.
- Accept: Personal owners/workspace owners/admins create local account/post records and dated manual observations with exact/missing/approximate states; corrections append audited same-subject revisions. Members cannot edit values and writes never establish verified global identity.
- Validate: member denial, foreign account/scope, invalid time/count, cutoff and handle-squatting cases. Artifacts: manual domain/endpoints and basic entry UI.
- Result (2026-10-08): members cannot create posts. A manual post does not create a verified profile. The accounts page can add a manual post. Evidence: `docs/evidence/p04-s04.md`.
- Status check (2026-12-21): DONE stands on the 2026-10-08 evidence, and the P04 suite reran green. The manual-entry form was not browser-checked; that is an owner check. `docs/progress.md` now lists this task on its own row.

**P04.S04.T02 — Implement import preview and idempotent commit [DONE]**
- Dependencies: P04.S04.T01, P03.S03.T03.
- Accept: bounded versioned imports preview errors/source identity and commit valid approved rows atomically or with explicitly reviewed partial semantics; re-import preserves uniqueness and source lineage.
- Validate: mixed valid/invalid rows, duplicates, missing/approximate values, import replay and cross-scope IDs. Artifacts: import parser/preview/commit flow and fixtures.
- Result (2026-10-08): preview separates valid and invalid rows. Replaying the accepted row does not add a second snapshot. Evidence: `docs/evidence/p04-s04.md`.
- Result (2026-12-21): the versioned `irl-import-csv-v1` format is bounded to 256 KiB and 1,000 rows, with a fixed column set.
  - Preview (`POST /scopes/:scopeId/imports/preview`) lists additions, rows already imported, and each excluded row with its reason. Another scope's post or account reads as unknown or not found.
  - Commit (`POST /scopes/:scopeId/imports/:importId/commit`) writes exactly the previewed rows in one transaction. It needs the reviewed count and an explicit acceptance of excluded rows, and is replay-safe and audited.
  - Lineage is IMPORT / SELF_REPORTED with its own key namespace, and the ingestion time is the commit time.
  - Personal owners and workspace owners or admins only; members are refused.
  - The accounts page has a basic preview/commit panel.
  - Tests cover mixed valid and invalid rows, duplicates, missing and approximate values, replay, cross-scope ids, member denial, oversize input and impossible dates.
  The panel was not browser-checked. Evidence: `docs/evidence/p04-s04.md`.

**P04.S04.T03 — Deliver first timestamp growth and source-health screen [DONE]**
- Dependencies: P04.S04.T02, P04.S03.T02, P02.S03.T02.
- Accept: a manual or authorized automatic post shows actual dated observations, gaps, approximate indicators and last successful collection; no index-spaced false time or unavailable zeros.
- Validate: 10:00/12:30 fixture, failed middle refresh, two scopes and responsive basic chart. Artifacts: minimal post detail/chart and manual-pilot evidence.
- Result (2026-10-08): the series is 10:00 and 12:30 only. The failed run between them is not a zero. Another scope cannot read the post. Evidence: `docs/evidence/p04-s04.md`.
- Status check (2026-12-21): DONE stands for the data contract. The "responsive basic chart" part of Validate has not been browser-checked; that is an owner check. Since P05.S02.T02, the source-health line shows the last *automatic* collection, with manual entry and imports listed separately. `docs/progress.md` now lists this task on its own row.

**P04.S04.T04 — Verify repeated real X collection [BLOCKED]**
- Dependencies: P04.S02.T03, P04.S03.T02, P04.S01.T03, P04.S04.T03.
- Accept: collect at least two real dated observations under bounded allowed usage; verify worker restart and a rejected/limited request preserve history and allowance.
- Validate: real profile/post timestamps, counters/provenance, sanitized usage reconciliation and no duplicate effective observations. Artifacts: `docs/evidence/x-timeseries.md` and owner growth journey evidence.
- Result (2026-10-08): blocked. No real X observation was collected. Evidence: `docs/evidence/x-timeseries.md`.
- Blocker (2026-12-21): still BLOCKED on P04.S02.T03 / P00.S02.T02. The repeated-collection path is ready and was tested only with fixtures: durable handlers, a worker crash and restart, rejected or limited requests that preserve history and allowance, and usage reconciliation. Evidence: `docs/evidence/p04-s03.md`.
- Result (2026-12-22): still BLOCKED, no X request was sent. Two dated readings of the same posts, a token renewal between them, a limited request and a killed call were exercised on fixtures through the live path. Gate and owner steps: decision 0023 and the operator X runbook in `docs/SECURITY_AND_OPERATIONS.md`. Evidence: `docs/evidence/x-timeseries.md`.

P04 manual-pilot acceptance can be handed off through S04 while official S01/S02 real checks remain blocked. Full P04 automated X close requires those real checks; describe the two states separately.

## P05 — Deterministic analytics and historical comparison

Status (2026-12-21): accepted under decision 0017 for local PostgreSQL fixtures. All nine tasks are DONE. Commits: d18ddc7 (S01.T03 cohorts), 973e0da (S02.T02 overview and followers), 2620dbe (S03 endpoints, indexes, reference dataset).
- Query plans were measured on a seeded fixture and an index migration was added (`docs/evidence/p05.md`).
- Open owner checks:
  - review the metric-help copy and the API explanation fields (P05.S03.T03);
  - check the overview, audience and post pages in a browser.
- Live X facts stay blocked on P00.S02.T02; no live data was used.
- Known v1 limits:
  - deletion, merge and a replaced publication time are current state, so recomputing after them can differ from a saved report;
  - post kind is `unclassified` until ingestion classifies it.

Previous status: partial fixture implementation, corrected during the 2026-10-09 review. Goal: produce explainable, age-aligned facts before adding AI. Relevant requirements: FR-027–034, NFR-010/012.

### P05.S01 — Mathematical contracts

**P05.S01.T01 — Implement engagement and time-delta calculators [DONE]**
- Dependencies: P04.S04.T03.
- Accept: approved formulas distinguish metric semantics/denominators, use true elapsed times and return explicit unavailable/correction states; first observation is not measured-from-publication velocity.
- Validate: hand-calculated cases, zero denominator, null/approximate counters, unequal intervals and duplicate times. Artifacts: analytics functions and formula tests linked to METRICS.md.

**P05.S01.T02 — Implement velocity and acceleration evidence [DONE]**
- Dependencies: P05.S01.T01.
- Accept: consecutive valid intervals produce versioned rates/acceleration with interval metadata; gaps and corrections follow documented exclusions rather than smoothing into invented facts.
- Validate: 100→250 over 2.5h gives 60/hour; unequal adjacent interval and counter-correction fixtures. Artifacts: rate evidence types and deterministic fixtures.

**P05.S01.T03 — Build eligible same-age benchmark cohorts [DONE]**
- Dependencies: P05.S01.T02, P03.S03.T03.
- Accept: choose same account/post kind/metric semantics, measured exact data and comparable ages; pin observation asOf and ingestion knowledgeCutoffAt so replay excludes later-learned backdated imports; use METRICS defaults without interpolation v1.
- Validate: older lifetime count, future data, later backdated imports, original-report replay, incompatible source, insufficient coverage and small cohorts. Artifacts: cohort selection/query module and eligibility evidence.
- Result (2026-12-21): database-backed same-age cohorts (`cohort-v1`) for impressions, likes, replies, reposts and X core engagements.
  - Candidates are the 100 most recent earlier posts from the same scope, account and post kind that were known by the knowledge cutoff. At most 30 references are used, and fewer than 10 returns `BASELINE_INSUFFICIENT`.
  - Each reference uses its exact observation nearest the current age, within the METRICS tolerance. There is no interpolation and no negative age. References observed after the current observation or learned after the cutoff are excluded.
  - Source segments: official observations by adapter and schema version; self-reported manual entries, imports and their corrections by schema version.
  - Counter decreases are excluded. Count statistics use exact integers, and the median is kept as an exact decimal string.
  - Saved reports now keep every reference snapshot id as evidence.
  - `loadPostCohort` returns the full reference list. Post analytics carries a per-metric cohort summary.
  - Tests use real PostgreSQL and cover: an older lifetime count, future data, a later backdated import (through the real import path), original-report replay and recomputation, an incompatible source, approximate values, no publication time, insufficient and small cohorts, the 100/30/10 bounds, a corrected import, and counts above 2^53.
  - Known v1 limit: deletion, merge and a replaced publication time are current state, so a recomputation after them can differ. Saved reports keep their facts.
  Evidence: `docs/evidence/p05.md`.

### P05.S02 — Comparative and aggregate results

**P05.S02.T01 — Implement median, relative performance and percentile [DONE]**
- Dependencies: P05.S01.T03.
- Accept: report eligible sample count, tie/zero-baseline handling, reference age and formula version; below the required minimum, return building-baseline rather than a number.
- Validate: sorted/tied cohort, zero median, min-sample boundary and held-out current post. Artifacts: comparison calculators and explainability records.

**P05.S02.T02 — Implement scoped overview and follower aggregates [DONE]**
- Dependencies: P05.S02.T01.
- Accept: aggregate bounded windows without double-counting snapshots/posts; follower change is observational and missing values are not zeros or causal conversion.
- Validate: irregular account snapshots, duplicate runs, partial metric coverage and two-scope fixtures. Artifacts: overview/audience aggregation modules and tests.
- Result (2026-12-21): `scopeOverview` and `audienceChange` (`packages/identity/src/overview.ts`) replace the likes-only total.
  - **Lifetime totals.** Covers every post metric for posts published in the window. Each post counts once, at its latest effective observation (since analytics-v3: its latest exact value per metric, decision 0026) at or before the window end that was learned by the cutoff. Sums are exact decimal strings. Missing values are counted per reason, not as zero.
  - **Weighted engagement rate.** A ratio of sums, with excluded posts counted per reason.
  - **Window change.** Needs a compatible start observation; posts without one are excluded with a reason.
  - **Follower change.** Measured from the first to the last exact observation from one source in the window. Duplicates at the same instant count once. Growth percent needs a positive start. There is no post attribution.
  - **Bounds and consistency.** The range is limited to 366 days and the overview to 5,000 posts. Responses are read with repeatable-read consistency.
  - **Replay.** Accounts created after the cutoff are left out of a replay.
  - **Account health.** `lastCollectedAt` now counts automatic collection only; a separate `lastManualEntryAt` covers manual entry and imports.
  - **Tests (real PostgreSQL).** Irregular follower snapshots, duplicate runs, partial coverage, approximate values and exact zeros, a correction chain, a corrected imported start, starts and ends learned later, a source change, a counter decrease, counts above 2^53, two scopes, a forged account, range and post bounds, and keyset pages.
  Evidence: `docs/evidence/p05.md`.

**P05.S02.T03 — Version analyses and recomputation [DONE]**
- Dependencies: P05.S02.T02.
- Accept: results retain formula, definition/source/capability generation, evidence IDs, observation asOf and knowledgeCutoffAt; recomputation cannot silently alter an existing report's original facts or knowledge boundary.
- Validate: formula upgrade, later backdated import, preserved report replay, capability change and stale-generation commit. Artifacts: analysis/evidence persistence and recomputation contract.

### P05.S03 — Analytics APIs and verification

**P05.S03.T01 — Expose bounded scoped analytics endpoints [DONE]**
- Dependencies: P05.S02.T03, P02.S03.T01.
- Accept: overview/post/audience responses expose approved facts and explanations with pagination/range constraints and explicit insufficient-data states.
- Validate: forged scope/subject, excessive range, null values and measured indexed query plans. Artifacts: scoped analytics controllers/DTOs and API integration checks.
- Result (2026-12-21): endpoints:
  - `GET /scopes/:id/posts/:postId/analytics`
  - `GET /scopes/:id/posts/:postId/cohort?metric=`
  - `GET /scopes/:id/overview`
  - `GET /scopes/:id/analytics/posts` (keyset pages of at most 100)
  - `GET /scopes/:id/audience` (keyset pages of at most 100)

  Every response carries versioned `formula` metadata (`analytics-v2`, `cohort-v1`; now `analytics-v3`, `cohort-v2`, decision 0026), the as-of and knowledge-cutoff times, and `score: null` and `projection: null`. Per metric, `dataState` is one of `NO_EXACT_OBSERVATION`, `SINGLE_OBSERVATION`, `BUILDING_BASELINE`, `BASELINE_UNAVAILABLE` or `READY`. Each unavailable value has a reason.

  Input rules:
  - The session is checked before any parameter.
  - Instants must be ISO 8601 with a zone, from 2000 onwards, and no later than one minute after the current time.
  - The range is at most 366 days.
  - Cursors are tied to their endpoint kind.

  Plans:
  - A seeded fixture of 9,125 posts, 773,743 post snapshots and 17,520 follower snapshots was measured with `auto_explain` (ANALYZE, BUFFERS) on the exact statements.
  - Before the new migration `20261221160000_analytics_indexes`, the overview timed out at over 20 s and the post list took 6.6 s, because the correction check sequentially scanned all post snapshots.
  - After it, the overview takes 18, 61 and 198 ms for 7-, 90- and 366-day windows, and the list and audience pages take 5–9 ms.
  - One small sequential scan on `posts` (9,125 rows) remains in the 7-day window-change statement.
  - This is a single-machine fixture measurement, not a capacity claim.

  Evidence: `docs/evidence/p05.md`, `docs/evidence/p05-plans/`.

**P05.S03.T02 — Compare implementation against a reference dataset [DONE]**
- Dependencies: P05.S03.T01.
- Accept: all displayed core facts match hand/reference calculations for irregular/exact/missing/corrected/cohort fixtures; no 0–100 score or reach projection appears.
- Validate: golden deterministic dataset through database→analytics→API with recorded expected values. Artifacts: analytics acceptance evidence and regression fixtures.
- Result (2026-12-21): `apps/api/test/analytics-reference.test.ts` starts the real Nest app over HTTP on PostgreSQL with a session cookie. It checks hand-calculated values for:
  - the 1/3/6-hour example (1066.6667/h and −133.3333/h²);
  - the engagement rate 168/7200;
  - a likes cohort: median 145, ×1.0345, +3.4483%, percentile 55;
  - a velocity cohort: ×2.3333, percentile 100;
  - a correction (60/h, and 42/h before it was learned);
  - missing and approximate values, an exact zero, and counts above 2^53 (1/h);
  - overview totals, the weighted rate and window-change exclusions;
  - follower change (+90 over 132 h);
  - keyset pages, including a tie at the same publication instant.
  No response contains a score, projection or forecast key with a value. The key check is a smoke test, not proof against every wording.

**P05.S03.T03 — Review metric definitions and cold-start UX contract [DONE]**
- Dependencies: P05.S03.T02.
- Accept: owner can inspect denominator, interval, cohort and availability reason; unsupported causal/conversion claims and incompatible cross-platform comparisons are absent.
- Validate: owner-facing result review and PRD scenarios E/F/G. Artifacts: reviewed METRICS/API examples and metric-help copy.
- Note (2026-12-21): the API now returns the fields the help copy refers to:
  - the engagement denominator name and value;
  - velocity and acceleration intervals with endpoint snapshot ids;
  - cohort size, candidate, examined and exclusion counts, tolerance, baseline and percentile;
  - an availability reason for every missing value;
  - `dataState`.
  Owner review of the help copy is still pending; the task state is unchanged.

## P06 — Polished analytics-first application

Status: ACCEPTED under decision 0017 on local fixtures (2026-12-22). Owner checks: look, copy, a phone and a screen reader. X login, reconnecting and live freshness wait on P00.S02.T02. Visual source is decision 0013: Fern shell structure and component-library controls, reimplemented in irl. Do not copy Fern branding, proprietary fonts, or index-spaced charts. Goal: turn verified data/permission contracts into a coherent usable product. Relevant requirements: FR-006/014/026/035–040, NFR-008.

### P06.S01 — Design foundations and navigation

**P06.S01.T01 — Establish licensed UI tokens and primitives [DONE]**
- Dependencies: P05.S03.T03, P00.S01.T01.
- Accept: coherent cards/buttons/inputs/states, light/dark tokens, accessible focus and licensed fonts/icons; reused components retain provenance and do not duplicate incompatible systems.
- Validate: primitive/theme gallery and asset/license inventory; keyboard and contrast checks. Artifacts: shared UI foundations, design reference notes and asset provenance.
- Result (2026-12-22): one token set and primitive set with measured AA contrast in both themes, a `/gallery` page (off by default), and an asset/license inventory in `docs/SOURCE_PROVENANCE.md`. Keyboard, focus and axe checks were agent-run in Chromium. Evidence: `docs/evidence/p06.md`.

**P06.S01.T02 — Build the analytics shell and scope navigation [DONE]**
- Dependencies: P06.S01.T01, P02.S03.T04.
- Accept: Overview/Posts/Audience/AI Analyst/Accounts navigation with secondary Settings, permanently visible scope, correct per-scope routes and mobile navigation.
- Validate: Personal/two-workspace, Back/Forward, refresh and two-tab journeys at narrow/tablet/desktop sizes. Artifacts: app shell/navigation and browser evidence.
- Result (2026-12-22): Personal and two-workspace journeys with refresh, Back, Forward and two tabs pass at 390, 820 and 1360px, agent-run with fixture sessions. Evidence: `docs/evidence/p06.md`.

### P06.S02 — Core analytics screens

**P06.S02.T01 — Deliver Overview and post exploration [DONE]**
- Dependencies: P06.S01.T02, P05.S03.T01.
- Accept: bounded account/range filters, recent posts, growth detail, truthful timestamp charts, comparisons/cohort explanations, metric availability and collection health.
- Validate: seeded normal/empty/stale/cold-start/approximate/correction datasets; chart tooltips show actual observation times. Artifacts: Overview/Posts screens and selected browser checks.
- Result (2026-12-22): Overview, Posts and post detail read the P05 endpoints with bounded filters, true-time charts, reasons, comparisons and collection health. Every listed dataset was checked in agent-run browser journeys on fixtures. Evidence: `docs/evidence/p06.md`.

**P06.S02.T02 — Deliver Audience, Accounts and Settings [DONE]**
- Dependencies: P06.S02.T01, P03.S02.T04, P04.S01.T02.
- Accept: follower history/capabilities, safe account health, manual ingestion, permission-aware connector settings and member refresh actions reflect API truth; no unavailable demographics invented.
- Validate: OWNER/ADMIN/MEMBER/Personal journeys, quota denials, reconnect-required and source-disabled screens. Artifacts: audience/account/settings screens and role/state evidence.
- Result (2026-12-22): owner, admin, member and Personal journeys, quota denial, reconnect-required and source-disabled states pass, agent-run on fixtures. Reconnecting a verified profile waits on P00.S02.T02 and the page says so. Evidence: `docs/evidence/p06.md`.

### P06.S03 — UX acceptance and isolation regression

**P06.S03.T01 — Verify accessibility, responsiveness and states [DONE]**
- Dependencies: P06.S02.T02.
- Accept: keyboard flows, labels/focus, touch targets, reduced motion, light/dark and narrow/tablet/desktop layouts work for real empty/loading/error states.
- Validate: browser/manual QA at documented breakpoints with screenshots only where useful; record defects and fixes. Artifacts: UI acceptance checklist and results.
- Result (2026-12-22): 25 screens at 320, 390, 820 and 1360px in light and dark pass axe, reflow, target-size, keyboard, reduced-motion, forced-colour, loading and failure checks, agent-run in Chromium. No screen reader, phone or other browser was used; those are owner checks. Evidence: `docs/evidence/p06.md`.

**P06.S03.T02 — Verify scope/cache boundaries end to end [DONE]**
- Dependencies: P06.S03.T01.
- Accept: delayed responses, cached post details, exports and tabs cannot cross/rename scopes; removed members lose access without relying on hidden buttons.
- Validate: two-user/two-workspace browser plus direct API negative suite, including known Personal record IDs. Artifacts: scope journey regression and phase acceptance evidence.
- Result (2026-12-22): every scoped API route, delayed answers, tabs, exports, a second person in one browser and a removed member were tested against known ids, agent-run on fixtures. The journeys were checked by breaking the app. Evidence: `docs/evidence/p06.md`.

## P07 — Evidence-based AI reports, Claude and OpenAI

Status: P07.S01, P07.S02 and P07.S03.T01 are done under decision 0018. P07.S03.T02 waits on the owner's marks for the live reports, and T03 on one report from the owner's own numbers. Live calls are off by default ([decision 0019](decisions/0019-live-ai-dispatch-gate.md)). See [p07](evidence/p07.md). Goal: explain deterministic analytics through two implemented adapters, one active deployment provider. Relevant requirements: FR-041–046, NFR-001/005/006/010. Disabled AI remains a supported state.

### P07.S01 — Permitted evidence and provider adapters

**P07.S01.T01 — Establish per-source AI input policy and evidence bundle [DONE]**
- Dependencies: P05.S03.T03, P00.S01.T02.
- Accept: bounded immutable scope-local facts reference exact analyses/snapshots and policy versions; explicitly gate provider-derived facts/text/replies whose external processing is not verified permitted.
- Validate: permitted manual examples, blocked unresolved API-source policy and cross-scope/source-lineage cases; transformed data never automatically counts as exempt. Artifacts: evidence builder/policy module and reviewed AI_SPEC.
- Result (2026-10-09): manual facts are allowed. Official and derived API facts stay pending. A fact from another scope is rejected. Evidence: `docs/evidence/p07.md`.
- Result (2026-12-22): bundles for posts and account periods are frozen, bounded and fingerprinted. They cite the exact analysis and snapshots. Any official record, call or identity check on the account blocks the whole report. Evidence: `docs/evidence/p07.md`.

**P07.S01.T02 — Implement OpenAI report adapter [DONE]**
- Dependencies: P07.S01.T01, P04.S01.T03.
- Accept: pinned official interface/model supports shared schema, bounded input/output/deadlines and normalized refusal/error/usage; secret stays operator-side and requests obey permission/admission.
- Validate: adapter contract fixtures including malformed/refused/truncated output; live calls only if OpenAI is selected and authorized. The unused adapter needs no second deployment key. Artifacts: OpenAI adapter and conformance evidence.
- Result (2026-10-09): the Responses request uses `store: false` and a shared JSON schema. The key is not part of the stored body. No OpenAI call was sent.
- Result (2026-12-22): rechecked against current official documentation; instructions and data are now separate fields, and incomplete, refused and failed answers are told apart. Fixtures only.

**P07.S01.T03 — Implement Claude report adapter and active selection [DONE]**
- Dependencies: P07.S01.T02.
- Accept: Claude implements the same contract; operator selects exactly one active provider/model/key; no automatic cross-provider fallback or member-level credential setting.
- Validate: shared adapter conformance suite and missing/multiple/invalid configuration; real end-to-end calls use only the selected authorized provider at final acceptance. Artifacts: Claude adapter, configuration and provider evidence.
- Result (2026-10-09): Claude uses the Messages API `output_config.format`. Disabled and invalid provider settings do not select an adapter. No Claude call was sent.
- Result (2026-12-22): rechecked against current official documentation; API version `2026-10-21`, only `end_turn` is success, no array bounds in the schema, and room for thinking in the output limit. Fixtures only.

### P07.S02 — Report generation and metered execution

**P07.S02.T01 — Implement versioned prompts and strict report output [DONE]**
- Dependencies: P07.S01.T03.
- Accept: post and account-period reports explain approved facts, cite only allowed evidence IDs and separate measured facts from hypotheses; server owns numeric displays/URLs/metadata.
- Validate: cold-start facts, injected source instructions, invented reference IDs, unsupported causal claims and schema refusal/truncation. Artifacts: prompt/schema versions, render contract and evaluation fixtures.
- Result (2026-10-09): invented evidence IDs, new numbers, causal wording, refusal, and truncation fail validation. Prompt text is separated from the evidence JSON. Account-period reports are not generated yet.
- Result (2026-12-22): post and account-period reports share one versioned prompt and output contract. The model writes no title, number or link; causes, unsupported directions and invented ids are refused. Evidence: `docs/evidence/p07.md`.

**P07.S02.T02 — Implement atomic report admission and durable lifecycle [DONE]**
- Dependencies: P07.S02.T01, P04.S01.T03, P03.S02.T03.
- Accept: members can request generation under installation/scope/requester caps; evidence is reauthorized, attempts reserved, usage reconciled and generation fences checked before saving.
- Validate: concurrency, membership loss, account disconnect/delete, uncertain billing outcome, retry and zero allowance. Artifacts: report orchestration/jobs and transaction/permission tests.
- Result (2026-10-09): a manual post report reserves one AI allowance and confirms it. A timeout keeps that reservation uncertain after the transaction commits. Disabled AI reserves nothing. A concurrent race was not added.
- Result (2026-12-22): one transaction admits requests, tokens, calls in flight and money for installation, scope and requester. The worker runs durable report jobs, marks a call before sending it, and rechecks access and generation before and after. Races, membership loss, disconnect, deletion, uncertain outcomes, retries and zero limits are tested on PostgreSQL. Live calls stay off (decision 0019). Evidence: `docs/evidence/p07.md`.

**P07.S02.T03 — Implement safe report caching and freshness [DONE]**
- Dependencies: P07.S02.T02.
- Accept: cache key includes scope/subject/range/evidence, observation asOf, knowledgeCutoffAt and analytics/source/policy/provider/model/prompt versions; current authorization always applies; generation time differs from evidence observation time.
- Validate: same prompt across two scopes, changed metric/source generation, revoked membership and failed-refresh stale evidence. Artifacts: report repository/cache and freshness contract tests.
- Result (2026-10-09): repeating the same post returns the stored report. The cache key changes with scope and provider. The other scope's list stays empty.
- Result (2026-12-22): the key covers every named field. New data, a correction, a new generation, official data or removal ends reuse. Writing time and observation time are separate, and a failed collection is shown. Evidence: `docs/evidence/p07.md`.

### P07.S03 — Analyst UX and report acceptance

**P07.S03.T01 — Deliver AI Analyst and contextual report actions [DONE]**
- Dependencies: P07.S02.T03, P06.S03.T02.
- Accept: user requests/view reports, sees scope, evidence/freshness/status and disabled/policy/budget reasons; Personal reports private and workspace reports shared with authorized members.
- Validate: member generation, scope switch during queueing, failure/retry and no-key installation. Artifacts: Analyst/report components and browser journey.
- Result (2026-10-09): the analyst page explains that AI is off and lists stored reports for the scope in the URL. A post page links to that scope's analyst. The owner has not clicked the journey yet.
- Result (2026-12-22): request, queued, being written, failed and retry states, a report page that links every statement to its facts, and a reason whenever reports are off. Member, scope-switch, failure and no-provider journeys pass, agent-run on fixtures. The owner's look at the design is listed in the evidence. Evidence: `docs/evidence/p07.md`.

**P07.S03.T02 — Evaluate report factuality and injection resistance [READY_FOR_OWNER_QA]**
- Dependencies: P07.S03.T01.
- Accept: reports preserve approved measured facts, disclose baseline limitations and make no invented sentiment/causal/mathematical claims; untrusted text cannot obtain tools/secrets/scope changes.
- Validate: deterministic adversarial dataset through both adapters' fixtures and selected authorized live generations; human rubric with concrete failure examples. Artifacts: AI evaluation set/results and fixes.
- Result (2026-10-09): fixture checks reject invented numbers, causal claims, unknown evidence, refusal, and truncation. No live generation was judged.
- Result (2026-12-22): the 56-case deterministic set passes through both adapters, with four recorded misses. Blocked on authorized live generations and the human rubric. Evidence: `docs/evidence/p07.md`.
- Result (2026-12-22, later): 48 live OpenAI generations on invented data. They exposed prompt and checker faults, now fixed; the committed code published 8 of 11 with no false statement found by an agent. The owner's rubric marks are outstanding. Evidence: `docs/evidence/p07.md`, `docs/evidence/p07-live-reports.md`.

**P07.S03.T03 — Verify provider-off and one-active-provider operations [BLOCKED]**
- Dependencies: P07.S03.T02.
- Accept: analytics works with AI disabled; chosen provider handles actual permitted owner reports; switching operator provider invalidates incompatible cache without changing ownership/history.
- Validate: no-key startup, provider switch, usage limits and policy-disabled API-data report. Artifacts: operator AI runbook and accepted report evidence.
- Result (2026-10-09): AI disabled rejects a report before a reservation. An official snapshot cannot be sent. Provider and model still come from one operator setting. No owner report was sent to a hosted model.
- Result (2026-12-22): no-key start, provider switch, limits, blocked platform data and the operator runbook are tested, including the built worker process. Blocked on one permitted live owner report. Evidence: `docs/evidence/p07.md`.
- Result (2026-12-22, later): the production worker ran live with one provider and its ceilings. One report on the owner's own hand-entered numbers is still outstanding.

## P08 — Internal X acceptance, operations and public distribution gate

Status: local work finished 2026-12-22 under decision 0018: S02 and S03.T01 are accepted on invented data. S01.T01 and S01.T02 wait for real X. Public distribution is a no-go. See [p08](evidence/p08.md). Goal: prove owner use and recoverability, then separately assess public self-host distribution. Relevant requirements: PRD success criteria, NFR-001–012. Real-X acceptance cannot be substituted by a manual pilot.

### P08.S01 — Owner journey and operational failure checks

**P08.S01.T01 — Complete the real owner X milestone [BLOCKED]**
- Dependencies: P04.S04.T04, P05.S03.T03, P06.S03.T02, P07.S03.T03.
- Accept: owner signs in, connects verified X, discovers eligible posts, observes historical growth, inspects same-age comparisons and receives a permitted AI report; workspace/privacy/cap rules pass.
- Validate: owner-driven real journey with provider/model/policy versions and observation timestamps; a policy-blocked API report remains outstanding or uses explicitly approved manual evidence without mislabeling it.
- Artifacts: `docs/evidence/internal-x-release.md`, outstanding gate list and release decision.
- Result (2026-10-09): blocked. No X request was sent. Evidence: `docs/evidence/internal-x-release.md`.
- Result (2026-12-22): still BLOCKED, no X request was sent. Everything local that the owner journey needs on the X side is built. Gate and owner steps: decision 0023 and the operator X runbook in `docs/SECURITY_AND_OPERATIONS.md`. Evidence: `docs/evidence/x-timeseries.md`.

**P08.S01.T02 — Exercise real operational failure and restart behavior [BLOCKED]**
- Dependencies: P08.S01.T01, P01.S03.T03.
- Accept: worker/database/API restart, throttle, revoked grant, unavailable AI and exhausted credit cause truthful states without loss, duplicate results, budget bypass or leaked secrets.
- Validate: controlled failures using safe fixtures where real fault injection is inappropriate; bounded load measurement and operator diagnosis. Artifacts: failure/scale evidence and documented limits.
- Result (2026-10-09): a disabled AI request reserves nothing, and a thrown provider call keeps the reservation uncertain. No live throttle was injected. Evidence: `docs/evidence/p08.md`.
- Result (2026-12-22): the local part is finished. Real API and worker processes were killed and cut off from the database; throttle, refused grant, unavailable AI and used-up credit were injected through a fixture provider; load was measured and the operator guide written. Two crash defects and one lost-answer defect were fixed. Blocked only through P08.S01.T01: no real provider has been throttled, refused or exhausted. Evidence: `docs/evidence/p08.md`.
- Result (2026-12-22): still BLOCKED, no X request was sent. Throttle, refused grant, used-up credit, lost answers and token renewal now also run through the real X adapter on fixtures. Gate and owner steps: decision 0023 and the operator X runbook in `docs/SECURITY_AND_OPERATIONS.md`. Evidence: `docs/evidence/x-timeseries.md`.

### P08.S02 — Backup, restore and privacy lifecycle

**P08.S02.T01 — Implement and rehearse complete backup/restore [DONE]**
- Dependencies: P08.S01.T02.
- Accept: recover canonical data, histories, jobs/usage and encryption-key availability into an isolated environment with correct versions; paused providers cannot incur calls during restore.
- Validate: actual backup→fresh restore→read observations→safe worker enable rehearsal; record measured recovery time and gap without invented SLOs. Artifacts: backup/restore scripts, runbook and sanitized rehearsal evidence.
- Result (2026-10-09): a migrated fixture restored with 2 posts, 1 report, and 0 credentials. Dump 305 ms, restore 722 ms. The worker was not started. Evidence: `docs/evidence/p08.md`.
- Result (2026-12-22): accepted on invented data, in decision 0018 order while P08.S01 waits for real X. Encrypted backup, restore into a new database in one transaction, observations read, a saved login opened with its key, and the built worker started without a call until the operator ended the hold. 31 MB: backup 3.5 s, restore 4.6 s. Evidence: `docs/evidence/p08.md`, decision 0020.

**P08.S02.T02 — Verify retention, export, disconnect and deletion [DONE]**
- Dependencies: P08.S02.T01, P03.S02.T03.
- Accept: documented provider-compatible lifecycle removes/retains correct personal/team records, derived reports/caches and cleanup metadata; late jobs cannot resurrect deleted data.
- Validate: departed connecting admin, Personal erasure, workspace deletion, in-flight collection/AI and backup-retention review. Artifacts: lifecycle implementation/tests and privacy/retention documentation.
- Result (2026-10-09): scope export returns posts and reports and no credential fields. Disconnect keeps history. Full scope erasure is not implemented. Evidence: `docs/evidence/p08.md`.
- Result (2026-12-22): accepted on fixtures. Whole-scope erasure for Personal and workspaces, full export, a retention sweep, departed connecting admin, work in flight, and a restored older backup are tested. Erasing one account or post, and age limits per platform, do not exist. Evidence: `docs/evidence/p08.md`, decision 0020.

### P08.S03 — Self-host documentation and distribution review

**P08.S03.T01 — Verify reproducible operator onboarding [DONE]**
- Dependencies: P08.S02.T02.
- Accept: README/setup guide explains Google hosted-domain configuration, platform app credentials/eligibility, zero-cash/manual mode, single active AI key, persistent storage, upgrades and recovery.
- Validate: clean supported installation by following the docs, with no unpublished operator assumptions or bundled credentials. Artifacts: README, self-host/upgrade/runbooks and installation evidence.
- Result (2026-10-09): README operator setup names Google, the optional X pair, one AI key, and backup/restore. A clean machine install was not repeated. No credentials were added to the docs.
- Result (2026-12-22): accepted. `docs/SELF_HOST.md` was followed in a clean copy with invented secrets through Docker Compose: install, hand entry, import, a rebuild of the same version over existing data, key change, backup, restore into a new project, disconnect. Owner check: a real Google sign-in, a domain with TLS, and the one-time upgrade of an older installation. Evidence: `docs/evidence/p08.md`.

**P08.S03.T02 — Review public distribution readiness separately [BLOCKED]**
- Dependencies: P08.S03.T01, P00.S01.T01.
- Accept: complete license/provenance/NOTICE obligations, asset rights, setup limitations, security/privacy/cost defaults and supported-provider claims; record go/no-go independently of internal owner acceptance.
- Validate: dependency/source/assets inventory, clean release package and five release checks below; unresolved policy/access/redistribution gate blocks the affected public claim.
- Artifacts: distribution review checklist/report and owner approval record. This task does not itself publish, commit or deploy.
- Result (2026-10-09): no-go. No LICENSE file, and the real X check is blocked. Evidence: `docs/evidence/p08.md`.
- Result (2026-12-22): the review is refreshed and still a no-go: `docs/DISTRIBUTION.md`, with an inventory of 283 packages in `THIRD_PARTY_NOTICES.md`. Blocked on the owner's license choice and approval, and on release check 2 (real X).

## P09 — LinkedIn personal profiles and company pages

Status: BLOCKED on real LinkedIn access, 2026-12-22. Local work runs under decision 0018, with policy in [decision 0021](decisions/0021-linkedin-contract.md). No LinkedIn API call was made. See [p09](evidence/p09.md). Goal: support both requested LinkedIn entity types only after separately verified analytics/discovery/policy access. Relevant requirements: FR-013–014/047; applicable common requirements remain mandatory.

### P09.S01 — Access, approval and policy proof

**P09.S01.T01 — Validate member/page capabilities and permitted processing [BLOCKED]**
- Dependencies: P08.S03.T01, P00.S01.T02.
- Accept: refresh current APIs/versions, personal statistics and restricted member discovery, organization statistics/discovery/page roles, app review, quotas, retention/export and external-AI policy.
- Validate: authorized real profile and page probes separately; publishing authorization is insufficient. Artifacts: LinkedIn evidence and per-entity capability/policy matrix; blocked access remains visible.
- Result (2026-12-22): the public documentation is reviewed (`docs/evidence/p09-linkedin-research.md`). Blocked on the owner's eligibility as a registered organization, LinkedIn's Community Management approval, and authorized profile and page probes. Evidence: `docs/evidence/p09.md`.

**P09.S01.T02 — Finalize supported LinkedIn collection contracts [BLOCKED]**
- Dependencies: P09.S01.T01.
- Accept: choose supported OAuth permissions/discovery strategy per entity, metric semantics and deletion/retention actions; define honest manual-only path where native discovery is unavailable.
- Validate: review profile/page identity namespaces, admin permissions, input-policy gating and source compatibility with METRICS. Artifacts: reviewed LinkedIn adapter/data-policy design and decision record.
- Result (2026-12-22): decision 0021 records the refusing contract and the manual path. Blocked on P09.S01.T01, LinkedIn's written answer on storing personal metrics, and owner decisions on `rw_organization_admin` and omitted Page metrics. Evidence: `docs/evidence/p09.md`.

### P09.S02 — Adapters and observations

**P09.S02.T01 — Implement approved profile/page authorization and discovery [BLOCKED]**
- Dependencies: P09.S01.T02, P03.S03.T04.
- Accept: separate entity bindings, verified identities/page authorization and bounded cutoff/checkpoint discovery; support multiple pages per workspace without duplicate/foreign claims.
- Validate: permission/page-role loss, token expiry, pagination and namespace collision fixtures plus gated live tests. Artifacts: LinkedIn adapters and account/discovery contract suite.
- Result (2026-12-22): the local part is identity parsing, a page-role check, page discovery mapping and a refusing live collector. Blocked on P09.S01.T02 and on app approval, a real profile and a real page for the live tests. Evidence: `docs/evidence/p09.md`.

**P09.S02.T02 — Implement LinkedIn metrics and lifecycle obligations [BLOCKED]**
- Dependencies: P09.S02.T01, P04.S01.T03.
- Accept: versioned supported observations, shared quotas and provider-specific refresh/delete/retention logic; unavailable profile/page metrics remain unavailable and AI policy remains enforced.
- Validate: missing metric, counter correction, revoked page role, retries and policy expiry fixtures; real repeated observations. Artifacts: mappers/jobs, lifecycle tests and sanitized snapshots evidence.
- Result (2026-12-22): the local part is metric and failure mapping and a one-year expiry rule; no job or deletion exists. Blocked on P09.S02.T01, permission to store, and real repeated observations. Evidence: `docs/evidence/p09.md`.

### P09.S03 — UX and live acceptance

**P09.S03.T01 — Add LinkedIn entity/capability UX [BLOCKED]**
- Dependencies: P09.S02.T02, P06.S03.T02.
- Accept: distinguish profile vs company page, automatic/manual limitations and available denominator meanings; comparisons do not treat incompatible X/LinkedIn metrics as identical.
- Validate: Personal profile and workspace page journeys, no-native-discovery fallback and policy-disabled AI. Artifacts: capability-aware screens/help and browser tests.
- Result (2026-12-22): the local part is the profile/page distinction and manual-path screens. Blocked through its dependency P09.S02.T02. Evidence: `docs/evidence/p09.md`.

**P09.S03.T02 — Accept both entity types and release claims [BLOCKED]**
- Dependencies: P09.S03.T01.
- Accept: approved real profile and page pass connect/discover/observe/chart/benchmark lifecycle and privacy checks; document supported access/approval limits rather than promising every installation identical capabilities.
- Validate: owner/provider acceptance checklist, retention/deletion evidence and AI-policy decision; unsupported entity stays blocked. Artifacts: LinkedIn release evidence and capability documentation.
- Result (2026-12-22): no local part. Blocked on P09.S03.T01, an approved real profile and page, and owner and provider acceptance. Evidence: `docs/evidence/p09.md`.

## P10 — Instagram Creator/Business analytics

Status: BLOCKED on real-account access and P09; local work under decision 0018. Goal: add official professional-account analytics with an explicitly chosen validated login route. Relevant requirements: FR-048 and shared collector/privacy/analytics requirements.

### P10.S01 — API route, account eligibility and access validation

**P10.S01.T01 — Validate professional route and real Insights access [BLOCKED]**
- State (2026-12-22): documentation comparison done; Unified Login is the candidate only. Gate: real professional account, Meta app, authorized probes, messages-permission check, owner acceptance and P09.S03.T02. Evidence: `docs/evidence/p10.md`.
- Dependencies: P09.S03.T02, P00.S01.T02.
- Accept: compare current Instagram-login/Facebook-login routes, select the suitable supported route, verify account eligibility, scopes/review/assets, metrics/version changes and quotas.
- Validate: authorized Creator/Business account probes, actual discovery/Insights and required linked assets where applicable; personal accounts are not promised. Artifacts: Instagram access evidence and route decision.

**P10.S01.T02 — Finalize semantic, retention and AI contracts [BLOCKED]**
- State (2026-12-22): semantics, retention and a closed AI gate documented (decision 0022). Gate: real response mapping and the owner's AI decision. Evidence: `docs/evidence/p10.md`.
- Dependencies: P10.S01.T01.
- Accept: define views/impressions/reach/plays and entity/account metrics individually; document observation limits, storage/deletion and permitted AI input before implementation.
- Validate: current primary policy/docs and real response mapping; unusable metrics or unresolved processing policy stay gated. Artifacts: Instagram capability/policy contract and METRICS compatibility notes.

### P10.S02 — Connection, discovery and snapshot collection

**P10.S02.T01 — Implement approved Instagram authorization/discovery [BLOCKED]**
- State (2026-12-22): local scope is the contract and invented fixtures; no login is enabled. Gate: accepted route and permissions, and a live flow. Evidence: `docs/evidence/p10.md`.
- Dependencies: P10.S01.T02, P03.S03.T04.
- Accept: verified professional account ownership, selected-route permissions and bounded eligible-media discovery/checkpoints; no unnecessary publishing scopes or business-role assumptions.
- Validate: wrong account kind, lost asset permissions, reauthorization, duplicate claims and pagination fixtures plus gated live flow. Artifacts: Instagram binding/discovery adapter and contract tests.

**P10.S02.T02 — Implement professional snapshots and degradation [BLOCKED]**
- State (2026-12-22): local scope is fixture mapping and missing or lost-access states. Gate: repeated real observations. Evidence: `docs/evidence/p10.md`.
- Dependencies: P10.S02.T01, P04.S01.T03.
- Accept: collect supported post/account metrics with source/version provenance, shared admission and truthful missing states; professional-status/permission loss stops unsupported collection safely.
- Validate: metric deprecation, missing Insights, revoked grant/status change, retries and repeated real observations. Artifacts: snapshot mappers/jobs and lifecycle evidence.

### P10.S03 — UX and provider release gate

**P10.S03.T01 — Deliver Instagram capability-aware analytics [BLOCKED]**
- State (2026-12-22): local scope is labels, help and fixture screens. Gate: P10.S02.T02 and the AI policy decision. Evidence: `docs/evidence/p10.md`.
- Dependencies: P10.S02.T02, P06.S03.T02.
- Accept: views/reach/plays and account data use correct labels/help; unsupported history/demographics remain explicit; report input follows the approved source policy.
- Validate: mixed media types, unavailable metrics, Personal/workspace and member refresh journeys. Artifacts: Instagram screen adaptations and browser checks.

**P10.S03.T02 — Accept real professional-account lifecycle [BLOCKED]**
- State (2026-12-22): no local part. Gate: full real-account lifecycle and owner acceptance. Evidence: `docs/evidence/p10.md`.
- Dependencies: P10.S03.T01.
- Accept: real eligible account passes connect/discover/repeated observations/chart/comparison and deletion/retention checks; public docs describe selected route and app-review prerequisites accurately.
- Validate: owner acceptance, scope isolation, reconnect/status degradation and explicit AI processing decision. Artifacts: Instagram release evidence and updated self-host capability guide.

## P11 — Reddit, advanced analytics/AI and social listening

Status: UNIMPLEMENTED. Goal: extend the product through independent validated capabilities; none are required to call the initial X release complete. Relevant requirements: FR-034/049–051. Each subphase has its own owner start and provider/data-policy gate.

### P11.S01 — Reddit own-account analytics

**P11.S01.T01 — Validate Reddit approval and own-data policy [NOT_STARTED]**
- Dependencies: P08.S03.T01, P00.S01.T02.
- Accept: establish approved developer access/use case, OAuth/discovery, score/upvote/view semantics, quotas, retention/deletion and AI processing permissions before promising support.
- Validate: dated primary documentation and authorized own-account probe; approval/credential absence stays blocked. Artifacts: Reddit capability/evidence/policy contract.

**P11.S01.T02 — Implement and accept supported Reddit collection [NOT_STARTED]**
- Dependencies: P11.S01.T01, P03.S03.T04, P04.S01.T03.
- Accept: approved scoped own-account collector, snapshots, capability UI and shared caps work; score/ratios/upvotes are not mislabeled or compared with incompatible metrics.
- Validate: contract fixtures, repeated real observations, removal/permission/privacy and manual fallback journey. Artifacts: Reddit adapter/tests and owner release evidence.

### P11.S02 — Validated forecasting and richer comparisons

**P11.S02.T01 — Evaluate reach/decay forecasting before shipping [NOT_STARTED]**
- Dependencies: P08.S01.T01, P05.S03.T03.
- Accept: propose versioned model, eligibility, uncertainty and calibration criteria; compare with simple baselines on time-held-out measured data; ship only if documented criteria pass.
- Validate: holdout leakage, irregular/missing observations, sample-size limits and calibration/backtesting. Artifacts: experiment/evaluation record; approved model or explicit no-go.

**P11.S02.T02 — Evaluate content cohorts and composite scores [NOT_STARTED]**
- Dependencies: P11.S02.T01.
- Accept: topic/format cohorts and any score have transparent features, sufficient samples and source-compatible definitions; no hidden arbitrary 87/100 quality label.
- Validate: stability/bias/small-cohort checks, baseline comparison and owner interpretation review. Artifacts: approved advanced-metrics contract, optional implementation and evaluation evidence.

### P11.S03 — Scoped chat and permitted reply intelligence

**P11.S03.T01 — Design and implement bounded analytics chat [NOT_STARTED]**
- Dependencies: P08.S01.T01, P07.S03.T03.
- Accept: separately reviewed chat uses authorized read-only structured tools, evidence citations and shared caps; no arbitrary SQL, cross-scope history, connector mutation or publishing capability.
- Validate: tool allowlist, injection, scope switch/membership loss and budget/retention cases. Artifacts: chat decision/design, optional implementation and adversarial acceptance.

**P11.S03.T02 — Validate reply collection and theme/sentiment reports [NOT_STARTED]**
- Dependencies: P11.S03.T01, P00.S01.T02.
- Accept: each platform separately permits reply discovery/storage/external processing; collection is bounded, minimized and source-labeled; summaries distinguish observed samples from all discussion.
- Validate: provider access/policy probes, commenter privacy, deleted content, missing-thread bias and injection fixtures. Artifacts: per-provider reply capability gates, approved collectors and report evaluation.

### P11.S04 — Separate social-listening capability

**P11.S04.T01 — Validate listening sources and dataset boundaries [NOT_STARTED]**
- Dependencies: P08.S03.T01, P00.S01.T02.
- Accept: independently approve X/Reddit/web/search sources, permitted collection/storage/AI use, cost and tenant boundaries; public discussions remain separate from owned-account snapshots.
- Validate: source approval/current terms, ownership/privacy and rate/cost review; no scraping bypass assumption. Artifacts: listening design/policy/collector decisions and gate register.

**P11.S04.T02 — Implement bounded topic exploration after approval [NOT_STARTED]**
- Dependencies: P11.S04.T01, P07.S03.T03.
- Accept: topic/keyword queries retrieve approved bounded sources and cite freshness/relevance/coverage; reports cannot mix listening observations into creator performance cohorts.
- Validate: cross-scope monitoring, uncertain matches, outdated/deleted results, cost exhaustion and source provenance. Artifacts: optional listening collectors/UI/evaluations and owner acceptance.

## 3. Five release checks

These are end-to-end acceptance checks; run the provider-specific variants for each later integration. P08.S01 covers internal X acceptance; P08.S03 evaluates public distribution separately.

1. **Identity and role boundary:** use two company users, two workspaces and distinct roles; exercise login, invitation acceptance, owner transfer, connector denial, member refresh/report admission, removal and known Personal-record denial. Verify API results as well as UI controls.
2. **Real collection durability:** connect an authorized real X identity, discover an eligible own post and collect repeated observations; restart the worker and simulate throttle/permission loss safely. Confirm preserved history, idempotency, correct freshness and bounded permitted usage. A fixture/manual run cannot pass the real-X portion.
3. **Mathematics through presentation:** run the reference dataset from persisted observations through analytics/API/charts/AI evidence. Check unequal intervals, zero/missing/approximate/corrected values, fair post ages and cold-start states. Every displayed numeric claim traces to its versioned deterministic evidence.
4. **Isolation across surfaces:** delay a request, switch scopes, use Back/Forward and two tabs; try forged scope/account/report IDs, cached results, exports and queued AI. No Personal/workspace data, tokens or stale-generation results escape their authorized scope.
5. **Self-host and recovery:** install clean Docker following public-facing instructions, configure company auth and safe allowances, collect/import data, back up/restore to a fresh isolated installation and exercise disconnect/deletion. Verify encrypted credentials are recoverable only with the intended keys and restored workers cannot dispatch calls before explicit enablement.

## 4. Completion evidence and deferred choices

At every phase close, record implemented task IDs, actual checks, owner QA, changes to requirements/defaults, known limits, external gates and the next unblocked task. Evidence must identify fixture/manual/live data and never contain secrets. No optimistic checkboxes or claimed implementation from this draft.

Hosting provider, final name/branding, exact cost ceilings, polling/horizon defaults, retention windows, initial capacity and production SLOs are configured or finalized before their relevant activation/release task. Provider approvals, native endpoint eligibility and external-AI permission are evidence gates, not defaults to assume. A new framework/database/queue, publishing feature, account-scope transfer or hosted billing product requires a separate owner decision and ADR rather than an opportunistic implementation change.
