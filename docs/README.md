# irl documentation

Planning baseline: 2026-10-07. Project root: /home/tauqueer/Desktop/Work/irl.  
Status: implementation in progress as of 2026-12-22. See [progress](progress.md). The specification set remains the contract.

**Work in progress moved to another computer on 2026-12-23. Start with the [handoff](HANDOFF.md).**

This documentation is self-contained context for a human or another model. It records the owner's decisions, target behavior, technical contracts, task dependencies and unresolved external-access gates.

## 1. Read in this order

1. [Planning status and handoff](PLANNING_STATUS.md): what exists, what is unimplemented, and where to resume.
2. [PRD](PRD.md): purpose, roles, product requirements and acceptance scenarios.
3. [Architecture](ARCHITECTURE.md): runtime, modules, boundaries and workflows.
4. [TRD](TRD.md): entities, APIs, security, collection and persistence contracts.
5. [Decision register](decisions/README.md): accepted owner choices and selected technical defaults.
6. [Implementation plan](IMPLEMENTATION_PLAN.md): phases, subphases, task IDs, dependencies and evidence.
7. [Metrics](METRICS.md): exact formulas, sampling/cohorts and numerical fixtures.
8. [Provider capabilities](PROVIDER_CAPABILITIES.md): documented access versus untested live capabilities.
9. [AI specification](AI_SPEC.md): shared provider configuration, report schema and evidence boundaries.
10. [Security and operations](SECURITY_AND_OPERATIONS.md): authorization, secrets, deployment and recovery.
11. [Postiz audit](POSTIZ_AUDIT.md): source evidence, reusable boundaries and components to exclude.
12. [References](REFERENCES.md): primary-source ledger and local UI references.
13. [Source provenance](SOURCE_PROVENANCE.md): reference checkout and future import inventory.
14. [Documentation validation](VALIDATION_REPORT.md): structural checks, review findings and limits.
15. [Install and run irl yourself](SELF_HOST.md): the operator's guide.
16. [Public distribution review](DISTRIBUTION.md): license position, release checks and the no-go.
17. [Grok execution start prompt](GROK_START_PROMPT.md): copyable implementation handoff with subagent workflow.

The root [AGENTS.md](../AGENTS.md) is the concise model entrypoint. No need to reconstruct prior chat to understand the baseline.

## 2. Accepted owner choices

- Purpose-built analytics application with selectively adapted Postiz code.
- Keep a separate Postiz clone in Work for inspection and provenance.
- Supporting documentation belongs in irl/docs.
- X first; LinkedIn personal and company accounts next; professional Instagram next; Reddit later.
- Free-first collection: optional eligible official promotional credits, automatic recharge off, permanent manual/import fallback.
- Google-only sign-in for allowed company Google Workspace domains.
- Every user receives a private personal scope and may create or join multiple workspaces.
- Owners/admins manage shared connectors.
- Members may request refreshes and new AI reports within shared limits.
- One installation-configured Claude or OpenAI provider/key supplies every scope.
- Deterministic analytics first; models interpret approved facts.
- One owning scope per verified social profile; no automatic history sharing/transfer.

The selected stack, session/cadence defaults and numeric cohort rules are technical baseline choices, not newly discovered owner requirements.

## 3. Priority and conflict resolution

Latest explicit owner instructions take precedence. For document conflicts, consult accepted decision records and then the relevant authoritative contract: PRD for behavior, TRD for technical interfaces, METRICS for mathematics, provider capabilities for access claims, and implementation plan for work/evidence.

Resolve a conflict by updating all affected documents before implementing incompatible behavior. Do not independently change engagement definitions, scope naming, task IDs, roles or credit assumptions in one file.

Provider prices, permissions, metric names, review requirements and policies are time-sensitive. A dated source check is not permanent entitlement. Reverify at implementation and preserve the new evidence.

## 4. Implementation handoff

Pick the next unblocked task from the plan. Record task ID, scope, dependencies and acceptance before editing code. Preserve stable IDs when subdividing a task.

When a task is finished, update its state with changed files, tests/commands, observed results, evidence location and any remaining limitation. A mock proves application behavior; it does not prove real API access or billing.

Do not mark the automated X milestone complete if only manual mode works. Provider credential gates do not prevent independent foundation/manual work.

## 5. Document maintenance

Decision changes belong in decisions/ with date/context/consequences. Numerical changes increment algorithm/definition versions. Provider changes update the source ledger and capability contract. Release work updates the planning status and relevant task records.

Keep secrets out of all documents. Examples use placeholders. Commands in planning documents are proposed until an implementation provides and verifies the named scripts.
