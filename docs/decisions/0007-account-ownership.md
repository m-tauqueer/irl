# 0007 — One verified profile owner and replaceable collectors

Status: settled planning decision; verification safeguards selected. Date: 2026-10-07.

## Context

A profile appearing in both personal and company scopes could duplicate costs or silently expose private history. Sources must be replaceable without losing observations.

## Decision

A verified platform identity has one immutable owning ScopeAccount/scope in v1. Handles are mutable display metadata. Disconnect preserves ownership and permitted history; another scope cannot claim the profile merely because collection is paused.

Authentication/source bindings can be replaced in the owning scope. Canonical account/post identities and observation provenance survive that replacement.

Unverified manual account stubs do not reserve global platform identities. OAuth upgrades check identity ownership and post authorship transactionally. A foreign-scope claim returns a generic conflict; no owner details leak.

## Consequences

No automatic personal/team move, selective sharing, cross-scope duplication or history merge. Admin departure does not delete shared data. Credential refresh/collection uses generation fencing so stale work cannot reactivate a connection.

Deletion/reassignment needs an explicit separately designed policy; disconnection alone is not such a policy. That policy is decision 0020: only erasing the whole scope releases a profile.

See [TRD](../TRD.md), [security and operations](../SECURITY_AND_OPERATIONS.md), and P02/P03/P04.
