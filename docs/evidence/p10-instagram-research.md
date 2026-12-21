# Instagram own-account analytics: primary-source findings (P10.S01.T01 / T02)

All sources read **2026-12-22** unless stated. No login, app, credential or API call was used, so nothing here is authenticated evidence.

Labels: **DOCUMENTED** = the cited Meta page was retrieved and says this. **CONTRADICTORY** = Meta pages disagree. **UNVERIFIED** = not established by any page read. *Inference* marks my reading, not Meta's words.

## 0. How the pages were read, and why the earlier refresh failed

- Meta moved the docs from `/docs/instagram-platform/...` to `/documentation/instagram-platform/...`. Old URLs redirect, 400 or 404 depending on User-Agent (the 400s came with a browser-like UA).
- The new pages return HTTP 200. Adding `.md` gives Markdown. Index: https://developers.facebook.com/documentation/instagram-platform/llms.txt
- **Trap:** the changelog's Markdown copy is stale (stops at 2026-07-30). The HTML page, updated 2026-12-16, holds later entries that matter here. Read the changelog as HTML with a browser User-Agent.
- "Page date" below is Meta's own "Updated" value.

| Key | URL (prefix `https://developers.facebook.com`) | Page date |
|---|---|---|
| OVR | /documentation/instagram-platform/overview | 2026-10-29 |
| INS | /documentation/instagram-platform/insights | 2026-12-14 |
| MI | /documentation/instagram-platform/reference/instagram-media/insights | 2026-12-17 |
| UI | /documentation/instagram-platform/api-reference/instagram-user/insights | 2026-12-17 |
| MED | /documentation/instagram-platform/reference/instagram-media | 2026-12-11 |
| UM | /documentation/instagram-platform/instagram-graph-api/reference/ig-user/media | 2026-09-28 |
| STO | /documentation/instagram-platform/instagram-graph-api/reference/ig-user/stories | not captured |
| USR | /documentation/instagram-platform/instagram-graph-api/reference/ig-user | not captured |
| CL | /documentation/instagram-platform/changelog (HTML) | 2026-12-16 |
| UNI | /documentation/instagram-platform/instagram-api-with-unified-login | 2026-10-13 |
| UNI-GS | .../instagram-api-with-unified-login/get-started | 2026-10-27 |
| UNI-AUTH | .../instagram-api-with-unified-login/authentication | 2026-10-13 |
| UNI-PERM | .../instagram-api-with-unified-login/permissions | 2026-10-14 |
| UNI-ELIG | .../instagram-api-with-unified-login/eligibility-and-troubleshooting | 2026-12-03 |
| MIG | .../instagram-api-with-instagram-login/migration-guide | 2026-11-11 |
| IGL | .../instagram-api-with-instagram-login/business-login | 2026-03-13 |
| IGL-GS | .../instagram-api-with-instagram-login/get-started | 2024-12-02 |
| REF | /documentation/instagram-platform/reference/refresh_access_token | 2025-07-17 |
| APP | /documentation/instagram-platform/create-an-instagram-app | 2025-05-14 |
| REV | /documentation/instagram-platform/app-review | 2026-06-30 |
| WH | /documentation/instagram-platform/webhooks/setup | 2026-12-11 |
| WHF | /documentation/instagram-platform/webhooks/fields | 2026-10-28 |
| PERM | /documentation/development/permissions | 2026-12-17 |
| FLB | /documentation/facebook-login/facebook-login-for-business | 2026-11-19 |
| ACC | /documentation/development/graph-api/overview/access-levels | 2026-06-30 |
| BV | /documentation/development/release/business-verification | 2023-07-07 |
| MODE | /documentation/development/build-and-test/app-modes | not captured |
| DUC | /documentation/resp-plat-initiatives/individual-processes/data-use-checkup | not captured |
| DEL | /documentation/development/create-an-app/app-dashboard/data-deletion-callback | 2025-11-07 |
| RATE | /docs/graph-api/overview/rate-limiting | none shown |
| PAGE | /docs/graph-api/results | none shown |
| VER | /docs/graph-api/guides/versioning ; /documentation/development/graph-api/changelog | none shown |
| TERMS | /terms/ | 2026-02-03 |
| TERMS-3e | /terms/3e/ | 2025-02-03 |
| TERMS-12n | /terms/12n/ | 2020-07-01 |
| POL | /devpolicy/ | 2026-12-01 |

