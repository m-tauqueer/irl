# LinkedIn access research for P09.S01.T01 / P09.S01.T02

Read date for every source below: **2026-12-22 local (2026-12-21 UTC)**. Public pages only. No login, app, credential or LinkedIn API call.
"Updated" is the `updated_at` value in the Microsoft Learn Markdown, or the revision date printed on a LinkedIn page. The Learn marketing pages were served as view `li-lms-2026-11`.

Labels
- **DOCUMENTED**: the cited page says it. It is not proof that this installation has access.
- **CONTRADICTORY**: primary pages disagree, or a page disagrees with itself.
- **UNVERIFIED**: not stated, not readable, or needs a real account.
- *Reading*: my interpretation of documented text, not LinkedIn's wording.

## 0. Sources

Learn base: `https://learn.microsoft.com/en-us/linkedin/`

| ID | URL (Learn paths are relative to the base) | Updated |
| --- | --- | --- |
| VER | marketing/versioning | 2026-11-16 |
| MIG | marketing/integrations/migrations | 2026-11-16 |
| CHG | marketing/integrations/recent-changes | 2026-12-16 |
| OVR | marketing/community-management/community-management-overview | 2026-05-15 |
| REV | marketing/community-management-app-review | 2026-02-11 |
| ACC | marketing/increasing-access | 2026-10-19 |
| REQ | marketing/community-management/integration-requirements-community-management | 2026-04-01 |
| MPS | marketing/community-management/members/post-statistics | 2026-12-16 |
| MVS | marketing/community-management/members/video-statistics | 2026-05-15 |
| MFS | marketing/community-management/members/follower-statistics | 2026-04-30 |
| PST | marketing/community-management/shares/posts-api | 2026-05-13 |
| SMD | marketing/community-management/shares/social-metadata-api | 2026-06-24 |
| ORG | marketing/community-management/organizations | 2026-02-11 |
| ACL | marketing/community-management/organizations/organization-access-control-by-role | 2026-04-30 |
| OSS | marketing/community-management/organizations/share-statistics | 2026-04-30 |
| OFS | marketing/community-management/organizations/follower-statistics | 2026-05-13 |
| OPS | marketing/community-management/organizations/page-statistics | 2026-06-24 |
| OLK | marketing/community-management/organizations/organization-lookup-api | 2026-04-30 |
| STO | marketing/data-storage-requirements | 2026-02-02 |
| RST | marketing/restricted-use-cases | 2025-08-29 |
| AIP | marketing/developer-ai-policy | 2026-01-14 |
| RAT | shared/api-guide/concepts/rate-limits | 2025-08-20 |
| AUT | shared/authentication/authorization-code-flow | 2026-05-15 |
| REF | shared/authentication/programmatic-refresh-tokens | 2025-10-08 |
| INT | shared/authentication/token-introspection | 2023-12-01 |
| PRO | shared/integrations/people/profile-api | 2026-04-30 |
| OID | consumer/integrations/self-serve/sign-in-with-linkedin-v2 | 2024-08-08 |
| LMT | https://www.linkedin.com/legal/l/marketing-api-terms | revised 2025-07-25 |
| API | https://www.linkedin.com/legal/l/api-terms-of-use | revised 2022-12-13 |
| D-M | dma/member-data-portability/member-data-portability-member/ | 2026-04-15 |
| D-3 | dma/member-data-portability/member-data-portability-3rd-party/ | 2026-04-15 |
| D-C | dma/member-data-portability/shared/member-changelog-api | 2026-04-15 |
| D-S | dma/member-data-portability/shared/member-snapshot-api | 2026-06-24 |
| D-D | dma/member-data-portability/shared/snapshot-domain | 2026-08-26 |
| D-P | dma/pages-data-portability/pages-data-portability-overview | 2026-12-16 |
| D-A | dma/pages-data-portability/analytics/organizational-page-content-analytics | 2026-12-16 |
| D-T | https://www.linkedin.com/legal/l/portability-api-terms | revised 2023-11-18 |
| H-P | https://www.linkedin.com/help/linkedin/answer/a701208 (combined post analytics) | "1 month ago" |
| H-C | https://www.linkedin.com/help/linkedin/answer/a704175 (creator analytics) | "1 month ago" |
| H-A | https://www.linkedin.com/help/linkedin/answer/a1373345 (audience analytics) | "2 years ago" |
| H-X | https://www.linkedin.com/help/linkedin/answer/a551206 (Page export) | "2 months ago" |
| H-D | https://www.linkedin.com/help/linkedin/answer/a6214075 (member portability) | "3 years ago" |

