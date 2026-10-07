# P00.S01.T01 — Postiz pin and inspect (Subagent A)

Date: 2026-10-07. Inspection only. No files under `/home/tauqueer/Desktop/Work/postiz-app` were modified. No upstream code was copied into irl. Dependencies were not installed. Postiz was not run. No provider API was called, so this review does not establish live X, LinkedIn, or Instagram access, free-tier eligibility, or current platform policy.

## Checkout pin

| Check | Result |
| --- | --- |
| `git rev-parse HEAD` | `22c034188092be11576190a05a82563a53efed9a` (matches the required pin) |
| Branch | Detached. `git rev-parse --abbrev-ref HEAD` is `HEAD`. `git symbolic-ref -q HEAD` fails. `git status` reports `HEAD detached at 22c0341`. |
| Cleanliness | Clean. `git status` says `nothing to commit, working tree clean`. `git status --porcelain=v1` is empty. |
| Shallow | Yes. `git rev-parse --is-shallow-repository` is `true`. `.git/shallow` exists and contains only that same SHA. |
| Remote | `origin` fetch and push: `https://github.com/gitroomhq/postiz-app.git` |
| HEAD commit | Merge pull request #2210, `Enno Gelhaus`, `2026-10-06 13:03:05 +0200` |

`SOURCE_PROVENANCE.md` states the local checkout is clean, shallow, and detached at this commit, with upstream `https://github.com/gitroomhq/postiz-app.git`. Those checkout claims match this inspection.

## License files opened

- `/home/tauqueer/Desktop/Work/postiz-app/LICENSE` is present. First identifying lines:

```
                    GNU AFFERO GENERAL PUBLIC LICENSE
                       Version 3, 19 November 2007

 Copyright (C) 2007 Free Software Foundation, Inc. <https://fsf.org/>
```

  That copyright line is the FSF copyright on the license text, not a Postiz author notice. Root `package.json` line 6 is `"license": "AGPL-3.0"`. `README.md` lines 190–192 say the repository source is available under the AGPL-3.0 license and link to `LICENSE`. SPDX name from the root package field: `AGPL-3.0`. The license document itself is the GNU Affero General Public License, Version 3.

- No `NOTICE` file was found at the repository root or elsewhere in the checkout (filename search for `NOTICE*`).
- A repository-wide `LICENSE*` search found only the root `LICENSE`. No third-party license file sits next to the candidate provider paths.
- Opened source files start with imports. They do not carry per-file copyright or SPDX headers.
- App package metadata disagrees with the root license statement. Opened `"license"` fields: `apps/backend/package.json`, `apps/frontend/package.json`, `apps/orchestrator/package.json`, and `apps/commands/package.json` say `ISC`. `apps/sdk/package.json` says `AGPL-3.0`. The governing repository statement for this review is the root `LICENSE` plus `README.md`, not those ISC fields.

AGPL-3.0 section 13, opened at `LICENSE` lines 540–551, requires a modified version that users interact with remotely over a network to offer those users the Corresponding Source. That is a distribution/network condition of the license text, not a completed legal review of a future irl release.

## Exact source paths

Each path below was opened in the pinned checkout. Paths are repo-relative to `postiz-app`.

