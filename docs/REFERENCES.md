# References and verification ledger

Status: DRAFT source ledger. Checked on 2026-10-07. Published documentation and inspected reference code establish planning evidence; **no authenticated social app, OAuth capability, free-credit eligibility or paid AI request has been tested**. Recheck mutable policies, permissions, pricing, versions and model support before implementation/activation.

Owner choices in [PRD](PRD.md) and [decisions](decisions/README.md) determine product direction. Sources below constrain feasibility; they do not supersede those choices or grant app access. [Provider capabilities](PROVIDER_CAPABILITIES.md), [AI specification](AI_SPEC.md), [security/operations](SECURITY_AND_OPERATIONS.md) and [Postiz audit](POSTIZ_AUDIT.md) explain implications.

## Ledger format

Each implementation evidence entry should carry source ID/URL, checked date, exact claim, `DOCUMENTED`/`PENDING_VERIFICATION` status, authenticated result (currently `NOT_TESTED`), app/account/API version, redacted response or failure, policy classification, owner decision and recheck trigger. Never store actual keys, tokens, cookies or private raw responses here.

`DOCUMENTED` means the cited source was retrieved and read. `PENDING_VERIFICATION` means the available source or app entitlement does not establish the claim. Documentation access is not developer-app approval. Any future `AUTHENTICATED_VERIFIED` label requires a real authorized test and recorded evidence.

## X primary sources