### Not read, or not found
- Guessed Learn paths returning 404: `members/follower-count`, `members`, `shares/webhooks`, `dma/pages-data-portability`, `dma/pages-data-portability/feed/dma-posts`, `.../feed/dma-feed-contents`. The current paths of the last two were not located, so DMA Page post-listing details are UNVERIFIED.
- `https://www.linkedin.com/legal/user-agreement` returned 200 but was not reviewed. The LinkedIn DPA (`https://legal.linkedin.com/bd-dpa`) was not opened.
- The Developer Portal needs login. Standard-tier numbers and per-endpoint limits were not seen.
- Portability Terms (D-T) were read in part: sections 1, 3 and parts of 2. The Page follower, video and page-view pages were read for permissions and definitions, not every sample.

## 1. Version and sunset

| Claim | Status | Source |
| --- | --- | --- |
| Latest version is **202611** (November 2026). No 202612 is listed. | DOCUMENTED | VER, CHG |
| 202611 sunsets **2027-11-16**. 202610: 2027-10-15. 202601: 2027-01-15. | DOCUMENTED | MIG |
| 202510 (2026-10-15) and 202511 (2026-11-16) are Deprecated. | DOCUMENTED | MIG |
| Monthly releases, each supported at least one year. Security, privacy and bug patches may land inside that window. | DOCUMENTED | VER |
| `Linkedin-Version: YYYYMM` is mandatory with no default; missing or sunset versions error. Base is `https://api.linkedin.com/rest/`. Pages also require `X-Restli-Protocol-Version: 2.0.0`. | DOCUMENTED | VER, PST |
| From 202604 member post statistics add `POST_SAVE`, `POST_SEND`, `LINK_CLICKS`, `PREMIUM_CTA_CLICKS`, `FOLLOWER_GAINED_FROM_CONTENT`, `PROFILE_VIEW_FROM_CONTENT`. | DOCUMENTED | MPS, CHG |
| From 202605 response `metricType` is a plain string; earlier versions return an object. | DOCUMENTED | MPS, CHG |
| 202611 changes are Boost, ads and conversions. No organic-analytics breaking change is listed. | DOCUMENTED | CHG |
| The member DMA snapshot endpoint accepts only version `202312`; others fail with 426. The changelog page also says to send `202312`. | DOCUMENTED | D-S, D-C |

## 2. Products, scopes, review and eligibility

| Claim | Status | Source |
| --- | --- | --- |
| Community Management (CM) grants `r_member_postAnalytics`, `r_member_profileAnalytics`, `r_basicprofile`, `r_organization_social`, `rw_organization_admin`, `r_organization_followers`, `r_organization_social_feed`, `r_1st_connections_size`, plus write scopes. All are 3-legged member permissions. | DOCUMENTED | ACC |
| `r_member_social` is not in that product list. It is "closed"; requests are not being accepted. | DOCUMENTED | OVR FAQ 6, ACC, PST |
| **CM is only available to registered legal organizations, for commercial use cases only.** | DOCUMENTED | REV |
| Development-tier review checks use case, business email, organization, website/domain, and app verification by the organization's Page super admin. Personal email addresses fail vetting. A privacy policy is requested. | DOCUMENTED | REV |
| A rejected app cannot re-apply; a new app is needed. | DOCUMENTED | REV |
| Standard tier also needs a screencast, test credentials and storage/privacy compliance. LinkedIn may refuse even if minimums are met. | DOCUMENTED | REV, ACC |
| Page-management and profile (executive/advocacy) screencasts include *posting* through the app; missing functions can be noted in the recording. The Page Analytics case does not require posting. | DOCUMENTED | REV |
| There is no analytics-only screencast case for **member** profiles. Whether a read-only member-analytics app passes is unknown. | UNVERIFIED | REV |
| CM must be requested from a new app that has no other API products. | DOCUMENTED | OVR FAQ 4 |
| So sign-in with OpenID Connect may need another app, or `r_basicprofile` + `GET /v2/me` for identity. | *Reading*; UNVERIFIED | OVR, OID, PRO |
| Development integration must be finished within 12 months of access. | DOCUMENTED | ACC |
| Using the APIs on accounts you manage yourself ("internal purposes") is allowed; you are then the Authorized Client. | DOCUMENTED | LMT 1.8 |
| Apps must not require Users to obtain their own access credentials. A self-hosted operator registering their own app is arguably the developer, not a User. LinkedIn does not address self-hosted software. | UNVERIFIED | API 2.2 |
| Self-serve products give only `openid`, `profile`, `email`, `w_member_social`. None grants analytics or post reading. | DOCUMENTED | https://learn.microsoft.com/en-us/linkedin/shared/authentication/getting-access (2026-06-03), OID |