- `libraries/nestjs-libraries/src/integrations/social/x.provider.ts` — Real X provider (about 1757 lines). OAuth 1.0a, posting, plugs, and analytics live in one class; `refreshToken` is an empty stub.
- `libraries/nestjs-libraries/src/integrations/social/social.integrations.interface.ts` — Real contracts. `IAuthenticator` is the narrow auth/analytics shape; `SocialProvider` also requires publishing.
- `libraries/nestjs-libraries/src/integrations/social.abstract.ts` — Real base class. Fetch/error classification is mixed with Temporal heartbeat and sharp/media helpers. Default `migrationMatch` compares usernames.
- `libraries/nestjs-libraries/src/integrations/integration.manager.ts` — Real registry of many providers, plus hide/migrate helpers. Not an X-only module.
- `libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts` — Real Prisma upsert that writes `token` and `refreshToken` as given. Deletion replaces those fields with MD5.
- `libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts` — Real account-analytics orchestration with a Redis cache of about one hour outside development.
- `libraries/nestjs-libraries/src/database/prisma/posts/posts.service.ts` — Real post-analytics path that requires a scheduler `releaseId`. The Redis cache read is commented out; the write remains.
- `libraries/nestjs-libraries/src/database/prisma/prisma.service.ts` — Real Prisma client. No credential-encryption middleware.
- `libraries/helpers/src/auth/auth.service.ts` — Real JWT helpers plus legacy AES-256-CBC using a key derived from `JWT_SECRET`.
- `libraries/nestjs-libraries/src/database/prisma/schema.prisma` — Real `UserOrganization`, `Integration`, `Post`, and `Role` models. `Integration` uniqueness is `(organizationId, internalId)` with no provider namespace. `Post` is a scheduling record, not an observation snapshot.
- `libraries/nestjs-libraries/src/database/prisma/database.module.ts` — Real `@Global()` module that registers identity, billing, posts, media, agencies, AI, clipping, and integrations together.
- `apps/backend/src/services/auth/auth.middleware.ts` — Real JWT check that reloads the user from the database and selects an organization from membership.
- `apps/backend/src/services/auth/permissions/permissions.service.ts` — Real policy builder. Missing `STRIPE_PUBLISHABLE_KEY` grants the requested policies and returns before role checks.
- `apps/backend/src/api/routes/integrations.controller.ts` — Real connect route with a channel-create policy, Redis OAuth state, and disable/enable/delete routes without that policy.
- `apps/backend/src/api/routes/no.auth.integrations.controller.ts` — Real OAuth callback. It reads and deletes the login verifier. This review found no delete of `organization:${state}`.
- `apps/orchestrator/src/workflows/refresh.token.workflow.ts` — Real Temporal loop that loads an integration record and passes that record to `refreshToken`.
- `apps/orchestrator/src/app.module.ts` and `apps/orchestrator/src/workflows/index.ts` — Real orchestrator surface: post workflows, autopost, email, integrations, video, media, clipping.
- `apps/backend/src/main.ts` — Real Nest bootstrap via `NestFactory.create` with no custom HTTP adapter, then Express-style `cookieParser` and `compression`.
- `apps/frontend/package.json` — Scripts invoke Next.js (`next dev`, `next build`, `next start`). Package license field says `ISC`.
- `CLAUDE.md` line 16 — Describes `apps/frontend` as Vite ReactJS. The package scripts contradict that.
- `libraries/nestjs-libraries/src/chat/load.tools.service.ts` — Scheduling-agent instructions (create/schedule/update posts). Not an analytics explainer.
- `package.json` and `pnpm-lock.yaml` — `twitter-api-v2` is declared as `^1.29.0` and locked at `1.29.0`. `node_modules` is absent, so that package’s own license file was not opened.
- `libraries/nestjs-libraries/src/integrations/social/linkedin.provider.ts` — Real personal OAuth/publishing provider. No `analytics` or `postAnalytics` method.
- `libraries/nestjs-libraries/src/integrations/social/linkedin.page.provider.ts` — Real page analytics and post analytics, including a fixed `percentageChange: 5` on the account series.
- `libraries/nestjs-libraries/src/integrations/social/instagram.provider.ts` — Real Facebook-linked Instagram provider with insights scopes and account/post analytics methods.
- `libraries/nestjs-libraries/src/integrations/social/instagram.standalone.provider.ts` — Real standalone provider. Analytics methods delegate to the Facebook-linked provider with host `graph.instagram.com`.
- `README.md` license section — States AGPL-3.0. Nearby hosted-product bullets say Postiz does not collect or store user access tokens; the `Integration` schema does store `token` and `refreshToken`.

X implementation notes from the opened methods:

