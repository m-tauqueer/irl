# Security and self-hosting operations

Status: requirements and proposed runbooks, with P01/P02 foundation implementations and a current logic review. Production, restore, provider and browser acceptance remain unverified. Use `evidence/p02-logic-review.md` for current evidence; the requirements below are not a blanket implementation-completion claim. Sources checked on 2026-10-07.

Read with [architecture](ARCHITECTURE.md), [technical design](TRD.md), [provider capabilities](PROVIDER_CAPABILITIES.md), [AI specification](AI_SPEC.md), [implementation plan](IMPLEMENTATION_PLAN.md), and [decision records](decisions/README.md).

## Trust model

Application privacy isolates personal scopes from companies and workspaces from each other. A workspace `OWNER`/`ADMIN` cannot inspect a member's personal analytics, reports or connector credentials. The global installation operator can administer the database, runtime and encryption secrets, so self-hosting does **not** provide cryptographic secrecy from that operator. Document this distinction in setup and privacy materials. Database/network administrators and backup custodians require an explicit operational trust relationship.

External social providers and the configured AI processor receive only the data needed and permitted for the requested operation. Membership in an application workspace does not establish a platform account role or permission for third-party AI processing. Public visibility of a post does not remove acquisition, retention or redistribution restrictions.

## Authentication and admission

V1 uses Google login only, with an installation-configured allowlist of verified Google Workspace hosted domains. There is no email/password fallback and no per-workspace admission-domain override. Any eligible authenticated user receives a private personal scope, may create a workspace and become its `OWNER`, or may join through an authorized invite. Login itself is not invite-only; workspace joining is.

Use Google's stable `sub` as the login identity. Verify signature, issuer, configured audience, expiry and flow-specific CSRF/state/nonce protections server-side. Validate the token's `hd` claim against the installation allowlist: an email suffix or client-side `hd` hint is insufficient. Google's [token verification guide](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) documents this distinction. Do not automatically merge accounts based only on email; linking an existing identity requires proof of control.

Missing/invalid domains reject admission. Existing sessions must also be invalidated or denied if the operator changes admission policy to exclude them. Model provider auth failures and Google outages as explicit authentication failures; do not introduce a hidden password bypass. Specify an operator-controlled recovery/configuration process for deployment mistakes before beta, keeping application workspace ownership independent of server-operator identity.

Google hosted-domain validation at login is not continuous directory synchronization. An employee's removal from Google Workspace does not, by itself, establish immediate application-session revocation. V1 must expose application deactivation/session revocation and document its operator process; directory-driven automatic offboarding remains future work unless explicitly implemented and tested.

Use opaque high-entropy session cookies backed by revocable database sessions. Proposed initial lifetimes are seven days absolute and twelve hours idle; these require validation in implementation. Company deployments must use HTTPS; cookies are Secure on the configured HTTPS public web origin, HttpOnly, narrowly scoped and SameSite=Lax for the Google redirect flow. Local HTTP development does not set Secure. Store session-token hashes, rotate on authentication, and revoke on logout, user deactivation and compromise. Check revocation and current membership at API authorization time; long-lived JWT role claims must not substitute for current membership.

## Scope and role enforcement

Scope-local analytics/data APIs use `/api/v1/scopes/:scopeId/...`; workspace management uses `/api/v1/workspaces/:scopeId/...` with the same workspace scope identity. Every route resolves authorization on the server. The scope selector is a convenience, not proof of authorization. Carry scope identity through query services, database relations, job payloads, imports, caches, AI evidence/report retrieval and exports. A guessed account/post/report/job ID must not bypass its owning scope.

- Personal scope: only its owning user has application access and connector administration.
- Workspace `OWNER`/`ADMIN`: connector and workspace settings management, member/invite administration according to [technical design](TRD.md), and permitted analytics operations.
- Workspace `MEMBER`: view analytics and request refresh/new AI reports within the same caps. Membership confers no connector/settings administration or provider-secret access.
- Installation operator: global provider/AI/domain/limit/secret configuration through protected deployment configuration; this is not an extra workspace membership role.

Use database uniqueness and scoped foreign-key invariants in addition to service checks. Prevent last-owner removal/demotion atomically with concurrency-safe locking or equivalent serialization. Recheck authorization when a queued user-requested operation executes; removed members and disabled scopes cannot rely on permissions captured at enqueue time. Scheduled system operations use an explicit scope-bound principal and the same account/policy/budget checks.

Proposed workspace invitations bind a specific email and expire after seven days. Generate unpredictable single-use tokens, store only a hash, and consume atomically with membership creation. Acceptance requires eligible Google-domain admission and matching verified identity/email according to the validated identity policy. Handle forwarded, replayed, expired, revoked and concurrently accepted invitations. Revoke outstanding invitations when their workspace or inviter loses authority; avoid account enumeration in errors.