## 3. Personal profile

### 3.1 Discovery
| Claim | Status | Source |
| --- | --- | --- |
| `GET /rest/posts?q=author&author={person URN}` needs `r_member_social`, which is closed. Automatic discovery is unavailable to a new app. | DOCUMENTED | PST, OVR |
| Aggregate `q=me` statistics return no post identities. | DOCUMENTED (response schema) | MPS |
| MPS describes `r_member_postAnalytics` as "Retrieve your posts and their reporting data"; ACC says "Retrieve analytics for your posts". The Posts API lists only `r_member_social` for reading member posts. Do not infer discovery from the MPS wording. | CONTRADICTORY | MPS, ACC, PST |
| Known-post reporting accepts only `ugcPost` or `share` URNs. | DOCUMENTED | MPS |
| Turning a pasted URL that contains an `activity` id into the right `share`/`ugcPost` URN is not described on the pages read. Do not reuse the digits under another URN type. | UNVERIFIED | - |
| Whether a member's post by another author is rejected (ownership proof) is implied by "authenticated member" but not specified as an error. | UNVERIFIED | MPS |

### 3.2 Post metrics
`GET /rest/memberCreatorPostAnalytics`, scope `r_member_postAnalytics` (MPS). `q=entity` is one post; `q=me` is all posts combined. **One `queryType` per request.** The value is `count` (Long).

| `queryType` | Definition (MPS / MVS) | DAILY |
| --- | --- | --- |
| `IMPRESSION` | Number of impressions of the entity | See below |
| `MEMBERS_REACHED` | Members reached / unique impressions | No |
| `REACTION` | Number of reactions | Yes |
| `COMMENT` | Number of comments | Yes |
| `RESHARE` | Number of reshares/reposts | Yes |
| `POST_SAVE` | Times saved | Yes (not excluded) |
| `POST_SEND` | Times sent through LinkedIn messaging | Yes (not excluded) |
| `LINK_CLICKS` | Link clicks | No |
| `PREMIUM_CTA_CLICKS` | Premium call-to-action clicks | Yes (not excluded) |
| `FOLLOWER_GAINED_FROM_CONTENT` | Followers gained from the entity | No |
| `PROFILE_VIEW_FROM_CONTENT` | Profile views driven by the entity | No |
| `VIDEO_PLAY` (`/memberCreatorVideoAnalytics`) | Plays of at least 2 seconds; unavailable after one year from post creation | Yes |
| `VIDEO_VIEWER` | Unique engaged viewers; same one-year limit | No, and no date range |
| `VIDEO_WATCH_TIME` | Total watch time in ms | No, and no date range |

- `TOTAL` is the default. With no `dateRange` it returns the post's lifetime value. Start is inclusive, end exclusive. DOCUMENTED (MPS).
- Post-level daily impressions: the note says "not supported if given entity is post", while the parameter table does not list `IMPRESSION` among the DAILY exclusions. CONTRADICTORY (MPS). Treat as unsupported.
- `count` is "best-effort accurate". For `q=me`, `RESHARE`, `REACTION`, `COMMENT` are derived, near-real-time, may lag, and are often slightly **higher** than the UI because duplicate events are not removed. LinkedIn says to use them for daily trends. DOCUMENTED (MPS).
- That caveat is printed only under `q=me`. Whether `q=entity` shares it: UNVERIFIED.
- LinkedIn's suggested exact alternative (Reactions or Social Metadata API) needs `r_member_social_feed` for a member's posts, "granted to select developers only". DOCUMENTED (MPS, SMD).

### 3.3 Followers and profile
| Claim | Status | Source |
| --- | --- | --- |
| `GET /rest/memberFollowersCount?q=me` returns lifetime `memberFollowersCount`; scope `r_member_profileAnalytics`. | DOCUMENTED | MFS |
| `q=dateRange` returns per-day `memberFollowersCount`; end exclusive. | DOCUMENTED | MFS |
| Whether the daily number is that day's total or its new followers. MFS says "daily followers count"; CHG (June 2025) speaks of "gained member followers" and of "time-bound followers count". | CONTRADICTORY | MFS, CHG |
| The permission text mentions profile viewers and search appearances, but no endpoint returning them was found in the pages read. | UNVERIFIED | MFS, ACC |

