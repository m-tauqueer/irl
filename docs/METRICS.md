# Metric Definitions and Analytics Contract

Status: mathematical contract with partial implementation; see [review evidence](evidence/p00-p08-logic-review.md).
Baseline date: 2026-10-07. Initial algorithm: analytics-v1. Current analytics: analytics-v3 with cohort-v2; reports saved under an earlier version retain their original output.

This document defines mathematics and eligibility. [TRD](TRD.md) defines storage; [provider capabilities](PROVIDER_CAPABILITIES.md) defines access; [AI specification](AI_SPEC.md) defines permitted explanation. Owner-requested functions beyond this initial contract remain in the future phases of the [implementation plan](IMPLEMENTATION_PLAN.md).

## 1. Principles

1. Analytics uses actual stored observations. No invented initial zero or reconstructed growth before first observation.
2. Missing, unsupported, expired, failed, approximate and exact zero have different meanings.
3. Compare compatible metric definitions at comparable post ages.
4. Show evidence, interval, freshness, cohort size and algorithm version.
5. Compute arithmetic/statistics deterministically. AI consumes the results.
6. Avoid claiming causal explanations, unique reach, follower attribution or forecasts from insufficient measurements.

## 2. Observation semantics

publishedAt is the platform publication time. observedAt is when a counter was observed. collectedAt is when it was persisted. A provider's own measurement timestamp is retained separately when present.

Post age at an observation is:

~~~text
age_hours = (observedAt - publishedAt) / 3600 seconds
~~~

Negative ages are invalid for post-age analytics and require correction/inspection; do not silently replace a bad timestamp.

Supported measurement kinds are lifetime cumulative counter, interval aggregate, and point-in-time account measurement. For interval data record both boundaries. This initial growth engine uses cumulative counters and point-in-time follower counts; it does not sum cumulative samples.

Repeated views/impressions are not unique reach. Views and impressions may have different platform definitions; store the provider definition and label accordingly. A video view is not automatically the same metric as an impression.

An observation's metric metadata includes canonical key, platform definition/version, provider field, unit, availability, quality, source and source version. Changing a provider definition creates a compatibility boundary until explicitly mapped.

Quality `EXACT` count values remain exact integers through persistence and arithmetic, including measured 0. Quality `APPROXIMATE` values keep their declared display form and are not stored as exact integers. API JSON uses decimal strings for raw large exact counters; derived finite ratios/rates may be numbers. Use decimal/rational arithmetic internally where required, and round only display/output to an explicit precision. The locked contract is [observation-manual-stub-v1](evidence/observation-manual-stub-v1.md).

## 3. Availability and quality

Availability and quality are separate. Availability is `PRESENT`, `UNSUPPORTED`, `PERMISSION_DENIED`, `WINDOW_EXPIRED`, `NOT_RETURNED`, or `FETCH_ERROR`. Quality is `EXACT`, `APPROXIMATE`, or `INVALID`.

- PRESENT/EXACT: measured integer, including exact 0.
- PRESENT/APPROXIMATE: declared display form, such as `1.2K`, or an explicitly approximate input. Store only bounds the source states. Exclude these values from exact velocity, acceleration, and the initial exact benchmark cohort.
- UNSUPPORTED: collector/media type has no such metric.
- PERMISSION_DENIED: required access absent. This is the stored form of a withheld value.
- WINDOW_EXPIRED: a platform limits access to recent posts/periods.
- NOT_RETURNED: expected metric absent from a successful response. This is also the stored form of a withheld value when access was not denied.
- FETCH_ERROR: a partial metric fetch failed. A whole-request failure is a run failure and writes no snapshot.
- INVALID: malformed value or impossible timestamp. It is quality, not availability, and it is not eligible numeric evidence. Manual and import rows with this quality are rejected. A provider parse may retain it on that metric only.

For a whole-request failure, record a collection failure rather than a zero snapshot. A cumulative counter that drops is preserved and flagged; downward changes can reflect unlikes, corrections or deletions.

Manual exact numbers are self-reported exact values, not API-verified. Keep origin/trust separate from numeric quality. Initial historical cohorts do not silently mix incompatible manual and official metric definitions.