**Not read:** `/docs/instagram-platform/api-reference/instagram-media/insights` and `/docs/instagram-api/reference/user/insights` (404; replaced by MI and UI), `/documentation/instagram-platform/faq` (404). The Business Help "metrics labeling" page returned 200 but no usable text, so the exact meaning of "estimated" and "in development" is UNVERIFIED. The Instagram Terms of Use, incorporated by TERMS 1.b, were not read. STO, MODE, DUC and USR were read as Markdown only.

## 1. Login routes

There are now **three** routes, not two.

| | Unified Login | Instagram Login | Facebook Login |
|---|---|---|---|
| Meta's stated use | New integrations | Existing integrations | Existing Page-linked integrations |
| User signs in with | Instagram or Facebook | Instagram | Facebook |
| Facebook Page | Not required | Not required | **Required** |
| Business portfolio | **Required** | Not required by login | Depends on configuration |
| Host | graph.facebook.com | graph.instagram.com | graph.facebook.com |
| Token | Business Integration System User token | Instagram User token | Facebook User/Page token |
| Read-only scopes | `instagram_basic`, `instagram_manage_insights` | `instagram_business_basic`, `instagram_business_manage_insights` | `instagram_basic`, `instagram_manage_insights`, `pages_read_engagement` (+ `ads_management`/`ads_read` when the Page role came through Business Manager) |

DOCUMENTED: OVR, UNI, INS, MI, UI.

- DOCUMENTED (MIG): **"Newly created apps can't set up the Instagram API with Instagram Login."** Existing integrations keep working with no end date yet.
- DOCUMENTED (UNI, MIG): new features ship only on Unified Login.
- CONTRADICTORY: APP (2025-05-14) and the use-case page `/documentation/development/create-an-app/instagram-use-case` (2026-03-15) still walk new apps through Instagram Login. MIG is newer and explicit, so treat Instagram Login as closed to new apps until the owner's dashboard shows otherwise.
- DOCUMENTED (CL 2026-12-14, UI, MI): `viewers`, `total_views`, `total_viewers`, `active_follower_count`, `follower_demographics_percentage`, `reposts` (media) and `link_clicks` are not available with Instagram Login.
- *Inference:* those metrics are available on Unified Login. Meta excludes only Instagram Login by name, and some changelog entries say "Facebook Login only" without mentioning Unified. UNVERIFIED until probed.

**Recommendation: Unified Login**, for a new app. It needs no Page, has the full metric set and is the only route Meta directs new apps to. Costs: the app must be owned by a business portfolio, and the account must sit in a portfolio (MIG says every professional account already has one). Facebook Login is the fallback if the account is Page-linked. Use Instagram Login only if the owner already has an app with it configured.

## 2. Eligible accounts

- DOCUMENTED (OVR, INS, MI): professional accounts only, Business **or** Creator. Personal accounts are not served.
- DOCUMENTED (UNI-ELIG): a personal account, or one switched to personal after connecting, returns `(#10) Access is denied because the instagram account type is not business or creator.` This is the documented status-loss signal.
- DOCUMENTED (UI): with fewer than 100 followers these are unavailable: `active_follower_count`, `engaged_audience_demographics`, `follower_count`, `follower_demographics`, `follower_demographics_percentage`, `follows_and_unfollows`, `online_followers`, `reached_audience_demographics`.
- No page read documents a Creator-versus-Business difference in insights metrics.
- UNVERIFIED: whether a private professional account can be read. APP says the account added for test tokens must be public.