## 4. Company page

### 4.1 Role and verification
| Claim | Status | Source |
| --- | --- | --- |
| `GET /rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED` lists the authenticated member's roles; paged with `start`/`count` and a `next` link. | DOCUMENTED | ACL |
| States: `APPROVED`, `REJECTED`, `REQUESTED`, `REVOKED`. Only `APPROVED` is a live role. | DOCUMENTED | ACL |
| The Page URN is returned as `organization` in some samples and `organizationTarget` in others. The adapter must tolerate and fixture both. | CONTRADICTORY | ACL |
| Follower, share and page statistics need an authenticated `ADMINISTRATOR`. | DOCUMENTED | ORG, OSS, OFS, OPS |
| Other roles are described as able to view analytics (`ANALYST`, `CURATOR`), but the statistics endpoints list only `ADMINISTRATOR`. Treat others as unauthorized. | DOCUMENTED; API result UNVERIFIED | ACL, OSS |
| ACL lists read-only `r_organization_admin`, but ACC assigns it to Advertising and Lead Sync, not CM. The statistics pages list only `rw_organization_admin`. An analytics-only CM app must therefore ask for a write-capable scope. | CONTRADICTORY | ACL, ACC, OSS |
| Showcase URNs: OSS accepts `organizationBrand`; OLK says that API is deprecated since Jan 2024 and maps brand ids to `organization`. | CONTRADICTORY | OSS, OLK |
| Two test organizations need no admin role (`2414183`, `6177438`). App approval and a token are still needed. | DOCUMENTED | ORG |

### 4.2 Discovery
| Claim | Status | Source |
| --- | --- | --- |
| `GET /rest/posts?q=author&author={organization URN}` with `r_organization_social`. | DOCUMENTED | PST |
| Page roles listed: `ADMINISTRATOR`, `DIRECT_SPONSORED_CONTENT_POSTER`, `CONTENT_ADMIN`. ACL calls the last one `CONTENT_ADMINISTRATOR`. | CONTRADICTORY (name) | PST, ACL |
| `start` default 0; `count` default 10, max 100; `sortBy` `LAST_MODIFIED` (default) or `CREATED`, descending. | DOCUMENTED | PST |
| A page may hold fewer than `count` items while more exist. Follow `links` `next`; do not stop on a short page. | DOCUMENTED | PST |
| Results include sponsored/dark posts with organic ones; `isDsc` is deprecated. | DOCUMENTED | PST |
| Time fields: `createdAt`, `publishedAt`, `lastModifiedAt` (epoch ms). IDs are `urn:li:share:*` or `urn:li:ugcPost:*`. | DOCUMENTED | PST |
| No total history cap or `since` parameter is stated. | UNVERIFIED | PST |

### 4.3 Post metrics
`GET /rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity={URN}` with `shares=List(...)` or `ugcPosts=List(...)` (OSS). Organic activity only. No pagination.

| `totalShareStatistics` field | Definition (OSS) |
| --- | --- |
| `impressionCount` | Number of impressions |
| `uniqueImpressionsCount` | Number of unique impressions |
| `clickCount` | Number of clicks |
| `likeCount` | Number of likes; **can be negative** when a sponsored like is later removed |
| `commentCount` | Number of comments |
| `shareCount` | Number of shares |
| `engagement` | (clicks + likes + comments + shares) / impressions, double |

- Specific posts return lifetime values only; time ranges are unsupported for them. DOCUMENTED.
- The endpoint covers a **rolling 12 months**, though it calls results "lifetime". For older posts it is unclear whether counts shrink, freeze or vanish. CONTRADICTORY.
- Posts with no actions or impressions are omitted and "can be assumed" to be 0. DOCUMENTED. An omission can also mean an expired or wrong URN (*Reading*).
- `uniqueImpressionsCount` is missing from the per-post samples and appears as `uniqueImpressionsCounts` in the daily sample. CONTRADICTORY.
- Page-level time ranges use `DAY` or `MONTH`. Time-bound `shareCount` excludes instant reposts, so it will not match lifetime. DOCUMENTED.
- Whether `likeCount` counts all reaction types is not stated. UNVERIFIED. `socialMetadata` gives per-type reaction counts and comment totals, with `r_organization_social_feed` (SMD), and covers organic *and sponsored* activity.
- Maximum URNs per `List(...)`: UNVERIFIED.

