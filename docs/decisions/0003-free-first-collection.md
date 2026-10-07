# 0003 — Free-first X collection with a durable manual path

Status: owner-confirmed approach. Date: 2026-10-07.

## Context

The owner wants the best initially free option and can move to paid collection later. Documentation currently describes usage-based official X reads and conditional promotional credits, not a sustainable recurring free read allowance.

## Decision

Use eligible official promotional credits for testing/initial automation where available, with automatic recharge disabled. No purchase or recharge action is authorized by this plan. Keep manual snapshots/imports as an independently usable fallback.

The first-card promotion is documented as $20 once, expires after three months, and depends on rollout/eligibility. Additional matching credits require paid recharge and are not part of the free baseline.

Do not make session-cookie scraping or browser automation the core product's unattended collector. Official API access and future source changes remain capability/policy gated.

## Consequences

An installation without eligible credits can run the manual pilot, but it has not achieved the automated X milestone. Credit exhaustion pauses collection and shows the last real observations.

Usage admission is conservative and does not guarantee an exact external-dollar ceiling. Discounted owned reads depend on endpoint/account/app-owner conditions; other company members do not automatically qualify.

## Evidence and gates

See [X pricing](https://docs.x.com/x-api/getting-started/pricing), [credits](https://docs.x.com/x-api/getting-started/free-credits), [provider capabilities](../PROVIDER_CAPABILITIES.md), and P00/P04/P08.

Actual account eligibility, entitlement, metric fields and billing remain untested.