## 3. Scopes, access level, review and verification

- DOCUMENTED (REV): "My app is only for a business I own or manage" → Standard Access, App Review **not required**. OVR and INS agree.
- DOCUMENTED (UNI-GS, UNI-PERM): saving a Unified configuration grants Standard Access, enough for people with a role on the app. Own-account testing: invite the account as **Instagram Tester**, accept, then "Generate token". API test users are not supported.
- DOCUMENTED (BV): verification is not needed if only role-holders use the app.
- DOCUMENTED (OVR, ACC, REV): serving accounts you do not own or manage needs Advanced Access, meaning App Review plus Business Verification. Unified also needs Live mode (UNI-ELIG).
- DOCUMENTED (DUC): annual Data Use Checkup applies to live or Advanced Access apps, not to Standard Access or Development mode.
- CONTRADICTORY: APP Step 10 says App Review is needed "before your app can access live data", against REV/OVR/INS. The three newer pages agree with each other.
- CONTRADICTORY: `instagram_business_manage_insights` is required by INS, MI, UI, listed in APP and mapped in MIG/UNI-PERM, but absent from OVR's permission table, REV's requestable list, IGL's scope list and PERM. It only matters for Instagram Login.
- CONTRADICTORY: PERM lists `pages_read_engagement` and `pages_show_list` as dependencies of `instagram_manage_insights` and describes it as for Page-linked accounts. INS/MI/UI require neither for Unified.
- CONTRADICTORY: FLB calls the Business Integration System User token "Tech Providers only", while UNI-GS lets an owner generate one for their own account. Whether a single-owner app is treated as a Tech Provider is UNVERIFIED.
- DOCUMENTED (UNI-GS, MIG): the default Unified configuration also asks for messages, comments, publishing and ads permissions. `instagram_basic` and `instagram_manage_messages` are described as required / always included.
  **Conflict with irl:** P10.S02.T01 forbids unnecessary scopes. Remove publish, comments and ads, and add insights. Whether `instagram_manage_messages` can be avoided, for example with a hand-made FLB configuration carrying the "Instagram Login Compatible" label, is UNVERIFIED and needs a dashboard check.

**Can an owner read their own account without full review? Yes, as documented** (REV, OVR, INS, UNI-GS). Not demonstrated.

**Self-hosting consequence (*inference*):** each installation's operator needs their own Meta app and portfolio, with every connected account's owner holding an app role or tester invitation. One shared app for many installations would need Advanced Access.

## 4. Discovery and pagination

- DOCUMENTED (UNI-GS): `GET /me/assigned_instagram_accounts?fields=id,username`. With this token `/me` is the system user, not the Instagram account.
- DOCUMENTED (MIG): that `id` equals `user_id` from Instagram Login's `/me`, and **not** that response's app-scoped `id`. Use it as the canonical platform identity.
- DOCUMENTED (UM): `GET /{ig-user-id}/media` returns at most the **10,000 most recent** media, supports `since`/`until`, excludes stories.
- DOCUMENTED (STO): `GET /{ig-user-id}/stories`, available 24 hours only; excludes live-video stories and stories created by resharing.
- DOCUMENTED (PAGE): cursor paging. Do not store cursors; stop when `next` is absent, not on a short or empty page.
- DOCUMENTED (MED): useful fields `id, caption, media_type, media_product_type, permalink, shortcode, thumbnail_url, timestamp, username, like_count, comments_count`. `media_type` = `IMAGE|VIDEO|CAROUSEL_ALBUM`; `media_product_type` = `AD|FEED|STORY|REELS`.
- DOCUMENTED (MED): `media_product_type` and `caption` carry a "Facebook Login only" note. Whether Unified counts is UNVERIFIED (both use `graph.facebook.com`). Without `media_product_type`, reels cannot be reliably told from feed video.
- DOCUMENTED (CL 2026-07-30, MED): `media_url` is omitted for video with licensed or flagged audio, even for the owner. Treat it as optional; prefer `permalink`.
- DOCUMENTED (OVR): co-authored media is generally readable only by the publishing account. The separate `collaborative_media` edge covers accepted collaborations.
- UNVERIFIED: default and maximum page size, whether archived media appear, and whether trial reels or reels not shared to feed appear in `/media`.