### 4.4 Followers and page views
| Claim | Status | Source |
| --- | --- | --- |
| Total followers: `GET /rest/networkSizes/{organization URN}?edgeType=COMPANY_FOLLOWED_BY_MEMBER` -> `firstDegreeSize`. | DOCUMENTED | OLK |
| `organizationalEntityFollowerStatistics` no longer returns a total. Without a range it returns demographic facets, each limited to the top 100. | DOCUMENTED | OFS |
| With `timeIntervals` (`DAY`, `WEEK`, `MONTH`) it returns `followerGains.organicFollowerGain` and `.paidFollowerGain`, from 12 months ago until **2 days ago**. | DOCUMENTED | OFS |
| The prose calls these "aggregate follower count", but the fields are gains. Store as interval gains. | *Reading* | OFS |
| Page views: `GET /rest/organizationPageStatistics`, `views.*.pageViews`, `DAY`/`MONTH`. Here range start is *exclusive* and end *inclusive*, unlike share statistics. | DOCUMENTED | OPS |

## 5. Tokens

| Claim | Status | Source |
| --- | --- | --- |
| Access tokens last 60 days. Authorization codes last 30 minutes. | DOCUMENTED | AUT |
| Refresh tokens last 365 days from the first grant; refreshing does not extend them. Then the member must reauthorize. | DOCUMENTED | REF |
| Refresh tokens are for "a limited set of partners" (AUT) versus "all approved MDP partners" (REF). Whether a CM Development app gets them is unknown. | CONTRADICTORY | AUT, REF |
| The REF sample shows `expires_in: 86400` although its text says 60 days. Always use the returned values. | CONTRADICTORY | REF |
| LinkedIn may revoke any token at any time; fall back to OAuth. | DOCUMENTED | REF |
| **Requesting a different scope set invalidates all earlier access tokens** for that member and app. Connecting a Page after a profile could break the profile connection. | DOCUMENTED; effect is *Reading* | AUT |
| Multiple scopes are all-or-nothing on the consent screen. | DOCUMENTED | AUT |
| `POST https://www.linkedin.com/oauth/v2/introspectToken` returns `active`, `status`, `scope` and `expires_at`. | DOCUMENTED | INT |
| Plan for tokens of at least 1,000 characters. | DOCUMENTED | AUT, REF |
| Person URNs are unique to the application. A new app means new person ids, so the same member will not match the old identity. | DOCUMENTED; effect is *Reading* | LMT 3.1(e) |

## 6. Rate limits

| Claim | Status | Source |
| --- | --- | --- |
| Development: 500 calls per app and 100 per member per 24 h. | DOCUMENTED | ACC, OVR |
| Development: **no BATCH_GET calls**, and social-action webhooks are disabled. | DOCUMENTED | ACC |
| Standard: "No restrictions" (ACC), while RAT says every app has daily limits that vary by endpoint and are shown only in the Developer Portal. | CONTRADICTORY | ACC, RAT |
| Over-limit calls get 429. The portal's usage view is by UTC day. Whether the "24 hrs" window resets at UTC midnight is not stated. | DOCUMENTED / reset UNVERIFIED | RAT, ACC |
| Admin email alert at 75% of the app limit, delayed 1-2 hours; no member-level alert. | DOCUMENTED | RAT |

*Reading, arithmetic:* a profile post snapshot of 5 metrics costs 5 calls. At 100 per member per day that is at most 20 post snapshots, or 19 plus follower calls. A Page snapshot can cover many posts in one finder call.

## 7. Storage, deletion, display

| Data | Limit | Status / source |
| --- | --- | --- |
| Authenticated member's person id and basic profile | No duration limit (with consent) | DOCUMENTED STO |
| Post, organization and other URNs/IDs | No duration limit | DOCUMENTED STO |
| Members' social activity, including posts, likes, comments and their **metadata** (time, content, visibility) | **48 hours** | DOCUMENTED STO |
| Other members' profile data | 24-hour cache only | DOCUMENTED STO |
| Organization social activity | 6 weeks; **6 months** if the organization authenticated | DOCUMENTED STO |
| Organization profile | 8 weeks if authenticated | DOCUMENTED STO |
| Page admin/reporting data (followers, summary of social actions, visitors; not member-level) | **1 year** | DOCUMENTED STO |
| **Personal-profile analytics numbers (impressions, reactions, follower totals)** | **No row names them** | UNVERIFIED |