- **X-01 — [Usage-based pricing](https://docs.x.com/x-api/getting-started/pricing).** DOCUMENTED, re-read 2026-10-07 via the official Markdown sibling after HTML returned 403. Post reads US$0.005, user reads US$0.010, owned reads US$0.001 only when the authenticated user owns the app, UTC-day soft deduplication, a 3 million monthly post-read cap, and spending controls. `GET /2/users/me` and generic post lookup are not owned-read endpoints. Current app rates/balance remain NOT_TESTED.
- **X-02 — [Free-credit incentives](https://docs.x.com/x-api/getting-started/free-credits).** DOCUMENTED, re-read 2026-10-07. One-time eligible card US$20 without a required purchase; a first paid purchase can still earn it if the card stays on file. Rollout, account, and card conditions, plus three-month expiry. Recharge matching needs actual spending. This installation's eligibility remains NOT_TESTED.
- **X-03 — [Metric definitions](https://docs.x.com/x-api/fundamentals/metrics).** DOCUMENTED. Public/private/organic/promoted counters, authentication and 30-day age limit for the private categories. Returned fields and freshness remain NOT_TESTED.
- **X-04 — [Timeline discovery](https://docs.x.com/x-api/posts/timelines/introduction), [endpoint reference](https://docs.x.com/x-api/users/get-posts).** DOCUMENTED. Authored-post discovery, filters and paging; actual completeness/cutoff behavior remains NOT_TESTED.
- **X-05 — [User lookup](https://docs.x.com/x-api/users/lookup/introduction).** DOCUMENTED. Profile counters including follower total, distinct from follower identity-list collection.
- **X-06 — [Rate limits](https://docs.x.com/x-api/fundamentals/rate-limits).** DOCUMENTED. Endpoint/auth-specific windows and reset headers; independent of billing deduplication. Actual installation limits remain NOT_TESTED.
- **X-07 — [Post analytics](https://docs.x.com/x-api/posts/get-post-analytics).** DOCUMENTED schema re-read 2026-10-07. Granularity includes hourly, daily, weekly, and total. The opened page does not label the endpoint Enterprise. Usage-based entitlement, pricing, history coverage, and actual responses remain PENDING_VERIFICATION.
- **X-08 — [Account archive](https://help.x.com/en/managing-your-account/how-to-download-your-x-archive), [view counts](https://help.x.com/en/using-x/view-counts).** Archive claim remains the prior documented reading and was not reopened on 2026-10-07. The view-counts help page returned HTTP 403 on that recheck. The metrics page (X-03) still says impressions are not unique people. A supplied archive/export format must be inspected before promising fields.
- **X-09 — [Main terms](https://x.com/en/tos).** DOCUMENTED, re-read 2026-10-07. The page presents April 10, 2026 text as current and says the October 9, 2026 version is not yet in effect. Both prohibit scraping without written permission. January 15, 2026 is an older text on the same page.
- **X-10 — [Developer agreement](https://docs.x.com/developer-terms/agreement), [developer policy](https://docs.x.com/developer-terms/policy), [restricted uses](https://docs.x.com/developer-terms/restricted-use-cases).** DOCUMENTED. Model training/fine-tuning and third-party transfer restrictions, broad content/derivative definitions, deletion and approved-use requirements. Hosted AI payload permission and public self-hosted app distribution are PENDING_VERIFICATION. Same-use-case end-user app registration must not be assumed unrestricted.

## LinkedIn primary sources

- **LI-01 — [Community Management overview](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview), [app review](https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review).** DOCUMENTED, overview re-read 2026-10-07. Vetted Development/Standard tiers, company/member reporting, closed new access to `r_member_social`, and documented Development-tier defaults of 500 requests per app and 100 per member. Actual application approval and the effective limit are NOT_TESTED.
- **LI-02 — [Member post statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics).** DOCUMENTED. `r_member_postAnalytics`, known-post/aggregate metrics and version/aggregation restrictions. Personal-post discovery is a separate operation. Each metric/DAILY/TOTAL combination requires testing; documentation includes daily post-impression limitations.
- **LI-03 — [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [increasing access](https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access).** DOCUMENTED. Restricted member discovery versus organization discovery/scopes. Neither a publishing permission nor reporting approval proves automatic discovery.
- **LI-04 — [Organization overview](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations), [share statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics).** DOCUMENTED. Company-page roles and lifetime/time-bound aggregate reporting. App workspace admin and LinkedIn page admin are distinct.
- **LI-05 — [Data storage requirements](https://learn.microsoft.com/en-us/linkedin/marketing/data-storage-requirements), [restricted uses](https://learn.microsoft.com/en-us/linkedin/marketing/restricted-use-cases).** DOCUMENTED categories/limits. Personal-post numeric-history retention classification is PENDING_VERIFICATION; indefinite retention is not established. Independently client-provided data has an explicit Marketing-API-specific exception.
- **LI-06 — [Developer AI policy](https://learn.microsoft.com/en-us/linkedin/marketing/developer-ai-policy).** DOCUMENTED enumerated exceptions, including third-party content prioritization/sentiment/topic use and restrictions on creation/modification/unrelated processing. Performance interpretation of API-derived numeric evidence and required processor agreements are PENDING_VERIFICATION.

Use a supported `Linkedin-Version` during implementation. Documentation currently warns that 202510 sunsets on October 15, 2026; do not copy an old version from a reference provider into the new integration.

## Meta/Instagram primary sources and gaps

- **IG-01 — [Meta's official Instagram collection](https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api).** DOCUMENTED. Professional Creator/Business account support, own media, Facebook Login with linked Page, and Instagram Login without that requirement. This does not establish every current Insights field/scope.
- **IG-02 — [Current Insights documentation target](https://developers.facebook.com/docs/instagram-platform/insights/), [Instagram Login Insights target](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/insights/).** PENDING_VERIFICATION. Rechecked 2026-10-07: those pages and the related overview, Facebook Login insights, and account-insights URLs returned HTTP 400 or HTTP 404. Exact current Insights permissions, access levels, review/version requirements, metric retirements, retention, AI processing, and account/media coverage must be checked with current primary documentation and an authorized app.

Third-party articles and inherited Postiz publishing code are not substitutes for IG-02 verification. No live Meta account or Insights response has been tested.

## AI and security primary sources

- **AI-01 — [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs).** DOCUMENTED, retrieved through official OpenAI documentation tools. Supports schema-constrained output with refusal/completion handling; application evidence validation remains required. Configured model support remains NOT_TESTED.
- **AI-02 — [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).** DOCUMENTED, retrieved through official documentation tools. `store: false` does not alone prove zero abuse-monitoring retention; account controls require verification. API data is not used for training by default unless opted in.
- **AI-03 — [Claude structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [API/data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention).** DOCUMENTED. Schema feature and model/feature retention qualifications; no universal zero-retention claim or fixed model recommendation. Installation provider/model support and protective agreements remain NOT_TESTED.
- **SEC-01 — [Google ID-token verification](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).** DOCUMENTED. Verify signature/audience/issuer/expiry, stable `sub`, CSRF and verified `hd` for hosted-domain restrictions; email suffix alone is insufficient.
- **SEC-02 — [OWASP OAuth2 guidance](https://cheatsheetseries.owasp.org/cheatsheets/OAuth2_Cheat_Sheet.html).** DOCUMENTED. Security reference for PKCE, state, redirects and flow validation. No audit of an implemented auth flow has occurred.
- **OPS-01 — [pg-boss upstream](https://github.com/timgit/pg-boss).** DOCUMENTED. PostgreSQL-backed queue primitives. Pin the implemented version and verify migration/retry behavior; queue delivery guarantees do not imply exactly-once external calls or business effects.

## Postiz provenance and audit pin

Upstream repository: [gitroomhq/postiz-app](https://github.com/gitroomhq/postiz-app). Advertised upstream HEAD pin inspected for this planning work: **`22c034188092be11576190a05a82563a53efed9a`**. The [audit](POSTIZ_AUDIT.md) is authoritative for actual files inspected, evidence paths and reuse decisions; this ledger does not claim every upstream file was reviewed.

Pinned source anchors:

- [Repository tree](https://github.com/gitroomhq/postiz-app/tree/22c034188092be11576190a05a82563a53efed9a).
- [X provider](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social/x.provider.ts).
- [Social providers directory](https://github.com/gitroomhq/postiz-app/tree/22c034188092be11576190a05a82563a53efed9a/libraries/nestjs-libraries/src/integrations/social).
- [Upstream license](https://github.com/gitroomhq/postiz-app/blob/22c034188092be11576190a05a82563a53efed9a/LICENSE).

Owner decision: lean selective reuse, preserving applicable AGPL/copyright/provenance notices. Postiz is evidence for provider/auth patterns, not the target scheduler/queue/UX architecture. New implementation must maintain a copied-code inventory, exact upstream path/pin, modifications and applicable license notices. Do not claim inherited work was authored from scratch or treat public source as a grant to upstream trademarks/assets.

## Local product/UI references

These are inspected local reference locations, not dependencies or approved imports. Their paths are machine-specific. Any later copying requires an explicit rights/provenance review; especially the Desktop component library had no established LICENSE/NOTICE grant in the inspected material.

- [Engram workspace switcher](/home/tauqueer/Desktop/Work/engram/apps/web/src/components/dashboard-redesign/WorkspaceSwitcher.tsx:24): navigation interaction and scope-switching reference.
- [Engram dashboard header](/home/tauqueer/Desktop/Work/engram/apps/web/src/components/dashboard-redesign/DashboardHeader.tsx:199): placement/interaction reference.
- [Engram workspace service](/home/tauqueer/Desktop/Work/engram/apps/api/src/workspaces/workspaces.service.ts:265), [integration admin helper](/home/tauqueer/Desktop/Work/engram/apps/api/src/lib/integrations/workspaceAdmin.ts:3): local workspace/authorization patterns for evaluation, not automatic adoption.
- [Engram token encryption](/home/tauqueer/Desktop/Work/engram/packages/database/integrationTokenCrypto.ts:59): local implementation reference, not evidence the new app encrypts credentials.
- [Engram token styles](/home/tauqueer/Desktop/Work/engram/apps/web/src/app/library/tokens.css), [light styles](/home/tauqueer/Desktop/Work/engram/apps/web/src/app/library/cognora-light.css): visual-language reference.
- [Desktop component library manifest](/home/tauqueer/Desktop/component-library/package.json), [README](/home/tauqueer/Desktop/component-library/README.md:40): private React/Vite showcase reference; asset/code reuse rights are not established.
- [ActivityGraph](/home/tauqueer/Desktop/component-library/src/components/viz/ActivityGraph.tsx:74), [NodeSparkline](/home/tauqueer/Desktop/component-library/src/components/viz/NodeSparkline.tsx:59): visual inspiration only. Index-spaced chart samples must not be adopted as real elapsed-time analytics axes.

Architecture and analytics validity take precedence over visual similarity. The app's own charts must use observation/period semantics from [metrics](METRICS.md), surface actual gaps and preserve scope isolation.

## Phase-0 verification outcomes required

Produce a redacted capability ledger for X first, with separate records for each permission/endpoint, account identity and cost class. Resolve trial/manual behavior without purchasing/recharging. Check discovery cutoff, current metrics/follower totals, age-limited fields, timing, source continuity and app-distribution/AI policy before live feature promises.

Resolve LinkedIn approval/discovery/reporting as separate gates and classify retention/AI use before that phase. Resolve IG-02 before committing Instagram metric coverage. Implement an end-to-end zero-payment fixture/manual path even when an operator can use promotional credits. Verification runs requiring external credentials, data uploads or possible spend are separate authorized implementation operations, not actions performed by this documentation pass.
