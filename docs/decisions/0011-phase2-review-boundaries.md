# 0011 — Phase 2 authentication transport and admission boundaries

Date: 2026-10-07. Status: selected technical corrections from the owner-requested P00–P02 logic review. Product scope and role decisions are unchanged. Runtime acceptance remains pending the blocked checks in [review evidence](../evidence/p02-logic-review.md).

## Context

The implementation returned no usable invitation link, could not reactivate a removed member, trusted an acceptance email argument, and accepted refresh requests without a queued collector. Browser links exposed the Compose service hostname. Scope/requester admission counted only one actor in one scope while claiming a shared installation ceiling. Phase 2 documentation marked browser and external checks complete without that evidence.

## Decisions

Browser traffic uses the public web origin. Next's `/api/v1/...` handler forwards to the server-only `API_INTERNAL_URL` (falling back to `API_BASE_URL` for local compatibility). Google uses `APP_BASE_URL/api/v1/auth/google/callback`; register that exact public callback. Public cookies are set on the web origin, while internal API transport is separate. Keep `APP_BASE_URL` canonical and without a path. HTTPS enables Secure cookies; use HTTPS for a company deployment. The direct API port is optional operator/debug access, not the browser transport contract.

An invitation is returned once as an `inviteUrl`; its persistent identifier is a hash. An invitation continuation through Google sign-in is restricted to `/invites/<valid-token>` and stored encrypted with the one-use login attempt. Arbitrary return URLs are ignored. User identity at acceptance comes from the current active User record. A removed membership receives the new invitation's role; an active OWNER/ADMIN cannot be demoted by accepting a lower invitation, and an owner-issued ADMIN invitation can promote an active MEMBER. Current inviter authority, workspace lifecycle, expiry, revocation and one-use acceptance are checked together. Removal/leave permanently revoke the departing inviter's pending links; an owner transfer revokes ADMIN links whose issuer lost owner authority. User deactivation permanently revokes sessions and pending invitations, so reactivation cannot revive them. Session issuance locks the active principal, and invitation acceptance locks its inviter before the invite row to keep deactivation lock order consistent.

Membership mutation locks the workspace before authorizing the actor or reading the target. PostgreSQL also locks the scope when guarding last-owner removal. Workers reauthorize the current active principal before dispatch preparation and again inside the commit transaction. Domain policy is supplied to the production worker. Queue singleton identities include scope and operation; application acknowledgement and pg-boss insertion share one transaction.

Phase 2 `admitMeteredAction` is a command-admission foundation. It atomically reserves action-specific request counts across the installation and configured scope/requester policies. A local policy tightens the installation ceiling. No global policy, or an applicable zero policy, denies admission. The same identity may replay only for the original actor and action. Active reservation quantities count against the ceiling until reconciled/released. Separate `refresh_request_limit` and `ai_request_limit` fields prevent refreshes consuming the AI request bucket.

This command foundation does not authorize an outbound provider/AI request. Account cooldowns, billing windows, token/cost estimation, external provider limits, concurrency, dispatch uncertainty and reconciliation belong to P04/P07. No collector is implemented through P02, so the refresh endpoint returns `CAPABILITY_UNAVAILABLE` and creates neither a reservation nor a false job acknowledgement. These later gates remain mandatory before any real dispatch.

## Consequences and validation

Self-hosted browser access no longer depends on Docker service DNS or cookie sharing between unrelated hosts. Operators must configure the Google callback on the web origin. Existing issuer aliases are reconciled without merging distinct existing users. The review adds a versioned migration and does not edit the previously applied baseline/login migrations.

Automated unit/boundary and standalone PostgreSQL checks are separate from concurrent application integration, browser journeys, live Google login and deployment validation. Earlier phase evidence remains historical; the current review evidence overrides blanket completion claims. The 2026-10-07 revalidation passed the local suite and the fixture browser journey. Live Google login remains an operator gate and does not block P03.

Affected sources: `ARCHITECTURE.md`, `TRD.md`, `SECURITY_AND_OPERATIONS.md`, `IMPLEMENTATION_PLAN.md`, `PLANNING_STATUS.md`, `progress.md`, environment/Compose wiring, identity/API/web/worker/queue implementations and regression suites.
