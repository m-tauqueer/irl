# 0004 — Modular TypeScript app, PostgreSQL and durable worker

Status: selected technical baseline, revisitable with evidence. Date: 2026-10-07.

## Context

The initial scale is an internal installation. The application needs relational ownership, append-only observations, scheduled work and straightforward self-hosting.

## Decision

Use Next.js, NestJS, Prisma and PostgreSQL, with separate API/worker processes and shared domain modules. Use PostgreSQL-backed pg-boss for durable jobs. Add no mandatory Redis, Temporal, Elasticsearch, ClickHouse or TimescaleDB initially.

Use typed nullable common counters plus versioned JSONB provider extras/availability metadata. Keep canonical identities, connections, jobs, observations, usage and AI reports scoped.

Choose supported exact runtime/dependency versions in P01 and record them with a lockfile. Use versioned migrations and transactional constraints from the beginning.

## Alternatives and consequences

A full Postiz runtime would add inherited services and unrelated modules. An analytics-specific database is premature before PostgreSQL indexes and measured query limits are tested.

At-least-once job processing requires application idempotency and generation fencing. Queue claims alone do not guarantee exactly-once provider calls.

## Evidence and affected work

See [pg-boss](https://github.com/timgit/pg-boss), [architecture](../ARCHITECTURE.md), [TRD](../TRD.md), and P01/P04/P08.