- `generateAuthUrl` (lines 448–468) uses `TwitterApi.generateAuthLink` with `authAccessType: 'write'`. `scopes` on the class is an empty array (line 79). The callback URL is `(X_URL || FRONTEND_URL) + /integrations/social/x`. The request token and secret are returned as `codeVerifier: oauth_token + ':' + oauth_token_secret`.
- `authenticate` (lines 470–514) exchanges the verifier, calls `v2.me`, and returns `accessToken: accessToken + ':' + accessSecret`, `refreshToken: ''`, and `expiresIn: 999999999`.
- `refreshToken` (lines 436–446) returns empty id, name, tokens, expiry, picture, and username. It is a placeholder, not a token refresh.
- `getClient` (lines 516–524) splits the combined access string on `:`.
- `signOAuth1` (lines 526–572) signs OAuth 1.0a HMAC-SHA1 over oauth parameters only. The base string drops the query string. Account/post analytics do not use this helper; they use `twitter-api-v2`.
- `loadAllTweets` (lines 1506–1540) calls `v2.userTimeline` with `exclude: ['replies', 'retweets']`, `max_results: 100`, and `pagination_token`. It returns IDs in memory. It does not persist posts.
- `analytics` (lines 1542–1630) is a real API call, gated by `DISABLE_X_ANALYTICS`. It sums `public_metrics` and returns a two-point series whose first point is `0` and whose `percentageChange` is the constant `5`. Errors become `[]`. The full ID list is passed to `client.v2.tweets` in one call. `twitter-api-v2`’s own chunking was not inspected because the package is not installed.
- `postAnalytics` (lines 1632–1720) calls `v2.singleTweet` for `public_metrics` and returns one point dated today for impressions, likes, retweets, replies, quotes, and bookmarks, each with `percentageChange: 0`. Errors become `[]`. No follower series and no non-public metric fields appear in these two methods.

Direct imports used by that X file, from its header: `twitter-api-v2`, Node `crypto`, `parse5`, the social interface, `mime-types`, `sharp`, Temporal heartbeat, `SocialAbstract`, plug decorators, Prisma `Integration`, `dayjs`, `lodash` `uniqBy`, HTML/link helpers, `XDto`, chat rules, and upload-path helpers. The auth and analytics methods depend on `twitter-api-v2`, `dayjs`, and `lodash`. The publishing imports are pulled in only if the whole file is taken. Root `package.json` also declares `dayjs`, `lodash`, `mime-types`, `parse5`, and `sharp`. Their license texts were not opened; they are not vendored beside the provider.

## Useful reusable boundaries

Narrow OAuth, provider-auth, and request-mapping knowledge only. These are later adaptation candidates, not files to copy now.

- X request-token and access-token exchange in `x.provider.ts` `generateAuthUrl` and `authenticate`, including the `v2.me` profile fields (`id`, `username`, `name`, `profile_image_url`, `verified`). A later adaptation needs its own read-oriented access choice; this checkout requests write access.
- The combined token/secret transport shape, only as a warning of how this provider moves OAuth 1.0a material. Storage and DTOs should be redesigned.
- `loadAllTweets` request parameters: user timeline, reply/retweet exclusion, time window, page size 100, pagination token. Persistence, cursors, and reply/thread inclusion are new work.
- `public_metrics` field names used by X account and post analytics: impression, bookmark, like, quote, reply, retweet. The zero baseline, constant `percentageChange`, and swallowed errors are not reusable analytics.
- `IAuthenticator` in `social.integrations.interface.ts`: `generateAuthUrl`, `authenticate`, `refreshToken`, optional `reConnect`, optional `analytics` / `postAnalytics`. `AuthTokenDetails` (lines 71–87) is the exchange shape.
- `SocialAbstract.fetch` status handling (lines 542–637): 429/500 retry, refresh-token, disconnect, and bad-body classification. It should be separated from `setHeartbeatDetails` and media helpers before any reuse.
- Auth middleware’s reload-user-from-database step (`auth.middleware.ts` lines 40–54), as a pattern. The impersonation and organization-selection logic is a different tenancy model.
- Redis OAuth state keys in `integrations.controller.ts` lines 258–280 (`organization`, `login` verifier, refresh, redirect, 3600s expiry) and the callback’s verifier read/delete. A later design needs atomic consume, actor/provider/scope binding, and permission re-check.
- `Integration.token` / `refreshToken` / `tokenExpiration` / `providerIdentifier` / `internalId` as a map of what upstream persists, so a new credential design can avoid that shape.

LinkedIn page and Instagram insight URLs, hosts, and headers are real reference material in the files listed above. They are later provider gates, not part of the first X adaptation, and this review did not re-check current platform docs.

