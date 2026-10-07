# P00.S01.T02 provider and policy refresh

Status: research evidence only. Checked on Wednesday 2026-10-07. This file does not mark P00.S01.T02 or P00.S02.T01 done, and it does not accept a zero-cash protocol.

No live X, LinkedIn, or Instagram API call was dispatched. No developer app, credential, payment card, purchase, or auto-recharge was created. Published documentation, app entitlement, and authenticated evidence stay separate. **Authenticated access remains unverified. This installation has no authenticated evidence.**

Retrieval note: the documentation fetch tool received HTTP 403 for `docs.x.com` HTML. The same official pages were then opened as the raw Markdown siblings that `https://docs.x.com/llms.txt` documents (append `.md`). Those Markdown URLs returned HTTP 200. Claims below cite the canonical page and were read from that Markdown. A failed page is marked as failed and is not treated as evidence.

Labels: `DOCUMENTED` means the cited page was retrieved and read on this date. `UNVERIFIED` means the opened sources do not establish the claim for this installation, this app, or this account. Documentation is not app entitlement.

## Sources actually opened

| URL | Result on 2026-10-07 | What it establishes |
| --- | --- | --- |
| https://docs.x.com/llms.txt | HTTP 200 | Official index. Raw Markdown is available by appending `.md`. |
| https://docs.x.com/x-api/getting-started/pricing | HTTP 200 (`.md`) | Pay-per-use credit prices, owned-read list and $0.001 rate, UTC-day dedup, spending limits, auto-recharge, xAI purchase rewards, 3 million post-read cap. |
| https://docs.x.com/x-api/getting-started/free-credits | HTTP 200 (`.md`) | $20 first-card credit and up to $50 first auto-recharge match. Eligibility, expiry, spend order. |
| https://docs.x.com/changelog | HTTP 200 (`.md`) | Oct 2, 2026 free-credit note; Apr 16, 2026 owned-read price; Feb 6, 2026 pay-per-use launch, including a statement that Basic and Pro remained available then. |
| https://docs.x.com/x-api/fundamentals/metrics | HTTP 200 (`.md`) | Public, non-public, organic, and promoted metric fields; 30-day limit on the non-public classes; impressions are not unique. |
| https://docs.x.com/x-api/fundamentals/rate-limits | HTTP 200 (`.md`) | Per-endpoint app and user windows, `x-rate-limit-*` headers, and the split between rate limits and billing. |
| https://docs.x.com/x-api/posts/timelines/introduction | HTTP 200 (`.md`) | Own-post discovery cap, exclusions, and time/ID filters. |
| https://docs.x.com/x-api/users/get-posts | HTTP 200 (`.md`) | `GET /2/users/{id}/tweets` parameters, OAuth 2 scopes, and `public_metrics` schema. OpenAPI info version `2.170`. |
| https://docs.x.com/x-api/users/lookup/introduction | HTTP 200 (`.md`) | User lookup endpoints and example `public_metrics` follower counters. |
| https://docs.x.com/x-api/posts/get-post-analytics | HTTP 200 (`.md`) | `GET /2/tweets/analytics` parameters and fields. OpenAPI info version `2.170`. The opened page does not say Enterprise. |
| https://docs.x.com/x-api/usage/introduction | HTTP 200 (`.md`) | `GET /2/usage/tweets` and `GET /2/usage/credits`. Does not price either call. |
| https://docs.x.com/x-api/usage/get-usage-credits | HTTP 200 (`.md`) | Credit-balance response: `free_balance`, `prepaid_balance`, `total_balance`, `free_grants`. |
| https://docs.x.com/developer-terms/agreement | HTTP 200 (`.md`) | X Content includes derivatives; deletion on removal and on termination; transfer limits. |
| https://docs.x.com/developer-terms/policy | HTTP 200 (`.md`) | Use-case approval, offline freshness, 24-hour removal, and a still-present reference to Free, Basic, and Pro plans. |
| https://docs.x.com/developer-terms/restricted-use-cases | HTTP 200 (`.md`) | Foundation/frontier-model training ban except Grok; redistribution limits; same-use-case app registration constraint. |
| https://x.com/en/tos | HTTP 200 | Multiple versions on one page. Current text until October 9, 2026 is labeled effective April 10, 2026. October 9 text is announced and not yet in force. |
| https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview | HTTP 200 | Vetted Development and Standard tiers. `r_member_social` closed to new requests. Development-tier default limits stated as 500 per app and 100 per member. Page links use `view=li-lms-2026-09`. |
| https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics | HTTP 200 | `r_member_postAnalytics`, known-post and aggregate reporting, and daily-aggregation exclusions including daily post impressions. |
| https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api | HTTP 200 | Member discovery requires `r_member_social`. Organization discovery requires `r_organization_social` and the member's page role. |
| https://learn.microsoft.com/en-us/linkedin/marketing/data-storage-requirements | HTTP 200 | Storage durations. Marketing version 202510 sunsets October 15, 2026. Personal numeric-history class is still not named. |
| https://learn.microsoft.com/en-us/linkedin/marketing/developer-ai-policy | HTTP 200 | AI prompt/training ban with enumerated exceptions. Independent client-provided data is exempt from these Marketing-API rules. Third-party processors need a written agreement. |
| https://help.x.com/en/using-x/view-counts | HTTP 403 | Not read. Do not use it as a rechecked source. |
| https://developers.facebook.com/docs/instagram-platform/insights/ | HTTP 400, title "Error" / "Sorry, something went wrong." | Not read. |
| https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/insights/ | HTTP 404, "Page Not Found". | Not read. |
| https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/insights | HTTP 400; effective URL redirected to the Insights path above. | Not read. |
| https://developers.facebook.com/documentation/instagram-platform/overview | HTTP 400, error page. | Not read. |
| https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights | HTTP 400, error page. | Not read. |
| https://developers.facebook.com/docs/instagram-api/guides/insights | HTTP 400; effective URL was the Insights path above. | Not read. |
| https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/ | HTTP 400, error page. | Not read. |
| https://developers.facebook.com/docs/graph-api/reference/instagram-user/insights/ | HTTP 404, "Page Not Found". | Not read. |

