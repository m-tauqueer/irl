# Implementation progress

Updated: 2026-12-23. The completion run covers P03–P08 (decision 0017) and P09–P10 (decision 0018). The local work of P03 through P10 exists. Tasks that need a real account, an app approval, a provider permission or the owner stay open or blocked, as the rows below say. P11 is not opened.

Previously updated: 2026-10-09. Lead implementation is in progress. The project name is irl. Planning documents remain the source of task contracts.

The 2026-10-09 review of P00–P08 is in `docs/evidence/p00-p08-logic-review.md`. Its rule that no new phase is authorized was replaced by decisions 0017 and 0018. Live X reads and live AI calls are off by default, each behind its own operator opt-in (decisions 0023 and 0019). Nothing has been read from X. 48 live OpenAI calls were made on invented data (`docs/evidence/p07.md`). Public distribution stays blocked.

## Workspace check

- `irl` is a git repository with a public GitHub remote. P01/P02 foundation work exists. The review preserves earlier uncommitted work; no review commit was created.
- Postiz reference checkout `/home/tauqueer/Desktop/Work/postiz-app` is at `22c034188092be11576190a05a82563a53efed9a`.
- Local runtimes observed: Node `v26.7.0`, pnpm `11.5.2`, Docker `29.7.2`, PostgreSQL client `18.4`.
- Sibling Postiz, Engram, and component-library trees stay read-only.

## Status correction (2026-10-09)

The table below preserves historical implementation evidence. Where it previously grouped whole subphases as DONE, the full acceptance state now follows `docs/IMPLEMENTATION_PLAN.md`: P07 live AI acceptance and the P08 real-X and distribution tasks remain blocked. Fixture success is not full completion. See decision 0016. P03, P04 and P05 have since been accepted under decision 0017, with their blocked live-X tasks and owner checks listed in their rows.

## Historical implementation evidence