## Components to exclude

- The rest of `x.provider.ts`: `post`, comments, article publishing, media chunk upload, plugs, mention search, `XDto`, and the `@Rules` scheduling text.
- `SocialProvider` / `ISocialMediaIntegration` publishing methods, editor/media validation, pending-post handshake, and Prisma `Integration` coupling.
- `SocialAbstract` media, sharp, and Temporal heartbeat machinery, and the default username `migrationMatch` (lines 155–160).
- `integration.manager.ts`’s full provider list and global registration.
- `DatabaseModule` and the orchestrator activity/workflow graph, including post workflow versions, autopost, email, video, media, and clipping.
- Scheduling `Post` (queue state, publish date, group, release id, recurring interval, marketplace/order fields) and Redis analytics caches that expire instead of storing observations.
- Calendar/composer UX, marketplace, agencies, plugs, and customer/order relations on `Integration`.
- Billing permission gates, including the Stripe-absent allow path in `permissions.service.ts` lines 50–63, and channel disable/enable/delete routes that do not declare an owner/admin policy.
- `refresh.token.workflow.ts` as a job model. It passes a full integration record, and X’s `refreshToken` does not refresh anything.
- Scheduling AI in `load.tools.service.ts`.
- Legacy `encrypt_legacy_using_IV` / `decrypt_legacy_using_IV` (`aes-256-cbc`, deterministic key and IV from `JWT_SECRET` via `evp_bytestokey`).
- Frontend app, extension, SDK, and compose/Temporal stack. Not inspected beyond the frontend script and license fields needed to check the audit.

## Attribution and license requirements

No code was copied in this task. `SOURCE_PROVENANCE.md` already records imported-runtime entries as none.

If a later task copies or adapts Postiz source:

- Keep the upstream AGPL-3.0 `LICENSE` text and a provenance record of repository, commit `22c034188092be11576190a05a82563a53efed9a`, original path, and line boundary.
- There is no upstream `NOTICE` file and no per-file copyright header in the opened candidates to preserve. Do not invent one. Do not strip license notices if a copied excerpt has them.
- AGPL-3.0 section 13 applies to modified Program versions that support remote network interaction: users must be offered Corresponding Source. The planned irl license is already recorded as AGPL-3.0 in `SOURCE_PROVENANCE.md`. This inspection does not resolve release or trademark obligations.
- Do not treat `ISC` in the backend, frontend, orchestrator, or commands `package.json` as permission to relicense those apps. Root `LICENSE` and `README.md` state AGPL-3.0.
- Third-party license files for `twitter-api-v2@1.29.0`, `dayjs`, `lodash`, `sharp`, `parse5`, `mime-types`, and `@temporalio/activity` were not in the tree. `node_modules` is not installed. A later copy that vendors or depends on those packages must record their licenses from the installed packages, not from this note.
- `evp_bytestokey` is imported by `libraries/helpers/src/auth/auth.service.ts`. Its license file was not opened. That helper is on the exclude list.

## Material risks and missing evidence