The X account archive page was not reopened in this pass. Prior archive claims are not re-verified here.

Web search returned snippets for Instagram Insights. Those pages did not load, so the snippets are not evidence and are not copied below.

## X

### Endpoints relevant to own-account analytics

`DOCUMENTED` from the timeline introduction, user-posts reference, user-lookup introduction, rate-limit page, and pricing page:

- `GET /2/users/{id}/tweets` returns posts authored by that user. The timeline introduction says this is the most recent posts, up to 3,200, with pagination and `exclude=replies` and/or `exclude=retweets`. It is a post list, not a historical performance curve.
- The user-posts OpenAPI page documents `max_results` minimum 5 and maximum 100, `pagination_token`, `start_time`, `end_time`, `since_id`, and `until_id`. `start_time` and `end_time` must be on or after 2010-11-06. That floor is an API parameter constraint, not proof that metrics exist back to 2010.
- `GET /2/users/me` is the authenticated-user lookup. The lookup introduction's example `public_metrics` object includes `followers_count`, `following_count`, `tweet_count`, and `listed_count`.
- `GET /2/users/:id` and username lookup exist. They are not on the owned-read endpoint list.
- `GET /2/tweets` and `GET /2/tweets/:id` exist. Generic post lookup is not on the owned-read list.
- `GET /2/tweets/analytics` accepts up to 100 ids, required `start_time` and `end_time`, and `granularity` of `hourly`, `daily`, `weekly`, or `total` (default `total`). Security on the opened OpenAPI page is OAuth 1.0a user token or OAuth 2 user token with `tweet.read` and `users.read`.
- `GET /2/usage/tweets` returns daily post-consumption counts. `GET /2/usage/credits` returns the payer credit balance. Neither call's unit price appears on the pricing page. `UNVERIFIED` whether either usage call is free.

`UNVERIFIED`: whether this installation's app is entitled to any of these endpoints, which fields a real response returns, paging completeness, or the private-metric age behavior on a real post.

### Permissions and discovery of own posts

`DOCUMENTED`:

- `GET /2/users/{id}/tweets` accepts a bearer token, OAuth 1.0a user token, or OAuth 2 user token with `users.read` and `tweet.read`.
- Owned-read pricing applies only when `{id}` matches the authenticated user and that user owns the developer app. A bearer-token call has no authenticated user, so it does not meet that condition. A company member authorizing an operator-owned app does not meet it either.
- Public metrics are documented as available with a bearer token. Non-public and organic metrics require user context and are documented for posts the user owns. Promoted metrics require user context and are documented for promoted posts.
- The home reverse-chronological timeline is a different endpoint and requires user authentication. It is not the own-post discovery call.

