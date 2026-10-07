# Postiz source audit and reuse boundary

Status: source inspection completed; recommendations are planning inputs, not implemented changes.

Upstream: [`gitroomhq/postiz-app`](https://github.com/gitroomhq/postiz-app).
Inspected revision: [`22c034188092be11576190a05a82563a53efed9a`](https://github.com/gitroomhq/postiz-app/tree/22c034188092be11576190a05a82563a53efed9a).
All source links below are pinned to that revision and remain valid independently of the local checkout.
Inspection used the matching source archive under `/tmp`; the sibling checkout at `/home/tauqueer/Desktop/Work/postiz-app` was subsequently verified at the same SHA and official upstream remote.
This audit did not install dependencies, run Postiz, probe production credentials, or verify platform API access.

The selected direction is a lean analytics application with selectively adapted Postiz components.
See [ARCHITECTURE.md](ARCHITECTURE.md), [TRD.md](TRD.md), and [PROVIDER_CAPABILITIES.md](PROVIDER_CAPABILITIES.md) for the target contracts.

## 1. Findings and severity

Severity describes impact on the proposed analytics product, not a general security advisory about every Postiz deployment.

- **Critical target mismatch:** self-hosted permission checks can grant policies when Stripe is absent; these checks cannot enforce our owner/admin-only connector rule unchanged.
- **High:** access/refresh credentials are directly persisted in inspected integration writes; credential boundaries need authenticated encryption and safe DTOs.
- **High:** there is no durable post/account snapshot model or generic native-post discovery contract.
- **High:** scheduling-oriented provider types, shared service registration, and Temporal/media dependencies make wholesale reuse costly.
- **Medium:** several analytics implementations return current counters, fixed percentage changes, and ambiguous presentation dates; these are not historical statistical analytics.
- **Medium:** existing platform authentication and publishing do not prove analytics permissions, native discovery access, or eligible free reads.
- **Operational:** the supplied compose stack is substantially larger than the selected PostgreSQL-backed collection runtime.

## 2. Actual application structure

The backend is NestJS with the default Express adapter: [backend bootstrap, lines 23–59](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/backend/src/main.ts#L23-L59).
The frontend scripts run Next.js: [frontend package, lines 6–12](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/frontend/package.json#L6-L12).
The root `CLAUDE.md` describes Vite, so the package scripts are the stronger evidence for the inspected frontend runtime.

Shared Prisma/service code lives in `libraries/nestjs-libraries`.
A global module registers identities, organizations, integrations, publishing, billing, media, clipping, AI, and related services together: [DatabaseModule, lines 54–112](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/database.module.ts#L54-L112).
The orchestrator registers publishing, autopost, email, token refresh, video, media, and clipping activities: [orchestrator module, lines 14–27](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/orchestrator/src/app.module.ts#L14-L27).
Existing versioned publication workflows demonstrate mature scheduling concerns, but are not collection jobs: [workflow exports, lines 1–21](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/orchestrator/src/workflows/index.ts#L1-L21).

## 3. Provider abstractions

Useful auth operations include authorization URL creation, token exchange, refresh, and page reconnect: [authenticator contract, lines 8–55](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/social.integrations.interface.ts#L8-L55).
The token response carries profile ID/name, access/refresh tokens, expiry, picture, and username: [token contract, lines 71–87](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/social.integrations.interface.ts#L71-L87).
These exchange shapes and provider-specific implementations are candidates for adaptation.

`SocialProvider` also extends mandatory publishing, carries editor/media validation, publication status, DTOs, and Prisma `Integration`: [provider contract, lines 89–112 and 167–232](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/social.integrations.interface.ts#L89-L232).
Its optional `missing()` operation resolves missing publication IDs; it is not a generic cursor-based account discovery interface.
`SocialAbstract` imports Temporal errors/heartbeat and sharp/media helpers: [base imports, lines 1–15](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social.abstract.ts#L1-L15).
Its outbound request/error logic is useful reference material, but should be separated from this base: [fetch/error classification, lines 542–637](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social.abstract.ts#L542-L637).

Registry and provider-migration matching demonstrate reconnect compatibility concerns: [integration manager, lines 81–125](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/integration.manager.ts#L81-L125).
The target retains canonical verified identity and source versions; it must not infer profile equivalence from usernames alone.

## 4. X implementation

X uses OAuth 1.0a, requests write access, and stores token/secret in a combined string: [X authentication, lines 448–513](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/x.provider.ts#L448-L513).
Its refresh method returns empty credentials: [X refresh, lines 436–446](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/x.provider.ts#L436-L446).
The target needs a reviewed read-only authentication path appropriate to current access, not copied publishing permissions.

A private timeline helper paginates native user posts, excluding replies and retweets: [timeline helper, lines 1506–1539](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/x.provider.ts#L1506-L1539).
This supports reuse of discovery request knowledge, but the helper currently does not persist discovered posts.
Replies/threads and retained cursor behavior need explicit target contracts.

Account analytics discovers IDs, requests current public counters, sums them, presents a zero/current two-point series, and returns `percentageChange: 5`: [X account analytics, lines 1542–1629](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/x.provider.ts#L1542-L1629).
The bulk lookup passes the discovered ID array to `tweets()`; adaptation must explicitly enforce actual request batch limits.
This output is not a stored growth curve, velocity, or historical comparison.

Post analytics retrieves current public impressions, likes, retweets, replies, quotes, and bookmarks for one ID: [X post analytics, lines 1632–1719](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/x.provider.ts#L1632-L1719).
It returns today's single point and catches errors into an empty array.
Follower observations, durable historical samples, capabilities, and distinct failure states require new work.
The source does not establish free API eligibility or private owner-metric availability.

## 5. LinkedIn implementations

Personal LinkedIn supports authentication/publishing and requests publishing plus organization permissions: [personal provider, lines 58–72](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/linkedin.provider.ts#L58-L72).
Inspection found no personal-provider `analytics()` or `postAnalytics()` implementation.
Personal analytics and native post discovery are separate access gates.

The page provider fetches page views, follower gains, clicks, shares, engagement, and comments over daily intervals: [page analytics, lines 320–442](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/linkedin.page.provider.ts#L320-L442).
It also uses a fixed percentage change in presentation output.
Post analytics fetches lifetime share statistics and social actions: [page post analytics, lines 445–567](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/linkedin.page.provider.ts#L445-L567).
Its comments say lifetime specific-post results lack `timeRange`, while processing dates them via optional `timeRange.start` and defaults absent counters to zero.
The target must preserve observed time, interval semantics, and unavailable values explicitly.
Endpoint/header mappings are reusable references; permissions, supported versions, discovery, and retention must be verified anew.

## 6. Instagram implementations

Facebook-linked Instagram requires a professional account linked to a Facebook page in the inspected implementation: [provider requirements/scopes, lines 32–44](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/instagram.provider.ts#L32-L44).
A standalone professional-account provider requests business basic, publishing, comments, and insights scopes: [standalone scopes, lines 24–37](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/instagram.standalone.provider.ts#L24-L37).
Standalone analytics delegates to shared methods using `graph.instagram.com`: [delegation, lines 253–274](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/instagram.standalone.provider.ts#L253-L274).

Account insights request follower count/reach and likes/views/comments/shares/saves/replies: [Instagram account analytics, lines 1153–1200](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/instagram.provider.ts#L1153-L1200).
Post insights request current views/reach/saved/likes/comments/shares and return one point: [Instagram post analytics, lines 1260–1327](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/instagram.provider.ts#L1260-L1327).
These implementations provide endpoint knowledge, not durable snapshots or native account ingestion.
Current permissions, review requirements, account identity namespaces, media types, and insights response semantics remain verification gates.

## 7. Persistence and analytics orchestration

The scheduling `Post` model has queue state, publish date, delay/group, release IDs, settings, recurring scheduling, and marketplace/order relationships: [Post schema, lines 457–509](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/schema.prisma#L457-L509).
It does not model immutable observed provider counters.
`Integration` combines account identity/credentials with posting times, customer groups, plugs, orders, and scheduled posts: [Integration schema, lines 367–409](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/schema.prisma#L367-L409).
Its uniqueness is organization/internal ID without provider namespace.
New ScopeAccount, CollectorBinding, Post, and observation contracts are required.

Account analytics is fetched and cached in Redis for approximately an hour: [account analytics service, lines 508–538](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts#L508-L538).
Post analytics requires an existing scheduler `releaseId`, calls the provider, and writes an expiring Redis entry; its cache read is commented out: [post analytics service, lines 248–331](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/posts/posts.service.ts#L248-L331).
Schema inspection found no durable post/account metric snapshot system or age-aligned statistical analytics engine.
Consequently, the core analytics pipeline is new domain work even if OAuth components are retained.

## 8. Authentication, tenancy, and credentials

Organization membership and three roles exist: [membership schema, lines 141–153](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/schema.prisma#L141-L153).
The authentication middleware re-resolves users from the database and selects organizations through membership: [auth middleware, lines 40–100](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/backend/src/services/auth/auth.middleware.ts#L40-L100).
Those patterns are useful, but do not establish the target private-personal/shared-workspace model.

When Stripe is unconfigured, permission checks grant requested policies without the later role-specific checks: [permission service, lines 50–63](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/backend/src/services/auth/permissions/permissions.service.ts#L50-L63).
Connector authorization requests channel allowance; disable/enable/delete lack an owner/admin policy in the inspected routes: [authorize, lines 217–218](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/backend/src/api/routes/integrations.controller.ts#L217-L218), [mutations, lines 423–459](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/backend/src/api/routes/integrations.controller.ts#L423-L459).
The target must authorize independently of billing: members may trigger capped refresh/AI, but only owner/admin can manage shared connections.

OAuth initiation caches organization and verifier with expiry: [state creation, lines 258–279](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/backend/src/api/routes/integrations.controller.ts#L258-L279).
Callback reads/deletes the verifier and resolves organization: [callback, lines 61–80](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/backend/src/api/routes/no.auth.integrations.controller.ts#L61-L80).
Adaptation needs atomic state consumption, actor/provider/scope binding, and permission revalidation.

Integration upserts persist token/refresh token directly: [credential writes, lines 323–370](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts#L323-L370).
The inspected Prisma service has no credential encryption middleware: [Prisma service, lines 5–30](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/database/prisma/prisma.service.ts#L5-L30).
Custom-instance encryption uses legacy deterministic CBC derived from the JWT secret: [encryption helper, lines 6–33](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/helpers/src/auth/auth.service.ts#L6-L33).
The target uses a separate encryption key, authenticated encryption, generation fencing, and selected response DTOs.

## 9. Background jobs, AI, and operational footprint

Token refresh uses Temporal and receives complete Integration records: [refresh workflow, lines 21–53](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/apps/orchestrator/src/workflows/refresh.token.workflow.ts#L21-L53).
The target queues identifiers, loads secrets privately, serializes refresh, and fences installation of new credentials.
It does not port scheduling workflow history to the analytics job model.

The existing AI agent is explicitly a scheduling agent with publication tools: [agent purpose, lines 59–99](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/chat/load.tools.service.ts#L59-L99).
Initial analytics interpretation instead consumes versioned deterministic evidence through the global Claude/OpenAI adapter and shared caps.
No scheduling tool, media-generation entitlement, or arbitrary cross-scope retrieval is inherited.

Supplied compose includes application PostgreSQL/Redis and a separate Temporal PostgreSQL/Elasticsearch/server/UI/tool stack: [runtime services, lines 130–259](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/docker-compose.yaml#L130-L259).
The selected web/API/worker/PostgreSQL runtime avoids these services for initial collection.
This is a deployment simplification, not a claim that Temporal is unsuitable for Postiz's publishing workloads.

## 10. Reuse and removal recommendation

Adapt reviewed provider OAuth exchanges, token refresh/reconnect knowledge, verified profile/page retrieval, error handling, request mappings, and scoped service/repository organization ideas.
Create narrow local read-only contracts and focused tests around the imported boundary.
Keep an explicit imported-file provenance ledger and pin the source revision.

Do not retain calendar/composer UX, publishing/recurring-post workflows, marketplace/agencies, subscription gates, media generation/clipping, scheduling AI tools, unrelated providers, or globally coupled modules by default.
Replacing these domains is necessary product work, not permission to indiscriminately rewrite useful upstream code.
The AGPL license is visible in [upstream LICENSE](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/LICENSE); source import must preserve required notices and accurately record origins.
Release provenance and any licensing interpretation receive separate review rather than being inferred from this technical audit.

## 11. Conversion difficulty and acceptance

Full-fork conversion would require new discovery, snapshot persistence, mathematical analytics, isolation, AI evidence contracts, and UI while also untangling existing runtime coupling.
Selective adaptation reduces retained dependencies but still requires careful OAuth, identity, credential lifecycle, pagination, and platform-policy work.
No calendar stripping alone can produce the intended analytics product.
Difficulty is driven chiefly by actual platform access, source semantics, durable collection, and correct scope isolation; this audit does not assign speculative delivery dates.

Acceptance starts with one verified X profile, qualifying native-post discovery, two independent persisted observations, restart survival, and a real-time growth chart.
Then verify member metered actions, owner/admin connector controls, cross-scope denial, budget exhaustion, stale token refresh, duplicate delivery, and cold-start comparisons.
LinkedIn and Instagram remain later gates even though their authentication code exists upstream.
The target implementation sequence and verification obligations are in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

## 12. P00.S01.T01 re-verification

Date: 2026-10-07. The local checkout was re-read at `22c034188092be11576190a05a82563a53efed9a`: clean, shallow, detached, origin `https://github.com/gitroomhq/postiz-app.git`. Root `LICENSE` is the GNU Affero General Public License, Version 3. Root `package.json` says `AGPL-3.0`. There is no `NOTICE` file. No Postiz source was copied into irl.

The earlier audit claims match the opened tree. Additional facts that do not contradict those claims:

- `apps/backend`, `apps/frontend`, `apps/orchestrator`, and `apps/commands` package fields say `ISC`. Those fields do not replace the root `LICENSE`.
- The OAuth callback deletes the login verifier and does not delete `organization:${state}`.
- Organization deletion overwrites stored tokens with MD5. That is not encryption.
- X `refreshToken` returns empty credentials. It is a placeholder. Account analytics builds a zero-to-current series with constant `percentageChange: 5`.

Selected later adaptation boundaries, still not copied: X `generateAuthUrl` / `authenticate` and `v2.me` profile fields; `loadAllTweets` pagination parameters; `public_metrics` field names; `IAuthenticator` and `AuthTokenDetails`; `SocialAbstract.fetch` error classes separated from Temporal and media helpers. The lean foundation stays independent.

Excluded: publishing methods, the rest of `x.provider.ts`, the full provider registry, `DatabaseModule`, orchestrator scheduling/media workflows, the scheduling `Post` model, marketplace and plugs, Stripe permission gates, the Temporal refresh workflow, scheduling AI tools, and the legacy JWT-secret cipher.

Evidence: [p00-s01-t01-postiz-review.md](evidence/p00-s01-t01-postiz-review.md). This inspection did not install dependencies, run Postiz, or call provider APIs.