## Social identity and OAuth

A globally unique verified social profile belongs to one immutable owning scope. Disconnect does not free that identity for another scope, transfer historical data or make personal data visible to a company. V1 has no transfers/cross-scope history reuse. A conflict returns a generic ownership error without exposing another scope or user. Manual handles/URLs remain unverified and cannot squat a verified global identity.

Keep installation application credentials separate from user/account access and refresh tokens. `ScopeAccount` holds immutable ownership/identity; a replaceable source binding and versioned credential record hold the collection mechanism. Reconnection must prove the same external identity, including namespace and account/page type. If the attempt names an account, a different provider identity is denied and creates nothing. A new account is created only when the user starts a connection with no frozen account id.

OAuth authorization requests use unguessable, short-lived, single-use state bound to the initiating session, owning scope, provider, account operation and exact redirect URI. Use PKCE where supported and validate provider/issuer to prevent mix-up. Before starting **and** completing the callback, recheck the user's current connector-management permission. Callback data cannot select an arbitrary workspace or overwrite a foreign account. Do not put raw secrets or account history in state. Follow the [OWASP OAuth guidance](https://cheatsheetseries.owasp.org/cheatsheets/OAuth2_Cheat_Sheet.html).

Request only scopes necessary for analytics; publishing permissions need a demonstrated provider requirement and a documented exception, not inherited Postiz defaults. Record granted permissions/account type, expiry and capability verification separately. Verify official roles for LinkedIn pages and the selected Meta login path. A token refresh cannot upgrade capabilities unless the new grant actually permits them.

## Encryption and refresh races

Encrypt account access/refresh credentials using an authenticated envelope with AES-256-GCM, a dedicated random 256-bit encryption key and a fresh unique nonce per encryption. Bind scope/account/provider/credential version as authenticated associated data. Store ciphertext, nonce, tag and key identifier; fail closed on authentication failure. The encryption secret is distinct from session-signing material, database passwords, app credentials and AI keys.

Never persist plaintext tokens in rows, jobs, analytics JSONB, audit logs, exported files or error traces. Decrypt only in the worker/service path that needs the provider call; frontend clients and workspace members never receive credential values. Encrypt backups separately, because snapshots and metadata are private even when tokens are encrypted.

Use a durable account lock or equivalent PostgreSQL coordination plus credential-generation checks for refresh. If two workers race, a stale result must not overwrite rotated tokens. Each job carries a source/account fence and expected credential generation; reload/reconcile a changed generation safely rather than using stale credentials. Disconnect, reconnect, deletion and scope disablement increment fences. Check immediately before an external call and before committing its result. A request already sent may complete, but its stale response must not resurrect data or credentials.

Rotation retains needed key versions until records and permitted backups have been re-encrypted or expired. Restoration requires the matching encryption key material; a database-only restore can recover charts while leaving every connector unusable. Keep a separate protected recovery copy and test restoration without exposing keys. Compromise response revokes provider tokens, rotates installation app/AI/session secrets as applicable, and audits affected source versions.

## Metering and input boundaries

Manual, scheduled, retried and member-requested refreshes all use one durable collection path and budget checks. Before each external request, including retries, reserve conservative installation, scope, and requester allowance, and enforce account cooldown plus provider limits, in that same admission. Role names do not bypass caps. API balance/deduplication observations inform reconciliation, not permission to overspend. Promotional X collection stops on unusable credits; no auto-recharge or silent paid upgrade occurs.

AI generation uses [shared reservations](AI_SPEC.md) before every attempt. Unknown timeouts remain reserved until reconciled; zero/unconfigured ceilings disable paid calls. Members may generate within those ceilings, with per-requester rate/concurrency limits and shared workspace/installation limits. Persist denials and usage without leaking private report text across scopes.

Bound import size, row count, nesting, text lengths and processing time. Validate types, external IDs, timestamps and account ownership/visibility. Archive ingestion must select only relevant files, guard path traversal/decompression bombs and avoid importing DMs/address books by default. Never fetch arbitrary user-supplied URLs server-side to scrape metrics. Any later permitted fetcher needs SSRF protections, bounded redirects and verified provider host rules.

Render provider/AI text as untrusted content; escape HTML and sanitize supported Markdown. Protect mutating APIs from CSRF, constrain CORS to configured application origins, and enforce backend permission checks regardless of frontend controls. Rate-limit login callbacks, invitations, imports, refresh and AI request routes. Use parameterized queries and safe structured job payloads.

## Data lifecycle and audit

Refresh recovery must also handle uncertain provider outcomes: a timeout may have rotated a one-use token. Use lease-owner/epoch fencing as well as credential/account generations. Do not automatically replay the old token after lease expiry; follow documented provider recovery or request reconnection. A captured successful response retries persistence rather than repeating refresh. See [TRD](TRD.md).