`UNVERIFIED`: the exact OAuth scope array on `GET /2/users/me`, because that endpoint's OpenAPI page was not opened. The scope name `users.read` is documented on related user-context endpoints. App-level permission to read protected posts, impressions, or private fields is not established.

### Metrics

`DOCUMENTED` public post counters and field paths:

- Reposts: `public_metrics.retweet_count` (does not include quotes).
- Quotes: `public_metrics.quote_count`.
- Likes: `public_metrics.like_count`.
- Replies: `public_metrics.reply_count`.
- Impressions: `public_metrics.impression_count`. The metrics page says this counts times the post appeared on a screen and is not unique.
- Bookmarks: `public_metrics.bookmark_count`.
- The user-posts schema requires those six public counters and describes `impression_count` as times the post has been viewed. That wording is still not a unique-people definition.

`DOCUMENTED` other classes:

- Non-public: `url_link_clicks`, `user_profile_clicks`, `engagements`.
- Video public views: media `public_metrics.view_count`, described as aggregated across posts that contain the video.
- Video playback quartiles are non-public media metrics.
- Organic and promoted objects split non-promoted and ad views. Public totals are described as the combined total.
- Non-public, organic, and promoted metrics are available only for posts created within the last 30 days. The opened page does not apply that 30-day limit to every public counter.

`UNVERIFIED`: which of these fields this app can actually receive, freshness, and whether a post older than 30 days still returns public counters. The view-counts help page returned 403, so that article was not rechecked.

### Pricing, credits, and endpoint billing

`DOCUMENTED` from the pricing page. Prices are per resource returned for reads and per request for writes. The page says there are no subscriptions and no minimum spend, and that prices can change. The Developer Console is the live rate source. These figures are documentation, not a quote for this account.

Read prices on the page:

| Resource | Documented unit |
| --- | --- |
| Posts: Read | $0.005 |
| User: Read | $0.010 |
| DM Event: Read | $0.010 |
| Following/Followers: Read | $0.010 |
| List, Space, Community, Note, Profile Update: Read | $0.005 |
| Like, Mute, Block: Read | $0.001 |

Owned reads are $0.001 per resource when `{id}` is the authenticated user and that user owns the app. The listed endpoints include `GET /2/users/{id}/tweets`, mentions, liked tweets, bookmarks, followers, following, blocking, muting, and the listed list endpoints. `GET /2/users/me`, `GET /2/tweets`, and `GET /2/tweets/:id` are not on that list.

Also documented:

- Pay-per-use plans are capped at 3 million post reads per monthly billing cycle. Higher volume is described as an Enterprise upgrade. This cap is separate from the per-request prices.
- Dedup is inside a UTC day, resets at midnight UTC, and is a soft guarantee. It is not a spend cap.
- A credit balance can go slightly negative. Requests are then blocked until credits cover the negative balance.
- Auto-recharge needs a default saved payment method. It does not run while the balance is zero or negative. It can charge at most once per 5 minutes. A spending limit can block requests until the next billing cycle.
- Buying X API credits can earn xAI API credits only after paid spend thresholds, and only if an xAI team is linked. That reward is not a zero-cash X credit.

`DOCUMENTED` conflict, not resolved into a single product catalog:

- The current pricing page says "No subscriptions."
- The developer policy still describes Free, Basic, and Pro plans and says use beyond that scope requires Enterprise.
- The changelog entry labeled February 6, 2026 says Public Utility apps continued to receive free scaled access, recently active legacy Free users received a one-time $10 voucher, and Basic and Pro remained available with an opt-in to pay-per-use.

`UNVERIFIED`: which of those products a new account can activate on 2026-10-07, this installation's console rates, balance, spending limit, or Enterprise entitlement. The $10 voucher and Public Utility access are not evidence for this installation. `GET /2/tweets/analytics` has no unit price on the pricing page, so its billing class is `UNVERIFIED`.

### Promotional eligibility

`DOCUMENTED` on the free-credits page and the changelog entry labeled October 2, 2026. The offer is rolling out. Until it is enabled for an account, saving a card or turning on auto-recharge grants nothing.

Incentive 1 is $20 of X API credits when an account saves its first eligible card. All of these must be true: the card is the only payment method and the account has never had a card, the account has never had a successful payment, the card is credit or debit and not prepaid, and that physical card has not already earned the credit on any account. Saving the card on the billing page does not require a purchase. A first credit purchase that also keeps the card on file can still earn the $20; the purchase itself is not what disqualifies a brand-new account. Accounts with a prior payment do not qualify.

