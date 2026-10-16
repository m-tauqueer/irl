# Existing-phase logic review

Date: 2026-10-09. Scope: existing P00–P08 implementation and uncommitted X-login work. No later phase was opened. This record supersedes earlier broad completion claims, while preserving historical test evidence.

## Corrections

- P01/P02: production rejects `GOOGLE_ALLOWED_HOSTED_DOMAINS=*`; request admission distinguishes a new reservation from a replay. Docker builds packages in dependency order so identity does not depend on a previously built database package.
- P03: X callback consumes state before token exchange, checks current connector permission before exchange and persistence, and fences disconnect/replacement by account generation. Replacement revokes old credentials. Pending unverified logins can be disconnected. Active manual and official bindings produce one account-health row. Token refresh cannot reuse expired, uncertain or rejected grants; account/credential lock order agrees with disconnect.
- P04: manual writes preserve replies, reposts and impressions as well as likes. Timestamp comparisons use instants; pre-publication observations, negative counts and out-of-range counts are rejected. Imports record current ingestion time and `IMPORT` provenance. Event identities include scope/account/post; retries return the actual snapshot ID, preserve legacy replay identity, and reject changed content. Reservation replays cannot change requester/account/quantity/action, and only the latest applicable policy per dimension applies. Account refresh fails before admission while no execution handler exists.
- P05/P06: effective corrections drive current engagement, series and totals; historical cutoffs still see earlier revisions. An approximate metric does not invalidate a different exact metric. Raw large likes remain strings and velocity subtracts exact integers before conversion to a rate. Source/trust changes cannot silently form a velocity interval. Large portfolio/follower changes preserve integer subtraction/sums. Approximate chart rows display their declared text. Manual entry remains visible after saving an X login.
- P07: duplicate admission cannot dispatch the same report twice. Empty evidence is rejected; superseded observations are omitted. Membership loss after dispatch retains uncertain usage rather than rolling back reconciliation. Hypothesis limitations also pass claim validation. Raw OpenAI Responses message/content blocks and nested refusals are decoded; SDK convenience fields are no longer required. Live transport fails before reservation because the required cost/token/concurrency admission is incomplete; the analyst page reports disabled state.
- P08: backup files use a restrictive creation mask. Documentation now separates fixture restore/export checks from complete encrypted/key-aware recovery and deletion acceptance.

OpenAI response shape was checked against [official text-generation documentation](https://developers.openai.com/api/docs/guides/text) on 2026-10-09. This was documentation access, not a model request.

## Validation

Final validation on 2026-10-09 passed:

- `pnpm test` — all workspace packages passed, including database, identity, API and queue integration suites.
- `pnpm typecheck` — passed for web, API, worker and packages.
- `pnpm lint` — passed with zero warnings/errors.
- `pnpm build` — passed, including the Next.js production build and all package builds.
- `pnpm verify:gate` — passed; the intentional red fixture failed safely without printing secrets.
- `git diff --check` and shell syntax checks for backup/restore — passed.

Regression coverage includes offset publication cutoffs, manual metric persistence, event collisions/replays, backdated imports, correction cutoffs, large exact counter changes, callback replay/removal/disconnect, refresh-token uncertainty, concurrent report attempts and raw provider response parsing. The focused domain and config suites were rerun after the final edits and passed.

## Requirements still unfinished

These are incomplete product work, not evidence of live access:

- P00/P04: authenticated X identity, real discovery/repeated observations, provider allowances/rate/credit-expiry handling, durable collector handlers and scheduler wiring.
- P03: credential associated-data binding/key rotation and provider-verified post-authorship upgrade acceptance. Existing encrypted storage and fixtures do not establish these additional contracts.
- P04/P05: complete bounded import/UI flow, bounded/paginated analytics queries, cohort results connected to the database/API, full metric compatibility and large-count cohort/aggregate validation. The current overview still exposes a limited likes total, not the full weighted platform analytics contract.
- P06: owner browser/accessibility/responsive and multi-tab acceptance for the current screens.
- P07: durable generation jobs, versioned monetary/token/concurrency ceilings, source-generation lifecycle/cache fences, account-period reports, full evidence-linked report reading and human/live report acceptance. Live dispatch is blocked in code.
- P08: full erasure and retention/tombstones, complete data export, encrypted backup plus credential/key restore, clean install/upgrade rehearsal, licensing and public distribution.

No claims are made for live Google/X/model calls or a newly rehearsed browser, Docker deployment, backup restore or public release. No existing application database was migrated or rewritten by this review; integration tests use dedicated fixture databases. Owner confirmation is still needed for the Accounts/manual-post/Analyst browser journeys before phase acceptance.
