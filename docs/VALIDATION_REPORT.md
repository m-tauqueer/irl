# Documentation Validation

Date: 2026-10-07. Scope: the planning documents and Postiz reference checkout.

## Structural checks

- Local Markdown links resolve.
- Markdown code fences are balanced.
- PRD requirement IDs are unique: 52 functional and 12 nonfunctional requirements.
- Plan IDs are unique and organized into 12 phases, 38 subphases and 101 tasks.
- All 169 dependency references resolve to earlier tasks; no forward/cyclic dependency exists.
- Every task includes dependencies, acceptance, validation/evidence and deliverables.
- The manual-pilot dependency chain does not require the authenticated X gate.
- Live X activation depends on implemented admission/budget controls.
- Internal automated-X acceptance depends on the real repeated-observation proof.
- Postiz HEAD matches 22c034188092be11576190a05a82563a53efed9a and the reference checkout is clean.

## Independent numerical checks

Verified the documented irregular-interval examples: 60 views/hour for 100→250 over 2.5 hours; 1,400/hour then 1,066.6667/hour for the 1/3/6-hour example; midpoint acceleration -133.3333 views/hour²; midrank percentile 95 for nine lower values and one tie among ten.

These checks verify example mathematics, not a future analytics implementation.

## Cross-document review

Reviewed identity, ownership, roles, observation semantics, budgets, provider claims and AI boundaries across PRD, architecture, TRD and supporting contracts.

Resolved review findings:

- Added ingestion knowledge cutoffs so backdated imports cannot change original report replays.
- Required same-account/post/binding/run consistency in addition to matching scope IDs.
- Specified lease-owner/epoch and uncertain rotating-token recovery for credential refresh.
- Distinguished owner decisions from selected framework/default choices.
- Kept members' refresh/AI permission separate from admin-only manual writes/imports.
- Defined manual identity upgrade without global identity squatting.
- Preserved append-only manual correction provenance.
- Removed an unnecessary requirement to obtain approval again at every implementation phase.

## Limits

No application code, runtime tests, authenticated provider calls, database migration, deployment or AI request was executed. External URLs are dated research references; the structural check does not claim every external page remains available or that an API permission is granted.

All implementation tasks remain NOT_STARTED. Actual credentials/access, policies and operating configuration are the gates recorded in [planning status](PLANNING_STATUS.md) and the [implementation plan](IMPLEMENTATION_PLAN.md).
