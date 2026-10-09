# P00–P02 logic review handoff

Date: 2026-10-07. State: fixes implemented; final acceptance remains pending. The owner interrupted the review after it ran too long. Stop retrying blocked checks and do not start P03.

## Changes made

- Required Google expiry/issued-at/identity claims, RS256 and nonce checks; normalized issuer aliases and rejected disabled identities.
- Checked current domain policy on sessions; made expiry checks atomic, permanently revoked sessions/invites on user deactivation, and added transaction-based session rotation on reauthentication.
- Returned usable invitation links; validated recipients against persisted identities; restored removed memberships at the newly invited role; preserved higher active roles and supported owner-approved member promotion.
- Serialized workspace mutations before authorization; guarded last-owner changes in PostgreSQL; permanently revoked invitations when their issuer lost the relevant role.
- Separated refresh and AI request limits; enforced installation and configured scope/requester aggregates and actor/action-bound idempotency. Full outbound billing/token/cooldown controls remain P04/P07 work.
- Made queue insertion and application acknowledgement transactional, included scope in singleton identities, checked current authority at execution and commit, rejected unknown payload fields, and required registered handlers before success. Production has no collector handlers through P02.
- Removed false refresh acknowledgements: unavailable collection returns CAPABILITY_UNAVAILABLE without reserving or queuing work.
- Added role-aware workspace UI flows and authorized scope navigation, same-origin API proxy transport, and encrypted invitation continuation through Google sign-in.
- Corrected readiness to require all current migrations, removed hardcoded local paths from tests, protected public configuration and request logs, and corrected stale phase-completion documentation.

The versioned correction is `packages/database/prisma/migrations/20261007160000_phase2_logic_guards/migration.sql`. Existing baseline/login migrations were preserved. Prior uncommitted work was retained. This review made no commits, pushes or deployments.

## Observed checks

Earlier post-fix runs passed 50 unit/boundary cases plus 2 original cryptographic cases, and 11 actual PostgreSQL 18.4 schema/constraint assertions. Type checking, lint, backend/worker builds and the intentional-failure verification gate passed during the review.

Session rotation and the final queue handler/authorization refinements were added after that combined unit run. Their regression cases were added, but final comprehensive revalidation was not completed before interruption. Do not describe the final tree as fully tested.

`pnpm test` failed because the sandbox denied localhost PostgreSQL connections with EPERM. The dedicated fixture service is localhost:5433; this review did not mutate the existing application or sibling-project databases. A request for expanded test permissions was rejected by the sandbox policy. A disposable Unix-socket server was also prohibited. The successful offline checks use PostgreSQL single-user mode and cannot prove concurrent application transactions or pg-boss behavior.

`pnpm build` failed in the web build after successful source compilation, at TypeScript --showConfig output parsing. Direct TypeScript configuration/type checks worked; a child-process probe returned EPERM. This is consistent with the sandbox process restriction, but a complete production build still needs verification outside this environment. Do not bypass Next type checking to claim success.

The new database and worker integration cases compile but did not establish runtime correctness here. Browser journeys and live Google sign-in were not exercised.

## Next bounded action

Run one final verification pass in a normal terminal or CI with the dedicated test database available:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm verify:gate
```

Optional additional schema check, where initdb/postgres are installed: `pnpm test:db:offline`.

Then verify the two-user/two-workspace browser journey: sign-in to Personal; create a workspace; share and accept an invite; compare MEMBER versus ADMIN controls; remove/reinvite; transfer/leave with last-owner protection; reject another user's Personal scope; check independent tabs and logout. Live Google must use `APP_BASE_URL/api/v1/auth/google/callback` and remain separate from fixtures.

## Revalidation on 2026-10-07

The owner asked for this remaining check to be completed in the normal environment. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, and `pnpm verify:gate` exited 0 against PostgreSQL on 127.0.0.1:5433.

Firefox then clicked through a disposable `irl_journey` database. Unsigned Personal hid the email. The Google start link stayed on the web origin. The approved-domain error was readable. Fixture sessions, created with the application session function because the Google client id is still a placeholder, signed in two users. One user opened Personal, created Alpha and Beta, and could not leave Alpha as its only owner. The colleague accepted a member invite and an admin invite. Alpha hid invite and removal controls from the member; Beta let the admin invite a member and did not offer an admin role. The owner removed and reinvited the colleague, transferred Alpha, left, and the new only owner saw the same leave protection. A second tab stayed on Beta while Personal rejected the colleague's Personal scope. Logout hid the owner's data and left the colleague signed in.

Live Google sign-in was not exercised. Register `APP_BASE_URL/api/v1/auth/google/callback` when a real Workspace client exists. No Phase 3 implementation was started.
