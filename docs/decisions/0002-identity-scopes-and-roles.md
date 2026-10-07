# 0002 — Company identity, personal scopes and shared workspaces

Status: owner-confirmed product behavior; mechanics are technical defaults. Date: 2026-10-07.

## Context

The first deployment is internal to a company using Google Workspace. People need private analytics as well as shared company analytics.

## Decision

Use Google-only login with an installation-configured verified hosted-domain allowlist. Each valid user receives one private personal scope. They may create a workspace and become OWNER, or join through an admin invitation. Support multiple workspace memberships and a persistent navbar scope switcher.

Owners/admins manage connectors. Members read shared analytics and may request manual refreshes and AI reports within shared usage limits; the owner explicitly selected this metered-action permission.

Workspace roles never grant application access to another person's personal scope. Domain identity is not workspace membership. Workspace data belongs to the scope, not the admin who connected it.

## Technical defaults

Use a unified Scope type, explicit scope IDs, revocable server sessions, transactional single-use recipient-bound invites, current membership checks, and last-owner protection. Owners control elevated role grants; admins manage members.

Members do not edit manual metric values, import data, change polling or view credentials merely because they may request refreshes.

## Consequences

Every API/query/cache/job/report enforces scope. Two browser tabs can display different scopes. Other self-hosted installations provide their own Google client/domain configuration.

Read [TRD](../TRD.md), [security and operations](../SECURITY_AND_OPERATIONS.md), and P02/P06/P07 in the [plan](../IMPLEMENTATION_PLAN.md).
