# 0001 — Purpose-built app with selective Postiz reuse

Status: owner-confirmed. Date: 2026-10-07.

## Context

The product is creator analytics. Postiz offers useful social authentication/provider code, but its interfaces, stored Post model, permissions and durable jobs are coupled to publishing. Its inspected analytics lack durable metric snapshots and age-matched statistics.

## Decision

Build an independent TypeScript application and adapt only audited Postiz components where they reduce implementation risk. Keep the official Postiz repository cloned as a sibling reference at ../postiz-app, pinned to 22c034188092be11576190a05a82563a53efed9a.

Do not run the full Postiz application as this product's foundation. Do not import its scheduler, billing, marketplace or broad global dependency graph.

Preserve inherited legal notices and record original paths, revision, copied boundaries and modifications whenever code is imported. The planned product license is AGPL-3.0; exact upstream notices remain intact. No inherited runtime code has been copied into irl yet.

## Alternatives

A full fork would offer an earlier existing shell but require substantial removal/replacement. A completely unrelated implementation would discard useful audited integration knowledge. Selective reuse provides a controlled boundary.

## Consequences

Authentication/provider code must be separated from publishing types. Existing OAuth does not establish entitlement to analytics/discovery. The project name was later set to irl in decision 0010. Logo and visual branding remain open.

## Evidence and affected work

See [Postiz audit](../POSTIZ_AUDIT.md), [architecture](../ARCHITECTURE.md), and P00/P01/P03 in the [implementation plan](../IMPLEMENTATION_PLAN.md). Public release includes attribution/provenance verification.
