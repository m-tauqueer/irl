# Implementation progress

Updated: 2026-10-07. Lead implementation is in progress. The project name is irl. Planning documents remain the source of task contracts.

Current phase: P03 fixture implementation is complete. Account ownership, credential lifecycle, and collector contracts passed on PostgreSQL. Live provider exchange and live X remain operator gates. The accounts page still needs an owner browser check. Evidence: `docs/evidence/p03-s02.md` and `docs/evidence/p03-s03.md`.

## Workspace check

- `irl` is a git repository with a public GitHub remote. P01/P02 foundation work exists. The review preserves earlier uncommitted work; no review commit was created.
- Postiz reference checkout `/home/tauqueer/Desktop/Work/postiz-app` is at `22c034188092be11576190a05a82563a53efed9a`.
- Local runtimes observed: Node `v26.7.0`, pnpm `11.5.2`, Docker `29.7.2`, PostgreSQL client `18.4`.
- Sibling Postiz, Engram, and component-library trees stay read-only.

## Active work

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
| P01.S03.T01 | DONE | Local verify suite passed, including the red fixture gate. GitHub Actions has not run. Evidence: `docs/evidence/p01-s03-t01.md`. |
| P01.S03.T02 | DONE | Operation logs drop database URLs and bearer tokens. Evidence: `docs/evidence/p01-s03-t02.md`. |
| P01.S03.T03 | DONE | 20,000-row page measured at 17 ms. Not a million-row or p95 claim. Evidence: `docs/evidence/p01-s03-t03.md`. |
| P02.S01.T01–T04 | DONE | Fixture token checks and the clicked personal/login/logout journey passed. Live Google sign-in was not run. Evidence: `docs/evidence/p02-logic-review.md`. |
| P02.S02.T01–T04 | DONE | Workspace, invite, accept, removal, transfer, and last-owner behavior passed in PostgreSQL and in the browser. Evidence: `docs/evidence/p02-logic-review.md`. |
| P02.S03.T01–T04 | DONE | Scope checks, role controls, and the two-tab journey passed. Evidence: `docs/evidence/p02-logic-review.md`. |
| P00.S02.T01 | DONE | Zero-cash protocol written. No call dispatched. Evidence: `docs/evidence/x-access-protocol.md`. |
| P03.S01.T01–T04 | DONE | Verified ownership, manual stubs, OAuth state, callback binding, and stub upgrade passed on PostgreSQL. Evidence: `docs/evidence/p03-s01.md`. |
| P03.S02.T01–T04 | DONE | Encrypted credentials, leased refresh, disconnect fences, and secret-free health passed. Evidence: `docs/evidence/p03-s02.md`. |
| P03.S03.T01–T04 | DONE | Collector capabilities, observations, checkpoints, and failure classes passed. Evidence: `docs/evidence/p03-s03.md`. |
| P00.S02.T02 | BLOCKED | No authorized X credentials and no evidenced free-credit allowance. |

## Runtime pins prepared for P01

Historical runtime selection, checked against npm on 2026-10-07. Packages are now installed; use the lockfile for actual versions.

- Next.js `16.4.0` (`node >= 20.9.0`).
- NestJS `@nestjs/core` `12.1.2` (`node >= 20`).
- Prisma GA pair: `prisma` `7.10.0` and `@prisma/client` `7.10.0` (`node ^20.19 || ^22.12 || >=24.0`). Prisma CLI `latest` is still `8.0.0-rc.20`; the foundation uses the GA 7.10 line so migrations are not pinned to a release candidate.
- pg-boss `12.37.0` (`node >= 22.12.0`, PostgreSQL 13+).
- TypeScript latest observed during initial selection: `7.0.2`; the installed foundation uses `5.9.3` as pinned in the manifests/lockfile.

## Next

P03 fixture work is complete. The owner still needs to click through the accounts page. Real Google login and live X remain separate operator gates. Do not start P04 until that browser check is answered.