Manual corrections use an append-only superseding revision, not in-place edits. Select the effective revision visible at knowledgeCutoffAt and avoid double-counting its original at the same measured time. A later correction does not alter a replay whose knowledge boundary predates it.

A self-reported reading can also be withdrawn. The withdrawal supersedes it, holds no value and is never an observation itself: from its learning time on, neither row is used anywhere, and the latest earlier reading applies. Two self-reported readings of one post or follower count cannot both be in effect at the same instant ([decision 0025](decisions/0025-entry-by-hand.md)).

## 4. Initial engagement definitions

The initial core engagement definition is versioned per platform:

~~~text
X core engagements = likes + replies + reposts
LinkedIn core engagements = reactions + comments + reshares
Instagram core engagements = likes + comments + shares
~~~

LinkedIn/Instagram definitions activate only after their field semantics and media-type coverage are verified. If a required component is unavailable, the complete core result is unavailable. Do not substitute zero.

LinkedIn notes ([decision 0021](decisions/0021-linkedin-contract.md)):

- Profile and page counters are not treated as the same metric. Whether a page's `likeCount` covers all reaction types is unverified.
- LinkedIn's own engagement totals differ from core engagement: the page rate includes clicks, and the profile total includes saves and sends. Do not import either as core engagement.
- Whether a Page metric omitted from a response means zero is an open question. Until it is decided, the value stays missing.

Instagram notes ([decision 0022](decisions/0022-instagram-route-and-semantics.md); documented, not authenticated):

- The core formula is documented for feed posts and reels, not stories. It stays inactive for live data until real responses confirm it.
- `views` is not X impressions. No impressions denominator exists, so engagement_rate_impressions is unavailable; engagement_rate_views is a separate result.
- Reach and viewers count unique people or accounts. Never sum them across posts or days.
- Meta's estimated metrics are marked estimated. This is separate from `APPROXIMATE`, which describes rounded displays.
- An empty response is missing, never 0. Values can be up to 48 hours late.
- Manually entered Instagram comments are stored in the `replies` counter and labelled Comments. Views, reach, shares and saves can be entered and imported by hand, each as its own count; viewers cannot. Core engagement and every engagement rate stay unavailable for Instagram: its formula is still not confirmed.

X quotes and bookmarks are additional useful metrics, displayed separately. A future expanded engagement definition can include them, but cannot silently change historical core engagement.

Engagement rate by impressions:

~~~text
engagement_rate_impressions = core_engagements / impressions
engagement_rate_percent = 100 * engagement_rate_impressions
~~~

Return unavailable when impressions is missing or 0. A measured 0 engagement count with a positive denominator yields exactly 0. A missing engagement component yields unavailable.

If only a views denominator is available and has different semantics, expose engagement_rate_views as a separately named result; do not disguise it as impressions-based engagement. Reach-based engagement is another distinct denominator.

The rate measures interaction events per exposure; it is not a probability or necessarily a unique-user percentage. Do not clamp it to 100%.

## 5. Changes and velocity

For compatible observations at t1 and t2:

~~~text
elapsed_hours = (t2 - t1) / 3600 seconds
net_delta = value(t2) - value(t1)
net_velocity_per_hour = net_delta / elapsed_hours
~~~

Readings have one order: observedAt, then collectedAt, then id. At one instant the last one in that order is the reading.

Require elapsed_hours greater than 0. Use the latest earlier compatible sample for current velocity; identical timestamps cannot define an interval.

Examples:

- 100 views at 10:30 and 250 at 13:00: 150 / 2.5 = 60 views/hour.
- 1,200 at post age 1 hour and 4,000 at age 3 hours: 2,800 / 2 = 1,400/hour.
- 4,000 at age 3 hours and 7,200 at age 6 hours: 3,200 / 3 = 1,066.6667/hour.
- First observation of 1,200 at age 1 hour does not prove a previous observation of 0. Initial net velocity is unavailable.

Return both endpoints and elapsed time. A five-hour collection gap does not prove how growth was distributed inside that interval.

Negative net_delta produces a signed net velocity plus COUNTER_DECREASE quality flag. Do not convert it into positive growth or mutate history. Exclude corrected intervals from initial positive-growth benchmarking.

Core engagement velocity uses the same formula on complete, semantically identical core engagement counts at both endpoints.

## 6. Acceleration

