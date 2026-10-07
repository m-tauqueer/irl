# 0005 — Actual snapshots and deterministic analytics

Status: owner-confirmed principle; numerical defaults selected for v1. Date: 2026-10-07.

## Decision

Persist actual post/account observations over time. Keep observation time, ingestion time, provider time/period, source, availability, approximation and semantic version.

Implement mathematical analytics deterministically: rates, signed net velocity, interval acceleration, follower change, age-matched relative performance, and explicit empirical percentiles.

Initial cohorts use the same account, compatible metric/post kind, the most recent eligible history, and a minimum sample. Exact thresholds and formulas live only in [METRICS](../METRICS.md).

## Consequences

No snapshot before observation, synthetic initial zero, missing-as-zero conversion, equally spaced timestamp chart, or lifetime-to-six-hour comparison.

Cold-start results show measured facts and baseline insufficiency. No opaque performance score, causal follower conversion or reach forecast is required for the first release.

Source changes retain history but do not silently assert metric compatibility. Approximate/self-reported evidence remains labeled.

## Affected work

See [TRD](../TRD.md), [metrics](../METRICS.md), and P04/P05/P06/P07. Later forecasting requires separate validated methodology and a decision update.