## 5. Media insights: `GET /{ig-media-id}/insights`

Source MI unless noted. Period is always `lifetime`: **a current cumulative total, never a historical series.**

| Metric | Meta's definition (condensed) | FEED | REELS | STORY | Instagram Login |
|---|---|---|---|---|---|
| `views` | Times the media was played on Instagram. Organic only. "In development" | yes | yes | yes | yes |
| `reach` | Unique Instagram users who saw it at least once. Estimated. Meta now recommends `viewers` | yes | yes | yes | yes |
| `viewers` | Accounts Center accounts that viewed at least once, excluding ads. Estimated | yes | yes | yes | **no** |
| `likes` | Likes on the media | yes | yes | – | yes |
| `comments` | Comments on the media | yes | yes | – | yes |
| `shares` | Shares | yes | yes | yes | yes |
| `saved` | Times saved (note the name: not `saves`) | yes | yes | – | yes |
| `reposts` | Reposts minus deleted reposts | yes | yes | yes | **no** |
| `total_interactions` | Likes + saves + comments + shares, minus unlikes, unsaves, deleted comments. "In development" | yes | yes | yes | yes |
| `follows` | Users who followed the account | yes | – | yes | yes |
| `profile_visits`, `profile_activity` | Profile visits / actions after engaging | yes | – | yes | yes |
| `replies` | Story replies. 0 for creators in Europe/Japan | – | – | yes | yes |
| `navigation` | Story taps/exits, with breakdown | – | – | yes | yes |
| `link_clicks` | Story link taps | – | – | yes | **no** |
| `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time` | Reel watch time | – | yes | – | yes |
| `reels_skip_rate` | Percent of initial views skipped within 3 s. Estimated | – | yes | – | yes |
| `total_views`, `total_viewers` | As above, including boosted/ads (`total_views` also Facebook) | yes | yes | yes | **no** |
| `total_likes`, `total_comments` | Including boosted/ads | yes | yes | – | **no** |
| `facebook_views` | Plays on Facebook; errors if not shared there | yes | yes | yes | not excluded |
| `crossposted_views` | Instagram + Facebook plays; errors if not shared | – | yes | – | not excluded |
| `impressions` | Deprecated, see section 7 | old media only | – | old media only | – |

- CONTRADICTORY (wording): MI defines `views` as "played"; INS and UI say "played or displayed". For photos only the second makes sense. Store the definition returned in the response.
- DOCUMENTED (MI): carousels are measured on the parent; no insights for album children.
- DOCUMENTED (MI): story insights last 24 hours. Values under 5 return error 10, "Not enough viewers for the media to show insights". That is **not zero**.
- DOCUMENTED (WHF, WH): `story_insights` webhook exists for Unified and Facebook Login, not Instagram Login. The app must be Live, on public HTTPS. It covers the first 24 hours only and is not sent if the story is archived early.
- DOCUMENTED (MED): the owner can hide likes, comments, views, reposts and shares; the related count fields are then not returned.
- DOCUMENTED (MI): requesting an unsupported breakdown, or `facebook_views`/`crossposted_views` on unshared media, errors. Keep risky metrics out of the core request.

## 6. Account insights: `GET /{ig-user-id}/insights`

Source UI unless noted.