### Current behavior (2026-12-22, decision 0020)

- **Erase:** Settings, "Erase my Personal data" for the person, "Erase this workspace" for the owner. It removes everything stored for the scope at once. What stays, and why, is in [decision 0020](decisions/0020-erasure-and-restore.md).
- **Export:** Settings, "Download export": members with their addresses, accounts, posts, every reading, reports, imports, runs and usage as one JSON file. Former members, invitations and activity are for owners and admins. Saved logins, keys, sessions and queue records are left out, and the file lists what was left out.
- **Disconnect:** stops collection and revokes the saved login here. History stays. The platform is not told.
- **A connecting admin who leaves:** loses access. The workspace keeps its data and its connection, also after that person erases themselves.
- **Hourly sweep in the worker:** sign-in and connection attempts one day after they expire; sessions and invitations 30 days after they end; unconfirmed import previews when they expire; raw rows of committed imports after 30 days; provider answers left by failed runs after one day.
- **Delete a report:** the person who asked for it, or an owner or admin. Its text and evidence go; its request without evidence, the usage rows and one audit record stay ([decision 0029](decisions/0029-report-handling.md)). A restore of an older backup brings the report back: delete it again. The audit records written after that backup are lost with it, so note such deletions if they matter.
- **Kept until the scope is erased:** counts, posts, reports nobody deleted, and audit records. There is no automatic age limit for them.
- **Finished queue jobs** hold ids only and are deleted by pg-boss after its own period, 7 days by default.
- **Not available:** erasing one account or one post, an automatic answer to a platform's removal request, and age limits per platform. X asks for removal within 24 hours of a written request; today that means erasing the scope. LinkedIn's limits are open and its collection is off.

### Requirements

Disconnect stops collection and invalidates credentials/jobs; retain previous observations only within recorded provider policy and user expectations. Deletion is a distinct confirmed operation with an explicit cascade over credentials, source bindings, posts, snapshots, analysis caches, reports and evidence. Retention expiry and provider takedown/deletion requests may require earlier removal. Clarify backup expiry and restore-time reapplication of deletion tombstones; backups must not silently restore deleted live data.

[Provider capabilities](PROVIDER_CAPABILITIES.md) identifies LinkedIn's unresolved personal-statistics retention and AI classifications. Block affected ingestion/processing until resolved. Keep deletion and retention schedules source-aware; a single indefinite-retention default is inadequate. Apply policy changes to existing stored/queued/report data as required, not only newly connected accounts.

Audit actor, scope, action, target identifier, timestamp, outcome and safe reason codes for membership/role/invite changes, OAuth operations, disconnect/deletion, refresh, AI generation, quota denials, key/config changes and restore operations. Logs must redact credentials, authorization headers, cookies, login/invite codes, raw prompts/responses and private post/comment text. Workspace audit access never includes another scope's records. Define log/backup retention and review scope before beta; no existing log infrastructure is implied.

## Proposed deployment contract

Target a reproducible Docker Compose installation with Next.js web, NestJS API, a dedicated durable worker and PostgreSQL. Prisma manages application migrations; pg-boss uses PostgreSQL for durable jobs. No Redis, Temporal, billing service or compulsory external analytics warehouse is required. Pin versions during implementation and record migration/queue-library compatibility.

Expose the web/API through a TLS reverse proxy; do not expose PostgreSQL publicly. Separate migration privileges from routine runtime credentials where practical, restrict secrets to required services, and run containers with minimal filesystem/network privileges. Image readiness must wait for expected schema/configuration, not merely an open port. Worker readiness additionally checks durable queue connectivity and compatible account/policy generations.

Implemented names are in the repository `.env.example`. The API and worker refuse to start when a critical value is missing or invalid. `PAID_COLLECTION_ENABLED` defaults off. `AUTO_RECHARGE=true` is rejected. Workspace settings such as cooldown and collection enablement are not environment variables.

- `APP_BASE_URL`, `API_BASE_URL`, `API_INTERNAL_URL`, `DATABASE_URL`, `NODE_ENV`, `INSTALLATION_DEPLOYED_AT`.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_ALLOWED_HOSTED_DOMAINS`.
- `SESSION_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `CREDENTIAL_ENCRYPTION_KEY_ID`; optional `CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS` (`id:base64key,…`) holds retired keys for decryption only. The credential envelope is version 2: key id in the header, AES-256-GCM, associated data binding scope, account, credential id, provider, credential version and field. `pnpm --filter @ca/worker credentials:reencrypt` moves rows to the active key and reports `remaining`; retire a key only at `remaining=0`. Legacy unbound rows are readable only by that command.
- `X_CLIENT_ID`, `X_CLIENT_SECRET`, and whichever separately documented application-key fields the chosen X OAuth flow needs. Do not overload these with a browser cookie or a user's access token.
- `X_LIVE_READS`: the separate switch for reading X, off by default; see the operator X runbook.
- `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`; `META_APP_ID`, `META_APP_SECRET` after choosing and verifying the Meta login path.
- `AI_ENABLED`, `AI_PROVIDER` (`claude` or `openai`), `AI_MODEL`, one active `AI_API_KEY`, and `AI_LIVE_DISPATCH`. Price lists and the installation, scope and requester limits are rows in the database; see the operator AI runbook.
- Collection limits, backup destination/encryption configuration and retention settings with explicit units. Their exact variable names belong in the implemented deployment documentation.