Incentive 2 matches the first successful automatic recharge, capped at $50. Turning auto-recharge on does not grant it. A failed charge does not grant it. This is a paid charge. It is outside zero-cash mode.

Both grants are one-time per account and once per physical card, appear as free credits, are spent before purchased credits, expire three months after grant, and have no cash value. A new account that receives both would have $70 of free credits in total. That combined figure requires the paid recharge.

`GET /2/usage/credits` documents `free_balance`, `prepaid_balance` (which may be negative), `total_balance` clamped at zero, and unexpired `free_grants` with `amount` and optional `expires_at`. The schema does not include auto-recharge state, card eligibility, or a spending limit. The call's own price and rate limit were not on the pricing or rate-limit pages that were read.

**This installation has no eligibility evidence.** No developer account, app, card, free-credit balance, grant expiry, or console screenshot was checked. Saving a card was not done. The $20 description is not a balance.

### Rate limits

`DOCUMENTED`. Windows are per endpoint and per app or per user. Response headers are `x-rate-limit-limit`, `x-rate-limit-remaining`, and `x-rate-limit-reset`. A 429 is the documented throttle response. Rate limits are independent of usage billing. Limits below are per 15 minutes unless noted. They are documentation defaults, not a measured app limit.

| Endpoint | Per app | Per user |
| --- | --- | --- |
| `GET /2/users/me` | none listed | 75 |
| `GET /2/users/:id` | 300 | 900 |
| `GET /2/users/:id/tweets` | 10,000 | 900 |
| `GET /2/tweets/:id` | 450 | 900 |
| `GET /2/tweets` | 3,500 | 5,000 |
| `GET /2/usage/tweets` | 50 | none listed |
| `GET /2/tweets/analytics` | 300 | 300 |

`UNVERIFIED`: `GET /2/usage/credits` is absent from the rate-limit table that was read. Actual headers for this app are untested. Enterprise customers are documented to have custom limits.

### Retention

`DOCUMENTED`:

- If X Content is deleted, protected, suspended, withheld, modified, or has location removed, the licensee must delete or modify it as soon as reasonably possible, and in any case within 24 hours after a written request from X or the account owner, unless law prohibits that and X gives written permission.
- The developer policy repeats the 24-hour removal duty for stored X Content and says displayed content that disappears from the API must be removed as soon as reasonably possible or within 24 hours of a removal request.
- On termination, licenses expire and the licensee must permanently delete all Licensed Material.
- X Content includes posts, user profile information, other API data, and copies and derivative works.

`UNVERIFIED`: a specific retention period that would allow indefinite local analytics history of public counters. The opened terms require freshness and deletion on removal or termination. They do not grant a fixed multi-year archive of metric snapshots.

### AI constraints

`DOCUMENTED`:

- Restricted-use cases prohibit using the X APIs or X Content to fine-tune or train a foundation or frontier model, except Grok.
- The agreement prohibits providing the Licensed Material to a third party except as the agreement expressly permits. Redistribution of hydrated content is limited. Third-party recipients must agree to X's terms before receiving it.
- Aggregate analysis that does not store personal data such as user IDs and usernames is permitted only if the rest of the agreement and policy is followed.
- Developers must disclose the planned use and get approval before a substantive new use. Requiring end users to register apps for the same tool can be an enforcement issue. Dev, staging, and production copies of the same service are the stated exception.
- The February 23, 2026 changelog restricts programmatic replies on self-serve tiers. That is a write rule, not a read entitlement.

`UNVERIFIED`: whether sending post text, identifiers, or numeric metrics to a hosted OpenAI or Claude API is a permitted use, a prohibited third-party transfer, or allowed only after a specific X approval. The opened pages do not grant that payload. Public self-host distribution of an app that stores X Content is also not approved by these pages.

## LinkedIn unresolved gates

No implementation was started. These classifications remain gated. Approval for this installation is `UNVERIFIED`.

`DOCUMENTED` and still unresolved as product gates:

- Community Management is a vetted product with a Development tier and a Standard tier. Standard access requires an upgrade and a screencast of the requested use cases. No application has been submitted or approved here.
- Personal post discovery still requires `r_member_social`. The overview FAQ says that permission is closed and new access requests are not being accepted. A reporting permission does not discover posts.
- Per-post and aggregate member statistics still use `r_member_postAnalytics`. The opened statistics page says daily post impressions are not supported, and daily aggregation is not supported for `MEMBERS_REACHED`, `LINK_CLICKS`, `FOLLOWER_GAINED_FROM_CONTENT`, or `PROFILE_VIEW_FROM_CONTENT`. Each combination remains untested.
- Organization post discovery still requires `r_organization_social` and the authenticating member's company-page role. An application workspace admin is not that role. The organization share-statistics page was not reopened in this pass.
- Storage rules still distinguish member social activity (48 hours), organization social content (six weeks, or six months when it relates to an organization that authenticated), and organization page admin/reporting data (one year, excluding individual member-level data). Independently client-provided data is outside these Marketing API storage rules.
- Personal-post numeric history is still not given its own row. Whether impression and reaction totals from member post analytics are "member social activity" (48 hours) or another class is `UNVERIFIED`. Do not treat indefinite raw or derived personal history as permitted.
- The AI policy still prohibits using Marketing API data to train models or as an AI prompt except listed cases. Listed cases cover prioritization, sentiment/topic categorization, and accessibility. Creation and modification are restricted for content the application user did not create. General performance interpretation of numeric analytics is not an enumerated exception. A third-party model requires a written agreement at least as protective as the policy. Derived statistics are not given an automatic exemption. Client-provided data that did not come from the Marketing APIs is exempt from these specific rules and remains subject to other obligations.
- Marketing version 202510 still carries a deprecation notice: sunset on October 15, 2026. Opened pages link `view=li-lms-2026-09`. Copying an older version forward remains unsafe.

The overview FAQ now states Development-tier default limits of 500 requests per app and 100 per member, described as an increase from 100 and 10. Those numbers are documentation. This installation has no approved tier, so the effective limit is `UNVERIFIED`.

## Instagram unresolved gates

No implementation was started. Professional Creator/Business collection remains pending because the current official Insights pages did not load.

Failed this pass: the Insights URL, the Instagram Login insights URL, the Facebook Login insights URL, the platform overview, the account-insights reference, the older guides URL, the Instagram Login overview, and the Graph API insights reference. Responses were HTTP 400 error pages or HTTP 404. A search index showed snippets about permissions, metric deprecation, and API versions. Those pages were not opened, so scopes, Standard versus Advanced Access, app review, metric replacements, account and media coverage, retention, and AI processing stay `UNVERIFIED`.

Gates that remain open:

- Which login path covers the needed insights.
- Which permissions and access level an app must obtain, and whether app review is required.
- Which metrics exist for Creator versus Business accounts and for each media type.
- How long Instagram content and insights may be stored.
- Whether Instagram-derived text or metrics may be sent to an external model.
- Any authorized test response. None exists.

Personal Instagram accounts remain outside the product promise. A publishing connection would not close these gates.

## Material differences from PROVIDER_CAPABILITIES.md

Checked against `docs/PROVIDER_CAPABILITIES.md` as it stood when this note was written. Unchanged claims are not relisted as changes.

1. Applicable X terms version.

   Existing claim: "The terms effective January 15, 2026, applicable on this research date, prohibit scraping without written consent. The main terms page advertises a new version effective October 9."

   Opened `https://x.com/en/tos` on 2026-10-07. The page says the October 9, 2026 version is not yet in effect and points to the current terms below that notice. That current text is labeled effective April 10, 2026. January 15, 2026 still appears later on the same page as an older text. The April 10 text that is presented as current says the Services may not be scraped without X's express written permission. The not-yet-effective October 9 text contains the same scraping sentence.

2. Owned-read price.

   Existing claim: "Owned reads are discounted on listed endpoints, including `GET /2/users/{id}/tweets`, only when the authenticated user matches `{id}` and owns the developer app."

   The condition is unchanged. The pricing page now states the discount explicitly: those requests are "$0.001 per resource (1,000 resources for $1)." The capability note records the discount without that amount.

3. Post-analytics placement.

   Existing claim: "The Enterprise analytics endpoint documents hourly/daily/weekly timestamped metrics. Its Enterprise placement does not establish usage-based access, pricing or retrospective entitlement."

   The opened `get-post-analytics` page and the X API index entry "Get Post Analytics" do not label the endpoint Enterprise. The general rate-limit table lists `GET /2/tweets/analytics` at 300 requests per 15 minutes per app and per user. The pricing page still does not price it. Usage-based access, price, history depth, and entitlement remain `UNVERIFIED`. The OpenAPI granularity enum also includes `total`, in addition to hourly, daily, and weekly.