- X OAuth in this tree requests write access and stores the access token and secret in one colon-joined string. `refreshToken` returns blanks. `expiresIn` is a sentinel `999999999`, not an observed lifetime.
- Live `Integration` rows store `token` and `refreshToken` directly (`integration.repository.ts` lines 323–370). `PrismaService` has no encryption middleware. The legacy cipher is deterministic CBC from `JWT_SECRET`, and it is not used on that upsert.
- Organization deletion overwrites token, refresh token, name, profile, and internal id with MD5 (`integration.repository.ts` lines 794–830). `checkPreviousConnections` (lines 72–93) looks up `rootInternalId` or its MD5 across organizations. That is reversible-identity matching, not encryption, and it is not scoped to one organization in the query.
- X account analytics fabricates a 0-to-current series and `percentageChange: 5`. Post analytics is one current public counter set for a known tweet id. Failures return an empty array, so missing is indistinguishable from zero in the caller. No follower history is fetched.
- `client.v2.tweets` receives every discovered id at once. This review did not open `twitter-api-v2` source, so batch limits inside the library are unverified.
- `signOAuth1` omits query parameters from the signature base. It is a poor base for signed analytics GETs.
- OAuth state: the callback deletes `login:${state}` (line 80) and does not delete `organization:${state}` anywhere in that controller (gets only, lines 72 and 350). Keys use a 3600-second TTL. Consumption is not atomic.
- When `STRIPE_PUBLISHABLE_KEY` is unset, requested permissions are granted immediately. Connector create checks a channel policy; disable, enable, and delete do not.
- Account analytics are cached in Redis for 3600 seconds when `NODE_ENV` is not development (`integration.service.ts` lines 508–528). Post analytics still require `post.releaseId` (`posts.service.ts` lines 248–256). There is no observation table.
- `@@unique([organizationId, internalId])` does not include `providerIdentifier`.
- Auth middleware reloads the user, then also implements superadmin impersonation. An empty membership array is still truthy, so the `if (!organization)` guard at line 102 does not catch “no orgs”.
- `CLAUDE.md` says the frontend is Vite. `apps/frontend/package.json` runs Next.js. Trust the package scripts.
- README hosted-product wording says tokens are not stored. The schema stores them. Trust the schema for the self-hosted data model.
- Not done: dependency install, Postiz runtime, authenticated API calls, current X/LinkedIn/Instagram developer-policy re-read, and license texts inside uninstalled packages. Shallow history means parents of this commit are not in the local object store.

## Whether the pin and audit match the tree

Pinned revision: match.

`SOURCE_PROVENANCE.md` checkout claims (path, upstream URL, SHA, clean, shallow, detached, AGPL materials retained, no imported runtime yet): match. No `NOTICE` file exists; the provenance doc does not claim one.

`POSTIZ_AUDIT.md` behavioral claims that this review re-opened match the tree:

- Nest bootstrap without a custom adapter; frontend package scripts use Next; `CLAUDE.md` says Vite.
- `IAuthenticator` / `AuthTokenDetails` / `SocialProvider` shapes; `SocialAbstract` Temporal and sharp imports; fetch classification at lines 542–637; migration matching by username.
- X write-access OAuth 1.0a, combined token string, empty refresh, timeline helper, `percentageChange: 5`, and single-point post metrics.
- LinkedIn personal scopes at lines 64–72 and no personal `analytics` / `postAnalytics`. LinkedIn page analytics at lines 320 and 445 with `percentageChange: 5`.
- Instagram professional-page requirement and scopes at lines 32–44; standalone scopes at lines 32–37; standalone delegation at lines 253–274; account analytics at line 1153; post analytics at line 1260.
- `Post` and `Integration` schema roles; Redis account cache; post analytics keyed by `releaseId` with the cache read commented out.
- Stripe-absent permission grant; channel create policy versus unguarded disable/enable/delete; Redis OAuth state; plaintext credential upsert; no Prisma encryption middleware; legacy CBC helper.
- Temporal refresh workflow passing the integration record; scheduling-agent tool text; global `DatabaseModule`; orchestrator activity list.

Mismatches:

- No material mismatch between those audit claims and the opened lines.
- Several audit ranges stop on the line before a closing brace (`IAuthenticator` ends at line 56, `SocialProvider` at 233, `authenticate` at 514, `loadAllTweets` at 1540, `NestFactory.create` options at line 60). The behavior inside the cited ranges is the behavior in the tree.
- The audit does not mention, and does not contradict, three extra tree facts: app `package.json` files that say `ISC`; no deletion of `organization:${state}` in the callback; MD5 replacement of tokens on organization deletion. Those are risks above, not false audit sentences.

## Recommendation

Keep the lean foundation independent. Do not copy Postiz code in the foundation tasks.

Later audited adaptation, still without copying until a provenance entry exists, can use only the boundaries listed under “Useful reusable boundaries”: X OAuth exchange and profile fetch, timeline and `public_metrics` request knowledge, the authenticator DTO shape, and fetch error classes pulled out of `SocialAbstract`. The whole `x.provider.ts` file, publishing engine, scheduling workflows, scheduling AI tools, billing gates, marketplace, and `DatabaseModule` stay excluded.

X `refreshToken`, the constant percentage changes, plaintext token columns, Stripe-gated permissions, and username migration matching are references for what not to reproduce.