Secrets must not use `NEXT_PUBLIC_*`, client bundles, checked-in examples or command-line values that expose them in process listings/logs. Generate actual values outside documentation; validate format/presence without printing them. Disabled optional integrations should not block deterministic/manual analytics startup. Google/domain admission and credential-encryption requirements remain mandatory for the enabled product features.

## Runbooks to implement and verify

Sections that say "Implemented" describe commands that exist and are tested. The others are requirements.

### Fresh install and upgrade

Validate configuration/secrets, create the database, apply migrations once, initialize the queue schema compatibly, then start API/web/worker and check readiness. Establish the installation deployment timestamp once and preserve it across restarts/upgrades. Verify an allowed Google user receives a personal scope and can create a workspace without bootstrapping a special workspace owner from the server operator.

For upgrades, take a tested recoverable backup, review migration compatibility, quiesce affected jobs when necessary, apply migrations and deploy compatible API/worker versions. Define application rollback and forward database recovery per migration; reverting a container does not reverse a destructive migration. Avoid destructive automatic migrations on every replica startup.

### Backup and restore

Implemented 2026-12-22 and rehearsed by `packages/queue/test/recovery.test.ts`: a real encrypted file, a new database, the operator commands and the built worker.

**Keep three things apart.** A restore needs all of them:

1. the backup files;
2. the backup passphrase;
3. the credential keys (`CREDENTIAL_ENCRYPTION_KEY`, its id, and any previous keys) with the rest of `.env`.

The backup never holds 2 or 3. `backup.sh` refuses a passphrase file inside the backup directory. If the credential keys are lost, all counts come back but every saved login is unreadable.