- If two rows apply, the shortest wins. DOCUMENTED (STO).
- Marketing Data may not be stored **except as expressly permitted** by the documentation. DOCUMENTED (LMT 4.1). *Reading:* with no row for personal analytics, the safe position is no durable history. At most 48 hours, and even that needs LinkedIn's confirmation.
- "Member Data" covers data relating to an individual's activity on LinkedIn (LMT 3.1(e)). It may only be **displayed in the app**; it may not be exported or transferred, even to the client (LMT, RST). *Reading:* irl CSV/report export must exclude API-sourced personal-profile data.
- Display is limited to people associated with that Page or profile. DOCUMENTED (RST).
- "Content" includes derived, anonymized and aggregated versions (API 1.3). Derived metrics do not escape the rules.
- Delete within **10 days** when service ends and data is no longer needed, or on client request (LMT 4.2). The base terms say **immediately** on user request or account closure, including tokens (API 4.4). Use the stricter rule. Member Data must go immediately when the terms end (LMT 4.2).
- Stop collecting once the client leaves or withdraws (LMT 3.2(h)). After a token expires, fresh consent is needed to continue collecting **and storing** (API 5.2).
- LinkedIn data must be viewable separately from other platforms (LMT 5.1). Security incidents are reported to LinkedIn within 24 hours (API 7.1).
- Marketing API storage and AI rules do not apply to data independently provided by clients and not retrieved through these APIs. DOCUMENTED (STO, AIP).

## 8. External AI models

| Data | May it be a prompt to a hosted model? | Status |
| --- | --- | --- |
| Any API-derived page or member data, by default | **No.** Prohibited for training and prompts unless an exception applies; covers "all data fields available via these APIs". | DOCUMENTED AIP I |
| Text of posts/comments by a **consenting current app user** (member, or Page admin for the Page) | Yes, only to prioritize, classify/sentiment, support accessibility, or modify/create content | DOCUMENTED AIP II.A |
| Text by other members or pages | Yes as prompt (never training), only to prioritize, classify/sentiment or support accessibility; no creation or modification | DOCUMENTED AIP II.B |
| **Numeric metrics, follower counts, derived velocity/percentiles** | **No exception covers them**; exceptions are limited to content | DOCUMENTED rule; result is *Reading* |
| Performance explanation or advice | Not a listed use; unlisted uses are prohibited | DOCUMENTED AIP II.A.5, II.B.4 |
| Manually entered or natively exported data supplied by the user | These rules do not apply; other obligations still do | DOCUMENTED AIP |

A third-party model provider needs a **written agreement at least as protective** as the policy. Users must see an AI label, how it works, whether data is shared with third parties, an inaccuracy warning and a report channel (AIP).

## 9. Alternative found: EU DMA portability APIs

This route is absent from the repo's notes. It has separate terms and scopes.

| Claim | Status | Source |
| --- | --- | --- |
| **Member (self) product:** a member builds an app to fetch their own data. Access follows accepting terms, using LinkedIn's default Page; no organization vetting is described. | DOCUMENTED | D-M |
| Only members whose LinkedIn profile location is in the EU/EEA or Switzerland can use the member APIs. | DOCUMENTED | D-M, H-D |
| Third-party member product: business verification and review required. D-3 names only the EEA; H-D includes Switzerland. | DOCUMENTED; region CONTRADICTORY | D-3, H-D |
| Self scope is `r_dma_portability_self_serve` (D-M) or `r_dma_portability_member` (D-C, D-S). | CONTRADICTORY | D-M, D-C, D-S |
| Snapshot domain `MEMBER_SHARE_INFO` returns all posts/reshares with date, URL, commentary and visibility: **personal post discovery with history**. | DOCUMENTED | D-S, D-D |
| Changelog returns events since consent, last 28 days, `count` 1-50 (10 advised), hourly polling advised. | DOCUMENTED | D-C |
| The domain list has no post-impression, reach or received-reaction domain, so this gives discovery, not performance metrics. | DOCUMENTED (absence from list) | D-D |
| **Pages product:** `r_dma_admin_pages_content`; business verification; decision expected in 7 business days. Page analytics allow `ADMINISTRATOR`, `CONTENT_ADMINISTRATOR` or `ANALYST`. | DOCUMENTED | D-P, D-A |
| Pages analytics offers post-level trend data for impressions, unique impressions, clicks, comments, reactions, reposts. But values are **randomized**, small values become **0**, and an exhausted quota also returns 0. | DOCUMENTED | D-A |
| That 0 conflicts with irl's exact-zero rule. Store as `APPROXIMATE`, never an exact zero. | *Reading* | D-A, METRICS |
| No region limit for the Pages product was found on its overview; terms say "to the extent legally required". | UNVERIFIED | D-P, D-T |
| Portability storage lasts while consent/rights last; delete immediately on request. Marketing storage limits are not imported by these terms. | DOCUMENTED | D-T 3 |
| No AI clause was found by text search of D-T. That is not permission. | UNVERIFIED | D-T |