4. Pay-per-use catalog versus older plan names.

   Existing claim: "The official pricing page describes usage-based reads. It does not document a recurring free read tier."

   That pricing-page claim still matches the page that was read. The same day's developer policy still names Free, Basic, and Pro plans, and the February 6, 2026 changelog says Basic and Pro remained available. Whether a new account can still select those plans is `UNVERIFIED`. It does not create a documented recurring free read allowance on the pricing page.

5. Monthly post-read cap.

   The capability note does not record a monthly post-read ceiling. The pricing page and usage introduction now say pay-per-use plans are capped at 3 million post reads per monthly billing cycle.

6. Card credit without a purchase.

   Existing claim: a one-time $20 award for a new-to-paying account "saving its first eligible credit/debit card without making a purchase."

   That no-purchase path is still documented. The free-credits page also says a brand-new account's first purchase can still earn the $20 when the card is kept on file. The purchase is paid and is not part of zero-cash mode. Prepaid cards still do not earn the credit.

Items that still match the capability note and were re-read: $0.005 post reads, $0.010 user reads, the owned-read endpoint condition, UTC-day soft dedup, the 3,200-post timeline cap, public metric names, the 30-day limit on non-public classes, the closed `r_member_social` permission, LinkedIn storage durations, the LinkedIn AI exceptions, and the October 15, 2026 sunset warning for Marketing version 202510.

## Facts for a later zero-cash protocol

These are inputs. They are not an accepted protocol, and they do not authorize a call.

Read-only requests that the opened docs support as the smallest own-account check, if a later authorized run has a confirmed free-credit balance:

1. Inspect the Developer Console before any API call. Record whether auto-recharge is off, whether a spending limit can charge a card, the free-credit amount, and the grant expiry. The credits API schema does not report auto-recharge. This pass did not open a console.
2. `GET /2/users/me` with profile public metrics, user context. One returned user is a User Read.
3. `GET /2/users/{id}/tweets` for that same user, `max_results=5`, `exclude=replies,retweets`, and `tweet.fields` limited to creation time, author id, and `public_metrics`. Five is the smallest documented `max_results`. Billing follows posts actually returned.
4. A second observation of the same posts is a separate collection fact. Dedup may make the second UTC-day read unbilled, and the docs call that a soft guarantee.

Do not include in that minimal set: post id lookup of posts the timeline already returned, follower identity lists, search, counts, filtered stream, `GET /2/tweets/analytics`, writes, or DMs. Analytics has no documented unit price. Counts are priced and are not required to read own posts.

`GET /2/usage/credits` can separate `free_balance` from `prepaid_balance` and list grant expiry. Its price was not documented. Do not assume the call is free. Prefer the console balance until that price is known.

Documented resource estimate for one user object plus at most five returned posts, using only prices on the pricing page:

| Case | User reads | Post reads | Documented amount |
| --- | --- | --- | --- |
| One pass, owned-read conditions met, 5 posts | 1 × $0.010 | 5 × $0.001 | $0.015 |
| One pass, owned-read conditions not met, 5 posts | 1 × $0.010 | 5 × $0.005 | $0.035 |
| Two passes, no dedup assumed, owned-read met | 2 × $0.010 | 10 × $0.001 | $0.030 |
| Two passes, no dedup assumed, standard post rate | 2 × $0.010 | 10 × $0.005 | $0.070 |
| One pass, user has no posts | 1 × $0.010 | none | $0.010 |

Fewer than five returned posts costs less because reads are charged per returned resource. These amounts exclude an unpriced usage or analytics call. They are not this account's console price. The page says rates can change.

Hard stop, as facts rather than an approved procedure:

- No API call while eligibility, free balance, or expiry is unknown. All three are unknown now.
- No API call while auto-recharge is on or cannot be shown to be off.
- No card save, purchase, recharge, or auto-recharge enablement. The $20 credit requires saving an eligible card, and that action was not taken.
- Stop before a request whose worst documented case is the standard post rate, with dedup not assumed, if that amount exceeds the remaining free balance.
- Stop if `prepaid_balance` is negative, `total_balance` is zero, or the response asks for payment. The pricing page says a negative balance blocks requests until it is covered.
- A 429 is a rate-limit failure. It is not proof of a zero balance, and it is not a reason to buy credits.
- The 3 million monthly post-read cap is far above this estimate. It does not replace the free-balance stop.

## Authenticated access

Authenticated access remains unverified. No X, LinkedIn, or Instagram token was used. No response field, scope grant, credit balance, owned-read discount, or Insights metric has been demonstrated for this installation. OAuth login, if it happens later, still would not by itself prove discovery, impressions, or a free-credit balance.