**Back up.** Create the passphrase once, as in the [installation guide](SELF_HOST.md#back-up); never replace it while backups made with it exist. Then, from `deploy/`:

~~~sh
BACKUP_DIRECTORY=/srv/irl-backups BACKUP_PASSPHRASE_FILE=/etc/irl/backup-passphrase docker compose run --rm ops backup.sh /backups
~~~

Without Compose, set `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` and `BACKUP_PASSPHRASE_FILE`, and run `scripts/backup.sh DIRECTORY`. It needs PostgreSQL 18 client tools and GnuPG. irl may keep running.

Three files are written, readable by their owner only:

- `NAME.dump.gpg`: the whole database, queue included, encrypted with AES-256 by GnuPG. The script reads it back before it reports success.
- `NAME.manifest`: time, checksum, PostgreSQL version, migrations and the ids (not the values) of the credential keys.
- `NAME.erasures`: random ids of erased scopes. No content.

Copy all three to another machine. Nothing schedules backups: use cron, daily at least. **Data entered after the backup began is lost in a restore**, so the interval is the most you can lose.

**Restore.** Use a new, empty database. Do not start irl first.

1. If the old database still runs, stop irl and write the newest erasure list next to the backups:

~~~sh
export BACKUP_DIRECTORY=/srv/irl-backups BACKUP_PASSPHRASE_FILE=/etc/irl/backup-passphrase
docker compose stop web api worker
docker compose run --rm ops erasures.sh | sudo tee /srv/irl-backups/NEWEST.erasures
~~~

2. Start only PostgreSQL under a new project name, which gives it a new volume and leaves the old one untouched. Restore with **every** erasure list you have. The name is kept in `.env`, so later commands find the restored database. Replace an earlier `COMPOSE_PROJECT_NAME` line instead of adding a second.

~~~sh
docker compose down
echo 'COMPOSE_PROJECT_NAME=irl-restored' >> .env
docker compose up -d postgres
docker compose run --rm ops restore.sh /backups/NAME.dump.gpg --erasures /backups/NEWEST.erasures
~~~

3. Read what it prints: how old the data is, the credential key ids it needs, and any workspace without an owner who can sign in.
4. Set the same credential keys in `.env`, then `docker compose up -d`. The migrate step brings an older backup up to date.
5. Sign in. Compare the newest readings with what you expect. Remove people who left after the backup and disconnect accounts that were disconnected after it: both came back. Lower limits by what the providers' own usage pages show since the backup.
6. Check and end the hold:

~~~sh
docker compose exec worker pnpm --filter @ca/worker outbound:status
docker compose exec worker pnpm --filter @ca/worker outbound:resume
~~~

The restore refuses a database that is not empty, a damaged or changed file, a backup from a newer irl or PostgreSQL, and a missing, empty or shortened erasure list. It runs in one transaction: if anything fails, the database stays empty.

**The hold.** After a restore, no provider or model is called, whatever the switches say. Nothing is planned, requests are refused with the reason, and a database rule refuses to mark a counted call as sent. Google sign-in still works; it is needed to look at the result. `outbound:resume` refuses while a saved login cannot be opened. If its key is lost for good, `node apps/worker/dist/outbound.js resume --forget-unreadable` removes those logins and marks their accounts "reconnect required". `outbound:hold` sets the same hold by hand, for example in an incident.

**What does not run again.** Work that waited at the backup is closed, because it may have finished afterwards. Calls that were open count as possibly charged. All sessions and open invitations end. Due collection is planned once after the hold.

**Backups and erased data.** A backup keeps what was in it, including data erased later. It cannot be edited.

- Delete backups on a schedule; 30 days is a sensible start. Until the last backup from before an erasure is gone, the data still exists and the operator can read it.
- Never delete the newest erasure list, and keep it with every copy of the backups. An erasure that is in no list you still have comes back with an old backup. The API log line `"outcome":"erased"` holds the same id, so a list can be completed by hand: add `WORKSPACE,ID,2026-12-22T10:00:00.000Z` before the last line and raise the number in the last line, `end,N`.
- Copies made by other tools, such as disk snapshots, are outside all of this.

**Measured** on one laptop: 300,000 readings, a 31 MB file: backup 3.5 s, restore with one erasure 4.6 s. See `docs/evidence/p08.md`. These are not promises.

### Worker recovery and provider outage

Terminate/restart a worker in verification and demonstrate that durable jobs resume without duplicate snapshots, stale credential writes or foreign-scope data. Recheck subject/source generations, membership for user jobs, policies and budgets on resumed work. [pg-boss](https://github.com/timgit/pg-boss) supplies durable queue primitives; it does not make external provider requests or business writes exactly once.

For throttling/outage, use bounded backoff and provider reset headers, maintain visible last-success/failure/freshness state and allow manual observations where applicable. Balance exhaustion pauses automated X calls. Credential revocation requests reconnection by authorized users; do not silently scrape as recovery.

### Operator diagnosis

Implemented 2026-12-22. The states below are produced by `apps/api/test/restart.test.ts` and `packages/queue/test/`. Start with `GET /api/v1/ready`: it answers 200, or 503 with `database`, `migration` and `queue` each true or false.

| What you see | What it means | What to do |
| --- | --- | --- |
| `/ready` says `database: false`; pages say the service is unavailable | PostgreSQL cannot be reached. The API and worker keep running and reconnect by themselves. | Start PostgreSQL. No restart of irl is needed. |
| `/ready` says `migration: false` | The database is older than this version. | Run the `migrate` service, then check again. |
| A log line with `"outcome":"connection_lost"` | A connection dropped. At most one line per ten seconds and process. `database_error` instead means a background query was refused: read the PostgreSQL log. | Nothing if it stops. |
| "Collection overdue", or jobs stay waiting | No worker is running, or it was killed during a job. A killed worker's job is given out again after its expiry (5 minutes) and the next check (1 minute). | Check that the worker is up. Use the waiting-work query. |
| "On hold" | The provider asked for a pause (HTTP 429). | Wait. Nothing is sent before the time shown. |
| "Reconnect required" | The provider refused the grant. | History stays. Choose "Connect X again", then "Check this login"; see the operator X runbook. |
| "Paused by the usage allowance" | The allowance is used up, expired, not recorded, or a limit is 0. | Record a new allowance only if you hold one. Nothing is bought. |
| A report failed with "AI off" or "limit reached" | A switch or a ceiling stopped it before a call. | See the operator AI runbook. |
| `UNCERTAIN` usage | A call was sent and its answer was lost. It stays counted in full. | Compare with the provider's usage page. |

~~~sql
-- runbook:waiting-work
SELECT kind, state, count(*) AS jobs, min(created_at) AS oldest FROM application_jobs WHERE state IN ('PENDING', 'RUNNING') GROUP BY kind, state ORDER BY oldest;
~~~

~~~sql
-- runbook:recent-failures
SELECT purpose, failure_reason, count(*) AS runs, max(finished_at) AS latest FROM collection_runs
WHERE state = 'FAILED' AND finished_at > now() - interval '1 day' GROUP BY purpose, failure_reason ORDER BY latest DESC;
~~~

After the start messages, logs are one JSON object per line: service, operation id and outcome, with an error class for a failure. They never hold a token, a key, a request body or post text. Give the `x-operation-id` response header of a failed request to find its line.

**Measured limits** (`apps/api/scripts/measure-load.mjs`, one laptop, short runs): see `docs/evidence/p08.md`. One API process answers readers through 8 database connections, so more readers wait longer rather than fail. One worker takes about two collection jobs a second; a job is one provider call for one account.

### Operator X runbook

Implemented 2026-12-22, decision [0023](decisions/0023-live-x-read-gate.md). The SQL runs in `packages/queue/test/x-live.test.ts`. **No live read has been made with it.**

**What it does.** irl can send X two read requests, both about the connected account itself: its profile with follower counts, and its five newest posts with their counts, without replies and reposts, published since the installation's start time (`INSTALLATION_DEPLOYED_AT`). It cannot post, search or read anyone else.

**What is off by default.** Nothing is read without all of these: a saved X login, `X_LIVE_READS=true`, `PAID_COLLECTION_ENABLED=false`, a recorded free allowance that has not expired and with recharge seen off, and a unit limit above 0.

**The most it can cost.** By X's published standard prices a profile is US$0.010 and a post US$0.005. One irl unit is US$0.001.

| Step | Units |
| --- | --- |
| Check the login | 10 |
| First reading of up to five posts | up to 25 |
| First follower count | 10 |
| Second reading, four hours later | up to 25 |
| **The whole test** | **70, or US$0.07** |

Every call counts at its maximum here, even when X returns fewer posts. The code never spends more than 140 units (US$0.14) on X in total, whatever you record. Prices are from [X's pricing page](https://docs.x.com/x-api/getting-started/pricing), read on 2026-12-22; your console has the last word. The token request that renews a login has no published price.

**Before you start.**

1. Open X's developer console. Confirm with your own eyes: there are free credits, they last beyond the test, and auto-recharge is off. Set a spending limit of zero or the smallest possible if the console offers one. If you are unsure of any of these, stop here. If you also hold purchased credits, X spends the free ones first and then those; irl cannot tell them apart.
2. The app needs read permission and the callback address `APP_BASE_URL/api/v1/oauth/callback`. `X_CLIENT_ID` and `X_CLIENT_SECRET` are in `.env`. Keep `X_LIVE_READS=false`.
3. **You need at least one original post, not a reply or repost, published after the installation's start time.** The preflight prints that time. Without such a post both readings use their units and store nothing. Publish one first if necessary.
4. Back up, then update: run the migrate step and restart. From a source checkout: `pnpm build`, then `DATABASE_URL` in the shell and `pnpm --filter @ca/database db:migrate`.

**Record the free credits.** `units` is the size of this test, not your balance: never enter the balance. `expires_at` is the date the console shows. Running this says that you have just seen auto-recharge switched off. With Compose: `docker compose exec -T postgres psql -U irl -d irl -v units=70 -v expires_at=2027-02-01T00:00:00Z < step.sql`. Without Compose: `psql "$DATABASE_URL"` with the same `-v` values and file.

~~~sql
-- runbook:x-allowance
INSERT INTO provider_allowances (id, provider, funding, total_units, expires_at, recharge_off_checked_at, pricing_version, evidence_source)
VALUES (gen_random_uuid(), 'x', 'FREE_GRANT', :units, :'expires_at', now(), 'x-standard-2026-12-22', 'OPERATOR');
~~~

**Set the limit.** Also with `-v units=70`. It replaces the installation's limit row and keeps the AI limits.

~~~sql
-- runbook:x-limits
INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, ai_rate_card_version, effective_version)
SELECT gen_random_uuid(), COALESCE(last.enabled_collectors, '[]'), COALESCE(last.manual_cooldown, '15 minutes'), COALESCE(last.refresh_request_limit, 0), :units,
       COALESCE(last.ai_request_limit, 0), COALESCE(last.ai_token_limit, 0), COALESCE(last.ai_concurrency_limit, 0), COALESCE(last.ai_cost_limit_micros, 0), last.ai_rate_card_version, COALESCE(last.effective_version, 0) + 1
FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT * FROM usage_policies WHERE scope_id IS NULL AND user_id IS NULL ORDER BY effective_version DESC, id LIMIT 1) last ON true;
~~~

**Switch it on and run the test.**

1. Run the preflight. It asks the database only, prints yes or no per condition, and shows no secret. Only the switch, and the login if you have none yet, should say no.

~~~sh
docker compose exec worker pnpm --filter @ca/worker x:preflight      # Compose
node --env-file=.env apps/worker/dist/x-live.js preflight            # from a source checkout
~~~

2. Set `X_LIVE_READS=true` and restart the API and the worker (`docker compose up -d api worker`).
3. In irl, open Accounts. On your handwritten X account choose "Connect X" and approve. This costs nothing. A login saved before this version has no recorded end, so connect again.
4. Run the preflight again. It must say `READY`.
5. Within two hours choose "Check this login" on the same account. X says whose login it is, and the account becomes verified. If you had entered posts by hand, you can match them here; that costs 25 more units, so it does not fit into 70.
6. Leave the worker running. Within about three minutes it reads the posts and the followers. About four hours later it reads the posts again. **Do not press "Refresh now"** during the test: it uses the units meant for the second reading.
7. Open a post: it must show two readings with different times. Run the usage query below and compare it with X's usage page.
8. Set `X_LIVE_READS=false` and restart both services, unless you want to continue. With 70 units used, irl reads nothing more in any case.

**See usage.** The request ids are X's own and help to compare.

~~~sql
-- runbook:x-usage
SELECT budget_reservations.purpose, budget_reservations.state, reserved_quantity AS units, request_attempts.dispatched_at, request_attempts.outcome, rate_limit_metadata ->> 'requestId' AS x_request_id
FROM budget_reservations LEFT JOIN request_attempts ON request_attempts.id = request_attempt_id
WHERE allowance_type = 'provider' ORDER BY budget_reservations.created_at;
~~~

**Stop.** Set `X_LIVE_READS=false` and restart both services. To stop at once without a restart, disable the allowance. "Disconnect" on the account also ends its reading. A request already sent cannot be recalled.

~~~sql
-- runbook:x-stop
UPDATE provider_allowances SET disabled_at = now() WHERE provider = 'x' AND disabled_at IS NULL;
~~~

**When something goes wrong.**

- **X asks for payment (402) or reports its monthly cap:** irl stops every X allowance by itself and reads nothing more. Pay nothing. Record a new allowance only if the console shows new free credits.
- **An answer was lost** (timeout, X error 5xx, killed worker): the call counts in full, and nothing more is sent to X until you have looked at X's usage page and run `x:count-lost-calls` (or `node --env-file=.env apps/worker/dist/x-live.js count-lost-calls`). irl never repeats such a call by itself. The lost units leave too few for the second reading in a 70-unit test, so raise the limit to 140 as described next.
- **"Reconnect required":** X refused the login, or renewing it failed. Choose "Connect X again", then "Check this login". It must be the same profile. This costs 10 units, so raise the limit first: run the stop step above, then both recording steps with `units=140`. The limit counts everything used so far. That is the end of the range: the code refuses more.
- **No connection to X:** nothing was sent and nothing counts. The next planned run tries again.

- **After restoring a backup:** X calls made after that backup are missing from the count, and an allowance stopped since then is active again. Run the stop step before `outbound:resume`, and record a new allowance and limit lowered by what X's usage page shows.

**What stays true.** X data is never sent to an AI provider: once an account is verified, irl refuses AI reports about it, its hand-entered posts included. Use a separate handwritten account for those. A post that disappears from X's list is not marked as deleted, because absence proves nothing; its old readings stay. If X or a person asks you in writing to remove content, you have 24 hours: today that means erasing the scope.

### Operator AI runbook

Implemented 2026-12-22. The SQL below runs in `packages/queue/test/ai-runbook.test.ts`. The 48 live OpenAI calls of 2026-12-22 used invented data in a separate checkout on a throwaway database ([evidence](evidence/p07.md)); no run of these steps on a real installation is recorded.

**What is off by default.** No call is made without `AI_ENABLED=true`, a provider, model and key, `AI_LIVE_DISPATCH=true`, a current price list for that model, and an installation limit above 0 for requests, tokens, calls at once and money. The AI Analyst page says which part is missing.

**Turn it on.**

1. Read the provider's current price and data terms. Set a spend limit in the provider's own console as well.
2. Set `AI_ENABLED=true` and the provider, model and key in `.env`. Keep `AI_LIVE_DISPATCH=false`. Compose passes these variables to the API and the worker.
   Run the SQL with `psql -v name=value`, one `-v` for each `:name`. With Compose: `docker compose exec -T postgres psql -U irl -d irl -v name=value < step.sql`.
   Whenever a step below says to restart, use `docker compose up -d api worker`. `docker compose restart` keeps the old settings, so AI would stay on after you turned it off.
3. Record the price list. Prices are in millionths of a US dollar per million tokens, so 5 USD is `5000000`. Use the highest input and output price that can apply. `valid_until` forces a review: after it, reports stop.

~~~sql
-- runbook:price-list
INSERT INTO ai_rate_cards (id, provider, model, version, currency, input_micros_per_million_tokens, output_micros_per_million_tokens, valid_until)
VALUES (gen_random_uuid(), :'provider', :'model', :'price_version', 'USD', :input_price, :output_price, :'valid_until');
~~~

4. Set the installation limits. A new row replaces the previous one and keeps its refresh limits. Money is in millionths of a US dollar.

~~~sql
-- runbook:limits
INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, provider_unit_limit, ai_request_limit, ai_token_limit, ai_concurrency_limit, ai_cost_limit_micros, ai_rate_card_version, effective_version)
SELECT gen_random_uuid(), COALESCE(last.enabled_collectors, '[]'), COALESCE(last.manual_cooldown, '15 minutes'), COALESCE(last.refresh_request_limit, 0), COALESCE(last.provider_unit_limit, 0),
       :requests, :tokens, :calls_at_once, :money, :'price_version', COALESCE(last.effective_version, 0) + 1
FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT * FROM usage_policies WHERE scope_id IS NULL AND user_id IS NULL ORDER BY effective_version DESC, id LIMIT 1) last ON true;
~~~

5. Set `AI_LIVE_DISPATCH=true` and restart the API and the worker. Request one report for an account with hand-entered counts and check it against the provider's usage page.

**Limits.** They count from the first call and never reset; add a policy row to allow more. A waiting or running call counts at the most it could cost. A finished call counts at the tokens the provider reported. A scope or person can have a stricter row (`scope_id` or `user_id`), and that row needs every AI limit above 0 too.

**See usage.**

~~~sql
-- runbook:usage
SELECT state, sum(reserved_quantity) AS calls, sum(reserved_tokens) AS tokens, sum(reserved_cost_micros) / 1000000.0 AS usd
FROM budget_reservations WHERE allowance_type = 'ai_attempt' GROUP BY state ORDER BY state;
~~~

`UNCERTAIN` means the answer was lost after sending, for example in a timeout or crash. The full amount stays counted and the call is not repeated. Compare it with the provider's usage page. There is no command that refunds it; if it was not charged, allow for it in the next limit.

**Turn it off.** Set `AI_LIVE_DISPATCH=false` and restart both services. To stop at once without a restart, disable the price list; waiting reports then end without a call. A call already sent cannot be recalled.