| Metric | Meaning | Shape | Notes |
|---|---|---|---|
| `views` | Times content was played or displayed | day, total_value | In development |
| `total_views` | `views` + crossposted Facebook views, including ads | day, total_value | Not Instagram Login |
| `reach` | Unique accounts, including ads. Estimated | day, total_value + time_series | `viewers` recommended |
| `viewers` | Accounts Center accounts, including ads. Estimated | day, total_value + time_series | Kept 200 days; not Instagram Login |
| `accounts_engaged` | Accounts that interacted. Estimated | day, total_value | |
| `total_interactions` | All interactions, including boosted | day, total_value | **Counting changed 2026-12-14** |
| `likes`, `comments`, `shares`, `saves`, `replies`, `reposts` | Interaction counts | day, total_value | Here it is `saves`, not `saved` |
| `profile_views`, `profile_links_taps`, `website_clicks` | Profile activity | day, total_value | |
| `follower_count` | **New followers per day**; unfollows not subtracted | day, time_series | Last 30 days, 100+ followers |
| `follows_and_unfollows` | Follows and unfollows | day, total_value | 100+ followers |
| `active_follower_count` | **Total followers per day** | day, total_value + time_series | Data from 2026-07-07; 100+; not Instagram Login |
| `follower_demographics_percentage` | Follower share by age/city/country/gender | lifetime | Not Instagram Login |

- **`followers_count` is a different thing:** a field on the user node (USR, IGL-GS) giving the current total. It is the right source for follower snapshots, and no 100-follower limit is stated for it.
- DOCUMENTED: account `reach`/`viewers` **include ads**; media `views`/`viewers` **exclude** them. Media values will not add up to account values.
- DOCUMENTED (CL 2026-12-14): do not compare account `total_interactions` from before and after that change.
- DOCUMENTED: without `since`/`until` the API looks back 24 hours.
- UNVERIFIED: maximum `since`–`until` span per request, and which time zone sets the "day" boundary (timestamps are UTC, but the example `end_time` is 07:00 UTC).

## 7. Deprecations

