# 0018 — Extend the completion run through P10

Date: 2026-12-22. Status: owner instruction.

## Context

Decision 0017 covered P03–P08. P03–P05 are accepted under it. The owner then asked for the same process to continue "till p9 or p10".

## Decision

Decision 0017's process, commit authorization, waived phase-end stop and DONE rules apply unchanged to P06 through P10. P09 and P10 may open for local work before the real X milestone (P08.S01.T01) passes.

P09 and P10 depend on real LinkedIn and Instagram access that this installation does not have. Local work there is limited to primary-documentation review, contracts, adapters, fixtures and capability-aware UI. Any task whose Accept or Validate field requires an authorized real account, app approval or provider-policy permission stays `BLOCKED` with its gate named, even when its local part is finished. Live LinkedIn and Instagram collectors refuse every call, like the live X collector.

Push, deploy, publication, paid usage and external messages are not authorized by this decision. P11 is not opened.

## Evidence

Owner instruction in the session of 2026-12-22. Affected: `docs/IMPLEMENTATION_PLAN.md`, `docs/PLANNING_STATUS.md`, `docs/progress.md`.