~~~sql
-- runbook:stop
UPDATE ai_rate_cards SET disabled_at = now() WHERE disabled_at IS NULL;
~~~

**Switch provider or model.** Change the variables, record a price list for the new model, add limits that name it, and restart. Waiting reports end with "settings changed". Stored reports keep their provider's name and stay readable; they are not reused for the new model.

**Rotate the key.** Replace `AI_API_KEY`, restart both services, then revoke the old key. The key is never stored in the database, in a job or in a log.

**What is never sent.** Accounts with any official platform data are refused whatever the settings are. Names, handles, links, post text and ids are not in the request.

**Restore.** A restored system makes no call until `outbound:resume` (see Backup and restore). Reservations are part of the backup, so usage after the backup is missing: lower the limits by what the provider shows.

### Incident, deletion and secret loss

Disable affected outbound work, revoke sessions/invites and provider credentials as appropriate, rotate compromised secrets and account fences, preserve sanitized audit evidence, and review exposed scopes. If encryption keys are lost, clearly report connector decryption failure and reconnect after a recovery decision; do not pretend a backup without keys provides complete service recovery. Confirm deletion cascades and ensure restored backups do not undo them.

## Beta acceptance

Required checks cover wrong-scope reads/writes, ordinary-member metering and forbidden admin actions, personal privacy, invalid Google domains, revocation, invitation races, last-owner races, OAuth callback replay/mix-up, stale refresh generations, in-flight disconnect/deletion, malformed imports, AI policy/injection failures and uncertain usage. Rehearse fresh install, upgrade/rollback strategy, encrypted backup restoration with keys, worker restart and provider outage. Each result must reference executable evidence in the eventual implementation; this DRAFT is not a completed security audit or deployment certification.


## Phase 2 review operator note

Register `APP_BASE_URL/api/v1/auth/google/callback` as the Google OAuth redirect URI. Browser traffic stays on the web origin; the Compose web service sets `API_INTERNAL_URL=http://api:3001` only for server transport. Configure the public web URL independently and use HTTPS for a company deployment. Invitation return paths are restricted and encrypted in login attempts. API request logs contain route templates, never raw invitation URLs or OAuth queries; proxies must also avoid recording these bearer values.

The application checks current allowed hosted domains on session use and production actor jobs. Domain validation does not implement continuous Google directory synchronization. Unit/JWT fixtures and offline PostgreSQL schema checks do not establish a live Google login, production deployment or concurrent application transaction proof. Current evidence and remaining operator checks are in [the review report](evidence/p02-logic-review.md).

## Existing-phase review status (2026-10-09)

Production wildcard login is rejected. Expired/uncertain/rejected refresh tokens cannot be leased again, and X login rechecks scope permission and account generation. Live model dispatch now has complete metering and stays off by default (decision 0019). Encrypted recovery, the retention sweep and erasure were added on 2026-12-22 (decision 0020); credential binding on 2026-12-21. See [review evidence](evidence/p00-p08-logic-review.md).
