# irl agent guide

Project name: irl. This guide applies only to this project.

## Start here

1. Read docs/README.md and docs/PLANNING_STATUS.md.
2. Read docs/PRD.md, docs/ARCHITECTURE.md and docs/TRD.md.
3. Read docs/decisions/README.md and the decisions affecting your task.
4. Select the next unblocked task in the current phase. If that phase has multiple subphases, stay inside the current subphase.
5. Read docs/METRICS.md for analytics or docs/PROVIDER_CAPABILITIES.md for collectors.
6. Read docs/AI_SPEC.md and docs/SECURITY_AND_OPERATIONS.md when relevant.

## Invariants

- Build an analytics-first app; selected Postiz reuse does not authorize a scheduling fork.
- The sibling postiz-app checkout is a pinned reference; preserve attribution for imported code.
- Google Workspace domain login creates a private personal scope, not automatic team membership.
- Workspace members may request refreshes/AI within limits; owners/admins manage connectors.
- Every resource, query, job, cache, export and AI input has an authorized explicit scope.
- Verified social identities have one owning scope; manual handles cannot claim that identity.
- Disconnect pauses collection and preserves permitted history/ownership; no silent scope transfer.
- Encrypt credentials; never put secrets in jobs, logs, public DTOs or model inputs.
- Persist actual observations; missing is not zero and first observation is not historical zero.
- Deterministic code calculates analytics. Models explain approved facts with evidence.
- One configured operator AI provider/key serves all scopes without combining their data.
- Free-first means optional eligible credits plus manual fallback; no purchases/auto-recharge.
- Provider docs, mocks and authenticated evidence are separate; never claim access from login alone.

## Working protocol

- Honor owner instructions over a documentation default; record resulting decision changes.
- Keep PRD, TRD, metric definitions, decisions and task acceptance criteria consistent.
- Do not quietly add forecasts, performance scores, publishing, social listening or public sharing.
- Verify current provider docs before implementing changing scopes, metrics, policies or prices.
- Implement versioned migrations, idempotent jobs and tests appropriate to the changed contract.
- Update task status with artifacts, validation, evidence and blockers.
- A blocked provider gate does not block independent manual-mode or foundation tasks.
- Do not mark a task complete from mocks when it requires real authorized API evidence.
- Do not edit Engram or the Desktop component showcase as part of this project.
- Commit, push, publish, or deploy only when the owner explicitly asks for that action.
- Do not create credentials, enable paid usage or send external messages unless authorized.

## Execution cadence

- Implement one phase at a time. Do not start the next phase until the current phase is accepted and the owner has answered the phase-end manual check.
- When a phase contains multiple subphases, implement one subphase at a time.
- After each task, run that task's tests, typecheck, lint, and other required checks. Record the commands and results.
- After each subphase, rerun that subphase's checks together, including its integration cases, before opening the next subphase.
- After each phase, run the phase's automated suite. Then list the manual checks that need the owner, including browser journeys, credentials, visual review, and external accounts. Stop and ask those questions. Do not open the next phase until the owner answers.

If context is compacted, resume from task/evidence records rather than restarting planning.