For two non-overlapping consecutive measured intervals, calculate each interval velocity and its midpoint:

~~~text
acceleration_per_hour_squared =
  (velocity_2 - velocity_1) / (midpoint_2_hours - midpoint_1_hours)
~~~

Using the 1/3/6-hour example, midpoint ages are 2 and 4.5 hours:

~~~text
(1,066.6667 - 1,400) / (4.5 - 2) = -133.3333 views/hour²
~~~

Label this an interval estimate. Require three compatible exact observations, distinct timestamps and no counter-decrease flag. Unequal observation spacing remains visible. This indicates change in observed net velocity, not the true instantaneous derivative.

## 7. Historical benchmark cohort

Initial proposed defaults, adjustable through versioned configuration:

- Same ScopeAccount, platform and compatible metric definition.
- Same post-kind cohort: original, quote, authored reply/thread child, or other explicitly classified kind.
- Most recent 30 eligible earlier posts by publishedAt; exclude the current post.
- Bound the initial candidate search to the most recent 100 earlier posts; return candidate/exclusion counts and the chosen lookback limit.
- Minimum 10 eligible reference posts for percentile/relative-performance reporting.
- Exact, valid observations only for initial benchmarks; self-reported cohorts are labeled separately.
- No topic classification, cross-account blending or cross-platform aggregate percentile in v1.

AsOf is the target observation's measurement timestamp. knowledgeCutoffAt is the database/evidence knowledge boundary captured when analysis runs. Require observedAt at or before asOf and collectedAt at or before knowledgeCutoffAt.

Replaying a saved report preserves both original cutoffs and its evidence IDs. A backdated import with an old observedAt but a later collectedAt cannot enter that replay. A newly generated retrospective report may use later-known imports only when it discloses that later knowledge cutoff; do not label it as information available at the original time.

To select a historical cumulative observation at current post age a:

~~~text
age_tolerance(a) = max(5 minutes, min(2 hours, 0.10 * a))
~~~

Choose the exact compatible observation nearest a within that tolerance, with a deterministic tie-break toward the earlier observation. If none exists, that reference post is ineligible. Return actual age differences. This v1 rule does not interpolate samples.

For interval velocity comparisons, match both interval endpoint ages using the same tolerance. Require the resulting historical interval duration to differ by no more than 20% from the current interval duration. Apply the counter-decrease exclusion and source compatibility rules.

First select the most recent 30 eligible posts, then calculate statistics; report counts of candidates and exclusions. If fewer than 10 remain, return BASELINE_INSUFFICIENT with measured facts, not a guessed baseline.

The defaults favor understandable comparisons over maximally large samples. Revisit tolerance/sample size with real fixtures and an explicit algorithm-version change.

## 8. Relative performance and percentiles

For an eligible cumulative count or matched velocity:

~~~text
baseline = median(reference_values)
relative_multiplier = current_value / baseline
relative_change_percent = 100 * (current_value - baseline) / baseline
~~~

Require baseline greater than 0. If baseline is 0, return BASELINE_ZERO rather than infinity. Keep current value and zero baseline available as measured facts.

Median uses the central value for odd sample sizes and the arithmetic mean of the two central values for even sizes.

Use an explicit midrank empirical percentile:

~~~text
percentile = 100 * (number_less_than_current + 0.5 * number_equal_to_current) / n
~~~

Example: 10 compatible reference velocities with median 100/hour and current velocity 200/hour produce a 2.0 multiplier and +100%. If 9 are smaller and 1 equal, percentile is 95.

All-equal reference values and a matching current value produce percentile 50. A greater value can produce 100; a lower value can produce 0. This is a rank among a small account-specific sample, not statistical proof of superiority.

Rate percentiles require compatible engagement numerator/denominator definitions and matched post ages. Do not compare a current six-hour engagement rate with old lifetime rates.

## 9. Follower growth and attribution

Counts entered by hand and collected counts are separate sources. The change uses the source of the latest count in the range and starts from the same source; it never spans both. Corrections and withdrawals apply as in section 3.

For account observations:

~~~text
follower_net_change = followers(t2) - followers(t1)
follower_velocity = follower_net_change / elapsed_hours
follower_growth_percent = 100 * follower_net_change / followers(t1)
~~~

