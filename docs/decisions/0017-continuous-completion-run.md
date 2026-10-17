# 0017 — Continuous completion run through P08

Date: 2026-12-21. Status: owner instruction.

## Context

Decision 0010 requires a stop for the owner's manual checks after each phase. P03–P08 code already exists, but the 2026-10-09 review (decision 0016) left many tasks unaccepted. The owner wants the remaining local work finished in one run.

## Decision

Work proceeds in order: verify P00–P02, then complete P03 through P08 one subphase at a time. Each subphase gets implementation, an independent review agent, fixes, the full automated suite (typecheck, lint, tests including PostgreSQL integration, build, verify gate, offline database check), and a local commit. The owner authorized commits for this run. Push, deploy, publication and external messages are still not authorized.

For this run, the owner waives the stop for phase-end manual checks. Each manual check is listed in the phase evidence and in the final handoff instead.

This does not change what DONE means:

- A task whose acceptance requires real X, Google, AI or hosting evidence stays `BLOCKED` with its gate. A fixture does not close it.
- A task whose acceptance requires the owner's own visual or browser judgment ends `READY_FOR_OWNER_QA` unless an automated browser journey satisfies its Validate field. In that case, record the journey as agent-run, not owner-run.
- Live X reads, live AI dispatch, paid usage and public distribution stay off.

## Consequences

Decision 0010's per-phase stop is suspended for this run only. Phase status lines record "accepted under decision 0017" together with every outstanding owner check and external gate.

## Evidence

Owner instruction in the session of 2026-12-21.
