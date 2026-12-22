# 0022 — Instagram route and metric semantics

Date: 2026-12-22. Status: technical decision for local work. The login route is a candidate; the owner has not accepted it.

## Context

P10 needs a login route and exact metric meanings. Meta's current pages were read on 2026-12-22. Everything below about Meta is **documented, not authenticated**: no app, login or API call was used. Source: [P10 research](../evidence/p10-instagram-research.md).

## Decision

1. **Candidate route: Unified Login.** Meta documents that new apps cannot set up Instagram Login, and Facebook Login needs a linked Page. Unified Login needs an app owned by a business portfolio.
2. **No Instagram login is enabled.** Meta describes `instagram_manage_messages` as always included in Unified Login. Whether a configuration can leave it out is UNVERIFIED, and the owner has not accepted it. If it is forced, stop and ask the owner.
3. **Read permissions only:** `instagram_basic` and `instagram_manage_insights`. Never request messaging or publishing permissions, nor comments or ads.
4. **The live collector refuses every call** (decision 0018) until the gates below pass. Local work uses invented fixtures.
5. **Professional accounts only** (Business or Creator). Identity is the professional account ID, never the app-scoped ID.
6. **Views are not impressions.** Instagram `views` is its own metric. It is never mapped to, or compared as, X impressions. Instagram `impressions` and `plays` are retired and not collected, so an impressions-based rate is unavailable.
7. **Reach and viewers are not additive.** They count unique people or accounts. Never sum them across posts or days, or merge the two series.
8. **Meta's estimates are marked estimated.** This is a provider property, separate from irl's `APPROXIMATE`, which means a rounded display such as 1.2K.
9. **An empty response is missing, never 0.** "Not enough viewers" is also missing. Insights can be up to 48 hours late, so the interface must say so before it shows live data, and velocity describes the reported counter.
10. **The AI gate is closed for Instagram API data.** Meta's terms neither name nor approve model processing. Opening it needs an owner decision on vendor terms, disclosure and opt-in.
11. **Manual comments use the shared `replies` counter for now**, labelled Comments. Entry, import and analytics carry only likes, replies, reposts and impressions. Snapshots are append-only, so moving to the unused `comments` column later needs a migration or a read rule. The owner should confirm this before much Instagram data is entered.

## Rejected alternatives

- Instagram Login: documented as closed to new apps, and lacks `viewers` and `reposts`.
- Facebook Login: needs a linked Page. It stays the fallback for Page-linked accounts.
- Accepting the messages permission now: conflicts with P10.S02.T01's rule on scopes.
- Treating views as impressions, or an empty response as 0: both would invent data.

## Consequences and gates

Post growth starts at irl's first observation; there is no earlier per-post history. Before any live call:

- the owner confirms an eligible account and a portfolio-owned app;
- the app dashboard shows whether the messages permission can be left out;
- authorized probes confirm discovery, metrics, quota, delay and failure signals.

Affected: `docs/PROVIDER_CAPABILITIES.md`, `docs/METRICS.md`, `docs/IMPLEMENTATION_PLAN.md` (P10), `docs/evidence/p10.md`.