Percentage requires a positive starting count. Negative growth remains valid.

Snapshots measure net follower change, not gross follows/unfollows unless the provider separately returns those metrics. Account growth near a post does not identify which post caused it. Do not implement follower_conversion per post from account-level deltas alone.

If a provider later exposes post-attributed follows, introduce a separate verified metric/denominator and include it in the capability map.

## 10. Portfolio aggregation

- Sum each post's latest compatible cumulative value as of the requested time once, not every snapshot. The value is the latest exact one for that metric. Report its observation times and how many posts use a value older than their newest reading.
- Explain scope, account selection, publication window, observedAt range and missing-field coverage.
- Do not label the sum of lifetime impressions for posts published this week as impressions received this week.
- Window growth requires a valid start/end observation per post; posts published inside the window need explicit first-observation coverage, not an invented starting zero.
- Growth since first reading is a separate figure for posts whose first exact reading is inside the window. State how many posts it covers and their first and last reading times. Never add it to window growth.
- Compare with the previous window of equal length only as of that window's own end, and give a percentage only with enough coverage on both sides.
- Do not split growth into weekly or monthly buckets unless there is a reading at each edge (section 5).
- Use ratio of summed valid numerator and denominator for weighted aggregate engagement rate; do not take a simple mean of post percentages.
- Keep missing-denominator posts outside that aggregate and report excluded count.
- Which counts may be added up is part of the shared list in `packages/contracts/src/post-metrics.ts`. Reach is not one of them.
- Do not combine unique reach across posts/accounts as unique people, or blend incompatible platforms under one unlabeled views metric.

## 11. Charts and freshness

Cumulative charts show real timestamps. Age-normalized comparison charts use post age on x and the same semantic metric on y.

Do not fill failed/missed collection with 0. Preserve distinct sources and gaps. Proposed default gap annotation threshold is twice the configured target cadence; a line between observations is a visual guide, not an inferred measurement.

Show latest observedAt, collection state, source and approximation. Stale data is usable but visibly stale. A newly connected post with one snapshot has a current count and a one-point chart; its velocity/acceleration remain unavailable.

Expose account/post tracking start and publication cutoff. Earlier content or history is not silently included.

A self-reported post may be older than the cutoff ([decision 0028](decisions/0028-older-self-reported-posts.md)). Its history starts at its first reading: no growth is stated before it, and same-age comparison still needs readings at that age.

## 12. Result contract

~~~json
{
  "schema_version": "analytics-facts-v1",
  "algorithm_version": "analytics-v1",
  "scope_id": "authorized-scope",
  "post_id": "local-post-id",
  "as_of": "2026-10-07T12:00:00Z",
  "knowledge_cutoff_at": "2026-10-07T12:00:05Z",
  "metric": "x.impressions.cumulative",
  "value": "7200",
  "velocity_per_hour": 1066.6667,
  "interval_hours": 3,
  "engagement_rate": null,
  "engagement_rate_status": "MISSING_COMPONENT",
  "baseline_status": "INSUFFICIENT",
  "cohort_size": 4,
  "relative_velocity": null,
  "percentile": null,
  "evidence_snapshot_ids": ["snapshot-a", "snapshot-b"],
  "quality_flags": [],
  "age_tolerance_seconds": 2160
}
~~~

Actual IDs are server-owned. Every optional result includes a reason when unavailable. Null is distinct from 0. Include semantic/source details and benchmark exclusions in full responses even if the compact UI omits them.

## 13. Deferred analytics

No opaque 0–100 performance score or projected reach is required for the initial X release. The earlier dashboard score example described a future idea, not an accepted algorithm.

Later work may add robust cohort/topic classification, smoothing, decay fitting, expected reach, calibrated prediction intervals, and transparent score components. Acceptance requires adequate history, out-of-sample validation, baseline comparison, uncertainty and versioned methodology.

Do not infer sentiment, topics, audience demographics, or causal mechanisms from metric counters alone. Comment/topic analysis is separately capability- and policy-gated.

## 14. Required fixtures