| Item | Status | Source |
|---|---|---|
| `impressions` (media) | v22.0+ from 2025-01-21; all versions 2025-04-21. Errors for media created on/after 2024-07-02. MI says still available for older media | CL, MI |
| `impressions` (account) | Deprecated v22.0+, all versions 2025-04-21 | UI, CL |
| `plays`, `clips_replays_count`, `ig_reels_aggregated_all_plays_count` | Same dates; `views` was introduced in the same release | CL |
| `video_views` (media) | v21.0+; all versions 2025-01-08 | CL |
| Account time series for `profile_views`, `website_clicks`, `email_contacts`, etc. | v21.0+; all versions 2025-01-08. Some remain as total_value | CL, UI |
| `engagement`, `carousel_album_*`, `taps_forward`, `taps_back`, `exits`, `audience_*` | v18.0+; all versions 2023-12-11 | CL |
| `last_14_days`, `last_30_days`, `last_90_days`, `prev_month` demographic timeframes | v20.0+; all versions 2024-08-19 (UI's table still lists them) | CL, UI |
| Instagram Basic Display API | Gone; requests return errors | CL |
| `reach` | **Not deprecated.** Since 2026-12-14 Meta advises `viewers` instead and says the values can differ | CL, MI, UI |

- CONTRADICTORY: whether pre-2024-07-02 `impressions` still work on current versions. CL's note ties continued data to v21.0 and older; MI has no such limit.
- Many Instagram changes "apply to all versions", so pinning a version does not protect against them.
- DOCUMENTED (VER): latest Graph API is **v27.0** (2026-11-04). v21.0 ends 2027-01-21, v22.0 ends 2027-05-20. A version lasts at least two years. The v27.0 announcement (`/blog/post/2026/11/04/introducing-graph-api-v27-and-marketing-api-v27/`) bars new apps from multi-ID `?ids=` requests, field aliases and async batch, so fetch insights per media ID.

## 8. History and delay

- DOCUMENTED: insights data "may be delayed up to 48 hours" (MI, UI).
- DOCUMENTED: media metrics stored up to 2 years (MI); account metrics up to 90 days unless stated otherwise (INS): `viewers` 200 days, `follower_count` 30, `online_followers` 30.
- DOCUMENTED: missing or unavailable data returns an **empty data set, not 0** (MI, UI). `active_follower_count` and out-of-range `viewers` come back without `total_value`.
- **Effect on irl:** a post's growth curve exists only from irl's first observation. Account days can be backfilled within the limits. Because of the delay, short-interval velocity measures change in the *reported* counter, not when it happened.
- UNVERIFIED: whether like/comment counts are fresher than insights, how often totals update, and what happens to a media total after two years.

## 9. Tokens

- Unified (UNI-AUTH, FLB, MIG): expiry is chosen in the configuration; FLB says these tokens default to never expire, with a 60-day option. Refresh uses `/{client-business-id}/system_user_access_tokens`, which needs `business_management` and `appsecret_proof`. *Inference:* choose never-expire to avoid that extra scope, or reconnect every 60 days.
- Unified invalidation (UNI-AUTH): client removes the app, or moves the account to another portfolio. Stop retrying and ask to reconnect. One token may cover several accounts, so revocation can affect all of them.
- Unified code exchange is server-side with the Meta app ID/secret. Store tokens in variable-length columns.
- Instagram Login (IGL, REF): code valid 1 hour, single use; short-lived token 1 hour; long-lived 60 days; refreshable once 24 hours old and before expiry. An expired token cannot be refreshed.

## 10. Rate limits

- DOCUMENTED (OVR, RATE): Business Use Case limit per app and app-user pair, rolling 24 hours: **`4800 × Number of Impressions`**, where impressions are times the account's content entered a screen in the last 24 hours. Throttling is error **80002**. RATE describes the `X-Business-Use-Case` header with `estimated_time_to_regain_access`.
- *Inference, risk:* a dormant account with zero impressions would compute to zero calls. No minimum is documented. UNVERIFIED; probe it. The collector must follow the header, not a fixed number.
- Whether the impression count follows the retired metric's definition is UNVERIFIED.

## 11. Storage, retention, deletion

- DOCUMENTED (TERMS 12.l): Platform Data includes data "anonymized, aggregated, or derived" from it, so irl's snapshots and computed analytics count.
- DOCUMENTED (TERMS 3.d): no fixed maximum period or refresh rule. Delete when no longer needed for a legitimate purpose, on a user's or Meta's request, when the user no longer has an account, when the product stops, or when law requires.
- *Inference:* Meta's 2-year/90-day figures describe its own storage, not a limit on ours. No page read caps developer retention.
- DOCUMENTED (TERMS 4, DEL): a public privacy policy URL stating data, purposes and how to request deletion. The deletion callback is optional ("can implement"); if used it must be HTTPS and return a status URL and confirmation code.
- DOCUMENTED (POL 6): do not use the platform "to simply display User Content, import or backup content" without permission. *Inference:* store metrics, IDs, permalinks and minimal caption text; do not archive media files.
- DOCUMENTED (TERMS 3.a.iv, 6): no selling Platform Data; protect tokens and user IDs; report security incidents.
- DOCUMENTED (TERMS-12n): data reached through `instagram_manage_insights` is **not** Restricted Platform Data. `instagram_basic` is not in that exception, so usernames and IDs may be Restricted if identifying.
- Disconnect versus deletion: *inference*, TERMS allow keeping history after a disconnect while a purpose remains and no deletion was requested. This fits irl's "disconnect preserves history" rule but needs a working delete path.

## 12. Sending data to an external AI model

- DOCUMENTED: neither TERMS (2026-02-03) nor POL (2026-12-01) contains the terms "artificial intelligence", "machine learning", "generative" or "language model". There is **no explicit permission and no explicit prohibition**.
- The general sharing rules therefore apply (TERMS 3.c, 5.a). A model vendor would be a **Service Provider**, which must first agree in writing to use the data only for you, at your direction, not for its own purposes; bind sub-processors equally; and delete on termination. You must be able to list providers and show agreements.
- Alternative basis: the user's express direction or consent, with proof kept (3.c.ii.3).
- Processing must stay within the "permitted purposes set forth in Meta's Developer Docs" (3.a.viii) and your privacy policy (4.c). PERM's allowed usage for insights is getting metadata, data insights and story insights; it does not mention AI.
- POL 1: apps with minimal utility giving predictions about people may be disallowed. Avoid profiling individuals.
- **Verdict: conditionally permissible by inference, not affirmatively approved.** Keep the gate **closed by default**. To open: an API vendor whose terms bar training and own-purpose use, privacy-policy disclosure, recorded opt-in, and aggregate own-account metrics only. Exclude tokens, user IDs, usernames, commenter content, demographics and media. Captions need a separate opt-in. The owner decides this; it is not legal advice.

## 13. Capability matrix (proposed route: Unified Login)

| Capability | Status | Condition |
|---|---|---|
| Creator/Business connection | DOCUMENTED | Portfolio-owned app; account role or tester |
| Personal account | Unsupported | – |
| Own account without App Review | DOCUMENTED | Standard Access; not demonstrated |
| Other people's accounts | DOCUMENTED | App Review, Business Verification, Live mode |
| Feed/reel discovery | DOCUMENTED | Newest 10,000 |
| Story discovery | DOCUMENTED | 24 hours; suggest deferring |
| Per-post current metrics | DOCUMENTED | Up to 48 h delay |
| Per-post history before connection | Unsupported | Totals only |
| Daily account metrics backfill | DOCUMENTED | 90 days (200 `viewers`, 30 `follower_count`) |
| Current follower total | DOCUMENTED | `followers_count` field |
| Daily follower totals | DOCUMENTED | `active_follower_count`, from 2026-07-07, 100+ |
| Impressions | Retired | Use `views`, separately labelled |
| Demographics | DOCUMENTED | 100+ followers; leave out of P10 |
| Insights-only scopes on Unified | UNVERIFIED | Messages scope may be forced |
| AI explanation | Gated | Section 12 |

## 14. Metric mapping proposal

Media, cumulative counters:

| irl key | Provider field | Types | Label | Rule |
|---|---|---|---|---|
| `instagram.views.cumulative` | `views` | FEED, REELS | Views | Never map to impressions |
| `instagram.viewers.cumulative` | `viewers` | FEED, REELS | Viewers (estimated) | Provider estimate; never sum across posts |
| `instagram.reach.cumulative` | `reach` | FEED, REELS | Reach (estimated) | Separate series from viewers |
| `instagram.likes.cumulative` | `likes` | FEED, REELS | Likes | |
| `instagram.comments.cumulative` | `comments` | FEED, REELS | Comments | |
| `instagram.shares.cumulative` | `shares` | FEED, REELS | Shares | |
| `instagram.saves.cumulative` | `saved` | FEED, REELS | Saves | Outside core engagement |
| `instagram.reposts.cumulative` | `reposts` | FEED, REELS | Reposts | Outside core engagement |
| `instagram.total_interactions.cumulative` | `total_interactions` | FEED, REELS | Interactions (Meta total) | Never substitute for core |
| `instagram.impressions.legacy` | `impressions` | – | – | Do not collect |
| – | `plays`, `video_views` | – | – | Retired; do not alias to views |

Account:

| irl key | Provider field | Kind |
|---|---|---|
| `instagram.followers.total` | `followers_count` (node field) | Point in time |
| `instagram.followers.daily_total` | `active_follower_count` | Daily point; do not merge with the above |
| `instagram.followers.daily_new` | `follower_count` | Interval, gross follows, not net |
| `instagram.account.views.daily` | `views` | Interval |
| `instagram.account.viewers.daily`, `.reach.daily` | `viewers`, `reach` | Interval, estimated; days do not sum to a period's unique total |
| `instagram.account.total_interactions.daily` | `total_interactions` | Interval; new definition version from 2026-12-14 |

METRICS.md notes:
- The core formula (likes + comments + shares) is supported by documentation for FEED and REELS. Stories have no `likes`/`comments`, so core is UNAVAILABLE there.
- No impressions denominator exists: `engagement_rate_impressions` is always unavailable. Use `engagement_rate_views`; reach- and viewer-based rates are separate results.
- "Estimated" is a provider property, not irl's `APPROXIMATE` (which means display forms like 1.2K). Proposal: keep integers `EXACT` as reported and add an `estimated`/`in_development` flag. **Needs a METRICS decision.**
- Keep FEED, REELS and carousel as separate benchmark cohorts.
- Availability mapping: error 10 "Not enough viewers" and an empty data set → `NOT_RETURNED`; missing scope → `PERMISSION_DENIED`; wrong media type → `UNSUPPORTED`; past retention → `WINDOW_EXPIRED`. Never 0. Error 10 is also the wrong-account-type and missing-permission code, so match on more than the number.

## 15. Proposed collection contract

1. **Route:** Unified Login, `graph.facebook.com`, pinned v27.0, version stored on every observation. Request `instagram_basic` + `instagram_manage_insights` only; if the dashboard forces `instagram_manage_messages`, stop and ask the owner.
2. **Connect:** state-protected code flow, server-side exchange. Read `client_business_id` and assigned accounts; the user picks which to bind. Identity = `(instagram, professional account id)`, never the app-scoped ID. Compare granted scopes with the capability map.
3. **Discover:** `/media` newest first, page by `next`, keep a `(timestamp, id)` checkpoint and re-read an overlap window. Do not persist cursors. Bound the first run (suggest 100 posts, matching the benchmark lookback) within Meta's 10,000 cap.
4. **Media snapshot:** one request per media, core metrics `views,reach,likes,comments,shares,saved,total_interactions`; request `viewers,reposts` separately so an unsupported metric cannot fail the core. Store raw name, definition, period, API version and login route.
5. **Account snapshot:** `followers_count` each run; daily insights for a trailing 3-day window, re-read because of the 48-hour delay and stored as superseding observations.
6. **Cadence (proposal):** posts under 48 h old every 6 h, under 30 days daily, older weekly; account daily. Faster polling adds little given the delay.
7. **Quota:** shared per-account admission, back off on 80002 using `estimated_time_to_regain_access`; member refreshes use the same cap.
8. **Stop conditions:** token error or removed app → `REAUTH_REQUIRED`, no retry; account-type error → `INELIGIBLE_ACCOUNT`; missing scope → degrade only that capability; media not found → mark unavailable, keep history unless deletion was requested.
9. **Exclude in P10:** stories, demographics, comment text, media files, ads totals, webhooks, publishing.
10. **Deletion:** remove token, identity, media, snapshots, derived analytics and AI evidence for the account.
11. **Labels:** show "Instagram data can be up to 48 hours late" beside velocity.

## 16. Gates needing a real account or approval

1. Owner confirms a Business/Creator account, its follower count (100+?) and business portfolio.
2. Owner creates a portfolio-owned Meta app and confirms which setup tabs appear (Unified present, Instagram Login absent).
3. Configuration can be saved **without** messages, publishing, comments and ads scopes.
4. Token generated under Standard Access in Development mode; expiry option and actual expiry recorded.
5. Real `/media` response, including `media_product_type` and `caption`.
6. Real media insights for an image, a carousel and a reel, including `viewers` and `reposts`; note returned definitions and empty results.
7. Real account insights and `followers_count`; day boundary, maximum range, 90-day backfill.
8. Rate-limit header on a low-activity account.
9. Two or more observations over 48+ hours to measure actual lag.
10. Failure signals: app removed, scope missing, account switched to personal. The last is disruptive, so the owner must choose to do it.
11. Owner decision on AI processing and vendor terms (section 12).
12. Owner decision on the `estimated` flag and cohort split (section 14).
13. App Review, Business Verification and Live mode, only if irl will serve accounts the operator does not own or manage.
