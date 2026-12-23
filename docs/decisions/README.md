# Decision Register

Baseline: 2026-10-07. Read this register before changing the architecture.

Owner decisions are confirmed in the conversation. Technical baseline decisions are selected implementation defaults, supported by the audit; they remain revisitable with evidence. A change must update its decision record and every affected specification/task.

## Records

- [0001 — Foundation and selective Postiz reuse](0001-foundation.md): owner-confirmed.
- [0002 — Company login, scopes and roles](0002-identity-scopes-and-roles.md): owner-confirmed core; security mechanics are technical defaults.
- [0003 — Free-first collection and provider gates](0003-free-first-collection.md): owner-confirmed approach; actual eligibility pending.
- [0004 — PostgreSQL runtime and durable jobs](0004-runtime-and-storage.md): selected technical baseline.
- [0005 — Observations and deterministic analytics](0005-observations-and-analytics.md): owner-confirmed principle; initial numeric rules are technical defaults.
- [0006 — AI provider and usage boundaries](0006-ai-provider-and-usage.md): owner-confirmed global key and provider options; implementation contract selected.
- [0007 — Social identity ownership and source replacement](0007-account-ownership.md): settled planning decision; verification/upgrade safeguards selected.
- [0008 — Delivery sequence and deferred scope](0008-delivery-sequence.md): owner-confirmed platform priority; detailed gates selected.
- [0009 — Observation and manual-stub contract lock](0009-observation-contract-lock.md): specification alignment; owner decisions unchanged.
- [0010 — Project name and implementation cadence](0010-project-name-and-cadence.md): owner-confirmed. The project name is irl. Work proceeds one phase at a time.

- [0011 — Phase 2 authentication transport and admission boundaries](0011-phase2-review-boundaries.md): technical corrections from the owner-requested logic review; current revalidation gates remain explicit.
- [0012 — Open Google sign-in during local development](0012-open-development-sign-in.md): temporary. Any verified Google account may sign in while the allowlist is `*`.
- [0013 — Phase 6 visual reference](0013-phase6-visual-reference.md): owner-confirmed. Fern shell and the component library are visual sources. irl reimplements them without their brand, fonts, or index-based charts.
- [0014 — Phase 7 before a live X connection](0014-phase7-before-live-x.md): owner-confirmed. Report adapters and the analyst page proceed. Live model calls and the X connection stay off.
- [0015 — Connect X before any profile read](0015-connect-x-before-reads.md): owner-confirmed. Connect X saves the login on one chosen row. Profile and post reads wait for the credits check.

- [0016 — Existing-phase corrections and dispatch gates](0016-phase-review-dispatch-gates.md): technical review corrections; incomplete acceptance stays open and live dispatch fails closed.

- [0017 — Continuous completion run through P08](0017-continuous-completion-run.md): owner instruction. P03–P08 are completed one subphase at a time with review, full suite and local commits. Phase-end manual checks are listed rather than awaited. External gates stay blocked.

- [0018 — Extend the completion run through P10](0018-extend-run-through-p10.md): owner instruction. The same process continues through P10. LinkedIn and Instagram live gates stay blocked.

- [0019 — A separate opt-in for live AI calls](0019-live-ai-dispatch-gate.md): technical decision. `AI_ENABLED` alone never calls a model; live calls also need `AI_LIVE_DISPATCH`, a current price list and every ceiling.

- [0020 — Erasing a scope, and restoring without bringing it back](0020-erasure-and-restore.md): technical decision. An owner erases a whole scope; content-free tombstones and usage totals stay; a restore reapplies erasures and holds outside calls until the operator ends the hold.
- [0021 — LinkedIn contract: manual now, automatic collection refused](0021-linkedin-contract.md): technical decision. No profile discovery, no stored personal API metrics, no write-capable page scope and no external AI on API data; whether omitted Page metrics mean zero stays open.

- [0022 — Instagram route and metric semantics](0022-instagram-route-and-semantics.md): technical decision. Unified Login is only a candidate and no login is enabled; views are not impressions, reach is not additive, empty is missing, and the AI gate is closed.

- [0023 — The gate for reading X](0023-live-x-read-gate.md): owner statement on free credits; technical gate. Two read requests, a separate switch, a proven free allowance and a ceiling in the code. Nothing has been read yet.

- [0025 — Entering, correcting and withdrawing data by hand](0025-entry-by-hand.md): technical decision. One list of counts per platform; corrections and withdrawals supersede and never change a reading; one self-reported reading per instant; removing a post is not erasure; import format v2.

- [0027 — Importing the files platforms give to creators](0027-platform-export-files.md): technical decision. X's Content export is imported after a confirmed download time; Instagram and LinkedIn files are read but not stored yet; a post number from a file is a claim, never an official id.

- [0028 — Older posts may be entered by hand; collection keeps its cutoff](0028-older-self-reported-posts.md): product decision made for the owner. Self-reported posts may predate `eligiblePostsSince`; discovery, polling and the database still refuse collected ones.

## Change protocol

Record context, decision, rejected alternatives, consequences, evidence, affected documents and implementation tasks. Supersede an old record instead of deleting the history. Changing a default must not silently migrate existing observations or invalidate historical report semantics.

The latest explicit owner instruction wins. If it changes a material constraint, first identify what changes technically, then update the decision and linked requirements.