## 10. Capability matrix

"Yes" means documented and gated on approval. Nothing is authenticated here.

| Capability | Personal profile (CM) | Company page (CM) | Manual / native export |
| --- | --- | --- | --- |
| Identity | Yes, `r_basicprofile` (app-specific id) | Yes, approved `ADMINISTRATOR` ACL | Self-declared; cannot claim an identity |
| Automatic discovery | **No**, `r_member_social` closed | Yes, `r_organization_social` | User supplies posts |
| Known-post metrics | Yes, one call per metric | Yes, many posts per call | Yes |
| Impressions | Yes, `IMPRESSION` | Yes, `impressionCount` (organic) | Yes |
| Unique reach | Yes, `MEMBERS_REACHED` | Documented; sample gaps | If shown |
| Reactions / comments / reshares | Yes, best-effort | Yes, `likeCount` semantics open | Yes |
| Saves / sends | Yes, 202604+ | Not in share statistics | If shown |
| Daily post history | Partly; not impressions | **No**; page-level only | If shown |
| Follower total | Yes, `q=me` | Yes, `networkSizes` | Yes |
| Daily followers | Field meaning open | Yes, gains, 2-day lag | Yes |
| History retention | **Unresolved**; assume none beyond 48 h | 1 year numbers; 6 months content | App policy |
| Export from irl | **No** | Reporting to the authorized client; exclude member data | Yes |
| Hosted AI on metrics | **No** | **No** | Outside these rules; app consent applies |
| Eligible installer | Registered organization, commercial use | Same | Anyone |

## 11. Proposed collection contract

Status: proposal for P09.S01.T02, disabled until section 13 gates pass.

**Common**
1. Pin `Linkedin-Version: 202611` in one constant; record it as source version. Warn 60 days before 2027-11-16.
2. Two entity types, `LINKEDIN_MEMBER` (`urn:li:person`) and `LINKEDIN_ORGANIZATION` (`urn:li:organization`), with separate namespaces. Key member identity by client id + person id.
3. Request one fixed scope union per app, so a second connection does not invalidate the first. If scopes change, mark that member's other connections for recheck.
4. Use returned expiry values. Without a refresh token, prompt for reauthorization before day 60.
5. Budget both daily limits before dispatch. Never use BATCH_GET at Development tier. A 429 ends the run without zeros.
6. Tag every value `linkedin_marketing_api`, with a class and `expires_at`. Purge covers derived rows, caches, reports and backups.
7. The AI gate denies all `linkedin_marketing_api` numbers and derivatives. Deterministic reports still work.

**Personal profile** (scopes `r_basicprofile`, `r_member_postAnalytics`, `r_member_profileAnalytics`)
- No discovery. The user registers a post by `share`/`ugcPost` URN. Reject `activity` ids until a mapping is verified.
- Collect `TOTAL` for `IMPRESSION`, `MEMBERS_REACHED`, `REACTION`, `COMMENT`, `RESHARE`. Other metrics are optional and separately budgeted.
- Core engagement = `REACTION + COMMENT + RESHARE`, only if all three are present. Definition key `linkedin.member.*`; flag `PROVIDER_BEST_EFFORT`.
- Default to **live display only**, with no durable snapshots, until LinkedIn confirms a retention class. Velocity and same-age benchmarks need longer history and stay unavailable.
- Exclude from export.

