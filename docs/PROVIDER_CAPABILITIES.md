# Provider capabilities and collection policy

Status: P00.S01.T02 refresh accepted 2026-10-07. Fixture collectors and, since 2026-12-22, a live X read path that is off by default exist; no live read capability is authenticated-verified. Owner decisions are binding; configuration defaults and acceptance checks below are proposed implementation details. Evidence: [p00-s01-t02-provider-refresh.md](evidence/p00-s01-t02-provider-refresh.md). Authenticated access remains unverified.

Read with [PRD](PRD.md), [architecture](ARCHITECTURE.md), [technical design](TRD.md), [metrics](METRICS.md), [AI specification](AI_SPEC.md), and [source ledger](REFERENCES.md).

## Binding direction

- X is first, LinkedIn personal profiles and company pages follow, then Instagram Creator/Business accounts; Reddit is later.
- Software is free and self-hostable. Start without buying collection credits; a promotional X credit trial is optional and eligibility-dependent. Paid official collection can be enabled later.
- Account analytics prefers official APIs. Manual observations and independently supplied imports are the sustainable zero-payment fallback. Unattended X collection is not promised without API entitlement and balance.
- Publishing, scheduling, competitor collection and social listening are outside v1. A refresh requests current data; it never manufactures observations during a gap.
- A connected account belongs to one immutable owning `Scope`, either `PERSONAL` or `WORKSPACE`. Workspace `OWNER`/`ADMIN` manage connectors; ordinary `MEMBER` may request a refresh within shared caps. Installation provider configuration belongs to the operator.

## Evidence states

Record these states separately for each operation and metric:

1. `DOCUMENTED`: a cited official source describes it. This is not proof the installation's app can use it.
2. `AUTHENTICATED_VERIFIED`: an authorized test app has demonstrated the operation, scope, account type and fields. No item currently has this state.
3. `PENDING_VERIFICATION`: current documentation, app access, permitted use, freshness or response semantics remain unresolved.
4. `UNSUPPORTED`: the selected source cannot provide it; another source might.

Do not render an OAuth login success as proof that discovery, impressions, comments or follower analytics are enabled. Missing, permission-denied, expired, unavailable, unsupported and stale are distinct conditions.

These labels describe documentation/test evidence, not the runtime `CapabilityState` enum defined in [technical design](TRD.md). Preserve evidence status alongside runtime availability instead of conflating the two.

## X

### Access and cost