- Irregular 1/3/6-hour observations with the exact velocity and acceleration above.
- One snapshot; duplicate times; negative age; long gap; repeated unchanged value.
- Exact 0 denominator, missing denominator, missing engagement component, approximate count.
- Counts larger than JavaScript safe-integer range.
- Append-only manual correction with same measured time, original evidence replay, and wrong-subject supersession rejection.
- Downward correction followed by growth without rewriting earlier data.
- Nine eligible reference posts vs ten; all-zero baseline; percentile ties.
- Same-age eligibility/exclusions, replay measurement/knowledge cutoffs, later backdated imports, and incompatible metric/source versions.
- Portfolio weighted rates and misleading lifetime/window totals.
- Negative/zero-start follower growth, and unavailable post-attributed conversion.

Assert the numerical result, availability state, evidence IDs, and eligibility explanations. Tests that only repeat implementation steps do not establish this contract.

## analytics-v2 correction

The 2026-10-09 review fixes effective revision selection, per-metric exactness, source/trust boundaries and large-integer subtraction before computing current velocity. Raw large counters and large aggregate integer results remain decimal strings. Existing saved report outputs are not recomputed. Cohort API integration and complete large-count cohort validation remain open.

## cohort-v1 implementation notes (2026-12-21)

Section 7 is implemented as `cohort-v1`, with no change to analytics-v2 post formulas. The as-of time for reference visibility is the current post's target observation; a later request `asOf` does not let references use data observed after it.

Compatibility segments are explicit:

- Official observations match on adapter source version and metric schema.
- Self-reported manual entries, CSV imports and their corrections form one segment per metric schema. This keeps a manual correction of an imported value comparable with the import it replaces.
- analytics-v2 velocity intervals keep their stricter source-version rule.

No ingestion path classifies post kind yet, so posts are `unclassified` and pooled; X discovery keeps originals and quotes together. A chosen reference count below an earlier count of the same post is a counter decrease and is excluded.

Deletion, merge and a replaced or edited publication time are current state, not versioned by knowledge time. A recomputation after one of them can therefore differ from a saved report, which keeps its original facts and evidence ids.

## analytics-v3 and cohort-v2 (2026-12-23)

[Decision 0026](decisions/0026-reading-it-back.md). Saved reports keep their facts and version.

- **Reading order.** observedAt, collectedAt, id, everywhere: post facts, cohorts, followers, charts, totals, exports and reports. Before, post facts broke a tie by id alone, which could disagree with the totals. This is the only change in cohort-v2.
- **Latest exact value.** Lifetime totals, the post list and the CSV use, per metric, the latest exact effective reading at or before the window end. The engagement rate uses the latest observation with all of its parts exact, so both sides come from one reading. `postsUsingOlderReading` counts the posts whose newest reading is not exact.
- **Window change**, per metric: the latest exact value in the window minus the latest exact value at or before its start, from one source segment. A rounded or partial reading no longer hides the exact one before it; `postsUsingOlderReading` counts where that happened. When a side has no exact value, the reason names the side and why (`END_APPROXIMATE`, `START_APPROXIMATE`). The start can be much older than the window. `startObservedRange` says when it was read, and `postsStartedLongBefore` counts posts whose start is earlier than the window start by more than one window length or 7 days, whichever is smaller. The screen then says that the change covers a longer time than the range, and a report carries `CHANGE_COVERS_LONGER_TIME`. This change is never compared with the previous period.
- **Top posts** are ranked by the gain in one named count within the range, whatever the post's age, from the same readings as the two figures. A post is in one figure only, and a gain since first reading is marked.
- **Growth since first reading** = latest exact value minus first exact value of the same source segment. The overview adds it up only for posts whose first exact reading is after the window start. Posts with one reading, or none from the same source, are excluded with a reason.
- **Previous period.** [from - length, from), read as of its end. Status is AVAILABLE only when both sides cover at least 80% and both figures are above 0. A ratio across 0 or a change of sign is not given. Coverage is posts with a value over posts published or, for followers, the time between the first and last reading over the period. An account with collected posts whose collection starts inside or after that period gives PREVIOUS_NOT_TRACKED: older posts are missing unless somebody typed them in. An account kept by hand has no such limit.
- **Growth line.** The running sum of differences between neighbouring exact readings of one post and source, over the posts of one headline figure. Stored reading times only, at most 240 of them, always including the last.
- **NOT_ENTERED** is the reason for a self-reported NOT_RETURNED. The stored availability does not change.