**Company page** (scopes `rw_organization_admin`, `r_organization_social`)
- The write-capable `rw_organization_admin` needs a recorded least-privilege exception. The adapter issues GET only.
- Verify an `APPROVED` `ADMINISTRATOR` ACL at connect and before each run. If it is lost, pause and mark `PERMISSION_DENIED`.
- Discover with `sortBy=CREATED`, `count=100`, following `next` to the cutoff. Checkpoint by `createdAt` + URN with overlap. Separate or exclude sponsored/dark posts.
- Metrics: the seven fields in 4.3. Core engagement = `likeCount + commentCount + shareCount`, key `linkedin.organization.*`, **not comparable** with member metrics until `likeCount` is confirmed. Store provider `engagement` separately because it includes clicks.
- Keep a negative `likeCount` and flag it. It is not a parse error.
- Omitted post: record a provider-implied zero only when the request succeeded, the post was recently confirmed by discovery and is under 12 months old. Otherwise `NOT_RETURNED`. This needs an owner decision because METRICS separates missing from zero.
- Stop collecting posts older than 12 months.
- Follower total is a point-in-time value. `followerGains` is a separate interval metric; do not request the latest 2 days.
- Retention: numbers 1 year, post text/metadata 6 months, organization profile 8 weeks, URNs unrestricted. Do not collect commenter or reactor identities.

**Disconnect and deletion**
- Disconnect stops collection at once. It cannot keep history indefinitely: purge within 10 days unless a documented need remains.
- User deletion request: delete immediately, including tokens. App shutdown or termination: delete member data immediately.

## 12. Manual-only fallback

- Offer it for both entity types, labelled "Entered or uploaded by you. Not verified by LinkedIn".
- Sources: values the user reads in LinkedIn, or files they export. Personal: content and audience analytics as `.XLSX`; a per-post table as CSV is rolling out and may be absent (H-C, H-P, H-A). Page: Content, Visitors, Followers, Competitors as XLS (H-X).
- File columns are not documented. Build import mapping from a real owner-supplied file, not from guesses. UNVERIFIED.
- LinkedIn calls personal impressions an estimate, and its engagement total includes **saves and sends** (H-P). Never import that as core engagement.
- Never relabel API data as manual to avoid storage or AI rules. No scraping or browser automation.
- Existing manual observations then support history, velocity and benchmarks, under existing consent and policy.
- "Download your account data" is open to all members (H-D) and may list posts. Contents were not checked. UNVERIFIED.

## 13. Gates needing an account, approval or decision

| # | Gate | Who |
| --- | --- | --- |
| 1 | Is the operator a registered legal organization with a commercial use, business email, website, privacy policy and verified Page? If not, automatic CM collection is blocked. | Owner |
| 2 | CM Development approval for a read-only, self-hosted analytics app | LinkedIn |
| 3 | Written answer on retention of personal analytics numbers | LinkedIn |
| 4 | Written answer on AI interpretation of metrics; processor agreement | LinkedIn, owner |
| 5 | Is the owner's LinkedIn profile located in the EU/EEA/Switzerland? Decides whether the DMA self route is worth a separate decision record. | Owner |
| 6 | Real profile probe: scopes, own-post check, `activity` mapping, DAILY behaviour, daily follower meaning | Approved app + profile |
| 7 | Real Page probe: ACL shape, admin versus analyst, `likeCount`, unique impressions, omitted posts, posts over 12 months, list size | Approved app + Page admin |
| 8 | Refresh token issued? Actual limits in the portal? | Approved app |
| 9 | Scope-change token invalidation with a profile and a Page | Approved app |
| 10 | Owner decision on provider-implied zero and on `rw_organization_admin` | Owner |
| 11 | Real export files for import mapping | Owner |

Until gates 1-2 pass, P09.S01.T01 cannot be completed: it requires authorized profile and Page probes. The contract, fixtures and manual path can proceed.

## 14. Differences from the repo's notes

New or changed
1. Current version is 202611. 202510 and 202511 are now past sunset; the repo still describes 202510's sunset as upcoming.
2. Registered-organization, commercial-only eligibility is not in the notes. REV is dated 2026-02-11, so this was missed, not newly introduced.
3. Development tier forbids BATCH_GET and disables webhooks.
4. MPS and CHG were updated 2026-12-16, after the repo's 2026-10-07 read. MPS carries the reaction/comment/reshare accuracy caveat. I had no older copy to confirm when it was added.
5. Personal data export is prohibited, storage is deny-by-default, and disconnect has a 10-day purge duty.
6. AI: the repo calls numeric interpretation "not clearly enumerated". The text is stronger: all API fields are prohibited unless excepted, and the exceptions cover content only. Creation/modification *is* allowed for a consenting user's own content.
7. Page specifics absent from the notes: 12-month window, omitted-post zero, negative likes, 2-day follower lag, `networkSizes` for totals.
8. DMA portability APIs are not mentioned in the notes.

Still accurate: `r_member_social` closed; 500/100 limits; scope names; daily-aggregation exclusions; the 48-hour, six-week/six-month and one-year classes; unclassified personal numeric history.