| Task | State | Notes |
| --- | --- | --- |
| P00.S01.T01 | DONE | Pin, AGPL-3.0 license, and reuse boundaries accepted. No Postiz code copied. Evidence: `docs/evidence/p00-s01-t01-postiz-review.md`. |
| P00.S01.T02 | DONE | Primary X, LinkedIn, and Instagram sources re-read. Authenticated access remains unverified. Evidence: `docs/evidence/p00-s01-t02-provider-refresh.md`. |
| P00.S03.T01 | DONE | Locked as `observation-manual-stub-v1`. Evidence: `docs/evidence/observation-manual-stub-v1.md`. |
| P00.S03.T02 | DONE | Owner instructions still match. Live gates recorded. Evidence: `docs/evidence/p00-s03-t02-gate-register.md`. |
| P01.S01.T01 | DONE | Web, API, worker, contracts, and domain compile. Health route returned 200. Evidence: `docs/evidence/p01-s01-t01.md`. |
| P01.S01.T02 | DONE | Operator configuration fails closed. Contract tests passed, then a logic review corrected error codes. Evidence: `docs/evidence/p01-s01-t02.md`. |
| P01.S01.T03 | DONE | Baseline migration applied on PostgreSQL 18.6. Constraint tests passed. Evidence: `docs/evidence/p01-s01-t03.md`. |
| P01.S02.T01 | DONE | pg-boss workers keep one result per operation across restart. Evidence: `docs/evidence/p01-s02-t01.md`. |
| P01.S02.T02 | DONE | Compose migrates before readiness. Restart kept the fixture row. Evidence: `docs/evidence/p01-s02-t02.md`. |
| P01.S02.T03 | DONE | Transaction rollback, exclusive claim, and bounded pagination passed. Evidence: `docs/evidence/p01-s02-t03.md`. |
| P01.S03.T01 | DONE | Local verify suite passed, including the red fixture gate. GitHub Actions ran once, on 2026-12-21, and failed; the workflow was corrected on 2026-12-23 and has not run since. Evidence: `docs/evidence/p01-s03-t01.md`. |
| P01.S03.T02 | DONE | Operation logs drop database URLs and bearer tokens. Evidence: `docs/evidence/p01-s03-t02.md`. |
| P01.S03.T03 | DONE | 20,000-row page measured at 17 ms. Not a million-row or p95 claim. Evidence: `docs/evidence/p01-s03-t03.md`. |
| P02.S01.T01–T04 | DONE | Fixture token checks and the clicked personal/login/logout journey passed. Live Google sign-in was not run. Evidence: `docs/evidence/p02-logic-review.md`. |
| P02.S02.T01–T04 | DONE | Workspace, invite, accept, removal, transfer, and last-owner behavior passed in PostgreSQL and in the browser. Evidence: `docs/evidence/p02-logic-review.md`. |
| P02.S03.T01–T04 | DONE | Scope checks, role controls, and the two-tab journey passed. Evidence: `docs/evidence/p02-logic-review.md`. |
| P00.S02.T01 | DONE | Zero-cash protocol written. No call dispatched. Evidence: `docs/evidence/x-access-protocol.md`. |
| P03.S01.T01–T04 | DONE | 2026-12-21: T04 upgrade now verifies profile and post authorship through the stub's saved login and a provider-neutral evidence collector (fixture), records evidence, and reviews same-scope duplicates (merging into same-key manual posts). 109/109 tests after review fixes. Live evidence adapter behind P00.S02.T02. Evidence: `docs/evidence/p03-s01.md`. |
| P03.S02.T01–T04 | DONE | 2026-12-21: T01 adds bound envelope v2, keyring rotation and the re-encryption command on top of leased refresh, fences and secret-free health. 109/109 tests after review fixes. Evidence: `docs/evidence/p03-s02.md`. |
| P03.S03.T01–T04 | DONE | 2026-12-21: T03 replay tests (fail between fetch/write/checkpoint, replayed and out-of-order pages, racing workers, duplicate and cross-scope source keys, older results, cutoff-crossing pages) fixed four persistence defects; the review added a key backfill migration, inactive-post skips and pass-based restarts. 109/109 tests. P03 accepted under decision 0017. Evidence: `docs/evidence/p03-s03.md`. |
| P04.S01.T01–T02 | DONE | 2026-12-21: one transactional provider admission covers caps, cooldown, concurrency, retry-after and allowance expiry or price; dispatch re-checks them. The refresh endpoint coalesces in-flight work and refuses unavailable or exhausted collection before counting. 118/118 tests. Evidence: `docs/evidence/p04-s01.md`. |
| P04.S01.T03 | DONE | 2026-12-21: reconciliation, retry, expiry and race tests pass at the admission layer and through the durable worker. Evidence: `docs/evidence/p04-s01.md`, `docs/evidence/p04-s03.md`. |
| P04.S02.T02 | DONE | Fixture discovery honors the cutoff and does not advance an incomplete page. Evidence: `docs/evidence/p04-s02.md`. |
| P04.S02.T01 | BLOCKED | No live X connection. Evidence: `docs/evidence/x-timeseries.md`. |
| P04.S02.T03 | BLOCKED | No real X posts were discovered. Evidence: `docs/evidence/x-timeseries.md`. |
| P04.S03.T01–T02 | DONE | 2026-12-21: a database-backed age-aware scheduler and durable collection handlers run through admission. Post and follower snapshots, run health and truthful partial/failure states are recorded. Tests are clock-controlled and include two schedulers and a real worker crash. 125/125 tests. Live X stays refusing. Evidence: `docs/evidence/p04-s03.md`. |
| P04.S04.T01 | DONE | 2026-10-08: members cannot create posts, and a manual post creates no verified profile. Rechecked green on 2026-12-21. The form was not browser-checked (owner check). Evidence: `docs/evidence/p04-s04.md`. |
| P04.S04.T02 | DONE | 2026-12-21: a bounded, versioned CSV import with a reviewed preview and an atomic, audited, replay-safe commit (IMPORT lineage, own key namespace), API routes and a basic accounts-page panel. 128/128 tests. The panel was not browser-checked (owner check). Evidence: `docs/evidence/p04-s04.md`. |
| P04.S04.T03 | DONE | 2026-10-08: the series is 10:00 and 12:30 only, and a failed middle run is not a zero; another scope cannot read the post. The responsive chart was not browser-checked (owner check). From 2026-12-21 health separates automatic collection from manual entry. Evidence: `docs/evidence/p04-s04.md`. |
| P04.S04.T04 | BLOCKED | No repeated real X collection. 2026-12-21: the local path is ready (scheduler and durable handlers) and tested with fixtures only; it waits on P00.S02.T02. Evidence: `docs/evidence/x-timeseries.md`. |
| P04 | ACCEPTED (decision 0017, local/manual pilot) | 2026-12-21: S01, S03 and S04.T01–T03 are DONE. S02.T01, S02.T03 and S04.T04 are BLOCKED on P00.S02.T02. Owner checks: browser review of the import and accounts screens, the X credential and allowance, and recording an operator allowance. |
| P05.S01.T01–T02 | DONE | Hand-calculated velocity and acceleration evidence. Evidence: `docs/evidence/p05.md`. |
| P05.S01.T03 | DONE | 2026-12-21: database-backed same-age cohorts (`cohort-v1`) pin the target observation and the knowledge cutoff. A later backdated import stays out of the original report and its recomputation. Statistics are exact for large counts. 136/136 tests. Evidence: `docs/evidence/p05.md`. |
| P05.S02.T01, T03 | DONE | Comparison calculators and versioned saved reports. Evidence: `docs/evidence/p05.md`. |
| P05.S02.T02 | DONE | 2026-12-21: a scoped overview gives lifetime totals, weighted rate and window change for every metric, plus observational follower change. There is no double counting, missing is not zero, and corrections and the cutoff are respected. Exact sums are kept as strings. Health separates automatic collection from manual entry. 139/139 tests. Evidence: `docs/evidence/p05.md`. |
| P05.S03.T01 | DONE | 2026-12-21: bounded, scoped post, cohort, overview, post-list and audience endpoints with formula metadata, reasons, `dataState`, keyset pages and strict instant, range and cursor rules. Plans were measured on 774k fixture snapshots, and the new index migration takes the overview from over 20 s to 18–198 ms. Evidence: `docs/evidence/p05.md`, `docs/evidence/p05-plans/`. |
| P05.S03.T02 | DONE | 2026-12-21: a golden dataset goes through PostgreSQL, analytics and HTTP with hand-calculated values. No score or projection appears. 143/143 tests. Evidence: `docs/evidence/p05.md`. |
| P05.S03.T03 | DONE (owner review pending) | The API now returns denominator, interval, cohort and availability-reason fields for the help copy. The owner has not yet reviewed the copy. |
| P05 | ACCEPTED (decision 0017, local fixtures) | 2026-12-21: commits d18ddc7 (S01), 973e0da (S02) and 2620dbe (S03). Owner checks: metric-help copy review, and a browser check of the overview, audience and post pages. Live X facts stay blocked on P00.S02.T02. |
| P06.S01.T01–T02 | DONE | 2026-12-22: tokens, primitives, gallery, shell and scope navigation. 150/150 tests and 8/8 agent-run browser journeys with fixture sessions. Evidence: `docs/evidence/p06.md`. |
| P06.S02.T01–T02 | DONE | 2026-12-22: Overview, Posts, post detail, Audience, Accounts and Settings on the P05 endpoints, plus a post observations endpoint. 160/160 tests and 27/27 agent-run browser journeys on fixtures. Evidence: `docs/evidence/p06.md`. |
| P06.S03.T01–T02 | DONE | 2026-12-22: accessibility, responsive, motion and failure checks, and the scope isolation regression over every scoped route. 161/161 tests and 44/44 agent-run browser journeys on fixtures. Evidence: `docs/evidence/p06.md`. |
| P06.S02 follow-up | DONE | 2026-12-23: the overview leads with growth; sorting, search and CSV for posts; the previous period; one order of readings (analytics-v3, cohort-v2, decision 0026). Fixtures only. Evidence: `docs/evidence/reading-it-back.md`. |
| P06 | ACCEPTED (decision 0017, local fixtures) | 2026-12-22. Owner checks: the look, the copy, a phone and a screen reader (`pnpm build && pnpm fixture:app`). Live X states wait on P00.S02.T02. |
| P07.S01.T01–T03 | DONE | 2026-12-22: source policy, immutable evidence bundles for posts and account periods, both adapters rechecked against current documentation. Fixtures only. Evidence: `docs/evidence/p07.md`. |
| P07.S02.T01–T03 | DONE | 2026-12-22: versioned prompt and strict output, one admission for requests, tokens, calls in flight and money, durable jobs, safe reuse. Live calls need a separate opt-in (decision 0019); none was made in this subphase. Evidence: `docs/evidence/p07.md`. |
| P07.S03.T01 | DONE | 2026-12-22: AI Analyst and report pages; journeys agent-run on fixtures. Owner check: the look and the copy. Evidence: `docs/evidence/p07.md`. |
| P07.S03.T02 | READY_FOR_OWNER_QA | 2026-12-22: 48 live OpenAI generations on invented data; prompt and checker faults fixed; the committed code published 8 of 11. Waits on the owner's marks. Evidence: `docs/evidence/p07.md`, `docs/evidence/p07-live-reports.md`. |
| P07.S03.T03 | BLOCKED | 2026-12-22: no-key start, provider switch, limits, runbook and live operation on invented data are done. Waits on one report from the owner's own hand-entered numbers. Evidence: `docs/evidence/p07.md`. |
| P08.S01.T02 | BLOCKED | 2026-12-22: the local part is finished: process kills, a database outage, throttle, refused grant, no credit and AI off, on fixtures; a load measurement and an operator guide. Waits on the real X milestone (P08.S01.T01). Evidence: `docs/evidence/p08.md`. |
| P08.S02.T01–T02 | DONE | 2026-12-22: encrypted backup and rehearsed restore with a hold on outside calls; whole-scope erasure with content-free tombstones that a restore reapplies; full export; retention sweep (decision 0020). Invented data only. Evidence: `docs/evidence/p08.md`. |
| P08.S03.T01 | DONE | 2026-12-22: installation guide followed in a clean copy with invented secrets, including upgrade, key change and restore. Owner check: real Google sign-in and TLS. Evidence: `docs/evidence/p08.md`. |
| P08.S03.T02 | BLOCKED | 2026-12-22: review refreshed, still a no-go. Waits on the owner's license choice and approval, and on real X. Evidence: `docs/DISTRIBUTION.md`. |
| P09.S01–S03 | BLOCKED | 2026-12-22: documentation reviewed and the contract recorded (decision 0021): manual entry and import are the path, automatic LinkedIn collection is refused. Waits on LinkedIn app approval, storage permission, real profile and page probes, and owner decisions. Evidence: `docs/evidence/p09.md`. |
| P10.S01.T01–T02 | BLOCKED | 2026-12-22: Meta's documentation reviewed; candidate route and metric meanings recorded (decision 0022). Waits on a real professional account and Meta app, authorized probes, the messages-permission check, the owner's AI decision and P09. Evidence: `docs/evidence/p10.md`. |
| P10.S02.T01–T02, P10.S03.T01 | BLOCKED | 2026-12-22: local scope is contracts, fixtures and labels; no login is enabled. Waits on an accepted route and repeated real observations. Evidence: `docs/evidence/p10.md`. |
| P10.S03.T02 | BLOCKED | Needs a full real-account lifecycle and owner acceptance. No local part. |
| Entry by hand | READY_FOR_OWNER_QA | 2026-12-23: outside the phase plan, asked for after a walkthrough. One form for a post with its first counts, corrections and withdrawals, editing and removing posts, follower counts, Instagram views, reach, shares and saves, import format v2 and a quick update for many posts. Invented data only. `pnpm verify --browser`: 350 passed, 1 failed (an API test that used `reach` as an unknown metric); after correcting that test its suite passed, 23 of 23. Owner check: the look and the wording. An independent review followed: withdrawn readings no longer set a report's time, names of verified accounts are fixed, a lost answer can be retried, withdrawn imports can be brought back, and one reading has one successor. Older posts may be entered by hand; collection keeps its cutoff. Decisions 0025 and 0028. |
| P00.S02.T02 | BLOCKED | 2026-12-22: the owner stated that the console shows free credits with auto-recharge off. The live read path, its gate, the preflight and the runbook are built and tested on fixtures; no X request was sent. Waits for the owner to run the operator X runbook. Evidence: `docs/evidence/x-timeseries.md`, decision 0023. |
| P01.S03.T04 | DONE | 2026-12-21. Next.js 16.4.6, NestJS 12.7.3, Prisma 7.10.1 and same-major overrides. `pnpm audit` clean; 102/102 tests. Evidence: `docs/evidence/p01-s03-t04.md`. |

## Runtime pins prepared for P01

Historical runtime selection, checked against npm on 2026-10-07. Packages are now installed; use the lockfile for actual versions.

- Next.js `16.4.0` (`node >= 20.9.0`).
- NestJS `@nestjs/core` `12.1.2` (`node >= 20`).
- Prisma GA pair: `prisma` `7.10.0` and `@prisma/client` `7.10.0` (`node ^20.19 || ^22.12 || >=24.0`). Prisma CLI `latest` is still `8.0.0-rc.20`; the foundation uses the GA 7.10 line so migrations are not pinned to a release candidate.
- pg-boss `12.37.0` (`node >= 22.12.0`, PostgreSQL 13+).
- TypeScript latest observed during initial selection: `7.0.2`; the installed foundation uses `5.9.3` as pinned in the manifests/lockfile.

## Next

The local work of P09 and P10 is written (decision 0018); their gates are in the rows above. Open from P08: the real X milestone, a license choice, a real Google sign-in and TLS check. Public distribution is a no-go.
