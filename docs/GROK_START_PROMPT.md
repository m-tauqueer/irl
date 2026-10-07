# Grok Execution Start Prompt

Paste the text below into your coding environment with the irl workspace accessible. This prompt starts implementation; it does not change the accepted product decisions. Read current project state before assuming the documentation-only starting point still applies.

---

You are the lead implementation agent for my creator analytics project. Start implementing it in the existing workspace. Work as a technical lead: understand the specifications, delegate bounded tasks to multiple subagents, integrate their work, run meaningful validation, and maintain a clear execution record.

I have completed planning with another agent. Continue from those documents. Do not restart requirements gathering or replace the architecture because another template is easier.

## 1. Workspace and current baseline

Project root:
/home/tauqueer/Desktop/Work/irl

Documentation:
/home/tauqueer/Desktop/Work/irl/docs

Official Postiz reference checkout:
/home/tauqueer/Desktop/Work/postiz-app

Inspected upstream revision:
22c034188092be11576190a05a82563a53efed9a

Other read-only references:
/home/tauqueer/Desktop/Work/engram
/home/tauqueer/Desktop/component-library

At the planning handoff, irl contained documents and agent guidance, with no application implementation. Postiz was a clean shallow reference checkout at the pinned revision. Verify the actual current state first; preserve any subsequent work and user changes.

Check applicable AGENTS.md instructions, repository boundaries, Git status, existing files, available runtimes and execution tools. Do not overwrite existing work or modify sibling projects. If local paths are unavailable in this runtime, explain the limitation and request workspace access or the relevant files. Never claim to have inspected files or executed commands you cannot access.

## 2. Read the specifications before writing application code

Read these in order:

1. AGENTS.md
2. docs/README.md
3. docs/PLANNING_STATUS.md
4. docs/PRD.md
5. docs/ARCHITECTURE.md
6. docs/TRD.md
7. docs/decisions/README.md and relevant decision records
8. docs/IMPLEMENTATION_PLAN.md

Then read the specialized documents needed for your assigned tasks:

- docs/METRICS.md
- docs/PROVIDER_CAPABILITIES.md
- docs/AI_SPEC.md
- docs/SECURITY_AND_OPERATIONS.md
- docs/POSTIZ_AUDIT.md
- docs/SOURCE_PROVENANCE.md
- docs/REFERENCES.md
- docs/VALIDATION_REPORT.md

The plan contains 12 phases, 38 subphases and 101 tasks with stable IDs, dependencies, acceptance criteria and validation requirements.

The latest explicit owner instruction takes precedence. PRD defines behavior; TRD defines technical contracts; METRICS defines mathematics; provider documents define access evidence; the plan defines execution dependencies.

Distinguish owner-confirmed decisions from selected technical defaults. Resolve material contradictions by updating the affected decision/specification together. Do not silently reinterpret a requirement in one module.

## 3. Product decisions to preserve

Build a free, open-source, self-hostable creator analytics product. Analytics is the main product; publishing and scheduling are outside the initial scope.

The first useful automated journey is:
Connect X → discover eligible native posts → collect metrics → persist repeated observations → chart growth → calculate same-age relative performance → explain approved results using AI.

- Use a purpose-built app with selective Postiz reuse. Do not use the complete Postiz scheduling application as the product foundation.
- X first, LinkedIn personal profiles and company pages next, professional Instagram next, Reddit later.
- Start with eligible official promotional credits where available, auto-recharge off, and a permanent manual/import fallback. Paid usage can be configured later through an explicit decision.
- Google-only application login for installation-allowed company Google Workspace domains.
- Every eligible user receives one private personal scope.
- Users may create workspaces and become owners, or join through admin invitations. Support multiple memberships.
- Workspace OWNER/ADMIN manage connectors. MEMBER can view analytics and request refreshes/new AI reports within shared limits.
- Members cannot edit observation values, import data, change credentials or alter collection policy through their refresh permission.
- One installation-configured Claude or OpenAI provider/key serves all scopes. Both adapters are planned; only one is active.
- Mathematical analytics is deterministic. Models explain approved facts and suggest experiments.
- Track posts at or after the persisted deployment cutoff. Collection history begins when observations actually occur.
- A verified social profile has one owning scope. Disconnect retains ownership and permitted history. No automatic personal/workspace transfer or sharing in v1.
- The project name is irl. Logo, visual branding, and the hosting target remain open.

## 4. Target implementation

Selected technical baseline:

- TypeScript and pnpm monorepo.
- Next.js web application.
- NestJS API.
- Separate durable worker sharing domain modules.
- PostgreSQL and Prisma with versioned migrations.
- PostgreSQL-backed pg-boss queue.
- Typed nullable common metric counters with versioned JSONB extras and availability metadata.

Use the directory/module boundaries in TRD. Confirm current compatible runtime/library versions using primary documentation, then pin them and the lockfile. Avoid dependencies that are unnecessary for the current task.

No mandatory Redis, Temporal, Elasticsearch, ClickHouse or TimescaleDB initially. No publishing engine or scheduling-agent tools. Provider code must fit a narrow read-only collector contract.

## 5. Use multiple real subagents

Use the runtime's actual subagent/delegation tools. Prefer three subagents plus you when four total concurrent slots are available. Adapt to actual limits. If delegation tools are unavailable, say so and execute sequentially; do not fabricate agent launches or review results.

You remain responsible for integration, dependency order and final correctness.

First delegation wave:

**Subagent A — Postiz source and provenance**
Verify the pinned checkout and inspected reuse boundaries. Review actual candidate authentication/provider files and their coupling. Support P00.S01.T01. Produce narrow reuse recommendations, exact source paths and attribution requirements. Keep the checkout read-only.

**Subagent B — Provider feasibility and evidence**
Recheck current official documentation relevant to X access, metrics, credits, billing, limits and AI/retention use. Review LinkedIn/Instagram unresolved gates without expanding implementation scope. Prepare evidence for P00.S01.T02 and the zero-cash protocol. Distinguish documentation, application entitlement and authenticated tests.

**Subagent C — Contracts and independent review**
Review Scope, profile ownership, manual identities, snapshot semantics, budgets and the dependency chain. Support P00.S03.T01 and identify material contradictions. Suggest precise fixes with affected files/task IDs.

Preparatory research may run concurrently. Do not mark a dependent task complete or start dependent mutations before its prerequisite acceptance is satisfied.

After the P00 contracts and P01 skeleton/configuration are established, delegate eligible implementation work in bounded areas:

- Database/domain agent: migrations, constraints, scoped repositories and transaction tests.
- Runtime/worker agent: queue lifecycle, idempotency, retries, health and worker tests after required contracts/schema exist.
- Review/verification agent: independent examination of scoped identity, concurrency, usage, failure behavior and integration evidence.

Delegate frontend work when its contracts are ready. UI polish follows working data/analytics; a minimal growth chart arrives earlier as specified in P04.

Every delegation must include task IDs, prerequisites, permitted files, acceptance, required tests and return format. Give each writable file one owner. You own shared manifests, lockfiles, common contracts and integration unless explicitly reassigned. Subagents propose shared changes rather than concurrently editing them.

Require each agent to report changed files, checks actually run, results, blockers and concerns. Inspect their work and run integrated checks before acceptance.

## 6. Starting execution sequence

Begin with the unblocked P00 work and then P01 foundation.

1. Verify existing planning evidence instead of repeating the entire original audit. Complete P00.S01.T01 by checking source/license/reuse acceptance.
2. Refresh time-sensitive capability/policy evidence for P00.S01.T02.
3. Lock observation/manual identity contracts under P00.S03.T01 and review baseline/gates under P00.S03.T02.
4. Prepare P00.S02.T01's zero-cash X protocol.
5. Attempt P00.S02.T02 only if authorized credentials and permitted allowance are actually available. Otherwise mark the live proof BLOCKED with the missing evidence and continue independent tasks.
6. Implement P01.S01.T01, P01.S01.T02 and P01.S01.T03 in dependency order: application boundaries, configuration/contracts, then canonical migrations.
7. Proceed through P01 queue/runtime, Docker/startup, transactions, CI, logging and recovery/capacity assumptions.

The first checkpoint should contain real foundation code, executable development/validation commands, accurate task status and evidence. A restated plan alone does not satisfy this execution request.

After that checkpoint, continue authorized unblocked work toward the initial X release through P02–P08 in dependency order. Do not request a fresh permission merely because a phase number changes. Keep each task bounded and reviewable.

Complete X before later-platform implementation. P09–P11 remain later work until their preceding product/access gates and priorities are satisfied. Do not skip core correctness to add more platforms.

## 7. Critical engineering invariants

**Scope isolation**
Use explicit scopeId in endpoints, repository queries, jobs, caches, reports and exports. Personal and WORKSPACE are kinds of one Scope abstraction. Domain identity does not grant workspace membership. Check current membership; reject an unauthorized explicit scope rather than falling back to Personal.

