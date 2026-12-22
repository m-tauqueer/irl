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
- `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`; `META_APP_ID`, `META_APP_SECRET` after choosing and verifying the Meta login path.
- `AI_ENABLED`, `AI_PROVIDER` (`claude` or `openai`), `AI_MODEL`, one active `AI_API_KEY`, and `AI_LIVE_DISPATCH`. Price lists and the installation, scope and requester limits are rows in the database; see the operator AI runbook.
- Collection limits, backup destination/encryption configuration and retention settings with explicit units. Their exact variable names belong in the implemented deployment documentation.

Secrets must not use `NEXT_PUBLIC_*`, client bundles, checked-in examples or command-line values that expose them in process listings/logs. Generate actual values outside documentation; validate format/presence without printing them. Disabled optional integrations should not block deterministic/manual analytics startup. Google/domain admission and credential-encryption requirements remain mandatory for the enabled product features.

## Runbooks to implement and verify

These are expected procedures and acceptance checks, **not executable commands that already exist**. Concrete scripts/commands must be supplied and tested in the deployment phase.

### Fresh install and upgrade

Validate configuration/secrets, create the database, apply migrations once, initialize the queue schema compatibly, then start API/web/worker and check readiness. Establish the installation deployment timestamp once and preserve it across restarts/upgrades. Verify an allowed Google user receives a personal scope and can create a workspace without bootstrapping a special workspace owner from the server operator.

For upgrades, take a tested recoverable backup, review migration compatibility, quiesce affected jobs when necessary, apply migrations and deploy compatible API/worker versions. Define application rollback and forward database recovery per migration; reverting a container does not reverse a destructive migration. Avoid destructive automatic migrations on every replica startup.

### Backup and restore

Back up PostgreSQL consistently, including application state, queue jobs/reservations, deletion tombstones and relevant version/configuration metadata. Keep encrypted backups with restricted access and bounded retention. Protect a separate recoverable copy of the credential-encryption keyring and necessary installation secrets; avoid placing an unencrypted database and its decryption keys together. Choose backup cadence and recovery targets before beta; proposed daily backups require owner/operator validation.

Restore into an isolated environment with external collection/AI disabled. Restore compatible application/queue schema and key material, reapply deletion/retention rules, verify scoped read access and credential decryption, and check queued job/reservation/fence consistency. Reconcile possibly sent external requests before enabling retries; do not refund uncertain usage or replay stale work automatically. Run one deliberately authorized operation after approval/configuration permits it, then document measured recovery time and data loss. Restore must be rehearsed, not merely described.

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
| "Reconnect required" | The provider refused the grant. | History stays. Connecting a verified account again is not available yet; it waits for the real X check. |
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

### Operator AI runbook

Implemented 2026-12-22. The SQL below runs in `packages/queue/test/ai-runbook.test.ts`. No live call has been made with it.

**What is off by default.** No call is made without `AI_ENABLED=true`, a provider, model and key, `AI_LIVE_DISPATCH=true`, a current price list for that model, and an installation limit above 0 for requests, tokens, calls at once and money. The AI Analyst page says which part is missing.

**Turn it on.**

1. Read the provider's current price and data terms. Set a spend limit in the provider's own console as well.
2. Put the provider, model and key in `.env`. Keep `AI_LIVE_DISPATCH=false`. `deploy/compose.yaml` fixes `AI_ENABLED` to `false`; with Compose, add the AI variables to its shared environment for the API and the worker.
   Run the SQL with `psql -v name=value`, one `-v` for each `:name`.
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
SELECT state, count(*) AS calls, sum(reserved_tokens) AS tokens, sum(reserved_cost_micros) / 1000000.0 AS usd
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

**Restore.** Start restored systems with `AI_LIVE_DISPATCH=false`. Reservations are part of the backup, so usage after the backup is missing: lower the limits by what the provider shows.

### Incident, deletion and secret loss

Disable affected outbound work, revoke sessions/invites and provider credentials as appropriate, rotate compromised secrets and account fences, preserve sanitized audit evidence, and review exposed scopes. If encryption keys are lost, clearly report connector decryption failure and reconnect after a recovery decision; do not pretend a backup without keys provides complete service recovery. Confirm deletion cascades and ensure restored backups do not undo them.

## Beta acceptance

Required checks cover wrong-scope reads/writes, ordinary-member metering and forbidden admin actions, personal privacy, invalid Google domains, revocation, invitation races, last-owner races, OAuth callback replay/mix-up, stale refresh generations, in-flight disconnect/deletion, malformed imports, AI policy/injection failures and uncertain usage. Rehearse fresh install, upgrade/rollback strategy, encrypted backup restoration with keys, worker restart and provider outage. Each result must reference executable evidence in the eventual implementation; this DRAFT is not a completed security audit or deployment certification.


## Phase 2 review operator note

Register `APP_BASE_URL/api/v1/auth/google/callback` as the Google OAuth redirect URI. Browser traffic stays on the web origin; the Compose web service sets `API_INTERNAL_URL=http://api:3001` only for server transport. Configure the public web URL independently and use HTTPS for a company deployment. Invitation return paths are restricted and encrypted in login attempts. API request logs contain route templates, never raw invitation URLs or OAuth queries; proxies must also avoid recording these bearer values.

The application checks current allowed hosted domains on session use and production actor jobs. Domain validation does not implement continuous Google directory synchronization. Unit/JWT fixtures and offline PostgreSQL schema checks do not establish a live Google login, production deployment or concurrent application transaction proof. Current evidence and remaining operator checks are in [the review report](evidence/p02-logic-review.md).

## Existing-phase review status (2026-10-09)

Production wildcard login is rejected. Expired/uncertain/rejected refresh tokens cannot be leased again, and X login rechecks scope permission and account generation. Live model dispatch now has complete metering and stays off by default (decision 0019). Backup file creation uses umask 077; the script does not itself encrypt dumps. Key-aware encrypted recovery, retention/erasure and credential associated-data binding are still unaccepted requirements. See [review evidence](evidence/p00-p08-logic-review.md).