The [official pricing page](https://docs.x.com/x-api/getting-started/pricing), re-read on 2026-10-07, describes usage-based reads and says there are no subscriptions. It does not document a recurring free read tier. Ordinary post reads are listed at US$0.005 per returned resource and user reads at US$0.010. Pay-per-use plans are capped at 3 million post reads per monthly billing cycle. The same day's [developer policy](https://docs.x.com/developer-terms/policy) still names Free, Basic, and Pro plans, and the February 6, 2026 changelog says Basic and Pro remained available. Whether a new account can still select those plans is `PENDING_VERIFICATION`. Pricing must be rechecked before activation rather than embedded permanently in calculations.

[Free-credit rules](https://docs.x.com/x-api/getting-started/free-credits) describe a one-time US$20 award for a new-to-paying account saving its first eligible credit or debit card. Saving the card does not require a purchase. A brand-new account's first paid purchase can still earn the US$20 when the card stays on file; that purchase is outside zero-payment mode. Prepaid cards do not qualify. The offer is rolling out, is account/card dependent, and expires three months after grant. The additional first-recharge match, capped at US$50, requires an actual paid recharge and is not part of zero-payment mode. This installation has no balance, expiry, or eligibility evidence. Auto-recharge stays off; the application must not buy or replenish credits.

Owned reads are US$0.001 per returned resource on listed endpoints, including `GET /2/users/{id}/tweets`, only when the authenticated user matches `{id}` and owns the developer app. A company member authorizing an operator app does not inherit this condition. `GET /2/users/me`, `GET /2/tweets`, and `GET /2/tweets/:id` are not on that owned-read list. Store an endpoint-specific pricing eligibility decision; do not estimate every connected creator at the owner rate.

Billing generally deduplicates repeated resource reads inside a UTC calendar day, resets at midnight UTC and is a soft guarantee. It is separate from endpoint rate limits. Model a conservative maximum for scheduled calls, do not use presumed deduplication to guarantee a spend cap, and reconcile actual usage where available. A credit balance can go slightly negative; requests are then blocked until the balance is covered. `GET /2/usage/credits` can report free and prepaid balances, but its own price was not on the pricing page, so do not assume that call is free.

**Rechecked on 2026-12-22** (public pages only, through a summarizing reader; nothing was asked of the API):

- Prices are unchanged: user read US$0.010, post read US$0.005, owned read US$0.001. "Only successful responses that return data are billed."
- **The free-credit rule changed on 2026-10-13.** The US$20 now comes after a first purchase of credits; saving a card no longer qualifies. The paragraph above on saving a card is out of date. Free credits expire after three months and are spent before purchased ones.
- Used-up credit answers 402 with type `credits-depleted`. The monthly cap answers 429 with type `usage-capped`. What a console spending limit answers is not documented.
- X's own pages disagree on names. The reference has `post.fields`, `repost_count` and `post_count`; the guides have `tweet.fields`, `retweet_count` and `tweet_count`. irl sends `tweet.fields` and reads both. Which one arrives is `PENDING_VERIFICATION`.
- An access token lasts 7200 seconds. A refresh token works once and lasts about six months.
- `exclude=replies` limits the list to the newest 800 posts. Whether a missing counter arrives as absent or as zero is `PENDING_VERIFICATION`.
- X documents a request id on every answer and no idempotency.

irl's read path is built and off ([decision 0023](decisions/0023-live-x-read-gate.md)). It has no `AUTHENTICATED_VERIFIED` evidence.

### Documented data

- [Authored timeline](https://docs.x.com/x-api/posts/timelines/introduction): paging and time/ID filters, up to 3,200 most recent authored posts, with exclusions for replies and reposts. Timeline discovery is not a historical performance curve.
- [Post metrics](https://docs.x.com/x-api/fundamentals/metrics): public impressions, likes, replies, reposts, quotes and bookmarks; video views are a separate media metric.
- Private click/engagement, organic and promoted metrics require own-content user authentication. The documented **30-day creation-age limit applies to non-public, organic and promoted metrics**, not every public counter or locally retained observation.
- [User lookup](https://docs.x.com/x-api/users/lookup/introduction): follower totals and other profile counters. Snapshot follower totals; fetching every follower identity is unnecessary for growth tracking.
- [Rate limits](https://docs.x.com/x-api/fundamentals/rate-limits): endpoint/auth-specific windows and `x-rate-limit-*` headers. Documented per-15-minute defaults re-read on 2026-10-07 include `GET /2/users/me` at 75 per user, `GET /2/users/:id/tweets` at 10,000 per app and 900 per user, and `GET /2/tweets/analytics` at 300 per app and 300 per user. Honor the actual returned reset state and distinguish 429 throttling from balance/permission failures. These numbers are documentation defaults, not a measured app limit.

[Post analytics](https://docs.x.com/x-api/posts/get-post-analytics) (`GET /2/tweets/analytics`) documents `hourly`, `daily`, `weekly`, and `total` granularity. The page opened on 2026-10-07 does not label the endpoint Enterprise. The pricing page still does not price it. Usage-based access, price, history depth, and entitlement remain `PENDING_VERIFICATION`. Baseline delivery must not depend on it.

The metrics page says public impressions count times a post appeared on a screen and are not unique people. The separate [view-counts help page](https://help.x.com/en/using-x/view-counts) returned HTTP 403 on this recheck, so that article was not re-read. Preserve the provider definition. Never rename views to unique people reached.

[Developer agreement and policy](https://docs.x.com/developer-terms/agreement) require stored X Content, including derivatives, to be deleted or modified within 24 hours after a written removal request, and deleted on termination. They do not grant a fixed multi-year archive of metric snapshots. Restricted-use rules prohibit using X Content to train a foundation or frontier model, except Grok, and limit transfer to third parties. Whether sending post text, identifiers, or numeric metrics to a hosted OpenAI or Claude API is permitted remains `PENDING_VERIFICATION`. Public self-host distribution of an app that stores X Content is not approved by these pages.

### Zero-payment route

A personal owner or workspace `OWNER`/`ADMIN` can register an owned-account label and add post URLs/content, then enter currently visible counters and account follower totals (built, [decision 0025](decisions/0025-entry-by-hand.md)). These are unverified user observations, not official API records or verified account ownership. Preserve approximations from rounded displays. An entered handle or URL cannot reserve another person's globally exclusive verified social identity; ownership must be resolved during an authorized connection upgrade.

The [official archive](https://help.x.com/en/managing-your-account/how-to-download-your-x-archive) contains account/post information and machine-readable files, but can take days to prepare. It is not documented hour-by-hour impression history. Do not promise a free organic analytics CSV export: the reviewed X CSV documentation concerned ads. Parse only fields demonstrated by a real supplied export. Do not ingest unrelated archive DMs, address books or follower identities by default.

Browser-cookie collectors and DOM-scraping extensions are not the fallback contract. On 2026-10-07 the [main terms page](https://x.com/en/tos) presents text labeled effective April 10, 2026 as current, and says the October 9, 2026 version is not yet in effect. Both the current April 10 text and the not-yet-effective October 9 text prohibit scraping without X's express written permission. January 15, 2026 remains an older text on the same page. Manual data entry and authorized downloads do not justify bypassing access controls.

## LinkedIn

[Community Management](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview) is a vetted product with Development and Standard tiers. The overview re-read on 2026-10-07 states Development-tier default limits of 500 requests per app and 100 per member. This installation has no approved tier, so the effective limit is `PENDING_VERIFICATION`. The reviewed documentation does not present X-style per-resource billing; approval, permissions, limits and permitted use are still gates. A working Postiz publishing connection is not proof of analytics approval. Marketing version 202510 still sunsets on October 15, 2026.

### Personal profiles

[Member Post Statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics) uses `r_member_postAnalytics` for per-post or aggregate reporting. Documented metrics include impressions, reached members, reactions, comments, reshares, saves, sends, link clicks and content-attributed followers/profile views where supported. Individual combinations and API versions differ. Documentation includes exclusions for several daily aggregations and a note that daily post impressions are unsupported; test each requested combination rather than assuming every metric has daily history.

Automatic discovery of all member-authored posts uses restricted `r_member_social` in the [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api). Community Management documentation says new requests for that permission are closed. Keep discovery separate from reporting: a user-provided post URL/URN plus approved per-post analytics is a possible fallback, pending validation. Aggregate statistics do not provide a list of post identities or content.

Member follower/profile analytics have their own access requirements. Comments/reactions retrieval also needs appropriate restricted permissions; a reporting count does not authorize fetching comment text.

### Company pages

Company post discovery uses `r_organization_social`; [share statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics) documents impressions, unique impressions, clicks and engagement counters. [Organization reporting](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations) depends on the authenticating LinkedIn member's page role. An application workspace admin does not automatically hold a LinkedIn page admin role.

### Retention and AI gates

[Storage rules](https://learn.microsoft.com/en-us/linkedin/marketing/data-storage-requirements) distinguish member social activity (48 hours), organization social content (six weeks, or six months for authenticated organization content), and aggregate organization reporting (one year). Personal-post numeric-history classification is unresolved. Do not assume indefinite raw or derived history is permitted; resolve classifications before enabling that feature and implement the resulting deletion/refresh requirements.

[LinkedIn AI policy](https://learn.microsoft.com/en-us/linkedin/marketing/developer-ai-policy) permits defined uses rather than arbitrary model processing. Third-party comments may be used for sentiment/topic categorization, prioritization and accessibility under the policy; creation/modification and unrelated use cases are restricted. General performance interpretation from API metrics is not clearly enumerated. Sending only derived statistics does not automatically remove the gate. Independently client-provided data has an explicit exemption from these Marketing-API-specific rules, without overriding other applicable obligations. See [AI specification](AI_SPEC.md).

### P09 status (2026-12-22)

Policy: [decision 0021](decisions/0021-linkedin-contract.md). Source: [documentation review](evidence/p09-linkedin-research.md). Nothing here is `AUTHENTICATED_VERIFIED`. Where this differs from the notes above, this is newer.

| Capability | Personal profile | Company page |
| --- | --- | --- |
| Automatic discovery | Unavailable: `r_member_social` is closed | `DOCUMENTED`; no access |
| Post metrics | `DOCUMENTED`; storage disabled without LinkedIn's express permission | `DOCUMENTED`; needs the unapproved, write-capable `rw_organization_admin` |
| Retention | No documented class for analytics numbers | Statistics: one year at most |
| External AI on API data | Not sent | Not sent |
| Live collector | Refuses: `CAPABILITY_UNAVAILABLE` | Refuses: `CAPABILITY_UNAVAILABLE` |
| Manual entry and import | Working path | Working path |

- Version 202611 is the latest listed and sunsets on 2027-11-16. 202510 is past its sunset.
- Community Management is documented as open only to registered legal organizations with a commercial use.

## Instagram

[Meta's official collection](https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api) establishes professional Creator/Business account support and own-media retrieval. Facebook Login requires a linked Facebook Page; Instagram Login avoids that Page requirement. The selected login path is a Phase-0 decision based on current Insights coverage, not publishing convenience.

Direct current [Insights documentation](https://developers.facebook.com/docs/instagram-platform/insights/) remained inaccessible on the 2026-10-07 recheck. The Insights, Instagram Login insights, Facebook Login insights, platform overview, and account-insights URLs returned HTTP 400 or HTTP 404. Search snippets were not treated as evidence. **Exact current Insights scopes, Standard/Advanced Access, app review requirements, API version, metric replacements, retention, AI processing, and account/media coverage remain pending primary-source and authorized-app verification.** Legacy Postiz fields or third-party summaries are insufficient evidence. Do not promise Instagram impressions, shares, reach or follower breakdowns until confirmed for the selected media/account type. No implementation was started.

**Documentation refresh, 2026-12-22.** Meta's current pages are now readable and replace the access failure above. These findings are documented, not authenticated; see the [P10 research](evidence/p10-instagram-research.md) and [decision 0022](decisions/0022-instagram-route-and-semantics.md).

- Candidate route: Unified Login. Whether it forces the messages permission is UNVERIFIED and the owner has not accepted that, so no login is enabled.
- Read permissions: `instagram_basic`, `instagram_manage_insights`. Never messaging or publishing.
- Business and Creator accounts only. Own accounts are documented as readable without App Review; other people's accounts need App Review and Business Verification.
- Feed and reel metrics include views, reach, viewers, likes, comments, shares and saves. `impressions` and `plays` are retired.
- Post metrics are current totals, up to 48 hours late. Missing data comes back empty, not as 0.
- No fixed retention limit was found in the pages read; delete on request or when no longer needed.
- AI input: closed. Live collection: the collector refuses every call.

## Collector contract

Implement the read-only interfaces in [technical design](TRD.md). Each adapter advertises versioned capabilities for account identification, post discovery, current metrics, historical buckets, follower totals, reply content, token refresh and imports. Each capability records required scopes/account types, endpoint, limits, pricing classification, freshness and retention/AI policy status.

`ScopeAccount` keeps its immutable owner and canonical platform identity. Mutable source bindings and credential generations point to the collection mechanism. Reconnection aimed at an existing account must match that account's identity tuple or be denied without creating an account. A different unclaimed identity becomes a new account only on a new connection that does not name an existing account. A globally owned verified identity cannot be attached to another scope; conflicts must not disclose who owns it. Disconnect leaves ownership/history according to policy and increments the fence; it does not silently transfer data.

Normalize common counters into typed nullable fields. Keep provider-specific extras in JSONB with definitions, units, observation/period semantics and availability. Record `sourceBindingId`, credential/source generation, capability version, definition version and collection-run identity on observations. Manual, export, API cumulative counts and provider historical buckets must remain distinguishable. A source change must not pretend equivalent metric definitions or comparable velocity; [metrics](METRICS.md) defines compatible segments.

Default discovery cutoff is installation deployment time, copied into each account as `eligiblePostsSince`. v1 has no backfill switch; older posts can only be entered or imported by hand. Snapshot history starts at an actual observation time. For imports, retain import time separately from the export's demonstrated observation timestamp; if unknown, mark it unknown instead of assigning historic precision. Keep external IDs as strings.

Workers plan affordable requests, paginate with durable checkpoints, deduplicate posts, and stage metrics before atomic writes. Before each external request and write, recheck scope/account status, source fence and credentials. Never advance a cursor after a failed page. Permission/balance errors pause collection visibly; retryable failures use bounded backoff with jitter. Manual refresh and scheduled refresh use the same quota, policy, credential and idempotency path.

## Phase-0 acceptance ledger

For each operation record source URL/date, app/account type, granted scopes, verified endpoint/fields, policy mapping, rate/balance evidence, redacted sample response and status. No credentials belong in the ledger.

- X: establish promo eligibility without purchasing/recharging; verify own versus other-authorized-account pricing; demonstrate discovery cutoff/paging, public counters, follower totals and private-field age behavior. Verify endpoint entitlement before any historical claim.
- LinkedIn: separately verify profile discovery, known-post reporting, page discovery/reporting, follower statistics and comment access. Resolve retention/AI classifications and daily aggregation semantics before expansion.
- Instagram: fetch current official Insights/access documentation, choose a login path, confirm scopes and account/media coverage, then demonstrate an authorized test response. Until then the capability remains pending.
- All sources: exercise duplicates, missing counters, stale/partial responses, revoked access, source replacement, in-flight disconnect and exhausted budgets with sanitized fixtures before live tests.

Policy/permission uncertainty disables the affected capability. It must not be hidden behind a successful connection badge. Refer to [implementation plan](IMPLEMENTATION_PLAN.md) for phase dependencies and [security/operations](SECURITY_AND_OPERATIONS.md) for budgets, secrets, deletion and recovery.