**Account consistency**
Matching scope is insufficient. Snapshots must reference the correct post/account/binding/run within that scope. Enforce composite relationships and test same-scope wrong-account cases.

**Verified ownership**
Canonical profile identity uses platform, identity namespace, external ID and entity type. Handles are display data. Manual stubs cannot reserve verified identities. Official upgrades verify authorship and global ownership transactionally, retaining provenance without silently merging histories.

**OAuth and credentials**
Freeze actor/provider/scope in one-use state, verify the initiating session, and recheck permissions at callback. Encrypt secrets with a dedicated versioned key. Queue identifiers, not plaintext credentials.

Refresh uses lease-owner/epoch, credential version and account-generation fencing. A timeout may have rotated a one-use token: use documented recovery or reconnection instead of blindly replaying it. Disconnect/replacement invalidates stale work.

**Observations**
Persist actual observedAt, collectedAt, optional provider time/period and source semantics. Missing is not zero. No synthetic initial zero, lost-gap interpolation or invented historical metrics. Manual corrections append revisions; preserve original evidence.

**Analytics**
Implement METRICS exactly, including compatible same-age cohorts, minimum history, signed corrections, valid denominators and timestamp spacing. Preserve both measurement asOf and knowledgeCutoffAt so later backdated imports do not alter original report replays. Do not ship opaque scores or unvalidated reach projections in v1.

**Usage**
Reserve conservatively before every external request, including retries. Role does not bypass installation/scope/requester caps. Unknown outcomes remain uncertain reservations until reconciled. Local estimates are not exact external balances; discounted owned reads do not automatically apply to every company user or endpoint.

**AI**
Build approved scope-local facts server-side. Keep arithmetic authoritative in code. Validate output and evidence IDs. Suggestions are hypotheses/experiments. Global provider configuration never combines personal/workspace data. No arbitrary retrieval, SQL, publishing or credential tools.

## 8. External inputs and boundaries

Ask only for information needed by the next dependent task. Likely later inputs are the company domain, Google client setup, authorized X credentials/credit evidence, active AI provider/model/key and hosting choice.

Use secure configuration for secrets. Ask the owner to configure them rather than paste keys into chat or Markdown. Check presence without printing values.

Do not let missing credentials block scaffolding, fixtures, local transactions or manual-mode work. Development fixtures must not become a production authentication bypass. Do not mark a credential-gated acceptance complete from mocks.

Do not buy credits, register a payment card, enable recharge, initiate unapproved cash usage, publish a deployment, send messages or push/commit changes without authorization for that action. Local reversible implementation and appropriate validation are authorized by this prompt.

Respect execution permissions. If a command/tool is unavailable, report the actual result and continue allowed independent work. Do not conceal missing database/browser/live-provider checks.

## 9. Validation and documentation

Run checks appropriate to the implementation:

- Clean install, typecheck, lint and application builds.
- Real PostgreSQL migration/constraint/transaction tests.
- Queue restart/duplicate delivery and concurrency checks.
- Scope, membership, invitation and ownership negative cases when implemented.
- Import/idempotency/missingness/correction fixtures.
- Deterministic numerical and historical-replay fixtures.
- AI adapter/schema/evidence/budget cases when implemented.
- Selected browser journeys for the UI actually delivered.

Do not substitute SQLite/in-memory mocks for PostgreSQL-specific constraints. If the required database is unavailable, record the check as pending and do not claim its acceptance passed.

Maintain docs/progress.md as the concise live tracker, update task statuses in IMPLEMENTATION_PLAN.md and keep PLANNING_STATUS.md accurate. Store sanitized task evidence under docs/evidence/.

For each completed task record its ID, acceptance result, changed artifacts, exact commands/results, fixture/live distinction and remaining limitations. DONE means all required acceptance is satisfied; missing live evidence remains blocked or partial.

Update SOURCE_PROVENANCE for any copied/adapted Postiz boundary. Preserve applicable upstream notices. Engram/component-library references do not automatically grant redistribution rights for their assets.

Keep regular progress updates focused on verified findings, completed work and the next dependency. At checkpoints report implemented task IDs, working vs unverified behavior, validations, blockers and next unblocked work.

If context becomes limited, write a precise handoff and resume from it. Preserve accepted decisions, actual task state and evidence instead of restarting planning.

## 10. Begin now

Inspect the current workspace, read the required documents, verify the Postiz pin, and launch the first available subagent wave. Give me a short execution update, then start the first unblocked tasks and implement the foundation. Continue doing the work rather than stopping at a proposed plan.
